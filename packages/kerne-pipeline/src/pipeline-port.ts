// A session's pipeline (createPipeline) on another thread than its host's: the messages between the two, the host's
// side (portPipeline: kerne-session's Pipeline made of messages out and in) and the worker's (servePipeline: a
// pipeline's works run with a WorkHost made of messages). Nothing here knows what carries the messages, so Node's
// worker threads (worker-pipeline.ts, pipeline-worker.ts) and a browser's workers (the viewer alone) share it; no
// import of Node's, and the optree only as its text (kerne-optree's text entry).
//
// The host's WorkHost is bridged: says in order; each blob hashed on the worker's side and its bytes transferred, put
// with the hash (BlobStore.put's third argument), so the host's thread neither hashes nor copies a large array; a
// read answered with its bytes transferred, a source's too (WorkHost.source, where the host has it); the session's
// state sent at each start as the snapshot the work reads (the optree as its text, settings, detection, overrides,
// the selection), never the live object. A stop reaches the worker, and nothing the work says after it is passed on,
// whatever was already on its way; its end can still come late, as the worker's heavy steps (an import, an export's
// encoding) are synchronous and see the stop only between them.

import { sha256 } from '@ncotb/cad-scene';
import { parseOptree, printOptree } from '@ncotb/kerne-optree/text';
import { emptyShared, type Effect, type Json, type Outcome, type Override, type Pipeline, type Shared,
  type WorkEvent, type WorkHost } from '@ncotb/kerne-session';
import { OpenError, type OpenErrorCode } from './open-error.ts';

/** The session's state as the work reads it, sent at each start. */
export interface SharedSnapshot {
  /** The optree, as its text (kerne-optree's printOptree; records and all). */
  optree: string;
  /** Whether the host finds sources (WorkHost.source). */
  source: boolean;
  /** The meshing and healing settings, by key. */
  settings: [string, Json][];
  /** Mesh edge detection's values; null, none set. */
  detection: Json;
  /** The appearance overrides by key. */
  overrides: [string, Override][];
  /** The selection's keys. */
  selection: string[];
}

/** A thrown error as it crosses to the other thread: its words, and the OpenError code where it's one. */
export interface CrossedError {
  /** The error's message. */
  message: string;
  /** Its OpenError code, where it's an OpenError. */
  open?: OpenErrorCode;
}

/** What the host's thread sends the worker. */
export type ToWorker =
  | { t: 'start'; effect: Extract<Effect, { start: number }>; shared: SharedSnapshot }
  | { t: 'stop'; work: number }
  | { t: 'read'; id: number; name?: string; bytes?: Uint8Array; error?: CrossedError }
  | { t: 'put'; id: number; error?: CrossedError }
  | { t: 'source'; id: number; bytes?: Uint8Array; error?: CrossedError };

/** What the worker sends the host's thread. */
export type FromWorker =
  | { t: 'ready' }
  | { t: 'setupFailed'; error: string }
  | { t: 'say'; work: number; event: WorkEvent }
  | { t: 'put'; work: number; id: number; bytes: Uint8Array; kind: string; hash: string }
  | { t: 'read'; work: number; id: number; file: Json }
  | { t: 'source'; work: number; id: number; named: Parameters<NonNullable<WorkHost['source']>>[0] }
  | { t: 'end'; work: number; outcome: Outcome; detail?: Json };

/** An error as it crosses threads. */
export function crossed(e: unknown): CrossedError {
  return { message: (e as Error)?.message ?? String(e), ...(e instanceof OpenError ? { open: e.code } : {}) };
}

/** A crossed error thrown again on this side: an OpenError where it was one. */
export function uncrossed(e: CrossedError): Error {
  return e.open ? new OpenError(e.open, e.message) : new Error(e.message);
}

/** The bytes as a whole buffer of their own, to transfer: copied where they view part of one (a pooled Buffer). */
export function owned(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const whole = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    && bytes.buffer instanceof ArrayBuffer;
  return whole ? bytes as Uint8Array<ArrayBuffer> : bytes.slice();
}

