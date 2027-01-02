// The server worker of a viewer working alone, in the connection worker's place (connection-worker.ts): the page's
// own server (local-server.ts: the session, its blobs, its work loop), its pipeline in a worker nested in this one
// (pipeline-host-worker.ts), and the scene's stream (connection.ts's SceneStream) fed what the server says, its blobs
// taken from the server's store. To the page it says what the connection worker says, so the page is a session's
// client either way; beside that, the page's files are asked of it (`read`, `source`, answered `file`), and an end's
// blob is given it when it asks (`take`). This thread does no heavy work: a command is answered, and a silence never
// falls, while the pipeline's worker imports a model.
//
// A blob told to the stream is a copy: what is decoded from it is transferred to the page, and the store keeps its
// own bytes for the next load.

import { type CrossedError, type FromWorker, portPipeline, uncrossed }
  from '@ncotb/kerne-pipeline/pipeline-port';
import { fetchPartModel } from '@ncotb/kerne-pipeline/client-events';
import type { Json, WorkHost } from '@ncotb/kerne-session';
import { SceneStream, type FromConnection, type ToConnection } from './connection.ts';
import { LocalServer } from './local-server.ts';
import type { ToPipelineWorker } from './pipeline-host-worker.ts';

const scope = globalThis as unknown as {
  postMessage(msg: FromConnection, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<ToConnection>) => void) | null;
};

let server: LocalServer | undefined;

const fetchBlob = async (hash: string): Promise<Uint8Array> => {
  const bytes = server?.blob(hash);
  if (!bytes) throw new Error(`blob ${hash}: not kept`);
  return bytes.slice();
};
const stream = new SceneStream(fetchBlob, (m, transfer) => scope.postMessage(m, transfer));

/** The page's answers awaited, by the number asked with. */
const asked = new Map<number, (m: Extract<ToConnection, { type: 'file' }>) => void>();
let asks = 0;
const ask = (m: (id: number) => FromConnection) => new Promise<Extract<ToConnection, { type: 'file' }>>((resolve) => {
  const id = ++asks;
  asked.set(id, resolve);
  scope.postMessage(m(id));
});
const failed = (e: CrossedError | undefined, none: string) => uncrossed(e ?? { message: none });

const read: WorkHost['read'] = async (file: Json) => {
  const r = await ask((id) => ({ type: 'read', id, file }));
  if (r.error || !r.bytes) throw failed(r.error, 'the page has no such file');
  return { name: r.name ?? '', bytes: r.bytes };
};
const source: NonNullable<WorkHost['source']> = async (named) => {
  const r = await ask((id) => ({ type: 'source', id, named }));
  if (r.error) throw failed(r.error, '');
  return r.bytes;
};

function start(m: Extract<ToConnection, { type: 'local' }>): void {
  let worker: Worker | undefined;
  const made = (): Worker => {
    if (worker) return worker;
    const w = worker = new Worker(new URL('./pipeline-host-worker.ts', import.meta.url), { type: 'module' });
    const lost = (code: string, error: string) => {
      if (worker !== w) return;
      worker = undefined;
      w.terminate();
      pipeline.lost(code, error);
    };
    w.onmessage = (e: MessageEvent<FromWorker>) => {
      if (e.data.t === 'setupFailed') lost('setupFailed', e.data.error);
      else if (worker === w) pipeline.message(e.data);
    };
    w.onerror = (e) => lost('workerLost', e.message || 'the pipeline\'s worker stopped');
    w.postMessage({ t: 'setup', defaults: m.defaults, workers: m.workers } satisfies ToPipelineWorker);
    return w;
  };
  // (Should the worker be lost, its works end failed and the next start makes another, which holds no model.)
  const pipeline = portPipeline((msg, transfer) => made().postMessage(msg, transfer));
  server = new LocalServer({ pipeline, settings: m.settings, detection: m.detection, read, source,
    send: (msg) => {
      stream.message(msg);
      scope.postMessage({ type: 'wire', text: JSON.stringify(msg) });
    } });
  server.join();
}

scope.onmessage = (e) => {
  const m = e.data;
  switch (m.type) {
    case 'local':
      if (!server) start(m);
      return;
    case 'file': {
      const f = asked.get(m.id);
      asked.delete(m.id);
      f?.(m);
      return;
    }
    case 'take': {
      const bytes = server?.take(m.hash);
      scope.postMessage({ type: 'blob', n: m.n, ...(bytes ? { bytes } : {}) },
        bytes && bytes.buffer instanceof ArrayBuffer ? [bytes.buffer] : []);
      return;
    }
    case 'send':
      server?.message(m.text);
      return;
    case 'again':
      server?.join();
      return;
    case 'load':
      stream.load(m.load);
      return;
    case 'remesh':
      stream.remesh(m.load);
      return;
    case 'model': {
      const { load, part } = m;
      fetchPartModel(m.hash, fetchBlob).then(
        ({ model }) => scope.postMessage({ type: 'model', load, part, model }, [model]),
        () => scope.postMessage({ type: 'model', load, part }));
      return;
    }
    case 'cancel':
      scope.postMessage({ type: 'cancelled', id: m.id });
      return;
    case 'keep':
      scope.postMessage({ type: 'kept', n: m.n, ok: stream.keep() });
      return;
    case 'sync': {
      const { n } = m;
      void stream.idle().then(() => scope.postMessage({ type: 'synced', n }));
      return;
    }
    case 'connect':
      return;
  }
};
