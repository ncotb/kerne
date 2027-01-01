// The worker thread workerPipeline starts (worker-pipeline.ts): createPipeline here, its WorkHost made of messages to
// the host's thread. Each blob is hashed here and its bytes transferred, copied first where they aren't the
// pipeline's own to give away (a model's bytes view the buffer the pipeline keeps and lends again).

import { parentPort, workerData } from 'node:worker_threads';
import { sha256 } from '@ncotb/cad-scene';
import { parseOptree } from '@ncotb/kerne-optree';
import { emptyShared, type Json, type Shared, type WorkHost } from '@ncotb/kerne-session';
import { defaultWorkers, KernePool, oracleHere } from '@ncotb/kerne-workers';
import { createPipeline, type PipelineOptions } from './pipeline.ts';
import type { TessellationSettings } from './settings.ts';
import { Tessellation } from './tessellation.ts';
import { crossed, type FromWorker, owned, type SharedSnapshot, type ToWorker, uncrossed } from './worker-pipeline.ts';

const port = parentPort!;
const data = workerData as { defaults: TessellationSettings; workers?: number; setup?: string; setupData?: unknown };
const send = (m: FromWorker, transfer: ArrayBuffer[] = []) => port.postMessage(m, transfer);

/** The kinds whose bytes the pipeline made for the put alone (encodeBlob, encodeMesh), so may be given away. */
const FRESH = new Set(['mesh', 'scene', 'facts', 'measures', 'edges', 'diagnostics']);

const hex = (b: Uint8Array) => {
  let s = '';
  for (const x of b) s += x.toString(16).padStart(2, '0');
  return s;
};

/** Replies awaited from the host's thread, by request. */
const waiting = new Map<number, { resolve: (m: ToWorker) => void }>();
let next = 0;
const ask = (m: (id: number) => FromWorker, transfer: ArrayBuffer[] = []) => new Promise<ToWorker>((resolve) => {
  const id = next++;
  waiting.set(id, { resolve });
  send(m(id), transfer);
});

/** The work's host: its state the snapshot sent with its start. */
function hostOf(work: number, snapshot: SharedSnapshot): WorkHost {
  const shared: Shared = { ...emptyShared(), optree: parseOptree(snapshot.optree).optree,
    settings: new Map(snapshot.settings), detection: snapshot.detection, overrides: new Map(snapshot.overrides) };
  return {
    ...(snapshot.source ? { async source(named: Parameters<NonNullable<WorkHost['source']>>[0]) {
      const r = await ask((id) => ({ t: 'source', work, id, named }));
      if (r.t !== 'source' || r.error) throw uncrossed(r.t === 'source' && r.error ? r.error : { message: 'no reply' });
      return r.bytes;
    } } : {}),
    shared,
    say: (event) => send({ t: 'say', work, event }),
    blobs: {
      async put(bytes, kind) {
        const hash = hex(await sha256(bytes as Uint8Array<ArrayBuffer>));
        const mine = FRESH.has(kind) ? owned(bytes) : bytes.slice();
        const r = await ask((id) => ({ t: 'put', work, id, bytes: mine, kind, hash }), [mine.buffer]);
        if (r.t === 'put' && r.error) throw uncrossed(r.error);
        return hash;
      },
    },
    async read(file: Json) {
      const r = await ask((id) => ({ t: 'read', work, id, file }));
      if (r.t !== 'read' || r.error || !r.bytes) throw uncrossed(r.t === 'read' && r.error ? r.error
        : { message: 'no bytes' });
      return { name: r.name!, bytes: r.bytes };
    },
  };
}

async function options(): Promise<PipelineOptions> {
  if (data.setup) {
    const made = await (await import(data.setup)).default(data.setupData, data.defaults);
    return { ...made, defaults: data.defaults };
  }
  const workers = data.workers ?? defaultWorkers();
  return { tessellation: new Tessellation({ pool: (o) => new KernePool(o) }), workers, defaults: data.defaults,
    oracle: oracleHere() };
}

try {
  const pipeline = createPipeline(await options());
  port.on('message', (m: ToWorker) => {
    switch (m.t) {
      case 'start':
        void pipeline.start(m.effect, hostOf(m.effect.start, m.shared)).then(
          (end) => send({ t: 'end', work: m.effect.start, ...end }),
          (e: unknown) => send({ t: 'end', work: m.effect.start, outcome: 'failed',
            detail: { error: crossed(e).message } }));
        return;
      case 'stop':
        pipeline.stop(m.work);
        return;
      case 'read':
      case 'put':
      case 'source': {
        const w = waiting.get(m.id);
        waiting.delete(m.id);
        w?.resolve(m);
        return;
      }
    }
  });
  send({ t: 'ready' });
} catch (e) {
  send({ t: 'setupFailed', error: crossed(e).message });
}
