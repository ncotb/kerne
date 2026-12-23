// Errors a tessellator or a worker pool throws for a request or job, and how a result tells of a part that failed.

import type { Thrown } from './codes.ts';
import type { Mat4 } from './scene.ts';
import type { TessellationProgress, TessellationResult } from './tessellator.ts';

/**
 * What stopped a request or job in a worker pool (kerne-workers' KernePool), for callers to tell apart without
 * reading messages: `timeout` its wall-time limit, `cpuTimeout` its limit on its worker thread's CPU time, `trap` a
 * backend trap (WebAssembly) on the part, `jobFailed` the job (or a backend's request) threw, `workerLost` its worker
 * failed, exited or couldn't start, `disposed` the pool was disposed, `buildRefused` a worker's module loaded as
 * another build than the pool asked (`build` says which).
 */
export type PoolErrorCode = 'timeout' | 'cpuTimeout' | 'disposed' | 'workerLost' | 'jobFailed' | 'trap'
  | 'buildRefused';

/** A step a tidy request takes (tidy.ts's tidySteps), in the order it takes them. */
export type TidyStep = 'compose' | 'zip' | 'join' | 'fill' | 'orient' | 'report' | 'edgeIds';

/** A PoolError's or TessellationError's fields beside its message. */
export interface PoolErrorFields {
  /** A job's function (JobSpec's `export`); absent for a tessellation request. */
  job?: string;
  /** A timeout's limit, in milliseconds (wall or CPU time, as `code` says). */
  timeoutMs?: number;
  /** Where the request or job was when it stopped: the backend's last progress, or a job's last message. */
  lastProgress?: TessellationProgress;
  /** A lost worker's: the signal that ended its process (a child process's crash, such as 'SIGSEGV'). */
  signal?: string;
  /** A lost worker's: the code it exited with, where it exited rather than being ended by a signal. */
  exitCode?: number;
  /** A refused build's: the module, the build the pool asked, and the one the worker loaded. */
  build?: { module: 'geom' | 'oracle'; asked: 'native' | 'wasm'; ranAs: 'native' | 'wasm' | undefined };
  /**
   * A 'jobFailed''s: the code of what the job or request threw, where it had one (a string `code`), since the error
   * itself can't cross the thread. A MeshJudgeError or AreaOracleError is rethrown as itself instead (kerne-workers).
   */
  thrownCode?: string;
  /** A tidy's (cad-scene's poolTidier): the steps it was taking. */
  tidySteps?: TidyStep[];
}

/**
 * A request or job a worker pool couldn't complete for a reason other than its part (TessellationError): a job's
 * failure or timeout, a worker lost, the pool disposed. `code` says which.
 */
export class PoolError extends Error implements PoolErrorFields {
  /** What stopped the request or job. */
  readonly code: PoolErrorCode;
  readonly job?: string;
  readonly timeoutMs?: number;
  readonly lastProgress?: TessellationProgress;
  readonly signal?: string;
  readonly exitCode?: number;
  readonly build?: PoolErrorFields['build'];
  readonly thrownCode?: string;
  readonly tidySteps?: TidyStep[];

  constructor(message: string, code: PoolErrorCode, fields: PoolErrorFields = {}) {
    super(message);
    this.name = 'PoolError';
    this.code = code;
    if (fields.job !== undefined) this.job = fields.job;
    if (fields.timeoutMs !== undefined) this.timeoutMs = fields.timeoutMs;
    if (fields.lastProgress !== undefined) this.lastProgress = fields.lastProgress;
    if (fields.signal !== undefined) this.signal = fields.signal;
    if (fields.exitCode !== undefined) this.exitCode = fields.exitCode;
    if (fields.build !== undefined) this.build = fields.build;
    if (fields.thrownCode !== undefined) this.thrownCode = fields.thrownCode;
    if (fields.tidySteps !== undefined) this.tidySteps = [...fields.tidySteps];
  }
}

/**
 * A request that failed because of its part, not the host: a backend trap (`code` 'trap'), or a time limit reached
 * ('timeout' or 'cpuTimeout', `timeoutMs` the limit). A mesh cache keeps none (tess-cache): a trap or a timeout may be
 * the machine's load as much as the part's.
 */
export class TessellationError extends Error implements PoolErrorFields {
  /** What stopped the request: a backend trap, or the wall-time or CPU-time limit. */
  readonly code: 'timeout' | 'cpuTimeout' | 'trap';
  readonly timeoutMs?: number;
  readonly lastProgress?: TessellationProgress;

  constructor(message: string, code: 'timeout' | 'cpuTimeout' | 'trap',
    fields: Omit<PoolErrorFields, 'job' | 'signal' | 'exitCode'> = {}) {
    super(message);
    this.name = 'TessellationError';
    this.code = code;
    if (fields.timeoutMs !== undefined) this.timeoutMs = fields.timeoutMs;
    if (fields.lastProgress !== undefined) this.lastProgress = fields.lastProgress;
  }
}

