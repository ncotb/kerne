// A session's pipeline (createPipeline) run in one worker thread, for a Node host such as kerne-cli serve: the host's
// thread only passes messages, so a model's import, healing, judging, encoding and export never stall it. Node only
// (node:worker_threads), so it's its own subpath, which no browser build imports. The worker's side is
// pipeline-worker.ts; the messages between them are below.
//
// The host's WorkHost is bridged: says in order; each blob hashed in the worker and its bytes transferred, put with
// the hash (BlobStore.put's third argument), so this thread neither hashes nor copies a large array; a read answered
// with its bytes transferred, a source's too (WorkHost.source, where the host has it); the session's state sent at
// each start as the snapshot the work reads (the optree as its text, settings, detection, overrides), never the live
// object. A stop reaches the worker, and nothing the work says after it is
// passed on, whatever was already on its way; its end can still come late, as the worker's heavy steps (an import,
// an export's encoding) are synchronous and see the stop only between them.

import { type ResourceLimits, Worker } from 'node:worker_threads';
import { printOptree } from '@ncotb/kerne-optree';
import type { Effect, Json, Outcome, Override, Pipeline, WorkEvent, WorkHost } from '@ncotb/kerne-session';
import { OpenError, type OpenErrorCode } from './open-error.ts';
import type { TessellationSettings } from './settings.ts';

/** What workerPipeline takes. */
export interface WorkerPipelineOptions {
  /** createPipeline's defaults: the settings the host's session starts with. */
  defaults: TessellationSettings;
  /** The meshing pool's workers, started from the pipeline's worker; by default kerne-workers' defaultWorkers. */
  workers?: number;
  /**
   * A module the worker imports to make createPipeline's options, in place of its own (kerne-workers' KernePool, no
   * mesh cache, the oracle on the worker's thread): its default export, given `setupData` and the defaults, returns
   * (or resolves with) the options other than `defaults`, which are always these.
   */
  setup?: URL | string;
  /** What `setup` is given (structured-cloneable). */
  setupData?: unknown;
  /** The worker's resource limits (node:worker_threads' resourceLimits), such as its heap's size. */
  resourceLimits?: ResourceLimits;
}

/** A pipeline in a worker thread: kerne-session's Pipeline, and a way to end the thread. */
export interface WorkerPipeline extends Pipeline {
  /** Ends the worker (its pools with it); every work not yet ended ends failed (`workerLost`). */
  close(): Promise<void>;
}

/** Why a work ended failed for the worker itself, not its model: its `code` is the end's detail's too. */
export type WorkerPipelineErrorCode = 'workerLost' | 'setupFailed';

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
  /** The appearance overrides by tree path. */
  overrides: [string, Override][];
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

const entry = new URL('./pipeline-worker.ts', import.meta.url);

/** A work started here, until it ends. */
interface Started {
  host: WorkHost;
  stopped: boolean;
  resolve: (end: { outcome: Outcome; detail?: Json }) => void;
}

/**
 * kerne-session's Pipeline with createPipeline in one worker thread, started now. A work's WorkHost is used only on
 * this thread. Its `read` gives bytes the worker may keep: they're transferred (detached here) where they own their
 * buffer, else copied, so a host that keeps a file (an upload) gives a copy or bytes viewing part of a buffer.
 * Should the worker die, every work under way ends failed (`workerLost`) and the next start starts a new one, which
 * holds no model until one is opened.
 */
export function workerPipeline(opts: WorkerPipelineOptions): WorkerPipeline {
  const works = new Map<number, Started>();
  let worker: Worker | undefined;
  let closed = false;

  const lost = (code: WorkerPipelineErrorCode, error: string) => {
    for (const [, s] of works) s.resolve({ outcome: 'failed', detail: { error, code } });
    works.clear();
    worker = undefined;
  };

  const onMessage = (w: Worker, m: FromWorker) => {
    if (m.t === 'ready') return;
    if (m.t === 'setupFailed') {
      lost('setupFailed', m.error);
      void w.terminate();
      return;
    }
    const s = works.get(m.work);
    switch (m.t) {
      case 'say':
        if (s && !s.stopped) s.host.say(m.event);
        return;
      case 'put': {
        const reply = (error?: unknown) => w.postMessage({ t: 'put', id: m.id,
          ...(error === undefined ? {} : { error: crossed(error) }) } satisfies ToWorker);
        // (A stopped work's blobs aren't kept: nothing it says names them.)
        if (!s || s.stopped) return reply();
        s.host.blobs.put(m.bytes, m.kind, m.hash).then(() => reply(), (e: unknown) => reply(e ?? 'put failed'));
        return;
      }
      case 'read': {
        const fail = (e: unknown) => w.postMessage({ t: 'read', id: m.id, error: crossed(e) } satisfies ToWorker);
        if (!s || s.stopped) return fail(new Error('work stopped'));
        // (Bytes the host gave away before, so detached, can't be transferred: the read fails.)
        s.host.read(m.file).then((f) => {
          const bytes = owned(f.bytes);
          w.postMessage({ t: 'read', id: m.id, name: f.name, bytes } satisfies ToWorker, [bytes.buffer]);
        }).catch(fail);
        return;
      }
      case 'source': {
        const fail = (e: unknown) => w.postMessage({ t: 'source', id: m.id, error: crossed(e) } satisfies ToWorker);
        if (!s || s.stopped) return fail(new Error('work stopped'));
        if (!s.host.source) return w.postMessage({ t: 'source', id: m.id } satisfies ToWorker);
        s.host.source(m.named).then((b) => {
          const bytes = b && owned(b);
          w.postMessage({ t: 'source', id: m.id, ...(bytes ? { bytes } : {}) } satisfies ToWorker,
            bytes ? [bytes.buffer] : []);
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
  };

  const started = (): Worker => {
    if (worker) return worker;
    const w = new Worker(entry, { workerData: { defaults: opts.defaults, workers: opts.workers,
      setup: opts.setup === undefined ? undefined : String(opts.setup), setupData: opts.setupData },
    ...(opts.resourceLimits ? { resourceLimits: opts.resourceLimits } : {}) });
    w.on('message', (m: FromWorker) => onMessage(w, m));
    w.on('error', (e) => { if (worker === w) lost('workerLost', e.message); });
    w.on('exit', (code) => { if (worker === w) lost('workerLost', `the pipeline's worker exited with code ${code}`); });
    worker = w;
    return w;
  };

  return {
    start(effect, host) {
      if (closed) return Promise.resolve({ outcome: 'failed', detail: { error: 'closed', code: 'workerLost' } });
      const w = started();
      return new Promise((resolve) => {
        works.set(effect.start, { host, stopped: false, resolve });
        const shared: SharedSnapshot = { optree: printOptree(host.shared.optree), source: !!host.source,
          settings: [...host.shared.settings], detection: host.shared.detection,
          overrides: [...host.shared.overrides] };
        w.postMessage({ t: 'start', effect, shared } satisfies ToWorker);
      });
    },
    stop(work) {
      const s = works.get(work);
      if (!s || s.stopped) return;
      s.stopped = true;
      worker?.postMessage({ t: 'stop', work } satisfies ToWorker);
    },
    async close() {
      closed = true;
      const w = worker;
      lost('workerLost', 'closed');
      await w?.terminate();
    },
  };
}
