// The worker's side of a pipeline on another thread than its host's (pipeline-port.ts has the messages and the
// host's side): a pipeline's works run as the host's messages ask, each with a WorkHost made of messages.

import { sha256 } from '@ncotb/cad-scene';
import { parseOptree } from '@ncotb/kerne-optree/text';
import { emptyShared, type Json, type Pipeline, type Shared, type WorkHost } from '@ncotb/kerne-session';
import { crossed, type FromWorker, owned, type SharedSnapshot, type ToWorker, uncrossed }
  from './pipeline-port.ts';

/** The kinds whose bytes the pipeline made for the put alone (encodeBlob, encodeMesh), so may be given away. */
const FRESH = new Set(['mesh', 'scene', 'facts', 'measures', 'edges', 'diagnostics']);

const hex = (b: Uint8Array) => {
  let s = '';
  for (const x of b) s += x.toString(16).padStart(2, '0');
  return s;
};

/**
 * The worker's side: `pipeline`'s works run as the host's messages ask, each with a WorkHost made of messages sent by
 * `send` (with the buffers to transfer). Returns what takes each of the host's messages. Each blob is hashed here and
 * its bytes transferred, copied first where they aren't the pipeline's own to give away (a model's bytes view the
 * buffer the pipeline keeps and lends again).
 */
export function servePipeline(pipeline: Pipeline,
  send: (m: FromWorker, transfer: ArrayBuffer[]) => void): (m: ToWorker) => void {
  /** Replies awaited from the host's thread, by request. */
  const waiting = new Map<number, (m: ToWorker) => void>();
  let next = 0;
  const ask = (m: (id: number) => FromWorker, transfer: ArrayBuffer[] = []) => new Promise<ToWorker>((resolve) => {
    const id = next++;
    waiting.set(id, resolve);
    send(m(id), transfer);
  });
  /** The work's host: its state the snapshot sent with its start. */
  const hostOf = (work: number, snapshot: SharedSnapshot): WorkHost => {
    const shared: Shared = { ...emptyShared(), optree: parseOptree(snapshot.optree).optree,
      settings: new Map(snapshot.settings), detection: snapshot.detection, overrides: new Map(snapshot.overrides),
      selection: new Set(snapshot.selection) };
    return {
      ...(snapshot.source ? { async source(named: Parameters<NonNullable<WorkHost['source']>>[0]) {
        const r = await ask((id) => ({ t: 'source', work, id, named }));
        if (r.t !== 'source' || r.error) {
          throw uncrossed(r.t === 'source' && r.error ? r.error : { message: 'no reply' });
        }
        return r.bytes;
      } } : {}),
      shared,
      say: (event) => send({ t: 'say', work, event }, []),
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
        if (r.t !== 'read' || r.error || !r.bytes) {
          throw uncrossed(r.t === 'read' && r.error ? r.error : { message: 'no bytes' });
        }
        return { name: r.name!, bytes: r.bytes };
      },
    };
  };
  return (m) => {
    switch (m.t) {
      case 'start':
        void Promise.resolve().then(() => pipeline.start(m.effect, hostOf(m.effect.start, m.shared))).then(
          (end) => send({ t: 'end', work: m.effect.start, ...end }, []),
          (e: unknown) => send({ t: 'end', work: m.effect.start, outcome: 'failed',
            detail: { error: crossed(e).message } }, []));
        return;
      case 'stop':
        pipeline.stop(m.work);
        return;
      case 'read':
      case 'put':
      case 'source': {
        const w = waiting.get(m.id);
        waiting.delete(m.id);
        w?.(m);
        return;
      }
    }
  };
}
