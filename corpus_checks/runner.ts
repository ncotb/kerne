// Several corpus files at once within a check: persistent child processes (runner-child.ts), each loading the check's
// module once and running its per-file function on the files it's given; the results come back to the check's main
// process, which gets them strictly in file order, so its log is the same however many children run. A check module
// exports `check` (a FileCheck) and runs its own main only when run directly (`import.meta.main`).
//
// The largest files are handed out first, so the slowest start early and the rest fill in around them (the log is
// the same: results still go to the check in file order). Within a memory budget (MEM_BUDGET GiB, default 24): a file
// starts only while the files running, each estimated at MEM_FACTOR (default 15) x its size (a gzipped file's
// uncompressed), plus each child's estimate, stay within it, else the largest that fits starts, or none until one
// ends; a file alone always starts. Largest first alone started the six largest files together, two copies of one
// 271 MB model among them: 17-19 GiB in the first minute, though no child passed 6 GiB. A child's estimate is its own
// memory (MEM_CHILD_BASE GiB, default 0.5) and its pools' workers, which the check declares (FileCheck's `pools`):
// a native backend's worker is a process of its own, outside the child (NATIVE_WORKER_MEMORY), a WebAssembly
// backend's or a pool of jobs' a thread in it (THREAD_WORKER_MEMORY). A check that starts a pool without declaring it
// leaves its workers out of the budget (test/runner.test.ts refuses that).
//
// The machine is divided so no thread waits for a core: CHILDREN children, each with MESH_WORKERS meshing workers of
// its own (default: what's left of the threads but one, shared out). CHILDREN defaults to a third of the hardware
// threads (more gain little: the files' main-thread work and the largest parts set the time), and to no more than fit
// in memory: for a check that declares its pools, as many as fit in the budget at their estimate with room for the
// largest file's; else at CHILD_MEMORY each in the host's memory. A part can still take longer than with one check
// alone: an Apple M4's 10 cores include 6 efficiency cores, slower than the 4 a lone meshing worker would get
// (bug24024_slow_import.stp's largest part took 29 s in one run, 64 s in another). So timeouts need room: the pool's
// default 120 s, not less (that part timed out at 60 s). CHILDREN=0 runs every file in the main process (for
// debugging and timing).
//
// A check that meshes in its own process, if at all (no worker pool: `inProcess`), gets a child per thread but one
// instead, as memory allows at its `childMemory` each, and no meshing workers: a third of the threads would leave the
// rest idle.
//
// Watchdogs: a child can hang in Node's own exit (its main thread blocked in a futex with most of its threads gone,
// after its last result), so one that hasn't exited EXIT_GRACE_MS (default 30 s) after its final stats is killed; and
// one silent on a file for IDLE_MS (default 5 minutes; 0 none) is killed and the file given once more to a new child (a
// second time, the file fails), each kill logged on standard error. A check whose file takes long says it's alive
// through its context's `progress` (each call restarts the idle clock, and a kill names the last thing it said: where
// it was). The messages arrive while the child is busy: a send writes to the channel at once. A check's header says
// its IDLE_MS (corpus.ts's idleLine); a log that needs another sets it in its `logs` entry.
//
// A child whose setup fails (a backend that won't start), or that ends before it's ready, fails the run: the other
// children are killed and runFiles rejects naming the error, so a check never reports a run in which no file ran as
// if it were clean.
import { fork, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { usableMemory } from '../scripts/host.ts';
import { PROCESS_MEMORY_LIMIT } from '../packages/kerne-workers/src/node.ts';
import { idleMs as idleMsOf, shortName } from './corpus.ts';
import { type BuiltBackend, type RunAs, workerProcesses } from './run_as.ts';

/** A check's per-file part, run in the children. */
export interface FileCheck<J, R> {
  /** Once per process, before its first file: `meshWorkers` the meshing workers it may use. */
  setup?(ctx: { meshWorkers: number; args: string[] }): Promise<void>;
  /**
   * One file: its job (what the main process gives with it) in, plain results out (structured-clone types);
   * `ctx.progress` to say where it is in a long file.
   */
  file(path: string, job: J, ctx: FileContext): Promise<R>;
  /** Once per process, after its last file. */
  teardown?(): void | Promise<void>;
  /** Meshes in its own process if at all, with no worker pool: a child per thread but one (division). */
  inProcess?: boolean;
  /** The memory a child is given room for (default CHILD_MEMORY), from its peak over the corpus. */
  childMemory?: number;
  /**
   * The pools its setup starts in each child, given the `meshWorkers` setup is given: for the memory budget, which
   * counts their workers (above). Every check that starts a pool declares it, its workers as setup computes them.
   */
  pools?(meshWorkers: number): ChildPool[];
}

/**
 * A pool a check starts in each child: its backend's package (none for a pool of jobs: healing, tidying), the
 * options it gives the backend where they set its build (`runAs`; by default RUN_AS's), and its workers.
 */
export interface ChildPool {
  /** The backend's package; none for a pool of jobs. */
  backend?: BuiltBackend;
  /** The backend's build, where the pool asks one (else RUN_AS's, else each backend's default). */
  options?: { runAs?: RunAs };
  /** The pool's workers. */
  workers: number;
}

/**
 * The most one part raises a native backend's worker process's memory over what it held at the part's start, over the
 * corpus's largest parts (kerne-workers' docs/dev-notes.md, its table of native workers' memory), rounded up to a
 * quarter GiB; SMLib's room for the larger rise a healed coverage run measured from a worker near a fresh one's memory
 * (the same notes).
 */
export const NATIVE_PART_RISE: Readonly<Record<BuiltBackend, number>> = {
  'tess-kerne': 0.75 * 2 ** 30, 'kerne-smlib': 5 * 2 ** 30, 'kerne-occt': 0.75 * 2 ** 30,
};

/**
 * Bytes a native backend's worker process is given room for (it runs outside the child, so the child's own memory
 * doesn't hold it): the pool replaces a worker process past PROCESS_MEMORY_LIMIT (no check sets the pool's
 * maxProcessMemoryBytes), but only after a part, so one can reach the limit plus its backend's NATIVE_PART_RISE.
 */
export const NATIVE_WORKER_MEMORY: Readonly<Record<BuiltBackend, number>> = {
  'tess-kerne': PROCESS_MEMORY_LIMIT + NATIVE_PART_RISE['tess-kerne'],
  'kerne-smlib': PROCESS_MEMORY_LIMIT + NATIVE_PART_RISE['kerne-smlib'],
  'kerne-occt': PROCESS_MEMORY_LIMIT + NATIVE_PART_RISE['kerne-occt'],
};

/**
 * Bytes a worker thread is given room for in its child (a WebAssembly backend's, recycled once its memory passes the
 * pool's maxMemoryBytes, or a pool of jobs'), beyond the child's own memory.
 */
export const THREAD_WORKER_MEMORY = 0.5 * 2 ** 30;

/** The bytes a child's pools' workers are given room for (above), and each pool's share. */
export function workerMemory(pools: readonly ChildPool[], processes: (p: ChildPool) => boolean = (p) =>
  p.backend !== undefined && workerProcesses(p.backend, p.options)): { bytes: number; each: { pool: ChildPool;
  native: boolean; bytes: number }[] } {
  const each = pools.map((pool) => {
    const native = processes(pool);
    const each = native ? NATIVE_WORKER_MEMORY[pool.backend!] : THREAD_WORKER_MEMORY;
    return { pool, native, bytes: pool.workers * each };
  });
  return { bytes: each.reduce((n, e) => n + e.bytes, 0), each };
}

/** What a check's file is given: `progress(what)` restarts the child's idle clock, `what` named if it's killed. */
export interface FileContext {
  progress(what: string): void;
}

/**
 * importStep's options that tell the idle clock where a file's import is (its phase, and healing's part and step), so
 * a long import, healing a large part for minutes, isn't taken for a hung child.
 */
export function importProgress(ctx: FileContext): { onProgress(p: { phase: string; done?: number; total?: number;
  detail?: string }): void } {
  return { onProgress: (p) => ctx.progress(`${p.phase}${p.done !== undefined ? ` ${p.done}/${p.total}` : ''}`
    + `${p.detail ? `: ${p.detail}` : ''}`) };
}

/**
 * The memory a child is given room for: roundtrip_corpus's children, the heaviest, peak at 2-3 GiB but for its largest
 * file (5.75 GiB), and 9 of them used at most 21 GiB together.
 */
export const CHILD_MEMORY = 4 * 2 ** 30;

/** The memory budget's terms (above), from MEM_BUDGET, MEM_FACTOR and MEM_CHILD_BASE: bytes, and the factor. */
export function memoryBudget(): { budget: number; factor: number; childBase: number } {
  return { budget: Number(process.env.MEM_BUDGET ?? 24) * 2 ** 30, factor: Number(process.env.MEM_FACTOR ?? 15),
    childBase: Number(process.env.MEM_CHILD_BASE ?? 0.5) * 2 ** 30 };
}

/**
 * A file's size for the budget: a gzip file's uncompressed size (its trailer's, which is modulo 2^32: the larger of
 * it and the compressed size), else the file's; a path that isn't a file 0.
 */
export function uncompressedSize(p: string): number {
  let fd: number | undefined;
  try {
    const size = fs.statSync(p).size;
    if (size < 18) return size;
    fd = fs.openSync(p, 'r');
    const head = Buffer.alloc(2), tail = Buffer.alloc(4);
    fs.readSync(fd, head, 0, 2, 0);
    if (head[0] !== 0x1f || head[1] !== 0x8b) return size;
    fs.readSync(fd, tail, 0, 4, size - 4);
    return Math.max(size, tail.readUInt32LE(0));
  } catch {
    return 0;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * The next file to start (its position in `queue`, file indices largest first), or -1 for none: the first whose
 * estimate fits in what the budget leaves after `inFlight` (the running files' estimates, bytes) and the children's
 * (`childBase` each: a child's estimate, Division's `childBytes`), any file where nothing runs.
 */
export function admit(queue: readonly number[], estimate: (file: number) => number, inFlight: number, running: number,
  children: number, terms: { budget: number; childBase: number }): number {
  if (!queue.length) return -1;
  if (running === 0) return 0;
  const room = terms.budget - children * terms.childBase - inFlight;
  return queue.findIndex((f) => estimate(f) <= room);
}

/** How long (ms) a child that has sent its final stats may take to exit before it's killed (EXIT_GRACE_MS). */
const exitGrace = () => Number(process.env.EXIT_GRACE_MS ?? 30_000);

/** How the machine is divided: the children, each one's meshing workers, and each one's estimate (bytes). */
export interface Division {
  children: number;
  meshWorkers: number;
  /** A child's estimate for the budget: MEM_CHILD_BASE and its declared pools' workers (workerMemory). */
  childBytes: number;
  /**
   * For a check that declares its pools: whether the children's estimates and the largest file's fit in the budget
   * and the host's memory (false: none fits, even one child, or CHILDREN asks more than fit).
   */
  fits?: boolean;
}

/**
 * How the machine is divided (above): `threads` and `memory` (bytes) the host's, by default this one's; `kind` the
 * check's (FileCheck's `inProcess`, `childMemory`, `pools`); `largest` the largest file's estimate (bytes), which
 * the budget keeps room for beside the children of a check that declares its pools; `terms` the budget's.
 */
export function division(threads = os.availableParallelism(), memory = usableMemory(),
  kind: Pick<FileCheck<unknown, unknown>, 'inProcess' | 'childMemory' | 'pools'> = {}, largest = 0,
  terms = memoryBudget(), processes?: (p: ChildPool) => boolean): Division {
  const room = Math.floor(memory / (kind.childMemory ?? CHILD_MEMORY));
  const meshWorkersOf = (children: number) => Number(process.env.MESH_WORKERS ?? Math.max(1,
    Math.floor((threads - 1 - Math.max(1, children)) / Math.max(1, children))));
  const childBytes = (meshWorkers: number) => terms.childBase
    + (kind.pools ? workerMemory(kind.pools(meshWorkers), processes).bytes : 0);
  if (kind.inProcess) {
    const children = Math.max(0, Number(process.env.CHILDREN ?? Math.max(1, Math.min(threads - 1, room))));
    return { children, meshWorkers: 0, childBytes: childBytes(0) };
  }
  const pinned = process.env.CHILDREN !== undefined;
  if (!kind.pools) {
    const children = Math.max(0, Number(process.env.CHILDREN ?? Math.max(1, Math.min(Math.floor(threads / 3), room))));
    const meshWorkers = meshWorkersOf(children);
    return { children, meshWorkers, childBytes: childBytes(meshWorkers) };
  }
  // (Declared pools: each child's meshing workers those of a third of the threads, held as the count falls, since
  // workers recomputed for fewer children would keep the total near the threads' and so never fit; then the most
  // children whose estimates and the largest file's fit in the budget and the host's memory, or one, said not to fit.)
  const cap = Math.min(terms.budget, memory);
  const most = Math.max(1, Math.floor(threads / 3));
  const meshWorkers = pinned ? meshWorkersOf(Number(process.env.CHILDREN)) : meshWorkersOf(most);
  const each = childBytes(meshWorkers);
  let children = most;
  while (children > 1 && children * each + largest > cap) children--;
  if (pinned) children = Math.max(0, Number(process.env.CHILDREN));
  return { children, meshWorkers, childBytes: each, fits: Math.max(1, children) * each + largest <= cap };
}

/** A child's estimate in words, for the runner's line: its own memory, each pool's workers, where they don't fit. */
export function childWords(kind: Pick<FileCheck<unknown, unknown>, 'pools'>, d: Division,
  terms: { childBase: number }, processes?: (p: ChildPool) => boolean): string {
  const gib = (n: number) => (n / 2 ** 30).toFixed(2);
  const pools = workerMemory(kind.pools?.(d.meshWorkers) ?? [], processes).each.map((e) =>
    `${e.pool.backend ?? 'jobs'} `
    + `${e.native ? 'native' : 'threads'} ${e.pool.workers} x ${gib(e.bytes / Math.max(1, e.pool.workers))}`);
  return `a child estimated at ${gib(d.childBytes)} GiB (${gib(terms.childBase)} its own`
    + `${kind.pools ? pools.length ? `, its workers ${pools.join(', ')}` : ', no workers' : ', its pools undeclared'})`
    + `${d.fits === false ? `; ${d.children} of them and the largest file don't fit the budget or the host's memory`
      : ''}`;
}

/**
 * Every pool's init together (a check's setup); any that fail reject as one error naming each by its key, once all
 * have settled: "backend init failed: <key>: <its error>; ...".
 */
export async function initAll(pools: Record<string, { init(): Promise<unknown> }>): Promise<void> {
  const names = Object.keys(pools);
  const rs = await Promise.allSettled(names.map((k) => pools[k]!.init()));
  const bad = rs.flatMap((r, i) => (r.status === 'rejected' ? [`${names[i]}: ${(r.reason as Error)?.message
    ?? String(r.reason)}`] : []));
  if (bad.length) throw new Error(`backend init failed: ${bad.join('; ')}`);
}

/**
 * Runs `check` (exported by the module at `moduleUrl`, the caller's `import.meta.url`) over the files, each with its
 * job, and gives `merge` each file's result (or the error it threw, or its child's crash) in file order; returns how
 * the machine was divided, and how many files waited for room in the budget (`waited`). `args` are
 * given to setup (the check's command line, so children read it as the main process does). A file that threw or
 * crashed is the check's failure, not a finding (a check catches what the data does to it): when the files are done,
 * those are named on standard error and the process's exit code set to 1, so a run in which files didn't run is never
 * taken for a clean one.
 */
export async function runFiles<J, R>(moduleUrl: string, check: FileCheck<J, R>, files: { path: string; job: J }[],
  args: string[], merge: (path: string, r: { result: R } | { error: string }) => void):
  Promise<Division & { waited: number }> {
  const failed: string[] = [];
  const d = await runAll(moduleUrl, check, files, args, (path, r) => {
    if ('error' in r) failed.push(shortName(path));
    merge(path, r);
  });
  failedFiles(failed, files.length);
  return d;
}

/** Names the files that failed on standard error and sets the exit code to 1, if any did. */
export function failedFiles(failed: readonly string[], of: number): void {
  if (!failed.length) return;
  process.stderr.write(`${failed.length} of ${of} files failed (the check threw or its child crashed): `
    + `${failed.join(', ')}\n`);
  process.exitCode = 1;
}

async function runAll<J, R>(moduleUrl: string, check: FileCheck<J, R>, files: { path: string; job: J }[],
  args: string[], merge: (path: string, r: { result: R } | { error: string }) => void):
  Promise<Division & { waited: number }> {
  // The files' sizes, for the budget (a path that isn't a file counts as empty), and the division by them.
  const sizes = files.map((f) => uncompressedSize(f.path));
  const terms = memoryBudget(), estimate = (k: number) => terms.factor * sizes[k]!;
  const d = division(undefined, undefined, check, sizes.reduce((m, n) => Math.max(m, terms.factor * n), 0), terms);
  const { children, meshWorkers } = d;
  const peak = new Peak();
  if (children === 0) {
    await check.setup?.({ meshWorkers, args });
    for (const f of files) {
      process.stderr.write(`${shortName(f.path)}\n`);
      try {
        merge(f.path, { result: await check.file(f.path, f.job, { progress: () => {} }) });
      } catch (e) {
        merge(f.path, { error: (e as Error).stack ?? String(e) });
      }
    }
    await check.teardown?.();
    peak.note(process.resourceUsage().maxRSS * 1024, files.at(-1)?.path);
    peak.report(children, meshWorkers);
    return { ...d, waited: 0 };
  }
  const done: ({ result: R } | { error: string } | undefined)[] = new Array(files.length);
  let delivered = 0;
  // The files still to start, largest first, and the budget's state: the running files' estimates, children waiting
  // for room, files that waited.
  const queue = sizes.map((n, k) => [n, k] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map(([, k]) => k);
  let inFlight = 0, runningFiles = 0;
  const waiting: (() => void)[] = [];
  const held = new Set<number>();
  process.stderr.write(`runner: memory budget ${(terms.budget / 2 ** 30).toFixed(1)} GiB, a file estimated at `
    + `${terms.factor} x its uncompressed size, ${childWords(check, d, terms)}\n`);
  const idleMs = idleMsOf(), retried = new Set<number>();
  const deliver = () => {
    while (delivered < files.length && done[delivered]) {
      merge(files[delivered]!.path, done[delivered]!);
      done[delivered] = undefined as never;
      delivered++;
    }
  };
  const child = new URL('./runner-child.ts', import.meta.url).pathname;
  // A file's end frees its estimate; the children waiting for room try again (in the order they began waiting).
  const ended = (k: number) => { inFlight -= estimate(k), runningFiles--; };
  const wake = () => { for (const g of waiting.splice(0)) g(); };
  // A child's setup failing (or the child ending before it's ready) fails the run: no more files start, the other
  // children are killed, and runFiles rejects with this.
  let failure: Error | undefined;
  const live = new Set<ChildProcess>();
  const fail = (why: string) => {
    if (failure) return;
    failure = new Error(`runner: ${why}`);
    queue.splice(0);
    for (const c of live) c.kill('SIGKILL');
  };
  await new Promise<void>((resolve) => {
    let running = 0;
    const start = () => {
      const c: ChildProcess = fork(child, [moduleUrl, String(meshWorkers), ...args],
        { serialization: 'advanced', stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
      running++;
      live.add(c);
      let current = -1, idle: NodeJS.Timeout | undefined, killedIdle = false, said = '', ready = false;
      // The idle clock on the current file, restarted by each message.
      const arm = () => {
        clearTimeout(idle);
        if (idleMs <= 0 || current < 0) return;
        const file = current;
        idle = setTimeout(() => {
          process.stderr.write(`runner: killing a child silent for ${idleMs / 1000} s on `
            + `${shortName(files[file]!.path)}${said ? `, last at ${said}` : ''}`
            + `${retried.has(file) ? ' (its second try: it fails)' : ' (retrying it)'}\n`);
          killedIdle = true;
          c.kill('SIGKILL');
        }, idleMs);
      };
      const give = () => {
        if (!queue.length) { c.send({ type: 'end' }); return; }
        const at = admit(queue, estimate, inFlight, runningFiles, children, { budget: terms.budget,
          childBase: d.childBytes });
        // (A file waited when it was next in line and didn't fit; counted once.)
        if (at !== 0) held.add(queue[0]!);
        if (at < 0) {
          waiting.push(give);
          return;
        }
        current = queue.splice(at, 1)[0]!, said = '';
        inFlight += estimate(current), runningFiles++;
        process.stderr.write(`${shortName(files[current]!.path)}\n`);
        c.send({ type: 'file', path: files[current]!.path, job: files[current]!.job });
        arm();
      };
      c.on('message', (m: { type: 'ready' } | { type: 'stats'; maxRss: number } | { type: 'progress'; what: string }
        | { type: 'result'; result: R; maxRss: number } | { type: 'error'; error: string; maxRss: number }
        | { type: 'setupError'; error: string }) => {
        if (m.type === 'setupError') {
          fail(`a child's setup failed, so the run stopped: ${m.error}`);
          return;
        }
        if (m.type === 'ready') ready = true;
        if (m.type === 'progress') {
          said = m.what;
          arm();
          return;
        }
        clearTimeout(idle);
        if (m.type === 'stats') {
          peak.note(m.maxRss);
          const grace = exitGrace();
          setTimeout(() => {
            if (c.exitCode !== null || c.signalCode !== null) return;
            process.stderr.write(`runner: killing a child that hadn't exited ${grace / 1000} s after its last file\n`);
            c.kill('SIGKILL');
          }, grace).unref();
          return;
        }
        if (m.type !== 'ready') {
          peak.note(m.maxRss, files[current]!.path);
          done[current] = m.type === 'result' ? { result: m.result } : { error: m.error };
          ended(current);
          current = -1;
          deliver();
        }
        give();
        wake();
      });
      // ('close', not 'exit': by then every message the child sent has arrived, its setupError among them.)
      c.on('close', (code, signal) => {
        running--;
        live.delete(c);
        clearTimeout(idle);
        if (!ready) fail(`a child ended before it was ready (${signal ?? `exit ${code}`}), so the run stopped`);
        // A crash: its file failed (or, killed idle the first time, is given again); a new child takes the rest.
        if (current >= 0) {
          ended(current);
          if (killedIdle && !retried.has(current)) {
            retried.add(current);
            queue.unshift(current);
          } else {
            done[current] = { error: killedIdle ? `the child was silent for ${idleMs / 1000} s, twice`
              : `the child process ended (${signal ?? `exit ${code}`})` };
            deliver();
          }
          current = -1;
          if (queue.length) start();
          wake();
        }
        if (running === 0) resolve();
      });
    };
    for (let k = 0; k < Math.min(children, files.length); k++) start();
    if (!files.length) resolve();
  });
  if (failure) throw failure;
  deliver();
  if (held.size) process.stderr.write(`runner: ${held.size} files waited for room in the memory budget\n`);
  peak.report(children, meshWorkers);
  return { ...d, waited: held.size };
}

/** The largest peak resident memory of a process running files, and the file it rose to it on, for sizing CHILDREN. */
class Peak {
  bytes = 0;
  file: string | undefined;
  /** A process's peak so far, after `file` (a rise to a new peak is put down to it). */
  note(bytes: number, file?: string) {
    if (bytes > this.bytes) {
      this.bytes = bytes;
      if (file !== undefined) this.file = file;
    }
  }
  report(children: number, meshWorkers: number) {
    process.stderr.write(`runner: ${children ? `${children} children, ${meshWorkers} meshing workers each; a ` +
      `child's` : `in process, ${meshWorkers} meshing workers; the`} peak memory ` +
      `${(this.bytes / 2 ** 30).toFixed(2)} GiB${this.file ? ` (after ${shortName(this.file)})` : ''}\n`);
  }
}

/**
 * Adds a file's tallies (`delta`) into the totals (`target`, changed in place; returned, for leaves): numbers summed,
 * arrays of numbers of the same length added element by element, other arrays appended (rows, examples), maps by key
 * (added, or taken where new), objects field by field. Anything else (a string, a boolean) isn't a tally and throws:
 * a per-file result of additive tallies only, so files merge in any grouping. A list of numbers to append (times)
 * would be added element by element instead: keep such lists out, or merge them by hand.
 */
export function addInto<T>(target: T, delta: T): T {
  if (typeof target === 'number' && typeof delta === 'number') return (target + delta) as T;
  if (Array.isArray(target) && Array.isArray(delta)) {
    const numbers = (a: unknown[]) => a.length > 0 && a.every((x) => typeof x === 'number');
    if (numbers(target) && numbers(delta) && target.length === delta.length) {
      for (let k = 0; k < target.length; k++) target[k] = target[k] + delta[k];
    } else for (const x of delta) target.push(x);
    return target;
  }
  if (target instanceof Map && delta instanceof Map) {
    for (const [k, v] of delta) target.set(k, target.has(k) ? addInto(target.get(k), v) : v);
    return target;
  }
  if (target && delta && typeof target === 'object' && typeof delta === 'object' && !Array.isArray(target)
    && !Array.isArray(delta) && !(target instanceof Map) && !(delta instanceof Map)) {
    const t = target as Record<string, unknown>, d = delta as Record<string, unknown>;
    for (const k of Object.keys(d)) t[k] = k in t ? addInto(t[k], d[k]) : d[k];
    return target;
  }
  throw new Error(`addInto: ${JSON.stringify(target)} and ${JSON.stringify(delta)} aren't tallies`);
}
