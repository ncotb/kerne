// A pool of workers running a backend: one request per worker at a time, a per-request timeout that terminates a
// stuck worker, and recycling (a fresh worker and backend instance) after a backend error, after a number of parts or
// when the backend's memory grows too large (checked after each part and each job). The same workers run jobs (`run`,
// protocol.ts: cad-heal's healJob healing parts ahead of their meshing), queued with the requests; a pool without a
// backend runs jobs only. PooledTessellator is the Tessellator over a pool. Written against KerneWorker; node.ts and
// browser.ts each export a KernePool whose workers are theirs by default.

import { AREA_ORACLE_ERROR_WORDS, AreaOracleError, type AreaOracleErrorCode, BackendError, coded,
  MESH_JUDGE_ERROR_WORDS, MeshJudgeError, type MeshJudgeErrorCode, PoolError, TessellationError,
  type TessellationProgress, type TessellationRequest, type TessellationResult, type Tessellator, type TessellatorInfo,
  type TimeLimitFloor, type TriageCounts, type TriageRequest, type WorkMeter } from '@ncotb/cad-scene';
import type { BackendSpec, FromWorker, JobSpec, KerneWorker, ModuleBuilds, ToWorker } from './protocol.ts';
import { poolCounter } from './triage.ts';

/** A pool's options: its backend, workers, limits and recycling. */
export interface KernePoolOptions {
  /** None: the pool only runs jobs (`run`), and its info is serve.ts's NO_BACKEND. */
  backend?: BackendSpec;
  /**
   * The builds each worker loads cad-geom and cad-oracle as, first (ModuleBuilds): a worker whose module loads as
   * another build (its binding not built, or failing to load) is refused, the pool's init rejected with a PoolError
   * 'buildRefused'. Unset: each package's default, unchecked.
   */
  builds?: ModuleBuilds;
  /** Starts a worker. Default: the platform's (node.ts: worker_threads; browser.ts: module Web Workers). */
  spawn?: () => KerneWorker;
  /** Number of workers. Default: one less than the hardware concurrency, at least 1. */
  workers?: number;
  /**
   * Per request, in milliseconds; the worker is terminated and the request rejected with a TessellationError, code
   * 'timeout'. 0: none. Default `DEFAULT_TIMEOUT_MS`.
   */
  timeoutMs?: number;
  /**
   * Per request, the worker thread's CPU time in milliseconds, so a loaded host doesn't change which parts time out:
   * checked at each progress the backend reports and, where the worker handle can read its thread's CPU time from
   * outside (Node's `cpuUsageMs`), every `cpuPollMs` as well, so a long step that reports nothing is stopped too; the
   * request then rejected as `timeoutMs`'s are, code 'cpuTimeout'. Where the host gives no thread CPU time (browsers),
   * only `timeoutMs` applies: set it as the backstop (a multiple of this). 0: none. Default 0.
   */
  cpuTimeoutMs?: number;
  /** How often, in ms, a busy worker's CPU time is read for `cpuTimeoutMs` and jobs' limits. Default 1000. */
  cpuPollMs?: number;
  /** Recycle a worker after this many parts. 0: never. Default 0. */
  maxPartsPerWorker?: number;
  /**
   * Recycle a worker once its backend reports more memory than this after a part or a job (`Tessellator.memoryBytes`).
   * 0: never. Default 256 MiB, above what all but the heaviest parts need (the package's README.md). For workers on
   * threads or in a browser; node.ts's process workers have their own (`maxProcessMemoryBytes`).
   */
  maxMemoryBytes?: number;
}

/** maxMemoryBytes's default: a WebAssembly backend's linear memory, which never shrinks. */
export const DEFAULT_MAX_MEMORY_BYTES = 256 * 2 ** 20;

/**
 * A job's options: progress, and its own limits (ms; 0, the default, none: unlike a part's meshing): `timeoutMs` on
 * wall time, `cpuTimeoutMs` on the worker thread's CPU time, checked at each progress message the job sends and on
 * the pool's `cpuPollMs` timer (only where the host gives thread CPU time: keep `timeoutMs` as the backstop).
 */
export interface RunOptions {
  /** Told the job's progress: its words, and its data where the job gives some (what a consumer reads). */
  onProgress?: (message: string, data?: unknown) => void;
  /** The job's limit on wall time in ms, from its posting to a worker; 0 or absent: none. */
  timeoutMs?: number;
  /** The job's limit on its worker thread's CPU time in ms; 0 or absent: none. */
  cpuTimeoutMs?: number;
  /** Told the job's time in a worker (cad-scene's WorkMeter), as a request's `meter` is. */
  meter?: WorkMeter;
}

