// A check for runner.test.ts: each file's job says how long it takes, whether it throws, whether its process dies,
// whether it hangs (always, or the first time: once its marker file exists, it doesn't), a file to note each try of it
// in, and one to note its start and end in (`+path`, `-path`); `busy` keeps the process busy without yielding for `ms`,
// saying where it is every `every` ms through its context's progress, then hangs where `hang`. A hang lasts HANG_MS,
// then throws: one the watchdog doesn't kill (a watchdog broken or not armed) fails its test instead of hanging it,
// since a child the runner waits on keeps the test's process alive past its timeout. Each result carries the
// meshing workers its process's setup was given. FIXTURE_EXIT_HANG=1 blocks the process's exit forever (a futex wait,
// as Node's exit can hang). FIXTURE_SETUP=pool makes setup start a pool of kerne-workers' fake backend whose init
// throws (through runner.ts's initAll, as a check's setup does), FIXTURE_SETUP=once:<file> the same in the one child
// that creates the file; FIXTURE_SETUP=exit makes setup end the process. It declares one pool of jobs with
// FIXTURE_POOL_WORKERS workers (default none), for the budget's estimate; setup starts none.
import fs from 'node:fs';
import { initAll, type FileCheck } from '../corpus_checks/runner.ts';
import { KernePool, PooledTessellator } from '../packages/kerne-workers/src/node.ts';

if (process.env.FIXTURE_EXIT_HANG === '1') {
  process.on('exit', () => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); });
}
let setups = 0, seq = 0, workers = -1;
/** A hang's length: far past runner.test.ts's watchdog times, well within its tests' timeouts. */
const HANG_MS = 15_000;
const hang = () => new Promise((_r, reject) => setTimeout(() => reject(new Error('a hang not killed')), HANG_MS));
type Job = { ms: number; fail?: 'throw' | 'crash' | 'hang'; hangOnce?: string; tries?: string; spans?: string;
  busy?: { ms: number; every: number; hang?: boolean } };
export const check: FileCheck<Job, { path: string; pid: number; setups: number; seq: number; workers: number }> = {
  pools: () => [{ workers: Number(process.env.FIXTURE_POOL_WORKERS ?? 0) }],
  async setup({ meshWorkers }) {
    setups++;
    workers = meshWorkers;
    if (process.env.FIXTURE_SETUP === 'exit') process.exit(4);
    const once = process.env.FIXTURE_SETUP?.match(/^once:(.*)/)?.[1];
    const first = once !== undefined && (() => {
      try { fs.writeFileSync(once, '', { flag: 'wx' }); return true; } catch { return false; }
    })();
    if (process.env.FIXTURE_SETUP === 'pool' || first) {
      const pool = new PooledTessellator(new KernePool({ backend: { module: import.meta.resolve(
        '../packages/kerne-workers/test/fake-backend.ts'), export: 'FakeTessellator', options: { fail: true } },
        workers: 1 }));
      try {
        await initAll({ 'fake (kerne-workers)': pool });
      } finally {
        pool.dispose();
      }
    }
  },
  async file(path, job, ctx) {
    if (job.tries) fs.appendFileSync(job.tries, `${path}\n`);
    if (job.spans) fs.appendFileSync(job.spans, `+${path}\n`);
    if (job.busy) {
      const t0 = Date.now();
      for (let k = 1; Date.now() - t0 < job.busy.ms; k++) {
        while (Date.now() - t0 < Math.min(job.busy.ms, k * job.busy.every)) { /* busy */ }
        ctx.progress(`${path} step ${k}`);
      }
      if (job.busy.hang) await hang();
    }
    await new Promise((r) => setTimeout(r, job.ms));
    if (job.spans) fs.appendFileSync(job.spans, `-${path}\n`);
    if (job.fail === 'throw') throw new Error(`thrown for ${path}`);
    if (job.fail === 'crash') process.exit(3);
    if (job.fail === 'hang') await hang();
    if (job.hangOnce && !fs.existsSync(job.hangOnce)) {
      fs.writeFileSync(job.hangOnce, '');
      await hang();
    }
    return { path, pid: process.pid, setups, seq: seq++, workers };
  },
};
