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
import { createHash, randomBytes } from 'node:crypto';
import type { Duplex } from 'node:stream';
import zlib from 'node:zlib';
import { type HostRefusal, isRefused, Session, type Effect, type Json, type Pipeline, type ServerMessage,
  type SessionEvent, type SessionOptions, type WorkEvent, type WorkHost } from '@ncotb/kerne-session';
import { WebSocketServer, type WebSocket } from 'ws';
import { Auth, LOGIN_WINDOW_MS, setCookie, type AuthMode } from './auth.ts';
import { isBlobName, MemoryBlobStore, type Blob, type BlobEncoder } from './blobs.ts';
import { anySecure, hostAllowed, originAllowed, type Hosts } from './origin.ts';
import { loginPage } from './login-page.ts';
import { serveRefusal, type ServeRefusal } from './refusals.ts';
import { contentListingAsync } from '../content-listing.ts';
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
  /** Where uploads are kept (default a new temporary directory, deleted on close; one given is kept, emptied). */
  uploadDir?: string;
  /** The most bytes the uploads kept may have together (default 4 times uploadLimit). */
  uploadTotal?: number;
  /** How long an export's file is kept at most, in milliseconds (default 10 minutes): its user's next export ends
   * it sooner. */
  exportKeepMs?: number;
  /** How long an upload no source has named yet is kept, in milliseconds (default 10 minutes): once a source names
   * it, it's kept until none does. */
  uploadKeepMs?: number;
  /** The most bytes of blobs kept (default a quarter of RAM). */
  blobBudget?: number;
  /**
   * Whether blobs are kept and sent compressed (brotli, as `Content-Encoding`; default true): each once, after it's
   * put, off the server's thread. A client that doesn't accept brotli is sent the bytes decoded.
   */
  compress?: boolean;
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
  /** The session's options (its checkOpen and checkSettings are the server's own; undoFirstOpen false unless given). */
  session?: Omit<SessionOptions, 'checkOpen' | 'checkSettings'>;
  /**
   * The settings the host owns (its pipeline's PipelineOptions.hostSettings): a client's `settings` command naming one
   * is refused whole (serve.hostSetting). None by default.
   */
  hostSettings?: readonly string[];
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
  /** The uploads kept: how many, and their bytes. */
  readonly uploads: { count: number; bytes: number };
  /** The exports' files kept: one per user and blob hash. */
  readonly exports: number;
  /** Stops it: the clients closed, the work stopped, uploads deleted. */
  close(): Promise<void>;
}

interface Client {
  who: { client: string; user: string };
  ws: WebSocket;
  beat: ReturnType<typeof setTimeout> | undefined;
}

/** An export's file, for the user whose client asked for it, kept until `timer` or the user's next export. */
interface ExportFile { user: string; hash: string; name: string; timer: ReturnType<typeof setTimeout> }

/**
 * An upload kept: its file on disk and its size; whether a source has named it yet, and until then the timer that
 * deletes it.
 */
interface Upload { file: string; size: number; named: boolean; timer?: ReturnType<typeof setTimeout> }

const DEFAULT_PORT = 5181;
const LOGIN_BODY_LIMIT = 16 * 1024;
/** Blobs under this many bytes aren't compressed: nothing to gain. */
const COMPRESS_FROM = 1024;

/**
 * Brotli at quality 5, on zlib's threads (never the server's own, which keeps its beats): on meshes and B-rep
 * buffers about a third of their size at some 90 MB a second, where the higher qualities take several times as long
 * for a few percent.
 */
export const brotliBlobs: BlobEncoder = {
  encoding: 'br',
  encode: (bytes) => bytes.length < COMPRESS_FROM ? Promise.resolve(undefined) : new Promise((resolve) => {
    zlib.brotliCompress(bytes, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: bytes.length } }, (e, out) => resolve(e ? undefined : out));
  }),
};