/** A request's own limits (KernePoolBase.tessellate's), in place of the pool's; each absent: the pool's. */
export interface TessellateLimits {
  /** Its limit on wall time in ms; 0: none. */
  timeoutMs?: number;
  /** Its limit on its worker thread's CPU time in ms; 0: none. */
  cpuTimeoutMs?: number;
}

interface Job {
  id: number;
  /** What the worker is sent: a tessellation request, or a job. */
  msg: Extract<ToWorker, { id: number }>;
  resolve: (r: never) => void;
  reject: (e: Error) => void;
  onProgress?: (p: TessellationProgress) => void;
  onJobProgress?: (message: string, data?: unknown) => void;
  /** The last progress (the backend's, or a job's message as one), for a timeout to say how far it got. */
  last?: TessellationProgress;
  timeoutMs: number;
  /** Its limit on CPU time (RunOptions', or a request's own: TessellateLimits). */
  cpuTimeoutMs: number;
  /** Told its time in a worker (the request's or RunOptions' meter). */
  meter?: WorkMeter;
}

/**
 * A request's times as the pool saw them (KernePool.timesOf): wall, from its start in a worker to its result;
 * the worker thread's CPU time, where the host gives it.
 */
export interface RequestTimes {
  /** Milliseconds from posting the request to the worker to its result arriving. */
  wallMs: number;
  /** The worker thread's CPU time on the request, in milliseconds; absent where the host doesn't give it. */
  cpuMs?: number;
}

interface Slot {
  h: KerneWorker;
  state: 'starting' | 'idle' | 'busy' | 'dead';
  parts: number;
  job?: Job;
  timer?: ReturnType<typeof setTimeout>;
  /** The CPU limit's timer, while a request or job with one runs. */
  poll?: ReturnType<typeof setInterval>;
  /** When its request was posted (performance.now()). */
  started?: number;
}

/** 1 s: a step that reports nothing overruns its CPU limit by at most about this. */
export const DEFAULT_CPU_POLL_MS = 1000;

/**
 * 120 s: the corpus's slowest part takes about 61 s with OCCT on an Apple M4 at 0.1 mm with measures.
 */
export const DEFAULT_TIMEOUT_MS = 120_000;

/** One less than the hardware concurrency (2 where the host doesn't say), at least 1. */
export function defaultWorkers(): number {
  const n = (globalThis as { navigator?: { hardwareConcurrency?: number } }).navigator?.hardwareConcurrency ?? 2;
  return Math.max(1, n - 1);
}

/**
 * The pool itself, its workers from `spawnWorker` (required): node.ts and browser.ts export it as KernePoolBase, and
 * KernePool over it with the platform's spawn as the default. A bundled app that always gives its own spawn takes the
 * base, so the bundler doesn't keep the default's worker entry (its chunk) too.
 */
export class KernePoolBase {
  /** The most workers the pool runs at once (`workers`, floored, at least 1). */
  readonly workers: number;
  private readonly spawnWorker: () => KerneWorker;
  private readonly backend: BackendSpec | undefined;
  private readonly builds: ModuleBuilds | undefined;
  /** Each request's limit on wall time in ms (the option, else DEFAULT_TIMEOUT_MS); 0: none. */
  readonly timeoutMs: number;
  /** Each request's limit on its worker thread's CPU time in ms (the option, else 0); 0: none. */
  readonly cpuTimeoutMs: number;
  /** How often, in ms, a busy worker's CPU time is read for the CPU limits (the option, else DEFAULT_CPU_POLL_MS). */
  readonly cpuPollMs: number;
  private readonly maxParts: number;
  private readonly times = new WeakMap<TessellationResult, RequestTimes>();
  private readonly maxMemory: number;
  private slots: Slot[] = [];
  private queue: Job[] = [];
  private nextId = 1;
  private disposed = false;
  private spawnBlocked = false;
  private infoValue?: TessellatorInfo;
  private workerBuildsValue?: ModuleBuilds;
  private initWait?: { resolve: () => void; reject: (e: Error) => void };
  private initPromise?: Promise<void>;