/** A work started on the host's side, until it ends. */
interface Started {
  host: WorkHost;
  stopped: boolean;
  resolve: (end: { outcome: Outcome; detail?: Json }) => void;
}

/** The host's side of a pipeline on another thread (portPipeline). */
export interface PortPipeline extends Pipeline {
  /** A message of the worker's (not `ready` or `setupFailed`, which are its starter's to take). */
  message(m: FromWorker): void;
  /**
   * The worker is gone: every work under way ends failed, its end's detail `{ error, code }`. The messages after
   * it go to whatever `post` then reaches (a new worker).
   */
  lost(code: string, error: string): void;
}

/**
 * kerne-session's Pipeline made of messages: `post` sends one to the worker (with the buffers to transfer), and the
 * worker's are given to `message`. A work's WorkHost is used only on this thread. Its `read` gives bytes the worker
 * may keep: they're transferred (detached here) where they own their buffer, else copied, so a host that keeps a file
 * (an upload) gives a copy or bytes viewing part of a buffer.
 */
export function portPipeline(post: (m: ToWorker, transfer: ArrayBuffer[]) => void): PortPipeline {
  const works = new Map<number, Started>();
  return {
    start(effect, host) {
      return new Promise((resolve) => {
        works.set(effect.start, { host, stopped: false, resolve });
        const shared: SharedSnapshot = { optree: printOptree(host.shared.optree), source: !!host.source,
          settings: [...host.shared.settings], detection: host.shared.detection,
          overrides: [...host.shared.overrides], selection: [...host.shared.selection] };
        post({ t: 'start', effect, shared }, []);
      });
    },
    stop(work) {
      const s = works.get(work);
      if (!s || s.stopped) return;
      s.stopped = true;
      post({ t: 'stop', work }, []);
    },
    lost(code, error) {
      for (const [, s] of works) s.resolve({ outcome: 'failed', detail: { error, code } });
      works.clear();
    },
    message(m) {
      if (m.t === 'ready' || m.t === 'setupFailed') return;
      const s = works.get(m.work);
      switch (m.t) {
        case 'say':
          if (s && !s.stopped) s.host.say(m.event);
          return;
        case 'put': {
          const reply = (error?: unknown) => post({ t: 'put', id: m.id,
            ...(error === undefined ? {} : { error: crossed(error) }) }, []);
          // (A stopped work's blobs aren't kept: nothing it says names them.)
          if (!s || s.stopped) return reply();
          s.host.blobs.put(m.bytes, m.kind, m.hash).then(() => reply(), (e: unknown) => reply(e ?? 'put failed'));
          return;
        }
        case 'read': {
          const fail = (e: unknown) => post({ t: 'read', id: m.id, error: crossed(e) }, []);
          if (!s || s.stopped) return fail(new Error('work stopped'));
          // (Bytes the host gave away before, so detached, can't be transferred: the read fails.)
          s.host.read(m.file).then((f) => {
            const bytes = owned(f.bytes);
            post({ t: 'read', id: m.id, name: f.name, bytes }, [bytes.buffer]);
          }).catch(fail);
          return;
        }
        case 'source': {
          const fail = (e: unknown) => post({ t: 'source', id: m.id, error: crossed(e) }, []);
          if (!s || s.stopped) return fail(new Error('work stopped'));
          if (!s.host.source) return post({ t: 'source', id: m.id }, []);
          s.host.source(m.named).then((b) => {
            const bytes = b && owned(b);
            post({ t: 'source', id: m.id, ...(bytes ? { bytes } : {}) }, bytes ? [bytes.buffer] : []);
          }).catch(fail);
          return;
        }
        case 'end':
          if (s) {
            works.delete(m.work);
            s.resolve({ outcome: m.outcome, ...(m.detail === undefined ? {} : { detail: m.detail }) });
          }
          return;
      }
    },
  };
}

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
