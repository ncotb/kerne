// A result tidied (FallbackTessellator's before it's judged, tessellateScene's own after): a composite's faces from the
// fallback zipped where the join would leave them open (zipJoin), joined (joinResult), its sliver faces filled
// (fillResult), its solids' shells facing into the material turned over (orientResult), its records given the
// edges wound against another face's (recordAcross), and in tessellateScene's, its edges without an id given one
// (withEdgeIds). Its time grows with the
// part's, seconds on a large one, so with a pool it runs in the pool's workers under the pool's limits (a Tidier:
// poolTidier, tidyJob), and a part whose tidying fails or times out there fails; nothing tidies it on the calling
// thread instead. Without a pool, it runs on the calling thread.

import { openBrep, type BrepData } from '@ncotb/cad-brep';
import { composeResults } from './compose.ts';
import { AreaOracleError } from './area-oracle.ts';
import { PoolError, type TidyStep } from './errors.ts';
import { MeshJudgeError } from './mesh-judge.ts';
import { fillResult } from './fill.ts';
import { joinEdges, joinResult } from './join.ts';
import { orientResult } from './orient.ts';
import { recordAcross } from './records.ts';
import type { TessellationResult, WorkMeter } from './tessellator.ts';
import { zipJoin } from './zip.ts';

/** What tidyResult does to a result: each step on where true. */
export interface TidyOptions {
  /** The request's linear deflection. */
  deflection: number;
  /** The request's angular deflection, radians, for the mesh judge (MeshJudge.judge's `angle`). */
  angularDeflection?: number;
  /** Zip the fallback's faces (`taken`) where the join would leave them open (zipJoin). */
  zip: boolean;
  /** Join the open edges (joinResult). */
  join: boolean;
  /** Fill the sliver faces without triangles (fillResult). */
  fill: boolean;
  /** fillResult's byTolerance. */
  fillTolerance: boolean;
  /** Turn over shells facing into the material (orientResult). */
  orient: boolean;
  /** A composite's faces from the fallback (zipped where the join would leave them open); none, nothing zipped. */
  taken?: readonly number[];
  /** orientResult's `healed`: where the part's healing oriented its shells, the backend whose mesh is turned. */
  healed?: { backend: string };
  /** Also the join's report on the tidied result (joinEdges on it): its edges still open, and their culprits. */
  report?: boolean;
  /**
   * Give each of the tidied result's edges without an id one from the model's counter (withEdgeIds): set only on
   * tessellateScene's own tidy, the last a result passes through. A tidy before a composite is made must not, or
   * the primary's and the fallback's edges would take the same ids.
   */
  edgeIds?: boolean;
}

/** A tidied result, and the join's report on it where asked (TidyOptions.report). */
export interface Tidied {
  /** The tidied result. */
  result: TessellationResult;
  /**
   * With TidyOptions.report: the edges still open, by id, and for those not joined for one face's boundary, each
   * edge's id with that face's (Joined's `open` and `culprits`).
   */
  joined?: { open: number[]; culprits: [number, number][] };
}

/** `r` tidied, for model `d`; its records, where it has them, given the edges wound against another face's. */
export function tidyResult(d: BrepData, r: TessellationResult, o: TidyOptions): TessellationResult {
  const z = o.zip && o.taken ? zipJoin(d, r, o.deflection, new Set(o.taken)) : { result: r };
  const j = o.join ? joinResult(d, z.result, o.deflection, z.joined) : z.result;
  const a = o.angularDeflection !== undefined ? { angularDeflection: o.angularDeflection } : {};
  const f = o.fill ? fillResult(d, j, o.deflection, { byTolerance: o.fillTolerance, ...a }) : j;
  const t = o.orient ? orientResult(d, f, o.deflection, o.healed, o.angularDeflection) : f;
  const out = t.records ? { ...t, records: recordAcross(t.records, d, t) } : t;
  return o.edgeIds ? withEdgeIds(d, out) : out;
}

/**
 * `r` with each edge that has no id (one no model edge names: a bare surface's boundary, an edge a backend made)
 * given one from model `d`'s counter (cad-brep's `part.nextId`), in the order of `r.edges`, above every id the model
 * and `r`'s edges hold: so the ids are the same for the same model and result, and none is a model row's. Ids at and
 * above the counter are the mesh's own, not rows of the model. An id is never 2^32 or more: past that an edge is
 * left without one. The same `r` where every edge has an id.
 */
export function withEdgeIds(d: BrepData, r: TessellationResult): TessellationResult {
  const edges = r.edges;
  if (!edges || edges.every((e) => e.entityId !== null)) return r;
  let next = d.part.nextId[0]!;
  for (const e of edges) if (e.entityId !== null && e.entityId >= next) next = e.entityId + 1;
  return { ...r, edges: edges.map((e) => (e.entityId !== null || next >= 2 ** 32 ? e
    : { ...e, entityId: next++ })) };
}

/**
 * What a Tidier is given: the part's model (its buffer, as a request's `data`), the result, how; `compose`: the
 * result is first composed (composeResults) with `with`'s meshes of `faces`.
 */
