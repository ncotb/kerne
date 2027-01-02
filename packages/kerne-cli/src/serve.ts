// kerne-cli serve: one CAD session served to any number of kerne viewers as its clients (serve/server.ts), until
// interrupted, its work done by the host's pipeline or else serve's own in a worker thread (serve/pipeline.ts). Its
// options read here; refusals said on standard error by code (serve/refusals.ts), exit 1. See the package's
// README.md.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { Json, Pipeline } from '@ncotb/kerne-session';
import { DEFAULT_FILE_BYTES } from '@ncotb/tess-cache';
import { servePipeline } from './serve/pipeline.ts';
import { parseUser, parseUsers, type AuthMode } from './serve/auth.ts';
import { selfSignedCertificate } from './serve/certificate.ts';
import { serveRefusal, type ServeRefusal } from './serve/refusals.ts';
import { originOf } from './serve/origin.ts';
import { isLoopback, namesFor, startServer, type Server, type ServeOptions } from './serve/server.ts';
import type { Io } from './step2json.ts';

/** What a host running `serve` in its own process gives it. */
export interface ServeRunOptions {
  /**
   * What does the session's work, with the settings the session starts with (SessionOptions.settings); without one,
   * serve's own (serve/pipeline.ts), made with --workers and --cache.
   */
  pipeline?: Pipeline;
  /** The session's starting settings, with `pipeline`. */
  settings?: Record<string, Json>;
  /** Told the server once it listens. */
  onServing?: (server: Server) => void;
  /** Told why serve didn't start, where it didn't. */
  onRefused?: (r: ServeRefusal) => void;
  /** Stops the server when aborted (else SIGINT and SIGTERM do). */
  signal?: AbortSignal;
  /** The version /session.json says. */
  version?: string;
  /** Told each notice serve gives on standard error as it starts (`serve.noClient`), its code and data. */
  onNotice?: (n: ServeRefusal) => void;
  /**
   * Where the viewer's build is looked for first without --client (default checkoutViewer's; null, nowhere).
   */
  viewerDir?: string | null;
  /** Where it's looked for next (default installedViewer's; null, nowhere). */
  installedDir?: string | null;
}

/** The port by default. */
export const DEFAULT_SERVE_PORT = 5181;

/** serve's usage, what --help says. */
export const SERVE_USAGE = `Usage: kerne-cli serve [options]

Serves one CAD session to any number of kerne viewers as its clients: the server holds the scene and does the
work, each client draws it and sends what its user does. Runs until interrupted.

Options:
  -h, --help               show this help
      --host <address>     the address to listen on (default 127.0.0.1: this machine only, over http); one
                           not loopback opens the network, always over https
      --port <n>           the port (default ${DEFAULT_SERVE_PORT}; 0: any free one)
      --cert <file>        the certificate (PEM) for https; with --key
      --key <file>         its private key (PEM); without both, a --host not loopback makes a self-signed certificate
                           (localhost and the host's names, valid 30 days)
      --password <p>       every client logs in with this password, all as one user
      --password-file <f>  the same, the password the file's first line (a command line shows in ps)
      --user <name:pass>   a user who may log in (repeatable); each event names its user
      --users-file <f>     users from a file, a name:password a line
      --root <dir>         a directory clients open files from (repeatable)
      --client <dir>       the viewer's build, served at / (default: from a checkout, its packages/kerne-gui/dist
                           once built; installed from npm, the @ncotb/kerne-gui-build package where it's installed
                           too; else serve serves no viewer and says how to get one)
      --upload-limit <MB>  the largest file a client may upload (default 1024)
      --upload-total <MB>  the most the uploads kept may have together (default 4 times --upload-limit)
      --blob-budget <MB>   the most memory meshes, models and exports are kept in (default a quarter of RAM)
      --no-compress        keep and send meshes, models and exports as they are (default: each compressed once,
                           brotli, kept so and sent so to the browsers that take it, about a third of the size)
  -j, --workers <n>        parts tessellated (and healed) at once, each in a worker (default ${defaultWorkers()})
      --cache <dir>        cache tessellations in this directory
      --cache-size <MB>    the cache's maximum size (default ${DEFAULT_FILE_BYTES / 2 ** 20})
      --allow-host <name>  another host name clients reach the server by directly, on its port (repeatable)
      --origin <url>       the address clients use through a proxy that ends TLS, such as tailscale serve
                           (https://box.tailnet.ts.net): accepted as Origin and Host (repeatable)
      --out <dir>          also write each export's file here, as well as sending it to the client that asked
      --log <file>         write every event to this file, a line of JSON each
`;