/** Whether `e` is a PoolError or TessellationError with one of `codes`. */
export const poolErrorIs = (e: unknown, ...codes: PoolErrorCode[]): e is PoolError | TessellationError =>
  (e instanceof PoolError || e instanceof TessellationError) && codes.includes(e.code);

/** BackendError's kinds. */
export type BackendErrorCode = 'notInitialized' | 'formatRefused' | 'needsVersion' | 'moduleLacks' | 'badOption';

/**
 * A tessellator used wrongly (a caller's bug, or the wrong module), by `code`: `notInitialized`, used before `init`;
 * `formatRefused`, a request in a `format` it doesn't take; `needsVersion`, a compiled module given without a
 * version; `moduleLacks`, a module `missing` the exports it needs; `badOption`, an init `option` of the wrong type.
 */
export class BackendError extends Error {
  /** How the tessellator was used wrongly. */
  readonly code: BackendErrorCode;
  /** `formatRefused`'s: the request's format, which the tessellator doesn't take. */
  readonly format?: string;
  /** `moduleLacks`'s: the names of the exports the module lacks. */
  readonly missing?: string[];
  /** `badOption`'s: the name of the init option of the wrong type. */
  readonly option?: string;

  constructor(message: string, code: BackendErrorCode, data: { format?: string; missing?: string[]; option?: string }
    = {}) {
    super(message);
    this.name = 'BackendError';
    this.code = code;
    if (data.format !== undefined) this.format = data.format;
    if (data.missing !== undefined) this.missing = data.missing;
    if (data.option !== undefined) this.option = data.option;
  }
}

/**
 * A placement that isn't rigid (a rotation and a translation) where one must be: `where` names it (`root 0`,
 * `component 2 (asm), child 1`), `transform` its matrix. Thrown: a bug of the caller (assertRigid, SceneBuilder).
 */
export class NotRigidError extends RangeError {
  /** Which placement, for people (`root 0`, `component 2 (asm), child 1`): nothing should parse it. */
  readonly where: string;
  /** The placement's matrix, column-major. */
  readonly transform: Mat4;

  constructor(message: string, where: string, transform: Mat4) {
    super(message);
    this.name = 'NotRigidError';
    this.where = where;
    this.transform = transform;
  }
}

/** An invariant of this library's own code broken: which (`code`), and the entity it was broken at (`id`). */
export type InvariantCode = keyof typeof INVARIANT_WORDS;

/** Each InvariantCode's words, for people: nothing reads them back. */
export const INVARIANT_WORDS = {
  openEdgeFaces: 'an open edge (openEdges) without two faces with triangles',
  openEdgeNoPolyline: 'an open edge (openEdges) without a polyline',
  runNoPolyline: 'a zip run\'s coedge, open or free, without a polyline',
  segmentNoTriangle: 'a face\'s boundary segment along a joined edge on none of its triangles',
} as const;

/**
 * A guard of what this library's own code ensures, broken: a bug here, not in the input (those are diagnostics).
 * Thrown so a change that breaks the invariant fails loudly.
 */
export class InvariantError extends Error {
  /** Which invariant broke. */
  readonly code: InvariantCode;
  /** The model's entity id it broke at. */
  readonly id: number;

  constructor(code: InvariantCode, id: number) {
    super(`invariant broken: ${INVARIANT_WORDS[code]} (#${id})`);
    this.name = 'InvariantError';
    this.code = code;
    this.id = id;
  }
}

/**
 * Whether a result is of a part that failed (its backend couldn't build or mesh it): an error and no triangles. Faces
 * that failed to mesh are errors too, in a result that still has the rest of the part's triangles.
 */
export const failedPart = (r: Pick<TessellationResult, 'indices' | 'diagnostics'>) =>
  r.indices.length === 0 && r.diagnostics.some((d) => d.severity === 'error');

/** An error a request threw as diagnostic data (codes.ts's Thrown): its message, and its code and limit if ours. */
export function thrownData(e: Error): Thrown {
  if (!(e instanceof PoolError || e instanceof TessellationError)) return { error: e.message };
  return { error: e.message, errorCode: e.code, ...(e.timeoutMs !== undefined ? { timeoutMs: e.timeoutMs } : {}),
    ...(e instanceof PoolError && e.signal !== undefined ? { signal: e.signal } : {}),
    ...(e instanceof PoolError && e.exitCode !== undefined ? { exitCode: e.exitCode } : {}),
    ...(e instanceof PoolError && e.tidySteps !== undefined ? { tidySteps: [...e.tidySteps] } : {}) };
}
