// The connection worker: a session's client's socket to its server (kerne-cli serve), in the model worker's place.
// The server's messages go to the page as text for its session (remote-session.ts) and, sorted and decoded, as the
// scene's events for the viewer (connection.ts's SceneStream), their blobs fetched here (`GET blob/<hash>`). It is a
// worker so that the server's silence is timed apart from the page: a page busy for a while (a large mesh added)
// still hears, late, everything the server said. Beats aren't passed on, except the one that ends a silence. A socket
// that closes is made again, waiting longer each time up to RETRY_MAX_MS; the server's welcome then joins anew.

import { SceneStream, Silence, type FromConnection, type ToConnection } from './connection.ts';
import { fetchPartModel } from '@ncotb/kerne-pipeline/client-events';
import { LOST_MS } from './remote-session.ts';
import type { ServerMessage } from '@ncotb/kerne-session';

const RETRY_MS = 100, RETRY_MAX_MS = 2000, TICK_MS = 20;

const scope = globalThis as unknown as {
  postMessage(msg: FromConnection, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<ToConnection>) => void) | null;
};

let base = '';
let socket: WebSocket | undefined;
let retry = RETRY_MS;
let silence = new Silence(LOST_MS, performance.now());

// The load being told: when it was asked and what was fetched since, said once its end is posted.
let meter: { load: number; from: number; blobs: number; bytes: number } | undefined;
const fetchBlob = async (hash: string): Promise<Uint8Array> => {
  const r = await fetch(new URL(`blob/${hash}`, base));
  if (!r.ok) throw new Error(`blob ${hash}: ${r.status}`);
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (meter) {
    meter.blobs++;
    meter.bytes += bytes.length;
  }
  return bytes;
};
const stream = new SceneStream(fetchBlob, (m, transfer) => {
  scope.postMessage(m, transfer);
  if (meter && m.type === 'done' && m.load === meter.load) {
    scope.postMessage({ type: 'measured', measure: { ms: Math.round(performance.now() - meter.from),
      blobs: meter.blobs, bytes: meter.bytes } });
    meter = undefined;
  }
});
const metered = (load: number) => { meter = { load, from: performance.now(), blobs: 0, bytes: 0 }; };

function connect(): void {
  const url = new URL('session', base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const s = socket = new WebSocket(url);
  s.onopen = () => {
    if (s !== socket) return;
    silence = new Silence(LOST_MS, performance.now());
  };
  s.onmessage = (e: MessageEvent<unknown>) => {
    if (s !== socket || typeof e.data !== 'string') return;
    const ended = silence.heard(performance.now());
    const m = JSON.parse(e.data) as ServerMessage;
    if (m.type === 'welcome') retry = RETRY_MS;
    if (m.type === 'beat' && !ended) return;
    stream.message(m);
    scope.postMessage({ type: 'wire', text: e.data });
  };
  s.onclose = () => {
    if (s !== socket) return;
    socket = undefined;
    scope.postMessage({ type: 'link', state: 'closed' });
    setTimeout(() => { if (!socket) connect(); }, retry);
    retry = Math.min(RETRY_MAX_MS, retry * 2);
  };
}

setInterval(() => {
  if (socket?.readyState === WebSocket.OPEN && silence.tick(performance.now())) {
    scope.postMessage({ type: 'link', state: 'silent' });
  }
}, TICK_MS);

scope.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'connect') {
    base = m.base;
    connect();
  } else if (m.type === 'load') {
    metered(m.load);
    stream.load(m.load);
  } else if (m.type === 'remesh') {
    metered(m.load);
    stream.remesh(m.load);
  }
  else if (m.type === 'model') {
    const { load, part } = m;
    fetchPartModel(m.hash, fetchBlob).then(
      ({ model }) => scope.postMessage({ type: 'model', load, part, model }, [model]),
      () => scope.postMessage({ type: 'model', load, part }));
  } else if (m.type === 'cancel') scope.postMessage({ type: 'cancelled', id: m.id });
  else if (m.type === 'keep') scope.postMessage({ type: 'kept', n: m.n, ok: stream.keep() });
  else if (m.type === 'sync') {
    const { n } = m;
    void stream.idle().then(() => scope.postMessage({ type: 'synced', n }));
  }
  else if (m.type === 'send') {
    if (socket?.readyState === WebSocket.OPEN) socket.send(m.text);
  } else if (m.type === 'again') {
    // (Closed by us: its onclose is this socket's no longer, so the next is made here, at once.)
    const s = socket;
    socket = undefined;
    s?.close();
    connect();
  }
};