const say = (io: Io, r: ServeRefusal, opts: ServeRunOptions) => {
  opts.onRefused?.(r);
  io.stderr.write(`kerne-cli serve: ${r.message}\n`);
  return 1;
};

/** Runs `kerne-cli serve` with these arguments; resolves with the exit code once the server stops. */
export async function serve(argv: string[], io: Io, opts: ServeRunOptions = {}): Promise<number> {
  let o;
  try {
    o = parseArgs({ args: argv, allowPositionals: false, strict: true, options: {
      help: { type: 'boolean', short: 'h' }, host: { type: 'string' }, port: { type: 'string' },
      cert: { type: 'string' }, key: { type: 'string' }, password: { type: 'string' },
      'password-file': { type: 'string' }, user: { type: 'string', multiple: true },
      'users-file': { type: 'string' }, root: { type: 'string', multiple: true }, client: { type: 'string' },
      'upload-limit': { type: 'string' }, 'upload-total': { type: 'string' }, 'blob-budget': { type: 'string' },
      'allow-host': { type: 'string', multiple: true }, origin: { type: 'string', multiple: true },
      out: { type: 'string' }, log: { type: 'string' }, workers: { type: 'string', short: 'j' },
      cache: { type: 'string' }, 'cache-size': { type: 'string' }, 'no-compress': { type: 'boolean' } } }).values;
  } catch (e) {
    io.stderr.write(`kerne-cli serve: ${(e as Error).message}\n\n${SERVE_USAGE}`);
    return 1;
  }
  if (o.help) { io.stdout.write(SERVE_USAGE); return 0; }
  const no = (r: ServeRefusal) => say(io, r, opts);
  const read = (option: string, file: string): string | ServeRefusal => {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      return serveRefusal('serve.unreadable', { option, file, ...(code ? { nodeCode: code } : {}) });
    }
  };
  const isText = (x: string | ServeRefusal): x is string => typeof x === 'string';
  const megabytes = (option: 'upload-limit' | 'upload-total' | 'blob-budget' | 'cache-size', given: string | undefined):
    number | ServeRefusal | undefined => {
    if (given === undefined) return undefined;
    const n = Number(given);
    return Number.isFinite(n) && n > 0 ? Math.floor(n * 2 ** 20) : serveRefusal('serve.badOption', { option, given });
  };

  // The port, the limits, the directories.
  const port = o.port === undefined ? DEFAULT_SERVE_PORT : Number(o.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    return no(serveRefusal('serve.badOption', { option: 'port', given: o.port! }));
  }
  const uploadLimit = megabytes('upload-limit', o['upload-limit']), blobBudget = megabytes('blob-budget',
    o['blob-budget']);
  if (typeof uploadLimit === 'object') return no(uploadLimit);
  const uploadTotal = megabytes('upload-total', o['upload-total']);
  if (typeof uploadTotal === 'object') return no(uploadTotal);
  const origins: string[] = [];
  for (const given of o.origin ?? []) {
    const one = originOf(given);
    if (one === undefined) return no(serveRefusal('serve.badOption', { option: 'origin', given }));
    origins.push(one);
  }
  if (typeof blobBudget === 'object') return no(blobBudget);
  const cacheBytes = megabytes('cache-size', o['cache-size']);
  if (typeof cacheBytes === 'object') return no(cacheBytes);
  const workers = o.workers === undefined ? defaultWorkers() : Number(o.workers);
  if (!Number.isInteger(workers) || workers < 1) {
    return no(serveRefusal('serve.badOption', { option: 'workers', given: o.workers! }));
  }
  for (const [option, dir] of [...(o.root ?? []).map((d) => ['root', d] as const),
    ...(o.client !== undefined ? [['client', o.client] as const] : []),
    ...(o.out !== undefined ? [['out', o.out] as const] : [])]) {
    let ok = false;
    try { ok = fs.statSync(dir).isDirectory(); } catch { /* (refused below) */ }
    if (!ok) return no(serveRefusal('serve.badOption', { option, given: dir }));
  }

  // Who may log in: one mode.
  const modes = [o.password !== undefined, o['password-file'] !== undefined, !!o.user?.length,
    o['users-file'] !== undefined].filter(Boolean).length;
  if (modes > 1) return no(serveRefusal('serve.badOption', { option: 'password', given: 'with another login option' }));
  let auth: AuthMode = { kind: 'none' };
  if (o.password !== undefined) {
    if (!o.password) return no(serveRefusal('serve.badOption', { option: 'password', given: '' }));
    auth = { kind: 'password', password: o.password };
  }
  if (o['password-file'] !== undefined) {
    const text = read('password-file', o['password-file']);
    if (!isText(text)) return no(text);
    const password = text.split(/\r?\n/)[0]!;
    if (!password) return no(serveRefusal('serve.badOption', { option: 'password-file', given: o['password-file'] }));
    auth = { kind: 'password', password };
  }
  if (o.user?.length) {
    const users = new Map<string, string>();
    for (const u of o.user) {
      const one = parseUser(u);
      if (!one || users.has(one[0])) return no(serveRefusal('serve.badUsers', { option: 'user', at: 0 }));
      users.set(one[0], one[1]);
    }
    auth = { kind: 'users', users };
  }
  if (o['users-file'] !== undefined) {
    const text = read('users-file', o['users-file']);
    if (!isText(text)) return no(text);
    const users = parseUsers(text);
    if (!(users instanceof Map)) return no(serveRefusal('serve.badUsers', { option: 'users-file', at: users.at }));
    auth = { kind: 'users', users };
  }

  // https: the network's, or asked for.
  const host = o.host ?? '127.0.0.1';
  if ((o.cert === undefined) !== (o.key === undefined)) {
    return no(serveRefusal('serve.badOption', { option: o.cert === undefined ? 'key' : 'cert', given: 'alone' }));
  }
  let tls: ServeOptions['tls'];
  if (o.cert !== undefined) {
    const cert = read('cert', o.cert), key = read('key', o.key!);
    if (!isText(cert)) return no(cert);
    if (!isText(key)) return no(key);
    tls = { cert, key };
  } else if (!isLoopback(host)) {
    tls = selfSignedCertificate(namesFor(host, o['allow-host'] ?? []));
  }
  if (!isLoopback(host) && auth.kind === 'none') {
    io.stderr.write(`kerne-cli serve: warning: ${host} is open to the network with no login (--password or --user)\n`);
  }

  // (Without --client, the checkout's viewer where it's built, else the build installed beside kerne-cli; else
  // none, said with how to get one.)
  let client = o.client;
  if (client === undefined) {
    const dir = opts.viewerDir === undefined ? checkoutViewer() : opts.viewerDir;
    const installed = holdsBuild(dir) ? null
      : opts.installedDir !== undefined ? opts.installedDir : await installedViewer();
    if (holdsBuild(dir)) client = dir;
    else if (holdsBuild(installed)) client = installed;
    else {
      const n = serveRefusal('serve.noClient', { dir });
      opts.onNotice?.(n);
      io.stderr.write(`kerne-cli serve: ${n.message}\n`);
    }
  }
  const own = opts.pipeline ? undefined : servePipeline({ workers,
    ...(o.cache !== undefined ? { cache: o.cache } : {}), ...(cacheBytes !== undefined ? { cacheBytes } : {}) });
  const pipeline = surfaced(opts.pipeline ?? own!.pipeline, io);
  const settings = own ? own.defaults as unknown as Record<string, Json> : opts.settings;
  const logFile = o.log !== undefined ? fs.openSync(o.log, 'a') : undefined;
  let server: Server;
  try {
    server = await startServer({ pipeline, host, port, ...(settings ? { session: { settings } } : {}),
      ...(own ? { hostSettings: own.hostSettings } : {}),
      ...(tls ? { tls } : {}), auth,
      roots: (o.root ?? []).map((r) => path.resolve(r)), ...(client !== undefined ? { client } : {}),
      ...(uploadLimit !== undefined ? { uploadLimit } : {}), ...(uploadTotal !== undefined ? { uploadTotal } : {}),
      ...(blobBudget !== undefined ? { blobBudget } : {}), ...(o['no-compress'] ? { compress: false } : {}),
      allowHosts: o['allow-host'] ?? [], origins, ...(o.out !== undefined ? { out: o.out } : {}),
      ...(logFile !== undefined ? { log: (line: string) => fs.writeSync(logFile, `${line}\n`) } : {}),
      info: { version: opts.version ?? '', backends: own?.backends ?? [] } });
  } catch (e) {
    if (logFile !== undefined) fs.closeSync(logFile);
    await own?.close();
    const r = (e as { refusal?: ServeRefusal }).refusal;
    if (r) return no(r);
    throw e;
  }
  io.stderr.write(`kerne-cli serve: ${server.url} (${os.hostname()})\n`);
  opts.onServing?.(server);
  await new Promise<void>((resolve) => {
    if (opts.signal) {
      if (opts.signal.aborted) resolve();
      else opts.signal.addEventListener('abort', () => resolve(), { once: true });
      return;
    }
    const stop = () => { process.off('SIGINT', stop); process.off('SIGTERM', stop); resolve(); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  });
  await server.close();
  await own?.close();
  if (logFile !== undefined) fs.closeSync(logFile);
  return 0;
}

