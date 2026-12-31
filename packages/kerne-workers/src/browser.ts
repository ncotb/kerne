// Browsers (and other runtimes with Web Workers): the pool over module workers.

import { KernePoolBase, type KernePoolOptions } from './pool.ts';
import type { KerneWorker } from './protocol.ts';

export { DEFAULT_CPU_POLL_MS, DEFAULT_MAX_MEMORY_BYTES, DEFAULT_TIMEOUT_MS, defaultWorkers, KernePoolBase,
  type KernePoolOptions,
  PooledTessellator, raisedLimits,
  type RequestTimes, type RunOptions, type TessellateLimits } from './pool.ts';
export type { BackendSpec, JobSpec, KerneWorker, ModuleBuilds } from './protocol.ts';
export { NO_BACKEND, oracleHere, withOracleVersion } from './serve.ts';
export { poolCounter, poolTriage, TRIAGE_JOB_EXPORT, type TriageRunner } from './triage.ts';
export { PoolError, type PoolErrorCode, poolErrorIs, TessellationError } from '@ncotb/cad-scene';

/** A pool's handle on a module Web Worker whose entry serves the protocol (serveWebWorker). */
export function webWorkerHandle(w: Worker): KerneWorker {
  return {
    post: (msg) => w.postMessage(msg),
    onMessage: (cb) => { w.onmessage = (e: MessageEvent) => cb(e.data); },
    onError: (cb) => {
      w.onerror = (e: ErrorEvent) => { e.preventDefault(); cb(new Error(e.message || 'worker error')); };
      w.onmessageerror = () => cb(new Error('worker message could not be deserialized'));
    },
    terminate: () => w.terminate(),
  };
}

/** Starts a module Web Worker on this package's worker.browser.ts: KernePool's default spawn here. */
export function spawnWebWorker(): KerneWorker {
  // In one expression, as bundlers (Vite) recognize a worker entry.
  return webWorkerHandle(new Worker(new URL('./worker.browser.ts', import.meta.url), { type: 'module' }));
}

/** A pool of workers, module Web Workers unless `opts.spawn` gives others, running `opts.backend` and jobs. */
export class KernePool extends KernePoolBase {
  constructor(opts: KernePoolOptions = {}) {
    super(opts.spawn ?? spawnWebWorker, opts);
  }
}