  constructor(spawnWorker: () => KerneWorker, opts: KernePoolOptions) {
    this.spawnWorker = spawnWorker;
    this.backend = opts.backend;
    this.builds = opts.builds;
    this.workers = Math.max(1, Math.floor(opts.workers ?? defaultWorkers()));
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.cpuTimeoutMs = opts.cpuTimeoutMs ?? 0;
    this.cpuPollMs = opts.cpuPollMs ?? DEFAULT_CPU_POLL_MS;
    this.maxParts = opts.maxPartsPerWorker ?? 0;
    this.maxMemory = opts.maxMemoryBytes ?? DEFAULT_MAX_MEMORY_BYTES;
  }

  /**
   * The memory past which a worker is recycled after a part or a job (0: never): maxMemoryBytes here, a platform's its
   * own.
   */
  protected memoryLimit(): number {
    return this.maxMemory;
  }

  /**
   * After a request ends with a result or a job's output (`memory` what its worker reported): the worker recycled
   * once it has done maxPartsPerWorker parts or holds more than the memory limit, else idle. An error replaces it
   * anyway.
   */
  private afterRequest(s: Slot, memory: number | undefined): void {
    const maxMemory = this.memoryLimit();
    if ((this.maxParts > 0 && s.parts >= this.maxParts) || (maxMemory > 0 && (memory ?? 0) > maxMemory)) this.kill(s);
    else this.idle(s);
  }

  /** The backend's info, as its first worker reported it. */
  get info(): TessellatorInfo {
    if (!this.infoValue) throw new BackendError('KernePool: call init() first', 'notInitialized');
    return this.infoValue;
  }

  /**
   * The builds the first worker to start said it loaded cad-geom's and cad-oracle's modules as (its 'ready'): those
   * `builds` asked, so any other refused it; undefined before then, or where none were asked.
   */
  get workerBuilds(): ModuleBuilds | undefined {
    return this.workerBuildsValue;
  }

  /** Start the first worker and load the backend in it; the others start as requests arrive. */
  init(): Promise<void> {
    if (this.disposed) return Promise.reject(disposedError());
    this.initPromise ??= new Promise<void>((resolve, reject) => {
      this.initWait = { resolve, reject };
      this.spawn();
    });
    return this.initPromise;
  }