/**
 * The viewer's build directory in the checkout kerne-cli runs from (packages/kerne-gui/dist beside this package),
 * whether built or not; null where this module isn't in a checkout's packages/kerne-cli (installed from npm, it's
 * under node_modules/@ncotb). Found from `moduleUrl`, this module's, never the working directory.
 */
export function checkoutViewer(moduleUrl: string = import.meta.url): string | null {
  const pkg = path.dirname(path.dirname(fileURLToPath(moduleUrl)));
  const packages = path.dirname(pkg);
  const gui = path.join(packages, 'kerne-gui');
  return path.basename(pkg) === 'kerne-cli' && path.basename(packages) === 'packages'
    && fs.existsSync(path.join(gui, 'package.json')) ? path.join(gui, 'dist') : null;
}

/** Whether a directory holds a build of the viewer: its index.html. */
function holdsBuild(dir: string | null): dir is string {
  return dir !== null && fs.existsSync(path.join(dir, 'index.html'));
}

/**
 * The viewer's build of the @ncotb/kerne-gui-build package installed beside kerne-cli (its optional peer), or null:
 * the package not installed, or holding no build (the repository's own, which is built only as it's staged for npm).
 * `load` imports the package.
 */
export async function installedViewer(load: () => Promise<{ buildDir: string }> =
  () => import('@ncotb/kerne-gui-build')): Promise<string | null> {
  let dir: string;
  try {
    dir = (await load()).buildDir;
  } catch (e) {
    if ((e as { code?: string }).code === 'ERR_MODULE_NOT_FOUND') return null;
    throw e;
  }
  return holdsBuild(dir) ? dir : null;
}

/** Parts tessellated at once by default, as `kerne-cli convert`'s. */
function defaultWorkers(): number {
  return Math.max(1, os.availableParallelism() - 1);
}

/**
 * A pipeline whose works failing for its worker (workerPipeline's `workerLost`, `setupFailed`: the end's detail's
 * `code`) are said on standard error too, not only to the clients: they're the server's fault, not the model's.
 */
function surfaced(p: Pipeline, io: Io): Pipeline {
  return {
    start: async (effect, host) => {
      const r = await Promise.resolve(p.start(effect, host));
      const d = r.detail as { code?: unknown; error?: unknown } | undefined;
      if (r.outcome === 'failed' && (d?.code === 'workerLost' || d?.code === 'setupFailed')) {
        const error = typeof d.error === 'string' ? d.error : '';
        io.stderr.write(`kerne-cli serve: ${serveRefusal(d.code === 'workerLost' ? 'serve.workerLost'
          : 'serve.setupFailed', { error }).message}\n`);
      }
      return r;
    },
    stop: (work) => p.stop(work),
  };
}