/** Whether a request's Accept-Encoding takes an encoding (named, not by `*`, and not with a quality of 0). */
export function acceptsEncoding(header: string | string[] | undefined, encoding: string): boolean {
  for (const item of String(header ?? '').split(',')) {
    const [name, ...params] = item.split(';').map((x) => x.trim().toLowerCase());
    if (name !== encoding) continue;
    const q = params.find((x) => x.startsWith('q='));
    return q === undefined || Number(q.slice(2)) > 0;
  }
  return false;
}

/** A blob's bytes as they were put. */
function plainBytes(b: { bytes: Uint8Array; encoding?: string }): Promise<Uint8Array> {
  const { bytes, encoding } = b;
  return encoding === undefined ? Promise.resolve(bytes) : new Promise((resolve, reject) => {
    zlib.brotliDecompress(bytes, (e, out) => e ? reject(e) : resolve(out));
  });
}
const COMMAND_LIMIT = 1 << 20;

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript',
  '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json' };

/** Whether an address to listen on is this machine's alone: localhost, 127.0.0.0/8 or ::1. */
export const isLoopback = (h: string): boolean => h === 'localhost' || h === '::1' || h === '[::1]'
  || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);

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
function blobsOf(ev: WorkEvent | undefined, into: string[]): void {
  const list = ev?.blobs;
  if (Array.isArray(list)) for (const h of list) if (typeof h === 'string') into.push(h);
}

/** The upload ids a source names (its files' `upload`). */
function uploadsOf(source: Json | undefined, into: Set<string>): void {
  const files = (source as { files?: unknown } | null | undefined)?.files;
  if (!Array.isArray(files)) return;
  for (const f of files) {
    const u = (f as { upload?: unknown } | null)?.upload;
    if (typeof u === 'string') into.add(u);
  }
}

// (The viewer's page is told it's a server's client by this tag before its first `</head>` (lower case, as Vite
// writes it), with no request that would fail in a standalone viewer; a page without one is served as it is.)
const SESSION_META = '<meta name="kerne-session" content="1">';
const NO_SERVICE_WORKER = Buffer.from('// kerne-cli serve registers no service worker: its precache would hand out the '
  + 'viewer\'s page without the session tag.\n');
const sessionPage = (page: Buffer): Buffer => {
  const at = page.indexOf('</head>');
  return at < 0 ? page : Buffer.concat([page.subarray(0, at), Buffer.from(SESSION_META), page.subarray(at)]);
};

/** A file a source names, as a key (its upload's id, or its root and path): undefined where it names neither. */
const fileKey = (file: Json | undefined): string | undefined => {
  const x = file as { root?: unknown; path?: unknown; upload?: unknown } | null | undefined;
  if (typeof x?.upload === 'string') return `upload\n${x.upload}`;
  return typeof x?.root === 'number' && typeof x.path === 'string' ? `root\n${x.root}\n${x.path}` : undefined;
};

/** A source's files (its `files`, each a JSON value the host resolves); none where it has no list. */
const filesOf = (source: Json | undefined): Json[] => {
  const files = (source as { files?: unknown } | null | undefined)?.files;
  return Array.isArray(files) ? files as Json[] : [];
};

/** Bytes' SHA-256 (hex), a slice at a time, so a large file's hash doesn't hold up the server's other work. */
const sha256 = async (bytes: Uint8Array): Promise<string> => {
  const h = createHash('sha256'), step = 4 * 2 ** 20;
  for (let at = 0; at < bytes.length; at += step) {
    h.update(bytes.subarray(at, at + step));
    if (at + step < bytes.length) await new Promise((resolve) => setImmediate(resolve));
  }
  return h.digest('hex');
};

/** Whether an upload's `?name=` is a file's name: not empty, '.' or '..', with no '/', backslash or NUL. */
const fileName = (n: string): boolean => n !== '' && n !== '.' && n !== '..' && !/[/\\\u0000]/.test(n);

/** An error's code where it has one as a string (a file system error's, ENOSPC). */
const nodeCode = (e: unknown): string | undefined => {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === 'string' ? c : undefined;
};

