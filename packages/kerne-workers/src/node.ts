// Node: the pool over worker_threads, or over child processes for backends whose crash must not end the caller.

import { fork } from 'node:child_process';
import type { Socket } from 'node:net';
import { Worker } from 'node:worker_threads';
import { KernePoolBase, type KernePoolOptions } from './pool.ts';
import type { BackendSpec, FromWorker, KerneWorker } from './protocol.ts';

export { DEFAULT_CPU_POLL_MS, DEFAULT_MAX_MEMORY_BYTES, DEFAULT_TIMEOUT_MS, defaultWorkers, KernePoolBase,
  type KernePoolOptions,
  PooledTessellator, raisedLimits,
  type RequestTimes, type RunOptions, type TessellateLimits } from './pool.ts';
export type { BackendSpec, JobSpec, KerneWorker, ModuleBuilds } from './protocol.ts';
export { NO_BACKEND, oracleHere, withOracleVersion } from './serve.ts';
export { poolCounter, poolTriage, TRIAGE_JOB_EXPORT, type TriageRunner } from './triage.ts';
export { PoolError, type PoolErrorCode, poolErrorIs, TessellationError } from '@ncotb/cad-scene';

const entry = new URL('./worker.node.ts', import.meta.url);
const processEntry = new URL('./worker.process.ts', import.meta.url);

/** The process's flags a worker takes, found once (by `workerFlags`) where Node refused them all together. */
let workerArgv: string[] | undefined;

/** The flags workers were started with, where they had to be passed (under --input-type); else undefined. */
export const workerArgvUsed = (): readonly string[] | undefined => workerArgv;

/**
 * Of `flags`, those Node takes for a worker: each tried alone on an empty worker, kept unless its construction throws
 * ERR_WORKER_INVALID_EXEC_ARGV (the code, not the message, which names the flags only in words).
 */
export function workerFlags(flags: readonly string[]): string[] {
  return flags.filter((flag) => {
    try {
      void new Worker('', { eval: true, execArgv: [flag] }).terminate();
      return true;
    } catch (e) {
      if ((e as { code?: string }).code === 'ERR_WORKER_INVALID_EXEC_ARGV') return false;
      throw e;
    }
  });
}

/**
 * The process's flags without its own entry: --input-type, and the code -e, --eval, -p or --print gives (a flag and
 * its argument, or one `--eval=...`), which aren't a worker's.
 */
export function withoutEntry(argv: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--input-type') || /^--(eval|print)=/.test(a)) continue;
    if (a === '-e' || a === '--eval' || a === '-p' || a === '--print') { i++; continue; }
    out.push(a);
  }
  return out;
}

/**
 * A worker on the entry. Workers inherit the process's flags, but --input-type (for `node -e`) makes a file entry
 * fail, so with it the flags are passed explicitly, without the process's entry; Node then rejects process-wide
 * flags it would otherwise drop (such as --max-old-space-size), so where it does, the flags it takes are found once
 * by trying each.
 */
function startWorker(): Worker {
  if (!process.execArgv.some((a) => a.startsWith('--input-type'))) return new Worker(entry);
  if (workerArgv) return new Worker(entry, { execArgv: workerArgv });
  const execArgv = withoutEntry(process.execArgv);
  try {
    const w = new Worker(entry, { execArgv });
    workerArgv = execArgv;
    return w;
  } catch (e) {
    if ((e as { code?: string }).code !== 'ERR_WORKER_INVALID_EXEC_ARGV') throw e;
    workerArgv = workerFlags(execArgv);
    return new Worker(entry, { execArgv: workerArgv });
  }
}

/**
 * Starts a worker thread on this package's worker.node.ts: KernePool's spawn here for isolation 'thread'. Its
 * exit is reported to onError, with its exit code, unless an error or terminate came first.
 */
export function spawnNodeWorker(): KerneWorker {
  const w = startWorker();
  let failed = false;
  const handle: KerneWorker = {
    post: (msg) => w.postMessage(msg),
    onMessage: (cb) => void w.on('message', cb),
    onError: (cb) => {
      w.on('error', (e) => { failed = true; cb(e); });
      w.on('exit', (code) => { if (!failed) cb(new Error(`worker exited with code ${code}`), { exitCode: code }); });
    },
    terminate: () => { failed = true; void w.terminate(); },
    ref: () => w.ref(),
    unref: () => w.unref(),
    cpuUsageMs: async () => {
      const u = await w.cpuUsage();
      return (u.user + u.system) / 1000;
    },
  };
  return handle;
}

/**
 * A reader of a child's CPU reports (Float64 milliseconds, 8 bytes each, worker.process.ts): given each chunk as it
 * comes, the latest whole reading in it, or undefined where none ended in it. A chunk may end inside a reading, whose
 * rest comes with the next, and may hold several.
 */
export function cpuReader(): (chunk: Uint8Array) => number | undefined {
  let partial = Buffer.alloc(0);
  return (chunk) => {
    const all = Buffer.concat([partial, chunk]);
    const whole = all.length - (all.length % 8);
    partial = Buffer.from(all.subarray(whole));
    return whole >= 8 ? all.readDoubleLE(whole - 8) : undefined;
  };
}

/**
 * A worker in a child process: a crash in it (a native backend's segfault or abort) ends the child, not the caller,
 * and the pool sees the worker lost; terminating it is SIGKILL, which stops it inside native code too. The child
 * takes the process's flags without its entry (fork's default would pass --input-type and `-e`'s code on). Its CPU
 * time is the process's, as a helper thread in it reports on fd 3 (worker.process.ts), the latest reading.
 */
