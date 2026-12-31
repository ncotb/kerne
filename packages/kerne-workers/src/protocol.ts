// Messages between the pool and its workers, and the handle each environment's adapter implements. Besides
// tessellation, a worker runs jobs: a module's exported function on structured-clonable input (cad-heal's healJob,
// healing a part ahead of its meshing), named like a backend.

import type { PoolErrorCode, TessellationProgress, TessellationRequest, TessellationResult, TessellatorInfo } from
  '@ncotb/cad-scene';

/** The backend a worker loads: a module (an absolute URL, or a specifier the worker can import) and the name of the
 *  Tessellator class it exports, constructed without arguments; `options` go to its `init`. */
export interface BackendSpec {
  /** The module's URL or specifier, imported in the worker unless its entry passed it in `modules`. */
  module: string;
  /** The name of the Tessellator class the module exports. */
  export: string;
  /** Passed to the backend's `init`; structured-clonable, as it's posted to each worker. */
  options?: Record<string, unknown>;
}

/**
 * A job a worker runs: the function `export` of `module` (a specifier the worker can import, or one its entry passed
 * in `modules`), called as `f(input, progress)` with `progress(message, data?)` (`data` structured-clonable, what a
 * consumer reads; `message` its words), resolving to its output (structured-clonable; its typed arrays' buffers are
 * transferred).
 */
export interface JobSpec {
  /** The module's specifier, imported in the worker unless its entry passed it in `modules`. */
  module: string;
  /** The name of the job's function in the module. */
  export: string;
}

/**
 * The builds a pool's workers load cad-geom's and cad-oracle's modules as (their init's `runAs`), before the backend
 * and anything else: a plain init() answers a thread's first module (cad-geom's and cad-oracle's), so healing, the
 * mesh judge and the area oracle in the worker run as asked. Unset: each package's default.
 */
export interface ModuleBuilds {
  /** cad-geom's build. */
  geom?: 'native' | 'wasm';
  /** cad-oracle's build. */
  oracle?: 'native' | 'wasm';
}

export type ToWorker =
  /** No backend: a pool that only runs jobs. `builds`: what the worker loads first (ModuleBuilds). */
  | { type: 'init'; backend?: BackendSpec; builds?: ModuleBuilds }
  | { type: 'tessellate'; id: number; req: TessellationRequest }
  | { type: 'run'; id: number; job: JobSpec; input: unknown };

export type FromWorker =
  /** `ranAs`: the build each module the init's `builds` named loaded as. */
  | { type: 'ready'; info: TessellatorInfo; ranAs?: ModuleBuilds }
  | { type: 'initError'; message: string }
  /** `cpuMs` (here and on progress): the worker thread's CPU time on the request so far, where the host gives it. */
  | { type: 'result'; id: number; result: TessellationResult; memory?: number; cpuMs?: number }
  /** Where the backend is in request `id` (the backend throttles them). */
  | { type: 'progress'; id: number; progress: TessellationProgress; cpuMs?: number }
  /**
   * Job `id`'s output (`memory` the backend's, as a result's: the pool recycles the worker past its limit after a
   * job too), and where it is meanwhile (`cpuMs` as a request's).
   */
  | { type: 'output'; id: number; output: unknown; memory?: number }
  | { type: 'jobProgress'; id: number; message: string; data?: unknown; cpuMs?: number }
  /**
   * `code`: 'trap' (a WASM trap), or a TessellationError's own (with its `timeoutMs`): the part's failure; else
   * 'jobFailed', the job or request threw, `thrown` what it threw where that had a code (ThrownCode).
   */
  | { type: 'error'; id: number; message: string; code: PoolErrorCode; timeoutMs?: number; thrown?: ThrownCode };

/**
 * A job's or request's error's code, which the error itself can't carry across the thread; `class` where it's one the
 * pool rethrows as itself (a MeshJudgeError or AreaOracleError: a wiring bug its caller must not read as the part's).
 */
export interface ThrownCode {
  class?: 'MeshJudgeError' | 'AreaOracleError';
  code: string;
}

/** One worker, as the pool sees it. */
export interface KerneWorker {
  /** Sends the worker a message. */
  post(msg: ToWorker): void;
  /** Sets the one handler of the worker's messages; the pool calls it once, before its first post. */
  onMessage(cb: (msg: FromWorker) => void): void;
  /**
   * An uncaught error, or the worker exiting on its own: with the signal that ended its process or the code it exited
   * with, where the handle knows them.
   */
  onError(cb: (err: Error, exit?: { signal?: string; exitCode?: number }) => void): void;
  /** Stops the worker at once, whatever it's running; onError isn't told of it. */
  terminate(): void;
  /** Node only: whether the worker keeps the process alive. The pool releases idle workers. */
  ref?(): void;
  /** Node only: lets the process exit while the worker lives; the pool calls it as a worker goes idle. */
  unref?(): void;
  /**
   * Node only: the worker thread's CPU time since it started, in milliseconds, read from outside it (so it answers
   * while the worker runs a long synchronous step); rejects once the worker has stopped.
   */
  cpuUsageMs?(): Promise<number>;
}

/** The worker side's end of the channel. */
export interface WorkerPort {
  post(msg: FromWorker, transfer: ArrayBuffer[]): void;
  onMessage(cb: (msg: ToWorker) => void): void;
}
