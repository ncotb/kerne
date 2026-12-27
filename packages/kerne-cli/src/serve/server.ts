// `kerne-cli serve`'s server: one session (@ncotb/kerne-session) served to any number of clients on one port. The
// event stream is a WebSocket at /session (JSON text, kerne-session's wire.ts); large data is blobs by hash at
// /blob/<hash>; the viewer's build is served from --client; files are opened from --root directories or uploads.
// Every request's Host is checked, and every request that changes anything (and the WebSocket) its Origin, with or
// without authentication. See the package's README.md.

import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Duplex } from 'node:stream';
import { type HostRefusal, isRefused, Session, type Effect, type Json, type Pipeline, type ServerMessage,
  type SessionEvent, type SessionOptions, type WorkEvent, type WorkHost } from '@ncotb/kerne-session';
import { WebSocketServer, type WebSocket } from 'ws';
import { Auth, LOGIN_WINDOW_MS, setCookie, type AuthMode } from './auth.ts';
import { isBlobName, MemoryBlobStore } from './blobs.ts';
import { anySecure, hostAllowed, originAllowed, type Hosts } from './origin.ts';
import { serveRefusal, type ServeRefusal } from './refusals.ts';
import { contentListing } from '../content-listing.ts';
import { resolveInRoot } from './roots.ts';

/** How a server runs. */
export interface ServeOptions {
  /** What does the session's work. */
  pipeline: Pipeline;
  /** The address to listen on (default 127.0.0.1: this machine only). */
  host?: string;
  /** The port (default 5181; 0: any free one). */
  port?: number;
  /** A certificate and key (PEM): https. */
  tls?: { cert: string | Buffer; key: string | Buffer };
  /** Who may connect (default nobody needs to log in). */
  auth?: AuthMode;
  /** The directories files are opened from, in order: an `open` names one by its index. */
  roots?: string[];
  /** The viewer's build, served at /; none, nothing there. */
  client?: string;
  /** The most bytes an upload may have (default 1 GiB). */
  uploadLimit?: number;
  /** The most bytes of blobs kept (default a quarter of RAM). */
  blobBudget?: number;
  /** More host names the server answers to. */
  allowHosts?: string[];
  /**
   * The addresses clients use through a proxy that ends TLS, as URL origins (origin.ts's `originOf`): accepted as
   * Origin and Host; any https one makes a login's cookie Secure.
   */
  origins?: string[];
  /** Where exports are written on the server too, as well as downloaded; none, only downloaded. */
  out?: string;
  /** Each event, as a line of JSON, as it's sent. */
  log?: (line: string) => void;
  /** Milliseconds of saying nothing to a client after which it's sent a beat (default 40). */
  beatMs?: number;
  /** A client whose unsent bytes pass this is closed (default 64 MiB). */
  dropBytes?: number;
  /** The session's options (its checkOpen is the server's own). */
  session?: Omit<SessionOptions, 'checkOpen'>;
  /** What /session.json says: the server's version and the backends its pipeline has. */
  info?: { version: string; backends: string[] };
}

/** A running server. */
export interface Server {
  /** Its address: `http://127.0.0.1:5181`. */
  url: string;
  /** The port it listens on. */
  port: number;
  /** The session it serves. */
  session: Session;
  /** Its blobs. */
  blobs: MemoryBlobStore;
  /** How many clients are connected. */
  readonly clients: number;
  /** Stops it: the clients closed, the work stopped, uploads deleted. */
  close(): Promise<void>;
}

interface Client {
  who: { client: string; user: string };
  ws: WebSocket;
  beat: ReturnType<typeof setTimeout> | undefined;
}

/** An export's file, for the user whose client asked for it. */
interface ExportFile { user: string; name: string }

const DEFAULT_PORT = 5181;
const LOGIN_BODY_LIMIT = 16 * 1024;
const COMMAND_LIMIT = 1 << 20;

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript',
  '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json' };

const LOGIN_PAGE = `<!doctype html><meta charset="utf-8"><title>kerne: log in</title>
<form method="post" action="/login"><p><label>Name <input name="user" autocomplete="username"></label></p>
<p><label>Password <input name="password" type="password" autocomplete="current-password"></label></p>
<p><button>Log in</button></p></form>`;

const isLoopback = (h: string) => h === '127.0.0.1' || h === '::1' || h === 'localhost';

/**
 * The names a server listening on `host` answers to (lowercase, IPv6 in brackets): loopback's, every interface's
 * and the machine's name where it listens on all, and `allow`.
 */