  /**
   * Meshes `req` in the next free worker, queued in order with jobs, under the pool's limits or `limits`, its own.
   * Rejects before init with a BackendError 'notInitialized'; at a limit or a trap with a TessellationError; else with
   * a PoolError ('disposed', 'workerLost', or 'jobFailed' where the backend threw). The request's `timeLimit` isn't
   * read here (PooledTessellator's) nor sent.
   */
  tessellate(req: TessellationRequest, onProgress?: (p: TessellationProgress) => void, limits: TessellateLimits = {}):
    Promise<TessellationResult> {
    if (this.disposed) return Promise.reject(disposedError());
    if (!this.infoValue) {
      return Promise.reject(new BackendError('KernePool: call init() first', 'notInitialized'));
    }
    // (The meter stays here: it can't be sent.)
    const { meter, timeLimit: _, ...sent } = req;
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.queue.push({ id, msg: { type: 'tessellate', id, req: sent }, resolve: resolve as (r: never) => void, reject,
        onProgress, timeoutMs: limits.timeoutMs ?? this.timeoutMs,
        cpuTimeoutMs: limits.cpuTimeoutMs ?? this.cpuTimeoutMs, ...(meter ? { meter } : {}) });
      this.pump();
    });
  }

  /**
   * Runs `job` on `input` in a worker (protocol.ts's JobSpec), queued with the tessellation requests. A job that
   * throws rejects with its message, a PoolError 'jobFailed' (its limits 'timeout' and 'cpuTimeout', a lost worker
   * 'workerLost', the pool disposed 'disposed'); the worker is then replaced, as after a backend's error.
   */
  run<T>(job: JobSpec, input: unknown, opts: RunOptions = {}): Promise<T> {
    if (this.disposed) return Promise.reject(disposedError());
    if (!this.infoValue) {
      return Promise.reject(new BackendError('KernePool: call init() first', 'notInitialized'));
    }
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.queue.push({ id, msg: { type: 'run', id, job, input }, resolve: resolve as (r: never) => void, reject,
        ...(opts.onProgress ? { onJobProgress: opts.onProgress } : {}), timeoutMs: opts.timeoutMs ?? 0,
        cpuTimeoutMs: opts.cpuTimeoutMs ?? 0, ...(opts.meter ? { meter: opts.meter } : {}) });
      this.pump();
    });
  }

  /** A result's times (RequestTimes), for a result this pool returned (to it or its PooledTessellator). */
  timesOf(r: TessellationResult): RequestTimes | undefined {
    return this.times.get(r);
  }

  /** Terminate every worker; pending requests and jobs are rejected with a PoolError 'disposed'. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const err = disposedError();
    for (const s of [...this.slots]) this.kill(s, err);
    for (const j of this.queue.splice(0)) j.reject(err);
    this.initWait?.reject(err);
    this.initWait = undefined;
  }

  private spawn(): void {
    const s: Slot = { h: this.spawnWorker(), state: 'starting', parts: 0 };
    this.slots.push(s);
    s.h.onMessage((msg) => this.onMessage(s, msg));
    s.h.onError((err, exit) => {
      if (s.state === 'dead') return;
      const starting = s.state === 'starting';
      const fields = { ...(exit?.signal !== undefined ? { signal: exit.signal } : {}),
        ...(exit?.exitCode !== undefined ? { exitCode: exit.exitCode } : {}), ...(s.job ? jobOf(s.job) : {}) };
      this.kill(s, new PoolError(`worker failed: ${err.message}`, 'workerLost', fields));
      if (starting) this.afterStartFailure(new PoolError(`worker failed to start: ${err.message}`, 'workerLost'));
      this.pump();
    });
    s.h.post({ type: 'init', ...(this.backend ? { backend: this.backend } : {}),
      ...(this.builds ? { builds: this.builds } : {}) });
  }

  private onMessage(s: Slot, msg: FromWorker): void {
    if (s.state === 'dead') return;
    switch (msg.type) {
      case 'ready': {
        const refused = buildRefused(this.builds, msg.ranAs);
        if (refused) {
          this.kill(s);
          this.afterStartFailure(refused);
          break;
        }
        this.infoValue ??= msg.info;
        this.workerBuildsValue ??= msg.ranAs;
        this.spawnBlocked = false;
        this.initWait?.resolve();
        this.initWait = undefined;
        this.idle(s);
        break;
      }
      case 'initError': {
        this.kill(s);
        this.afterStartFailure(new PoolError(`backend init failed: ${msg.message}`, 'workerLost'));
        break;
      }
      case 'output': {
        this.finish(s)?.resolve(msg.output as never);
        this.afterRequest(s, msg.memory);
        break;
      }
      case 'jobProgress': {
        if (s.job && s.job.id === msg.id) {
          const job = s.job;
          job.last = { message: msg.message };
          job.onJobProgress?.(msg.message, msg.data);
          if (msg.cpuMs !== undefined) this.checkCpu(s, job, msg.cpuMs);
        }
        return;
      }
      case 'result': {
        const started = s.started;
        const job = this.finish(s);
        if (started !== undefined) this.times.set(msg.result, { wallMs: performance.now() - started,
          ...(msg.cpuMs === undefined ? {} : { cpuMs: msg.cpuMs }) });
        job?.resolve(msg.result as never);
        s.parts++;
        this.afterRequest(s, msg.memory);
        break;
      }
      case 'progress': {
        if (s.job && s.job.id === msg.id) {
          const job = s.job;
          job.last = msg.progress;
          job.onProgress?.(msg.progress);
          if (msg.cpuMs !== undefined) this.checkCpu(s, job, msg.cpuMs);
        }
        return;
      }
      case 'error': {
        // The backend instance may be left broken (a WASM trap), so the worker is replaced.
        const job = this.finish(s);
        this.kill(s);
        if (job) job.reject(errorOf(msg, job));
        break;
      }
    }
    this.pump();
  }

  /**
   * A worker died before it was ready: fail init, or, with no other worker alive, every queued request. No more
   * workers start until one is ready, except when none is alive, so a backend that can't load doesn't respawn forever.
   */
  private afterStartFailure(err: PoolError): void {
    this.spawnBlocked = true;
    if (this.initWait) {
      this.initWait.reject(err);
      this.initWait = undefined;
      this.initPromise = undefined;
      return;
    }
    if (!this.slots.length) for (const j of this.queue.splice(0)) j.reject(err);
  }

  private idle(s: Slot): void {
    s.state = 'idle';
    s.h.unref?.();
  }

  /** A request's or job's CPU limit; 0 none. */
  private cpuLimit(job: Job): number {
    return job.cpuTimeoutMs;
  }

  /** Stop `job` on `s` if `cpuMs`, its worker thread's CPU time on it so far, is past its limit. */
  private checkCpu(s: Slot, job: Job, cpuMs: number): void {
    const limit = this.cpuLimit(job);
    if (!(limit > 0) || !(cpuMs > limit) || s.job !== job) return;
    this.kill(s, timedOut(job, 'cpuTimeout', limit));
    this.pump();
  }

  /**
   * Reads the worker's CPU time every cpuPollMs while `job` runs, from the handle (outside the worker), so a step that
   * sends no progress still meets the limit. The baseline is read as the job is posted, so the time counted is the
   * job's (with the message's delivery); a reading that comes back after the job ended, or from a stopped worker, is
   * dropped.
   */
  private watchCpu(s: Slot, job: Job): void {
    const read = s.h.cpuUsageMs?.bind(s.h);
    if (!read || !(this.cpuLimit(job) > 0) || !(this.cpuPollMs > 0)) return;
    const base = read().catch(() => undefined);
    s.poll = setInterval(() => {
      void Promise.all([base, read().catch(() => undefined)]).then(([b, now]) => {
        if (b !== undefined && now !== undefined) this.checkCpu(s, job, now - b);
      });
    }, this.cpuPollMs);
  }

  private finish(s: Slot): Job | undefined {
    clearTimeout(s.timer);
    clearInterval(s.poll);
    s.poll = undefined;
    const job = s.job;
    // (Its time in the worker, from posting to its end however it ended: a result, an error, a timeout.)
    if (job?.meter && s.started !== undefined) job.meter.add(s.started, performance.now());
    s.started = undefined;
    s.job = undefined;
    return job;
  }

  /** Terminate a worker, rejecting its request with `err` if it has one. */
  private kill(s: Slot, err?: Error): void {
    const job = this.finish(s);
    s.state = 'dead';
    this.slots = this.slots.filter((x) => x !== s);
    s.h.terminate();
    if (job) job.reject(err ?? new PoolError('worker terminated', 'workerLost', jobOf(job)));
  }

  private pump(): void {
    if (this.disposed || !this.infoValue) return;
    for (const s of this.slots) {
      if (!this.queue.length) break;
      if (s.state !== 'idle') continue;
      const job = this.queue.shift()!;
      s.state = 'busy';
      s.job = job;
      s.h.ref?.();
      s.started = performance.now();
      this.watchCpu(s, job);
      s.h.post(job.msg);
      if (job.timeoutMs > 0) {
        s.timer = setTimeout(() => {
          this.kill(s, timedOut(job, 'timeout', job.timeoutMs));
          this.pump();
        }, job.timeoutMs);
      }
    }
    const starting = this.slots.filter((s) => s.state === 'starting').length;
    const more = this.spawnBlocked
      ? (this.slots.length === 0 && this.queue.length ? 1 : 0)
      : Math.min(this.workers - this.slots.length, this.queue.length - starting);
    for (let i = 0; i < more; i++) this.spawn();
  }
}

