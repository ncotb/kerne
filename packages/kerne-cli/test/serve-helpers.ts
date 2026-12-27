// kerne-cli serve's tests' helpers: a scripted Pipeline whose work the test drives step by step, and clients on
// Node's own WebSocket and fetch, each holding a Replica of the session as its events come.

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { digest, Replica, type Effect, type Json, type Outcome, type Pipeline, type ServerMessage, type WorkHost }
  from '@ncotb/kerne-session';
import { startServer, type Server, type ServeOptions } from '../src/serve/server.ts';

export const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'serve-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

/** A root with two model files (one in a folder) and a file no importer opens. */
export const root = path.join(dir, 'root');
fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
fs.writeFileSync(path.join(root, 'a.stp'), 'ISO-10303-21;');
fs.writeFileSync(path.join(root, 'sub', 'b.glb'), new Uint8Array([1, 2, 3]));
fs.writeFileSync(path.join(root, 'notes.txt'), 'x');
// (A dotfile, never opened or served.)
fs.writeFileSync(path.join(root, '.hidden.stp'), 'ISO-10303-21;');
/** A file outside the root, and a link to it from inside. */
export const outside = path.join(dir, 'secret.stp');
fs.writeFileSync(outside, 'secret');
fs.symlinkSync(outside, path.join(root, 'link.stp'));

/** A work the scripted pipeline was asked to start, and the means to drive it. */
export interface Started {
  effect: Extract<Effect, { start: number }>;
  host: WorkHost;
  end: (outcome: Outcome, detail?: Json) => void;
}

/** A pipeline whose work does nothing until the test says so. */
export class ScriptedPipeline implements Pipeline {
  readonly started: Started[] = [];
  readonly stopped: number[] = [];
  private waiting: (() => void)[] = [];

  start(effect: Extract<Effect, { start: number }>, host: WorkHost): Promise<{ outcome: Outcome; detail?: Json }> {
    return new Promise((resolve) => {
      const s: Started = { effect, host, end: (outcome, detail) => resolve({ outcome,
        ...(detail !== undefined ? { detail } : {}) }) };
      this.started.push(s);
      const w = this.waiting;
      this.waiting = [];
      for (const f of w) f();
    });
  }

  stop(work: number): void {
    this.stopped.push(work);
  }

  /** The `count`th work started (by default the next), once it has. */
  next(count = this.started.length + 1): Promise<Started> {
    return new Promise((resolve) => {
      const check = () => {
        if (this.started.length >= count) resolve(this.started[count - 1]!);
        else this.waiting.push(check);
      };
      check();
    });
  }
}

/** A server on a free port of this machine, with the root and a scripted pipeline unless told otherwise. */
export async function server(o: Partial<ServeOptions> = {}): Promise<{ s: Server; p: ScriptedPipeline }> {
  const p = (o.pipeline as ScriptedPipeline | undefined) ?? new ScriptedPipeline();
  const s = await startServer({ roots: [root], port: 0, ...o, pipeline: p });
  return { s, p };
}

/** A connected client: its messages as they came, its Replica, and waits on what comes. */
export interface Client {
  ws: WebSocket;
  id: string;
  user: string;
  replica: Replica;
  messages: ServerMessage[];
  /** Resolves when a message satisfying `pred` has come (one already come counts), else rejects after `ms`. */
  until(pred: (m: ServerMessage) => boolean, ms?: number): Promise<ServerMessage>;
  /** Sends a command; its id returned. */
  send(command: unknown): number;
  /** Closes, and resolves once closed. */
  close(): Promise<void>;
  /** The close's code, once closed. */
  closed: Promise<number>;
}

let commandIds = 0;

/** A client on `s`, its Origin the server's own unless `headers` say otherwise; rejects where the upgrade fails. */
export function connect(s: Server, headers: Record<string, string> = {}): Promise<Client> {
  const ws = new WebSocket(`${s.url.replace(/^http/, 'ws')}/session`,
    { headers: { Origin: s.url, ...headers } } as unknown as string[]);
  const messages: ServerMessage[] = [], replica = new Replica();
  let waiters: (() => void)[] = [];
  let closedResolve!: (code: number) => void;
  const closed = new Promise<number>((r) => { closedResolve = r; });
  ws.addEventListener('close', (e) => closedResolve(e.code));
  return new Promise((resolve, reject) => {
    ws.addEventListener('error', () => reject(new Error('upgrade failed')), { once: true });
    // (Closed before its welcome: never joined. Once resolved, this does nothing.)
    ws.addEventListener('close', () => reject(new Error('closed')), { once: true });
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(String(e.data)) as ServerMessage;
      messages.push(m);
      if (m.type === 'welcome') {
        replica.join(m);
        resolve(c(m.client, m.user));
      } else if (m.type === 'event') {
        replica.apply(m.event);
      }
      const w = waiters;
      waiters = [];
      for (const f of w) f();
    });
  });
  function c(id: string, user: string): Client {
    return { ws, id, user, replica, messages, closed,
      until(pred, ms = 2000) {
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('no such message')), ms);
          const check = () => {
            const m = messages.find(pred);
            if (m) { clearTimeout(timer); resolve(m); } else waiters.push(check);
          };
          check();
        });
      },
      send(command) {
        const id = ++commandIds;
        ws.send(JSON.stringify({ id, command }));
        return id;
      },
      close() {
        ws.close();
        return closed.then(() => undefined);
      } };
  }
}

/** Waits until a client has applied every event up to the server's last one. */
export const caughtUp = (c: Client, s: Server) => c.until(() => c.replica.seq === s.session.seq);

/** Whether a client's state is the server's: their digests. */
export const same = (c: Client, s: Server) => digest(c.replica.shared) === digest(s.session.shared);

/** The status and JSON body of a WebSocket upgrade to `s`'s /session (or `pathname`) with these headers. */
export function upgrade(s: Server, headers: Record<string, string>, pathname = '/session'):
  Promise<{ status: number; body: { code?: string; data?: unknown } }> {
  const u = new URL(s.url);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, path: pathname, headers: { Connection: 'Upgrade',
      Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
      ...headers } });
    req.on('response', (res) => {
      let text = '';
      res.on('data', (b: Buffer) => { text += b.toString('utf8'); });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : {} }));
    });
    req.on('upgrade', (res, socket) => { socket.destroy(); resolve({ status: res.statusCode ?? 101, body: {} }); });
    req.on('error', reject);
    req.end();
  });
}

/** A request to `s` with Node's fetch: its status and JSON body (undefined where it isn't JSON). */
export async function request(s: Server, p: string, init: RequestInit = {}):
  Promise<{ status: number; body: { code?: string; data?: unknown; [k: string]: unknown } | undefined;
    headers: Headers; bytes: Uint8Array }> {
  const res = await fetch(`${s.url}${p}`, { redirect: 'manual', ...init });
  const bytes = new Uint8Array(await res.arrayBuffer());
  let body;
  try { body = JSON.parse(new TextDecoder().decode(bytes)); } catch { body = undefined; }
  return { status: res.status, body, headers: res.headers, bytes };
}

/** A login's cookie header value (`kerne-session=...`), or the response where it failed. */
export async function login(s: Server, user: string | undefined, password: string):
  Promise<string | { status: number; code?: string }> {
  const r = await request(s, '/login', { method: 'POST', headers: { Origin: s.url, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...(user !== undefined ? { user } : {}), password }) });
  const set = r.headers.get('set-cookie');
  return r.status === 200 && set ? set.split(';')[0]! : { status: r.status, ...(r.body?.code ? { code: r.body.code }
    : {}) };
}