export function namesFor(host: string, allow: string[]): Set<string> {
  const names = new Set<string>();
  const add = (n: string) => names.add(n.includes(':') && !n.startsWith('[') ? `[${n.toLowerCase()}]`
    : n.toLowerCase());
  if (isLoopback(host) || host === '0.0.0.0' || host === '::') {
    for (const n of ['localhost', '127.0.0.1', '::1']) add(n);
  }
  if (host === '0.0.0.0' || host === '::') {
    for (const list of Object.values(os.networkInterfaces())) for (const a of list ?? []) add(a.address);
    const name = os.hostname();
    add(name);
    if (!name.endsWith('.local')) add(`${name}.local`);
  } else {
    add(host);
  }
  for (const n of allow) add(n);
  return names;
}

/** The hashes a work event names: its `blobs`. */
function blobsOf(ev: WorkEvent | undefined, into: Set<string>): void {
  const list = ev?.blobs;
  if (Array.isArray(list)) for (const h of list) if (typeof h === 'string') into.add(h);
}

/** Starts a server; rejects with a ServeRefusal's error (`refusal`) where it can't listen. */
export async function startServer(o: ServeOptions): Promise<Server> {
  const host = o.host ?? '127.0.0.1', secure = !!o.tls, auth = new Auth(o.auth ?? { kind: 'none' });
  const roots = o.roots ?? [], beatMs = o.beatMs ?? 40, dropBytes = o.dropBytes ?? 64 * 2 ** 20;
  const uploadLimit = o.uploadLimit ?? 2 ** 30;
  const clients = new Map<string, Client>();
  // (Exports' files by their blobs' hashes: fetched only through /export/, by the user who asked.)
  const exports = new Map<string, ExportFile>();
  const uploads = new Map<string, string>();
  let uploadDir: string | undefined;
  const blobs = new MemoryBlobStore(o.blobBudget ?? Math.floor(os.totalmem() / 4), () => {
    const s = session.shared, pinned = new Set<string>();
    blobsOf(s.scene, pinned);
    blobsOf(s.done, pinned);
    for (const kept of s.parts.values()) for (const ev of kept.values()) blobsOf(ev, pinned);
    for (const hash of exports.keys()) pinned.add(hash);
    return pinned;
  });
  const origins = new Set(o.origins ?? []), cookieSecure = secure || anySecure(origins);
  let hosts: Hosts = { names: namesFor(host, o.allowHosts ?? []), port: o.port ?? DEFAULT_PORT, secure, origins };

  // --- The event stream.

  const send = (c: Client, m: ServerMessage) => {
    if (c.ws.readyState !== c.ws.OPEN) return;
    if (c.ws.bufferedAmount > dropBytes) {
      // (Fallen behind: closed, and it joins again when it can.)
      c.ws.close(1013, 'behind');
      return;
    }
    c.ws.send(JSON.stringify(m));
    if (c.beat) clearTimeout(c.beat);
    c.beat = setTimeout(() => { c.beat = undefined; send(c, { type: 'beat' }); }, beatMs);
  };

  const broadcast = (events: SessionEvent[], except?: string) => {
    for (const event of events) {
      o.log?.(JSON.stringify(event));
      for (const [id, c] of clients) if (id !== except) send(c, { type: 'event', event });
    }
  };

  /** A file an open's source names, read: a path in a root (checked again: the tree may have changed), an upload. */
  const read = async (file: Json): Promise<{ name: string; bytes: Uint8Array }> => {
    const x = file as { root?: unknown; path?: unknown; upload?: unknown } | null;
    const at = typeof x?.upload === 'string' ? uploads.get(x.upload)
      : typeof x?.root === 'number' && roots[x.root] !== undefined && typeof x.path === 'string'
        ? resolveInRoot(roots[x.root]!, x.path) : undefined;
    if (at === undefined) throw Object.assign(new Error('no such file'), { code: 'serve.badPath' });
    const name = typeof x?.path === 'string' ? path.posix.basename(x.path) : typeof (x as { name?: unknown }).name
      === 'string' ? (x as { name: string }).name : 'upload';
    return { name, bytes: new Uint8Array(await fs.promises.readFile(at)) };
  };

  const run = (effects: Effect[]) => {
    for (const e of effects) {
      if ('stop' in e) {
        o.pipeline.stop(e.stop);
        continue;
      }
      const work = e.start;
      let ended = false;
      const finish = (outcome: 'done' | 'cancelled' | 'failed', detail?: Json) => {
        if (ended) return;
        ended = true;
        if (e.kind === 'export' && outcome === 'done') keepExport(e.by.user, detail);
        broadcast(session.end(work, outcome, detail));
      };
      const host: WorkHost = { say: (ev) => { if (!ended) broadcast(session.report(work, ev)); }, blobs, read,
        shared: session.shared };
      o.pipeline.start(e, host).then((r) => finish(r.outcome, r.detail), (err: unknown) => finish('failed', {
        said: err instanceof Error ? err.message : String(err),
        ...(typeof (err as { code?: unknown })?.code === 'string' ? { code: (err as { code: string }).code } : {}) }));
    }
  };

  /** An export's file kept for its asker's user (and written under --out): the end's detail names its blob. */
  const keepExport = (user: string, detail: Json | undefined) => {
    const d = detail as { blob?: unknown; name?: unknown } | undefined;
    if (typeof d?.blob !== 'string') return;
    const name = typeof d.name === 'string' ? path.basename(d.name) : 'export';
    exports.set(d.blob, { user, name });
    const b = o.out && name && !name.startsWith('.') ? blobs.get(d.blob) : undefined;
    if (b) fs.writeFileSync(path.join(o.out!, name), b.bytes);
  };

  /** Why an open's source can't be opened here (the session's checkOpen); undefined where it can. */
  const checkSource = (source: Json): ServeRefusal | undefined => {
    const s = source as { files?: unknown } | null;
    if (!s || typeof s !== 'object' || !Array.isArray(s.files) || !s.files.length) {
      return serveRefusal('serve.badRequest', { at: 'source.files' });
    }
    for (const f of s.files as unknown[]) {
      const x = f as { root?: unknown; path?: unknown; upload?: unknown } | null;
      if (x && typeof x === 'object' && typeof x.upload === 'string') {
        if (!uploads.has(x.upload)) return serveRefusal('serve.noUpload', { upload: x.upload });
        continue;
      }
      if (!x || typeof x !== 'object' || typeof x.root !== 'number' || typeof x.path !== 'string') {
        return serveRefusal('serve.badRequest', { at: 'source.files' });
      }
      if (!Number.isInteger(x.root) || roots[x.root] === undefined) {
        return serveRefusal('serve.noRoot', { root: x.root });
      }
      if (!resolveInRoot(roots[x.root]!, x.path)) return serveRefusal('serve.badPath', { root: x.root, path: x.path });
    }
    return undefined;
  };
  const session = new Session({ ...o.session, checkOpen: (s) => checkSource(s) as unknown as HostRefusal | undefined });

  const onMessage = (c: Client, data: unknown) => {
    let msg: { id?: unknown; command?: unknown };
    try {
      msg = JSON.parse(String(data)) as typeof msg;
    } catch {
      msg = {};
    }
    const id = typeof msg?.id === 'number' ? msg.id : -1;
    const r = session.command(c.who.client, id < 0 ? undefined : msg.command);
    if (isRefused(r)) { send(c, { type: 'refused', id, refusal: r }); return; }
    broadcast(r.events);
    run(r.effects);
  };

  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: COMMAND_LIMIT });

  const connect = (ws: WebSocket, user: string) => {
    let client = randomBytes(16).toString('hex');
    while (clients.has(client)) client = randomBytes(16).toString('hex');
    const who = { client, user }, joined = session.join(who);
    if (isRefused(joined)) { ws.close(1011); return; }
    broadcast(joined.events);
    const c: Client = { who, ws, beat: undefined };
    clients.set(client, c);
    send(c, { type: 'welcome', client, user, seq: joined.joiner.seq, events: joined.joiner.events });
    ws.on('message', (data) => onMessage(c, data));
    ws.on('close', () => {
      if (c.beat) clearTimeout(c.beat);
      if (clients.get(client) !== c) return;
      clients.delete(client);
      broadcast(session.leave(client));
    });
    ws.on('error', () => ws.terminate());
  };

  // --- HTTP.

  const json = (res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  };
  const refuse = (res: http.ServerResponse, status: number, r: ServeRefusal, headers?: Record<string, string>) =>
    json(res, status, r, headers);

  /** A request's body, up to `limit` bytes; undefined where it passes that (the request answered already). */
  const body = (req: http.IncomingMessage, res: http.ServerResponse, limit: number): Promise<Buffer | undefined> =>
    new Promise((resolve) => {
      const chunks: Buffer[] = [];
      let n = 0, over = false;
      req.on('data', (b: Buffer) => {
        if (over) return;
        n += b.length;
        if (n > limit) {
          over = true;
          refuse(res, 413, serveRefusal('serve.tooLarge', { limit }), { Connection: 'close' });
          req.destroy();
          resolve(undefined);
          return;
        }
        chunks.push(b);
      });
      req.on('end', () => { if (!over) resolve(Buffer.concat(chunks)); });
      req.on('error', () => resolve(undefined));
    });

  const login = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const raw = await body(req, res, LOGIN_BODY_LIMIT);
    if (!raw) return;
    let user: string | undefined, password: string | undefined;
    const form = (req.headers['content-type'] ?? '').startsWith('application/x-www-form-urlencoded');
    if (form) {
      const p = new URLSearchParams(raw.toString('utf8'));
      user = p.get('user') ?? undefined;
      password = p.get('password') ?? undefined;
    } else {
      try {
        const j = JSON.parse(raw.toString('utf8')) as { user?: unknown; password?: unknown };
        user = typeof j.user === 'string' ? j.user : undefined;
        password = typeof j.password === 'string' ? j.password : undefined;
      } catch { /* (refused below) */ }
    }
    if (password === undefined) { refuse(res, 400, serveRefusal('serve.badRequest', { at: 'password' })); return; }
    const r = auth.login(req.socket.remoteAddress ?? '', user, password);
    if (!r.ok) {
      refuse(res, r.code === 'serve.rateLimited' ? 429 : 401, r.code === 'serve.rateLimited'
        ? serveRefusal('serve.rateLimited', { retryMs: LOGIN_WINDOW_MS }) : serveRefusal('serve.badLogin', {}));
      return;
    }
    const cookie = { 'Set-Cookie': setCookie(r.cookie, cookieSecure) };
    if (!form) { json(res, 200, { user: r.user }, cookie); return; }
    res.writeHead(303, { Location: '/', ...cookie });
    res.end();
  };

  const upload = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > uploadLimit) {
      refuse(res, 413, serveRefusal('serve.tooLarge', { limit: uploadLimit }), { Connection: 'close' });
      req.destroy();
      return;
    }
    const raw = await body(req, res, uploadLimit);
    if (!raw) return;
    uploadDir ??= fs.mkdtempSync(path.join(os.tmpdir(), 'kerne-serve-'));
    const id = randomBytes(16).toString('hex'), file = path.join(uploadDir, id);
    fs.writeFileSync(file, raw);
    uploads.set(id, file);
    json(res, 200, { upload: id, size: raw.length });
  };

  const staticFile = (req: http.IncomingMessage, res: http.ServerResponse, pathname: string) => {
    if (!o.client) { refuse(res, 404, serveRefusal('serve.notFound', { path: pathname })); return; }
    const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
    const file = resolveInRoot(o.client, rel);
    if (!file) { refuse(res, 404, serveRefusal('serve.notFound', { path: pathname })); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Cache-Control': rel === 'index.html' ? 'no-cache' : 'public, max-age=0' });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(file).pipe(res);
  };

  const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const method = req.method ?? 'GET', reads = method === 'GET' || method === 'HEAD';
    if (!hostAllowed(req.headers.host, hosts)) {
      refuse(res, 421, serveRefusal('serve.badHost', { host: req.headers.host ?? '' }));
      return;
    }
    if (!reads && !originAllowed(req.headers.origin, hosts)) {
      refuse(res, 403, serveRefusal('serve.badOrigin', { origin: req.headers.origin ?? '' }));
      return;
    }
    const url = new URL(req.url ?? '/', 'http://x'), p = url.pathname;
    if (p === '/login') {
      if (method === 'POST') { await login(req, res); return; }
      if (reads) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(LOGIN_PAGE); return; }
      refuse(res, 405, serveRefusal('serve.badMethod', { method, path: p }));
      return;
    }
    const user = auth.userOf(req.headers.cookie);
    if (user === undefined) {
      if (reads && (p === '/' || p.endsWith('.html'))) {
        res.writeHead(303, { Location: '/login' });
        res.end();
        return;
      }
      refuse(res, 401, serveRefusal('serve.loginNeeded', {}));
      return;
    }
    if (p === '/logout' && method === 'POST') { auth.forget(req.headers.cookie); json(res, 200, {}); return; }
    if (p === '/upload') {
      if (method === 'POST') { await upload(req, res); return; }
      refuse(res, 405, serveRefusal('serve.badMethod', { method, path: p }));
      return;
    }
    if (!reads) { refuse(res, 405, serveRefusal('serve.badMethod', { method, path: p })); return; }
    if (p === '/session.json') {
      json(res, 200, { server: true, version: o.info?.version ?? '', user, backends: o.info?.backends ?? [] });
      return;
    }
    if (p === '/roots') {
      json(res, 200, { roots: roots.map((r, index) => ({ index, name: path.basename(r),
        files: contentListing(r).files })) });
      return;
    }
    if (p.startsWith('/blob/')) {
      // (An export's file isn't a blob anyone fetches: only its asker's user, by /export/.)
      const hash = p.slice(6), b = isBlobName(hash) && !exports.has(hash) ? blobs.get(hash) : undefined;
      if (!b) { refuse(res, 404, serveRefusal('serve.notFound', { path: p })); return; }
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(b.bytes.length),
        'Cache-Control': 'public, max-age=31536000, immutable', ETag: `"${hash}"` });
      res.end(method === 'HEAD' ? undefined : b.bytes);
      return;
    }
    if (p.startsWith('/export/')) {
      const id = p.slice(8), e = exports.get(id), b = e && e.user === user ? blobs.get(id) : undefined;
      if (!e || !b) { refuse(res, 404, serveRefusal('serve.noExport', { id })); return; }
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(b.bytes.length),
        'Content-Disposition': `attachment; filename="${e.name.replace(/[^\w.-]/g, '_')}"`,
        'Cache-Control': 'no-store' });
      res.end(method === 'HEAD' ? undefined : b.bytes);
      return;
    }
    staticFile(req, res, p);
  };

  const onRequest = (req: http.IncomingMessage, res: http.ServerResponse) => {
    handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); });
  };

  const onUpgrade = (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    const deny = (status: number, r: ServeRefusal) => {
      const text = JSON.stringify(r);
      socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nContent-Type: application/json\r\n`
        + `Content-Length: ${Buffer.byteLength(text)}\r\nConnection: close\r\n\r\n${text}`);
    };
    if (!hostAllowed(req.headers.host, hosts)) {
      deny(421, serveRefusal('serve.badHost', { host: req.headers.host ?? '' }));
      return;
    }
    if (!originAllowed(req.headers.origin, hosts)) {
      deny(403, serveRefusal('serve.badOrigin', { origin: req.headers.origin ?? '' }));
      return;
    }
    if (new URL(req.url ?? '/', 'http://x').pathname !== '/session') {
      deny(404, serveRefusal('serve.notFound', { path: req.url ?? '' }));
      return;
    }
    const user = auth.userOf(req.headers.cookie);
    if (user === undefined) { deny(401, serveRefusal('serve.loginNeeded', {})); return; }
    wss.handleUpgrade(req, socket, head, (ws) => connect(ws, user));
  };

  const server = o.tls ? https.createServer({ cert: o.tls.cert, key: o.tls.key }, onRequest)
    : http.createServer(onRequest);
  server.on('upgrade', onUpgrade);
  await new Promise<void>((resolve, reject) => {
    const failed = (e: NodeJS.ErrnoException) => {
      const err = new Error(`listen ${host}:${o.port ?? DEFAULT_PORT}`) as Error & { refusal: ServeRefusal };
      err.refusal = serveRefusal('serve.listen', { host, port: o.port ?? DEFAULT_PORT,
        ...(e.code ? { nodeCode: e.code } : {}) });
      reject(err);
    };
    server.once('error', failed);
    server.listen(o.port ?? DEFAULT_PORT, host, () => { server.off('error', failed); resolve(); });
  });
  const port = (server.address() as { port: number }).port;
  hosts = { ...hosts, port };
  const shown = host.includes(':') ? `[${host}]` : host;

  return {
    url: `${secure ? 'https' : 'http'}://${shown}:${port}`,
    port,
    session,
    blobs,
    get clients() { return clients.size; },
    async close() {
      const w = session.shared.work;
      if (w) o.pipeline.stop(w.id);
      for (const c of clients.values()) {
        if (c.beat) clearTimeout(c.beat);
        c.ws.terminate();
      }
      clients.clear();
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections?.();
      if (uploadDir) fs.rmSync(uploadDir, { recursive: true, force: true });
    },
  };
}