/**
 * A Tessellator whose requests run on a KernePool: what the scene, the fallback and the cache take as a backend.
 * Disposing it disposes its pool.
 */
export class PooledTessellator implements Tessellator {
  /** The pool its requests run on, whose `timesOf` gives a result's times. */
  readonly pool: KernePoolBase;

  constructor(pool: KernePoolBase) {
    this.pool = pool;
  }

  /** The pool's backend's info; throws a BackendError 'notInitialized' before init. */
  get info(): TessellatorInfo { return this.pool.info; }
  get timeoutMs(): number { return this.pool.timeoutMs; }
  init(): Promise<void> { return this.pool.init(); }

  /**
   * Meshes `req` on the pool, under its limits raised to the request's `timeLimit` where they're lower (raisedLimits),
   * the result then saying so (mesh.timeLimitRaised, info).
   */
  async tessellate(req: TessellationRequest, onProgress?: (p: TessellationProgress) => void):
    Promise<TessellationResult> {
    const { limits, raised } = raisedLimits(this.pool, req.timeLimit);
    const r = await this.pool.tessellate(req, onProgress, limits);
    if (!raised) return r;
    const { expected, msPerTriangle } = req.timeLimit!;
    return { ...r, diagnostics: [...r.diagnostics, coded('info', 'mesh.timeLimitRaised', { backend: this.info.name,
      ...raised, expected, msPerTriangle })] };
  }

  /**
   * Counts a part's faces' expected triangles in the pool's workers under the pool's own limits (poolCounter), for
   * tessellateScene's time limit; its workers need tess-kerne's module (a bundled worker entry serves it by the key
   * '@ncotb/tess-kerne').
   */
  countExpected(req: TriageRequest): Promise<TriageCounts> {
    return poolCounter(this.pool)(req);
  }

