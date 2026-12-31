// The calling side of the triage job (triage-job.ts): a cad-scene Triage running it in a pool's workers.

import type { CountExpected, TriageInput, TriageOutput, WorkMeter } from '@ncotb/cad-scene';
import type { JobSpec } from './protocol.ts';

/** The triage job's function, as JobSpec's `export`. */
export const TRIAGE_JOB_EXPORT = 'triageJob';

/** What poolTriage runs its job on: a pool (KernePoolBase), or anything that runs jobs as it does. */
export interface TriageRunner {
  /** Runs `job` on `input` in a worker (KernePoolBase's run). */
  run<T>(job: JobSpec, input: unknown, opts?: { meter?: WorkMeter; timeoutMs?: number; cpuTimeoutMs?: number }):
    Promise<T>;
  /** Its requests' limit on wall time (ms, 0 none), which a triage runs under too. */
  readonly timeoutMs?: number;
  /** Its requests' limit on CPU time (ms, 0 none), which a triage runs under too. */
  readonly cpuTimeoutMs?: number;
}

/**
 * A Triage (tessellateScene's and FallbackTessellator's `triage`) running the triage job in `pool`'s workers under
 * the pool's limits; `module` the specifier the workers import triage-job.ts by (`@ncotb/kerne-workers/triage-job`
 * resolved, or the key a bundled worker entry gives it). The input (the part's model, its records, the target) is
 * copied to the worker, not transferred: the caller keeps the records, which a failed job would lose. Its errors are
 * the pool's PoolErrors ('jobFailed' where triage threw, 'timeout', 'cpuTimeout', 'workerLost', 'disposed').
 */
export function poolTriage(pool: TriageRunner, module: string): (input: TriageInput) => Promise<TriageOutput> {
  const job = { module, export: TRIAGE_JOB_EXPORT };
  return (input) => pool.run<TriageOutput>(job, input, { ...(pool.timeoutMs ? { timeoutMs: pool.timeoutMs } : {}),
    ...(pool.cpuTimeoutMs ? { cpuTimeoutMs: pool.cpuTimeoutMs } : {}) });
}

/**
 * A CountExpected (tessellateScene's `countExpected`) running tess-kerne's expected-counts job (its
 * EXPECTED_COUNTS_JOB: `{ module: '@ncotb/tess-kerne', export: 'expectedCountsJob' }`, or `job`, the key a bundled
 * worker entry gives it) in `pool`'s workers under the pool's limits, which the counting doesn't raise. Its errors are
 * the pool's PoolErrors, as poolTriage's.
 */
export function poolCounter(pool: TriageRunner, job: JobSpec = { module: '@ncotb/tess-kerne',
  export: 'expectedCountsJob' }): CountExpected {
  return (req) => pool.run(job, req, { ...(pool.timeoutMs ? { timeoutMs: pool.timeoutMs } : {}),
    ...(pool.cpuTimeoutMs ? { cpuTimeoutMs: pool.cpuTimeoutMs } : {}) });
}