/** Starts a server; rejects with a ServeRefusal's error (`refusal`) where it can't listen. */
export async function startServer(o: ServeOptions): Promise<Server> {
  const host = o.host ?? '127.0.0.1', secure = !!o.tls, auth = new Auth(o.auth ?? { kind: 'none' });
  const roots = o.roots ?? [], beatMs = o.beatMs ?? 40, dropBytes = o.dropBytes ?? 64 * 2 ** 20;
  const uploadLimit = o.uploadLimit ?? 2 ** 30, uploadTotal = o.uploadTotal ?? 4 * uploadLimit;
  const exportKeepMs = o.exportKeepMs ?? 10 * 60_000, uploadKeepMs = o.uploadKeepMs ?? 10 * 60_000;
  const clients = new Map<string, Client>();
  // (Exports' files by user and blob hash (exportKey), each entry pinning its blob once while kept: fetched only
  // through /export/, by the user who asked. Two users exporting the same bytes have an entry each.)
  const exports = new Map<string, ExportFile>();
  const exportKey = (user: string, hash: string) => `${user}\n${hash}`;
  const exported = (hash: string) => {
    for (const e of exports.values()) if (e.hash === hash) return true;
    return false;
  };
  const uploads = new Map<string, Upload>();
  let uploadDir: string | undefined, uploadBytes = 0, uploading = 0;
  const blobs = new MemoryBlobStore(o.blobBudget ?? Math.floor(os.totalmem() / 4),
    o.compress === false ? undefined : brotliBlobs);
  // A blob answered: encoded as it's kept to a client that takes it, else decoded.
  const sendBlob = async (req: http.IncomingMessage, res: http.ServerResponse, b: Blob,
    headers: Record<string, string>) => {
    let { bytes, encoding } = b;
    if (encoding !== undefined && !acceptsEncoding(req.headers['accept-encoding'], encoding)) {
      bytes = await plainBytes({ bytes, encoding });
      encoding = undefined;
    }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.length),
      ...(encoding !== undefined ? { 'Content-Encoding': encoding } : {}), Vary: 'Accept-Encoding', ...headers });
    res.end(req.method === 'HEAD' ? undefined : bytes);
  };

  // --- Pins: the blobs the session's state names, by where it names them ('scene', 'done', 'part <n>'), each list
  // pinned once a hash it holds. A work event for a part changes that part's list alone; other changes rebuild all
  // (an open, a scene, a command: a few per user action, not one per part). New pins are made before old ones go,
  // so a hash in both is never unpinned on the way.
  let pinnedBy = new Map<string, string[]>();
  const listOf = (ev: WorkEvent | undefined) => { const l: string[] = []; blobsOf(ev, l); return l; };
  const partList = (part: number) => {
    const l: string[] = [];
    for (const ev of session.shared.parts.get(part)?.values() ?? []) blobsOf(ev, l);
    return l;
  };
  const replace = (next: Map<string, string[]>, keys: Iterable<string>) => {
    for (const k of keys) for (const h of next.get(k) ?? []) blobs.pin(h);
    for (const k of keys) for (const h of pinnedBy.get(k) ?? []) blobs.unpin(h);
  };
  const repinAll = () => {
    const s = session.shared, next = new Map<string, string[]>();
    next.set('scene', listOf(s.scene));
    next.set('done', listOf(s.done));
    for (const part of s.parts.keys()) next.set(`part ${part}`, partList(part));
    replace(next, new Set([...next.keys(), ...pinnedBy.keys()]));
    pinnedBy = next;
  };
  const repinPart = (part: number) => {
    const k = `part ${part}`, next = new Map([[k, partList(part)]]);
    replace(next, [k]);
    pinnedBy.set(k, next.get(k)!);
  };
  const origins = new Set(o.origins ?? []), cookieSecure = secure || anySecure(origins);
  let hosts: Hosts = { names: namesFor(host, o.allowHosts ?? []), port: o.port ?? DEFAULT_PORT, secure, origins };

  // --- The event stream.

  const send = (c: Client, m: ServerMessage) => {
    if (c.ws.readyState !== c.ws.OPEN) return;
    if (c.ws.bufferedAmount > dropBytes) {
      // (Fallen behind: dropped at once, its unsent bytes with it, and it joins again when it can. A close would wait
      // for the client's own close frame with the buffer still held.)
      c.ws.terminate();
      return;
    }
    c.ws.send(JSON.stringify(m));
    if (c.beat) clearTimeout(c.beat);
    c.beat = setTimeout(() => { c.beat = undefined; send(c, { type: 'beat' }); }, beatMs);
  };

  const broadcast = (events: SessionEvent[]) => {
    for (const event of events) {
      o.log?.(JSON.stringify(event));
      for (const c of clients.values()) send(c, { type: 'event', event });
    }
  };

  /** What follows a change of the session's state that isn't one part's: the pins, and the uploads it still names. */
  const settled = () => {
    repinAll();
    releaseUploads();
    forgetReads();
  };

  // (What each file an open read was, by fileKey: its size and SHA-256, so /source/ can say a root's file has changed
  // on disk since. Kept while a source of the session's names the file, as uploads are.)
  const opened = new Map<string, { size: number; sha256: string }>();
  const forgetReads = () => {
    if (!opened.size) return;
    const named = new Set<string>();
    for (const s of session.sources()) for (const f of filesOf(s)) { const k = fileKey(f); if (k) named.add(k); }
    for (const k of opened.keys()) if (!named.has(k)) opened.delete(k);
  };

  /**
   * Uploads a source of the session's (open, or one an undo or redo would open) has named and none names any more:
   * deleted. One no source has named yet is kept (its open may be on its way behind another user's command) until
   * its timer from upload's end deletes it.
   */
  const releaseUploads = () => {
    if (!uploads.size) return;
    const named = new Set<string>();
    for (const s of session.sources()) uploadsOf(s, named);
    for (const [id, u] of uploads) {
      if (named.has(id)) {
        u.named = true;
        if (u.timer) { clearTimeout(u.timer); u.timer = undefined; }
      } else if (u.named) dropUpload(id);
    }
  };

  const dropUpload = (id: string) => {
    const u = uploads.get(id);
    if (!u) return;
    if (u.timer) clearTimeout(u.timer);
    uploads.delete(id);
    uploadBytes -= u.size;
    fs.promises.rm(u.file, { force: true }).catch(() => undefined);
  };

  /**
   * Where a file a source names is on disk, and its name: a path in a root (checked again: the tree may have changed),
   * an upload; undefined where it's neither.
   */
  const locate = (file: Json): { at: string; name: string } | undefined => {
    const x = file as { root?: unknown; path?: unknown; upload?: unknown; name?: unknown } | null;
    const at = typeof x?.upload === 'string' ? uploads.get(x.upload)?.file
      : typeof x?.root === 'number' && roots[x.root] !== undefined && typeof x.path === 'string'
        ? resolveInRoot(roots[x.root]!, x.path) : undefined;
    if (at === undefined) return undefined;
    const name = typeof x?.path === 'string' ? path.posix.basename(x.path) : typeof x?.name === 'string' ? x.name
      : 'upload';
    return { at, name };
  };

  /** A file a source names, read; for an open (`open`), what it read recorded for /source/. */
  const read = async (file: Json, open = false): Promise<{ name: string; bytes: Uint8Array }> => {
    const found = locate(file);
    if (!found) throw Object.assign(new Error('no such file'), { code: 'serve.badPath' });
    const bytes = new Uint8Array(await fs.promises.readFile(found.at)), key = fileKey(file);
    if (open && key) opened.set(key, { size: bytes.length, sha256: await sha256(bytes) });
    return { name: found.name, bytes };
  };

  /** A failure's detail: what was said, and a code and data where there are. */
  const failure = (err: unknown): Json => ({ said: err instanceof Error ? err.message : String(err),
    ...(nodeCode(err) ? { code: nodeCode(err)! } : {}) });

  const run = (effects: Effect[]) => {
    for (const e of effects) {
      if ('stop' in e) {
        try { o.pipeline.stop(e.stop); } catch { /* (the work's own fault: its end says what it says) */ }
        continue;
      }
      const work = e.start;
      let ended = false;
      // (What the work has put and not yet said: pinned until its next event is said or it ends, so a put can't
      // evict an earlier one the coming event names.)
      let fresh: string[] = [];
      const unpinFresh = () => { for (const h of fresh) blobs.unpin(h); fresh = []; };
      const end = (outcome: 'done' | 'cancelled' | 'failed', detail?: Json) => {
        broadcast(session.end(work, outcome, detail));
        settled();
        unpinFresh();
      };
      const finish = (outcome: 'done' | 'cancelled' | 'failed', detail?: Json) => {
        if (ended) return;
        ended = true;
        if (e.kind !== 'export' || outcome !== 'done') { end(outcome, detail); return; }
        // (An export's file kept, and written under --out, before its end is said: a failed write ends it failed.)
        keepExport(e.by.user, detail).then((r) => (r ? end('failed', { said: r.message, code: r.code,
          data: r.data as unknown as Json }) : end(outcome, detail)), (err: unknown) => end('failed', failure(err)));
      };
      const host: WorkHost = {
        say: (ev) => {
          if (ended) return;
          const part = ev.type !== 'scene' && typeof ev.part === 'number' ? ev.part : undefined;
          const events = session.report(work, ev);
          // (An event that names no blobs and isn't a scene can't have changed the hashes the state names: an export's
          // progress, said about once a part, would else cost a rebuild of every list each time.)
          if (events.length) {
            if (part !== undefined) repinPart(part);
            else if (ev.type === 'scene' || ev.blobs?.length) repinAll();
          }
          broadcast(events);
          unpinFresh();
        },
        // (Only the pipeline's puts come here, so a hash given is our own worker's: a client's bytes (an upload) are
        // files on disk, never put, and nothing a client sends names a hash to keep bytes under.)
        blobs: { put: async (bytes: Uint8Array, kind: string, hash?: string) => {
          const h = await blobs.putPinned(bytes, kind, hash);
          if (ended) blobs.unpin(h);
          else fresh.push(h);
          return h;
        } },
        read: (file) => read(file, e.kind === 'open'),
        shared: session.shared,
      };
      let started: Promise<{ outcome: 'done' | 'cancelled' | 'failed'; detail?: Json }>;
      try {
        started = Promise.resolve(o.pipeline.start(e, host));
      } catch (err) {
        started = Promise.reject(err);
      }
      started.then((r) => finish(r.outcome, r.detail), (err: unknown) => finish('failed', failure(err)))
        .catch(() => undefined);
    }
  };

  /** An export's entry let go: its pin dropped (the budget may take the blob) and no longer fetched by its user. */
  const dropExport = (key: string) => {
    const e = exports.get(key);
    if (!e) return;
    clearTimeout(e.timer);
    exports.delete(key);
    blobs.unpin(e.hash);
  };

  /**
   * An export's files (the end's detail names its blob, and its second's, a glTF's .bin) kept for its asker's user
   * until its user's next export ends or exportKeepMs pass, and written under --out; a refusal (serve.writeFailed)
   * where a write fails.
   */
  const keepExport = async (user: string, detail: Json | undefined): Promise<ServeRefusal | undefined> => {
    const files: { hash: string; name: string }[] = [];
    const add = (x: unknown, fallback: string) => {
      const d = x as { blob?: unknown; name?: unknown } | null | undefined;
      if (typeof d?.blob === 'string') files.push({ hash: d.blob,
        name: typeof d.name === 'string' ? path.basename(d.name) : fallback });
    };
    add(detail, 'export');
    add((detail as { second?: unknown } | null | undefined)?.second, 'export.bin');
    if (!files.length) return undefined;
    const keys = new Set(files.map((f) => exportKey(user, f.hash)));
    for (const [k, e] of exports) if (e.user === user && !keys.has(k)) dropExport(k);
    for (const { hash, name } of files) {
      const key = exportKey(user, hash);
      if (exports.has(key)) continue;
      blobs.pin(hash);
      const timer = setTimeout(() => dropExport(key), exportKeepMs);
      timer.unref();
      exports.set(key, { user, hash, name, timer });
    }
    for (const { hash, name } of files) {
      const b = o.out && name && !name.startsWith('.') ? blobs.get(hash) : undefined;
      if (!b) continue;
      const file = path.join(o.out!, name);
      try {
        await fs.promises.writeFile(file, await plainBytes(b));
      } catch (err) {
        return serveRefusal('serve.writeFailed', { file, ...(nodeCode(err) ? { nodeCode: nodeCode(err)! } : {}) });
      }
    }
    return undefined;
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
  // (The first open isn't undone, as in the standalone viewer: its clients have no empty scene to go back to.)
  const session = new Session({ undoFirstOpen: false, ...o.session,
    checkOpen: (s) => checkSource(s) as unknown as HostRefusal | undefined,
    checkSettings: (changes) => {
      const setting = (o.hostSettings ?? []).find((k) => Object.hasOwn(changes, k));
      return setting === undefined ? undefined
        : serveRefusal('serve.hostSetting', { setting }) as unknown as HostRefusal;
    } });

  const onMessage = (c: Client, data: unknown) => {
    let msg: { id?: unknown; command?: unknown };
    try {
      msg = JSON.parse(String(data)) as typeof msg;
    } catch {
      msg = {};
    }
    const id = typeof msg?.id === 'number' ? msg.id : -1;
    let r: ReturnType<Session['command']>;
    try {
      r = session.command(c.who.client, id < 0 ? undefined : msg.command);
    } catch {
      send(c, { type: 'refused', id, refusal: serveRefusal('serve.internal', {}) as unknown as HostRefusal });
      return;
    }
    if (isRefused(r)) { send(c, { type: 'refused', id, refusal: r }); return; }
    broadcast(r.events);
    if (r.events.length) settled();
    run(r.effects);
    // (To its sender alone, after the command's events, the beginning of any work it started among them: every command
    // is answered, taken or refused, which a client's wait for its commands reads.)
    send(c, { type: 'taken', id });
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
      settled();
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

  const html = (res: http.ServerResponse, status: number, page: string) => {
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(page);
  };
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
      const status = r.code === 'serve.rateLimited' ? 429 : 401, refusal = r.code === 'serve.rateLimited'
        ? serveRefusal('serve.rateLimited', { retryMs: LOGIN_WINDOW_MS }) : serveRefusal('serve.badLogin', {});
      // (The page's own form is answered with the page again, saying why; a script's login with the refusal.)
      if (form) html(res, status, loginPage({ names: auth.named, problem: refusal.message }));
      else refuse(res, status, refusal);
      return;
    }
    const cookie = { 'Set-Cookie': setCookie(r.cookie, cookieSecure) };
    if (!form) { json(res, 200, { user: r.user }, cookie); return; }
    res.writeHead(303, { Location: '/', ...cookie });
    res.end();
  };

  /**
   * An upload, streamed to its file as it comes (never held whole in memory, never written in one blocking call):
   * refused past its limit or where the uploads kept would pass their total, the partial file deleted. Bytes still
   * arriving count against the total too (`uploading`), so uploads at once can't pass it together. Its answer
   * names the source an `open` of it gives (the file's `name` as `?name=` gave it, for its importer to go by), so
   * a client needn't put that together itself.
   */
  const upload = async (req: http.IncomingMessage, res: http.ServerResponse, name: string | null) => {
    if (name !== null && !fileName(name)) {
      refuse(res, 400, serveRefusal('serve.badRequest', { at: 'name' }), { Connection: 'close' });
      req.destroy();
      return;
    }
    const declared = Number(req.headers['content-length']);
    const tooLarge = () => serveRefusal('serve.tooLarge', { limit: uploadLimit });
    const full = () => serveRefusal('serve.uploadsFull', { limit: uploadTotal });
    if (Number.isFinite(declared) && (declared > uploadLimit || uploadBytes + uploading + declared > uploadTotal)) {
      refuse(res, 413, declared > uploadLimit ? tooLarge() : full(), { Connection: 'close' });
      req.destroy();
      return;
    }
    uploadDir ??= o.uploadDir ?? await fs.promises.mkdtemp(path.join(os.tmpdir(), 'kerne-serve-'));
    const id = randomBytes(16).toString('hex'), file = path.join(uploadDir, id);
    const out = fs.createWriteStream(file);
    let n = 0, refused: ServeRefusal | undefined;
    const ok = await new Promise<boolean>((resolve) => {
      const fail = () => { req.unpipe(out); out.destroy(); resolve(false); };
      req.on('data', (b: Buffer) => {
        if (refused) return;
        n += b.length;
        uploading += b.length;
        if (n > uploadLimit || uploadBytes + uploading > uploadTotal) {
          refused = n > uploadLimit ? tooLarge() : full();
          fail();
        }
      });
      req.on('error', fail);
      out.on('error', fail);
      out.on('finish', () => resolve(!refused));
      req.pipe(out);
    });
    uploading -= n;
    if (!ok) {
      await fs.promises.rm(file, { force: true }).catch(() => undefined);
      if (!res.headersSent) {
        refuse(res, refused ? 413 : 500, refused ?? serveRefusal('serve.internal', {}), { Connection: 'close' });
      }
      req.destroy();
      return;
    }
    const timer = setTimeout(() => { if (!uploads.get(id)?.named) dropUpload(id); }, uploadKeepMs);
    timer.unref();
    uploads.set(id, { file, size: n, named: false, timer });
    uploadBytes += n;
    json(res, 200, { upload: id, size: n, source: { files: [{ upload: id, ...(name !== null ? { name } : {}) }] } });
  };

  /**
   * The n-th file of the open source as it is on disk now (GET /source/<n>), as a download; `X-Kerne-Changed: 1`
   * where its size or SHA-256 differs from what the open read. Read whole, as the open read it.
   */
  const source = async (res: http.ServerResponse, method: string, p: string) => {
    const n = p.slice(8), files = filesOf(session.shared.source);
    const file = /^(0|[1-9]\d{0,8})$/.test(n) ? files[Number(n)] : undefined;
    const found = file === undefined ? undefined : locate(file);
    let bytes: Buffer | undefined;
    if (found) bytes = await fs.promises.readFile(found.at).catch(() => undefined);
    if (!found || !bytes) { refuse(res, 404, serveRefusal('serve.notFound', { path: p })); return; }
    const key = fileKey(file), was = key === undefined ? undefined : opened.get(key);
    const changed = was !== undefined && (was.size !== bytes.length || was.sha256 !== await sha256(bytes));
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.length),
      'Content-Disposition': `attachment; filename="${found.name.replace(/[^\w.-]/g, '_')}"`,
      'Cache-Control': 'no-store', ...(changed ? { 'X-Kerne-Changed': '1' } : {}) });
    res.end(method === 'HEAD' ? undefined : bytes);
  };

  const staticFile = (req: http.IncomingMessage, res: http.ServerResponse, pathname: string) => {
    if (!o.client) { refuse(res, 404, serveRefusal('serve.notFound', { path: pathname })); return; }
    const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
    const file = resolveInRoot(o.client, rel);
    if (!file) { refuse(res, 404, serveRefusal('serve.notFound', { path: pathname })); return; }
    const head = { 'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Cache-Control': rel === 'index.html' ? 'no-cache' : 'public, max-age=0' };
    if (rel === 'index.html') {
      // (The viewer's page read whole, being small, so the tag goes in and GET and HEAD give the same length.)
      fs.promises.readFile(file).then((page) => {
        const body = sessionPage(page);
        res.writeHead(200, { ...head, 'Content-Length': String(body.length) });
        res.end(req.method === 'HEAD' ? undefined : body);
      }, () => refuse(res, 404, serveRefusal('serve.notFound', { path: pathname })));
      return;
    }
    if (req.method === 'HEAD') { res.writeHead(200, head); res.end(); return; }
    // (The file may be gone between the check and the read: before any byte, a 404; after, the response cut.)
    const stream = fs.createReadStream(file);
    stream.on('error', () => {
      if (!res.headersSent) refuse(res, 404, serveRefusal('serve.notFound', { path: pathname }));
      else res.destroy();
    });
    stream.on('open', () => { res.writeHead(200, head); stream.pipe(res); });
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
      if (reads) { html(res, 200, loginPage({ names: auth.named })); return; }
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
      if (method === 'POST') { await upload(req, res, url.searchParams.get('name')); return; }
      refuse(res, 405, serveRefusal('serve.badMethod', { method, path: p }));
      return;
    }
    if (!reads) { refuse(res, 405, serveRefusal('serve.badMethod', { method, path: p })); return; }
    if (p === '/session.json') {
      json(res, 200, { server: true, version: o.info?.version ?? '', user, backends: o.info?.backends ?? [] });
      return;
    }
    if (p === '/roots') {
      const listed = [];
      for (const [index, r] of roots.entries()) {
        listed.push({ index, name: path.basename(r), files: (await contentListingAsync(r)).files });
      }
      json(res, 200, { roots: listed });
      return;
    }
    if (p.startsWith('/blob/')) {
      // (An export's file isn't a blob anyone fetches: only its asker's user, by /export/.)
      const hash = p.slice(6), b = isBlobName(hash) && !exported(hash) ? blobs.get(hash) : undefined;
      if (!b) { refuse(res, 404, serveRefusal('serve.notFound', { path: p })); return; }
      await sendBlob(req, res, b, { 'Cache-Control': 'private, max-age=31536000, immutable', ETag: `"${hash}"` });
      return;
    }
    if (p.startsWith('/export/')) {
      const id = p.slice(8), e = exports.get(exportKey(user, id));
      const b = e ? blobs.get(id) : undefined;
      if (!e || !b) { refuse(res, 404, serveRefusal('serve.noExport', { id })); return; }
      await sendBlob(req, res, b, { 'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="${e.name.replace(/[^\w.-]/g, '_')}"` });
      return;
    }
    if (p.startsWith('/source/')) { await source(res, method, p); return; }
    // (No service worker under a server: the viewer's build registers one whose precache would hand out its page
    // without the session tag, so registerSW.js is answered empty and the worker's own scripts not at all.)
    if (p === '/registerSW.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript', 'Content-Length': String(NO_SERVICE_WORKER.length),
        'Cache-Control': 'no-cache' });
      res.end(method === 'HEAD' ? undefined : NO_SERVICE_WORKER);
      return;
    }
    if (p === '/sw.js' || /^\/workbox-[^/]*\.js$/.test(p)) {
      refuse(res, 404, serveRefusal('serve.notFound', { path: p }));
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
    get uploads() { return { count: uploads.size, bytes: uploadBytes }; },
    get exports() { return exports.size; },
    async close() {
      const w = session.shared.work;
      if (w) o.pipeline.stop(w.id);
      for (const c of clients.values()) {
        if (c.beat) clearTimeout(c.beat);
        c.ws.terminate();
      }
      clients.clear();
      for (const e of exports.values()) clearTimeout(e.timer);
      for (const u of uploads.values()) if (u.timer) clearTimeout(u.timer);
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections?.();
      if (uploadDir && uploadDir !== o.uploadDir) fs.rmSync(uploadDir, { recursive: true, force: true });
      else for (const u of uploads.values()) fs.rmSync(u.file, { force: true });
    },
  };
}