  /** Disposes the pool. */
  dispose(): void { this.pool.dispose(); }
}

const disposedError = () => new PoolError('KernePool: disposed', 'disposed');

/**
 * A request's limits on a pool with `pool`'s, raised to `floor` (TessellationRequest's `timeLimit`): the CPU limit
 * where the pool has one, else the wall limit, to `floor.atLeastMs` where that's more, and the other limit (not none)
 * by the same factor, so a wall backstop keeps its multiple of the CPU limit; `raised` the limit raised, from and to.
 * A pool with neither limit, or no floor above its own, gives none (the pool's).
 */
export function raisedLimits(pool: { timeoutMs: number; cpuTimeoutMs: number }, floor?: TimeLimitFloor):
  { limits: TessellateLimits; raised?: { fromMs: number; toMs: number; cpu: boolean } } {
  const cpu = pool.cpuTimeoutMs > 0, from = cpu ? pool.cpuTimeoutMs : pool.timeoutMs;
  if (!floor || !(from > 0) || !(floor.atLeastMs > from)) return { limits: {} };
  const to = Math.ceil(floor.atLeastMs), factor = to / from;
  const limits: TessellateLimits = cpu
    ? { cpuTimeoutMs: to, timeoutMs: pool.timeoutMs > 0 ? Math.ceil(pool.timeoutMs * factor) : 0 }
    : { timeoutMs: to };
  return { limits, raised: { fromMs: from, toMs: to, cpu } };
}

/** The refusal of a worker whose modules loaded as other builds than `asked`, the first such module's; else none. */
function buildRefused(asked: ModuleBuilds | undefined, ranAs: ModuleBuilds | undefined): PoolError | undefined {
  for (const module of ['geom', 'oracle'] as const) {
    const want = asked?.[module], got = ranAs?.[module];
    if (want !== undefined && got !== want) {
      return new PoolError(`worker's ${module} module ran as ${got ?? 'nothing'}, asked ${want}`, 'buildRefused',
        { build: { module, asked: want, ranAs: got } });
    }
  }
  return undefined;
}

/** A job's name for its errors (none for a tessellation request). */
const jobOf = (job: Job): { job?: string } => (job.msg.type === 'run' ? { job: job.msg.job.export } : {});

/**
 * `job` stopped at its limit: a request's a TessellationError (the part's: a cache may keep it), a job's a PoolError;
 * either with the limit, its last progress, and a message saying both.
 */
function timedOut(job: Job, code: 'timeout' | 'cpuTimeout', limit: number): Error {
  const what = job.msg.type === 'run' ? `job ${job.msg.job.export}` : 'tessellation';
  const m = `${what} timed out after ${limit} ms${code === 'cpuTimeout' ? ' of CPU time' : ''}`
    + `${job.last ? ` (last: ${job.last.message})` : ''}`;
  const fields = { timeoutMs: limit, ...(job.last ? { lastProgress: job.last } : {}) };
  return job.msg.type === 'run' ? new PoolError(m, code, { ...jobOf(job), ...fields })
    : new TessellationError(m, code, fields);
}

/**
 * A worker's error for `job`, by its code: the part's (a TessellationError), or the job's or request's own: a
 * MeshJudgeError or AreaOracleError as itself (a thread's wiring, which its caller stops on), else a PoolError, the
 * code of what was thrown in its `thrownCode`.
 */
function errorOf(msg: Extract<FromWorker, { type: 'error' }>, job: Job): Error {
  const fields = { ...(msg.timeoutMs === undefined ? {} : { timeoutMs: msg.timeoutMs }),
    ...(job.last ? { lastProgress: job.last } : {}) };
  if (msg.code === 'trap' || msg.code === 'timeout' || msg.code === 'cpuTimeout') {
    return new TessellationError(msg.message, msg.code, fields);
  }
  const t = msg.code === 'jobFailed' ? msg.thrown : undefined;
  if (t?.class === 'MeshJudgeError' && Object.hasOwn(MESH_JUDGE_ERROR_WORDS, t.code)) {
    return new MeshJudgeError(t.code as MeshJudgeErrorCode);
  }
  if (t?.class === 'AreaOracleError' && Object.hasOwn(AREA_ORACLE_ERROR_WORDS, t.code)) {
    return new AreaOracleError(t.code as AreaOracleErrorCode);
  }
  return new PoolError(msg.message, msg.code, { ...jobOf(job), ...fields, ...(t ? { thrownCode: t.code } : {}) });
}
