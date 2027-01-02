// A session's pipeline (createPipeline) run in one worker thread, for a Node host such as kerne-cli serve: the host's
// thread only passes messages, so a model's import, healing, judging, encoding and export never stall it. Node only
// (node:worker_threads), so it's its own subpath, which no browser build imports. The worker's side is
// pipeline-worker.ts; the messages between them and what each side does with them are pipeline-port.ts's.

import { type ResourceLimits, Worker } from 'node:worker_threads';
import type { Pipeline } from '@ncotb/kerne-session';
import { type FromWorker, portPipeline, type ToWorker } from './pipeline-port.ts';
import type { TessellationSettings } from './settings.ts';

export { crossed, owned, uncrossed } from './pipeline-port.ts';
export type { CrossedError, FromWorker, SharedSnapshot, ToWorker } from './pipeline-port.ts';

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

const entry = new URL('./pipeline-worker.ts', import.meta.url);

/**
 * kerne-session's Pipeline with createPipeline in one worker thread, started now. A work's WorkHost is used only on
 * this thread. Its `read` gives bytes the worker may keep: they're transferred (detached here) where they own their
 * buffer, else copied, so a host that keeps a file (an upload) gives a copy or bytes viewing part of a buffer.
 * Should the worker die, every work under way ends failed (`workerLost`) and the next start starts a new one, which
 * holds no model until one is opened.
 */
export function workerPipeline(opts: WorkerPipelineOptions): WorkerPipeline {
  let worker: Worker | undefined;
  let closed = false;
  const port = portPipeline((m: ToWorker, transfer) => started().postMessage(m, transfer));

  const lost = (code: WorkerPipelineErrorCode, error: string) => {
    port.lost(code, error);
    worker = undefined;
  };

  function started(): Worker {
    if (worker) return worker;
    const w = new Worker(entry, { workerData: { defaults: opts.defaults, workers: opts.workers,
      setup: opts.setup === undefined ? undefined : String(opts.setup), setupData: opts.setupData },
    ...(opts.resourceLimits ? { resourceLimits: opts.resourceLimits } : {}) });
    w.on('message', (m: FromWorker) => {
      if (m.t === 'setupFailed') {
        if (worker === w) lost('setupFailed', m.error);
        void w.terminate();
      } else if (worker === w) port.message(m);
    });
    w.on('error', (e) => { if (worker === w) lost('workerLost', e.message); });
    w.on('exit', (code) => { if (worker === w) lost('workerLost', `the pipeline's worker exited with code ${code}`); });
    worker = w;
    return w;
  }

  return {
    start(effect, host) {
      if (closed) return Promise.resolve({ outcome: 'failed', detail: { error: 'closed', code: 'workerLost' } });
      return port.start(effect, host);
    },
    stop(work) {
      // (No worker: nothing is under way, and a stop mustn't start one.)
      if (worker) port.stop(work);
    },
    async close() {
      closed = true;
      const w = worker;
      lost('workerLost', 'closed');
      await w?.terminate();
    },
  };
}
