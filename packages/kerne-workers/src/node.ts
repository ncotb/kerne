// Node: the pool over worker_threads, or over child processes for backends whose crash must not end the caller.

import { fork } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { KernePoolBase, type KernePoolOptions } from './pool.ts';
import type { FromWorker, KerneWorker } from './protocol.ts';

export { DEFAULT_CPU_POLL_MS, DEFAULT_TIMEOUT_MS, defaultWorkers, KernePoolBase, type KernePoolOptions,
  PooledTessellator,
  type RequestTimes, type RunOptions } from './pool.ts';
export type { BackendSpec, JobSpec, KerneWorker } from './protocol.ts';
export { NO_BACKEND } from './serve.ts';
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

export function spawnNodeWorker(): KerneWorker {
  const w = startWorker();
  let failed = false;
  const handle: KerneWorker = {
    post: (msg) => w.postMessage(msg),
    onMessage: (cb) => void w.on('message', cb),
    onError: (cb) => {
      w.on('error', (e) => { failed = true; cb(e); });
      w.on('exit', (code) => { if (!failed) cb(new Error(`worker exited with code ${code}`)); });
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
 * A worker in a child process: a crash in it (a native backend's segfault or abort) ends the child, not the caller,
 * and the pool sees the worker lost; terminating it is SIGKILL, which stops it inside native code too. The child
 * takes the process's flags without its entry (fork's default would pass --input-type and `-e`'s code on). It reads
 * no CPU time from outside, so a CPU limit applies only at the progress the backend reports.
 */
export function spawnProcessWorker(): KerneWorker {
  const c = fork(processEntry, [], { serialization: 'advanced', execArgv: withoutEntry(process.execArgv),
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  let failed = false;
  const handle: KerneWorker = {
    post: (msg) => void c.send(msg),
    onMessage: (cb) => void c.on('message', (msg) => cb(msg as FromWorker)),
    onError: (cb) => {
      c.on('error', (e) => { if (!failed) { failed = true; cb(e); } });
      c.on('exit', (code, signal) => {
        if (!failed) { failed = true; cb(new Error(`worker process exited with ${signal ?? `code ${code}`}`)); }
      });
    },
    terminate: () => { failed = true; c.kill('SIGKILL'); },
    // The IPC channel holds the process open apart from the child itself.
    ref: () => { c.ref(); c.channel?.ref(); },
    unref: () => { c.unref(); c.channel?.unref(); },
  };
  return handle;
}

/** A pool of workers, worker_threads unless `opts.spawn` gives others, running `opts.backend` and jobs. */
export class KernePool extends KernePoolBase {
  constructor(opts: KernePoolOptions = {}) {
    super(opts.spawn ?? spawnNodeWorker, opts);
  }
}