export function spawnProcessWorker(): KerneWorker {
  const c = fork(processEntry, [], { serialization: 'advanced', execArgv: withoutEntry(process.execArgv),
    stdio: ['ignore', 'inherit', 'inherit', 'pipe', 'ipc'] });
  let failed = false;
  let exited = false;
  let cpu: number | undefined;
  const waiting: { resolve: (ms: number) => void; reject: (e: Error) => void }[] = [];
  const reports = c.stdio[3] as Socket;
  const latest = cpuReader();
  reports.on('data', (d: Buffer) => {
    const ms = latest(d);
    if (ms === undefined) return;
    cpu = ms;
    for (const w of waiting.splice(0)) w.resolve(ms);
  });
  reports.on('error', () => {});
  c.on('exit', () => {
    exited = true;
    for (const w of waiting.splice(0)) w.reject(new Error('worker process exited'));
  });
  const handle: KerneWorker = {
    post: (msg) => void c.send(msg),
    onMessage: (cb) => void c.on('message', (msg) => cb(msg as FromWorker)),
    onError: (cb) => {
      c.on('error', (e) => { if (!failed) { failed = true; cb(e); } });
      c.on('exit', (code, signal) => {
        if (failed) return;
        failed = true;
        cb(new Error(`worker process exited with ${signal ?? `code ${code}`}`),
          signal !== null ? { signal } : code !== null ? { exitCode: code } : {});
      });
    },
    terminate: () => { failed = true; c.kill('SIGKILL'); },
    // The IPC channel and the reports' pipe hold the process open apart from the child itself.
    ref: () => { c.ref(); c.channel?.ref(); reports.ref(); },
    unref: () => { c.unref(); c.channel?.unref(); reports.unref(); },
    cpuUsageMs: () => (exited ? Promise.reject(new Error('worker process exited'))
      : cpu !== undefined ? Promise.resolve(cpu) : new Promise((resolve, reject) => waiting.push({ resolve, reject }))),
  };
  return handle;
}

/** Where a Node pool's workers run: worker threads, child processes, or as the backend asks ('auto'). */
export type Isolation = 'thread' | 'process' | 'auto';

/** KernePool's options in Node: the platform's, and where its workers run. */
export interface NodePoolOptions extends KernePoolOptions {
  /**
   * Where the workers run, unless `spawn` gives them: 'thread' (worker_threads), 'process' (child processes,
   * spawnProcessWorker: a native crash ends only its child), or 'auto' (the default): as the backend's module asks
   * through its optional export `workerIsolation(options)` (tess-kerne's says 'process' where it will run natively),
   * else threads.
   */
  isolation?: Isolation;
  /**
   * Recycle a worker process once its backend reports more memory than this after a part or a job, in place of
   * `maxMemoryBytes`: a native backend there reports the process's resident memory (cad-scene's workerProcessRss).
   * 0: never. Default `PROCESS_MEMORY_LIMIT`.
   */
  maxProcessMemoryBytes?: number;
}

/**
 * maxProcessMemoryBytes's default, 1 GiB: a fresh worker process holds about 0.1 GiB and keeps most of what its largest
 * part needed (SMLib natively several GiB), so this recycles a worker only after a large part. A worker can still pass
 * it during a part, by as much as that part needs (the package's dev notes: each native backend's measured peaks).
 */
export const PROCESS_MEMORY_LIMIT = 2 ** 30;

/**
 * What `backend` asks for: its module's `workerIsolation(backend.options)` where it exports one and answers
 * 'process', else 'thread' (also for a pool without a backend, and where the module can't be imported here, whose
 * worker then fails to load it and says why).
 */
export async function isolationOf(backend: BackendSpec | undefined): Promise<'thread' | 'process'> {
  if (!backend) return 'thread';
  let m: { workerIsolation?: unknown };
  try {
    m = await import(backend.module) as { workerIsolation?: unknown };
  } catch {
    return 'thread';
  }
  return typeof m.workerIsolation === 'function' && m.workerIsolation(backend.options) === 'process' ? 'process'
    : 'thread';
}

/**
 * A pool of workers, running `opts.backend` and jobs: on worker threads or child processes as `opts.isolation`
 * says, unless `opts.spawn` gives others.
 */
export class KernePool extends KernePoolBase {
  private readonly isolationAsked: Isolation;
  private readonly backendSpec: BackendSpec | undefined;
  private chosen: 'thread' | 'process' | undefined;
  private choosing: Promise<void> | undefined;
  private readonly maxProcessMemory: number;

  constructor(opts: NodePoolOptions = {}) {
    const box: { pool?: KernePool } = {};
    super(opts.spawn ?? (() => (box.pool!.chosen === 'process' ? spawnProcessWorker() : spawnNodeWorker())), opts);
    box.pool = this;
    this.isolationAsked = opts.spawn ? 'thread' : opts.isolation ?? 'auto';
    this.backendSpec = opts.backend;
    this.maxProcessMemory = opts.maxProcessMemoryBytes ?? PROCESS_MEMORY_LIMIT;
    if (!opts.spawn && this.isolationAsked !== 'auto') this.chosen = this.isolationAsked;
  }

  protected memoryLimit(): number {
    return this.chosen === 'process' ? this.maxProcessMemory : super.memoryLimit();
  }

  /** Where the workers run, once init has decided (undefined with a `spawn` of the caller's, or before). */
  get isolation(): 'thread' | 'process' | undefined {
    return this.chosen;
  }

  init(): Promise<void> {
    if (this.chosen !== undefined || this.isolationAsked !== 'auto') return super.init();
    this.choosing ??= isolationOf(this.backendSpec).then((c) => { this.chosen = c; });
    return this.choosing.then(() => super.init());
  }
}