export interface TidyRequest {
  /** The part's B-rep model's buffer. */
  model: Uint8Array;
  /** The result to tidy (with `compose`, the primary's). */
  result: TessellationResult;
  /** How to tidy it. */
  options: TidyOptions;
  /** Where given, `result` first composed with `with`'s meshes of the faces `faces` (by id). */
  compose?: { with: TessellationResult; faces: number[] };
}

/**
 * Tidies a result somewhere (tidyJob's work, the same output), telling `meter` its time in a worker; rejects where
 * it fails or times out there (the part then failed: never tidied elsewhere instead).
 */
export type Tidier = (req: TidyRequest, meter?: WorkMeter) => Promise<Tidied>;

/** A tidy request done here, on model `d` (tidyJob opens it). */
export function tidyHere(d: BrepData, req: TidyRequest): Tidied {
  const r = req.compose ? composeResults(d, req.result, req.compose.with, new Set(req.compose.faces)) : req.result;
  const result = tidyResult(d, r, req.options);
  if (!req.options.report) return { result };
  const j = joinEdges(d, result, req.options.deflection);
  return { result, joined: { open: j.open, culprits: [...j.culprits] } };
}

/** tidyHere as a pool's job (kerne-workers' `run`): the request's model opened in the worker. */
export function tidyJob(req: TidyRequest): Tidied {
  return tidyHere(openBrep(req.model), req);
}

/** What poolTidier needs of a pool: kerne-workers' KernePool, its `run` and its limits. */
export interface TidyRunner {
  /** Runs `job`'s export on `input` in a worker under the given limits, resolving to its output. */
  run<T>(job: { module: string; export: string }, input: unknown,
    opts?: { meter?: WorkMeter; timeoutMs?: number; cpuTimeoutMs?: number }): Promise<T>;
  /** Its requests' time limit (ms, 0 none), which a tidy runs under too. */
  readonly timeoutMs?: number;
  /** Its requests' CPU-time limit (ms, 0 none), which a tidy runs under too. */
  readonly cpuTimeoutMs?: number;
}

/** The steps a tidy request takes, in order: its errors' data (PoolError's `tidySteps`). */
export function tidySteps(req: TidyRequest): TidyStep[] {
  const o = req.options;
  const all: [unknown, TidyStep][] = [[req.compose, 'compose'], [o.zip && o.taken, 'zip'],
    [o.join, 'join'], [o.fill, 'fill'], [o.orient, 'orient'], [o.report, 'report'], [o.edgeIds, 'edgeIds']];
  return all.flatMap(([on, step]) => (on ? [step] : []));
}

/** Each tidy step's words, for messages. */
const STEP_WORDS: Record<TidyStep, string> = { compose: 'compose', zip: 'zip', join: 'join', fill: 'fill',
  orient: 'orient', report: 'report', edgeIds: 'edge ids' };

/** The steps a tidy request takes, for its errors' messages: `tidying (join, fill, orient)`. */
export function tidyingOf(req: TidyRequest): string {
  return `tidying (${tidySteps(req).map((s) => STEP_WORDS[s]).join(', ')})`;
}

/**
 * A Tidier running tidyJob in `pool`'s workers under the pool's limits; `module` the specifier the workers import
 * cad-scene by (a URL, or the key a bundled worker entry gives it). Its errors are the pool's PoolErrors, code and
 * fields kept, their messages naming the tidying as a backend's timeout names the tessellation (`tidying (join,
 * fill, orient) timed out after 900000 ms of CPU time`). A MeshJudgeError or AreaOracleError (the pool's rethrown) is
 * thrown as itself: a thread's wiring, which FallbackTessellator and tessellateScene stop on.
 */
export function poolTidier(pool: TidyRunner, module: string): Tidier {
  const job = { module, export: 'tidyJob' };
  return (req, meter) => pool.run<Tidied>(job, req, { ...(meter ? { meter } : {}),
    ...(pool.timeoutMs ? { timeoutMs: pool.timeoutMs } : {}), ...(pool.cpuTimeoutMs ? { cpuTimeoutMs:
    pool.cpuTimeoutMs } : {}) }).catch((e: unknown) => {
    if (e instanceof MeshJudgeError || e instanceof AreaOracleError) throw e;
    const what = tidyingOf(req), steps = tidySteps(req);
    if (!(e instanceof PoolError)) throw new PoolError(`${what} failed: ${e instanceof Error ? e.message : e}`,
      'jobFailed', { job: job.export, tidySteps: steps });
    const last = e.lastProgress ? ` (last: ${e.lastProgress.message})` : '';
    throw new PoolError(e.code === 'timeout' || e.code === 'cpuTimeout' ? `${what} timed out after ${e.timeoutMs} ms`
      + `${e.code === 'cpuTimeout' ? ' of CPU time' : ''}${last}` : `${what} failed: ${e.message}`, e.code,
      { ...e, tidySteps: steps });
  });
}
