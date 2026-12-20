// Where judging and measures get faces' exact areas: the thread's area oracle (cad-oracle's, which kerne-workers'
// oracleHere sets on each worker and on hosts that record), and the levels at which its areas replace a backend's
// measures. Backends' adapters add its areas to results with measures (oracleMeasures), which the judge of their
// meshes uses where it trusts them (fallback.ts). There is no fallback oracle here: a thread that asks with none set
// throws AreaOracleError, a host's wiring bug, and one that can have none sets NO_AREA_ORACLE (no areas, so faces
// are unverified).

import { type BrepData, openBrep } from '@ncotb/cad-brep';
import type { TessellationResult } from './tessellator.ts';

/**
 * A backend's measure further than this from the oracle's area (relative to it) is replaced by the oracle's in a part's
 * measures (tessellateScene): the oracle is the more reliable (the package's README.md), and OCCT's measures agree with
 * it within 1e-4 on 97 % of faces.
 */
export const ORACLE_DISAGREE = 0.01;
/**
 * The oracle's area replaces a backend's sound measure (ORACLE_DISAGREE) only where its error is within this of it:
 * judging's level (cad-oracle's JUDGE_RELATIVE, 1e-2) is as large as ORACLE_DISAGREE, so a measure 1 % off could
 * otherwise give way to an area as far off. A face the backend didn't measure, or measured unsoundly, takes the
 * oracle's area at any level it was given.
 */
export const ORACLE_REPLACE = 1e-3;

/** A face's area and perimeter, in the model's units; `error` the area's error estimate, where the oracle gives one. */
export type FaceArea = { area: number; perimeter: number; error?: number };

/**
 * Where judging and measures get faces' exact areas (oracleAreas): the one `setAreaOracle` set, as kerne-workers'
 * oracleHere sets cad-oracle's. `areas` gives the model's faces it trusts for judging, by face id, faces sharing an id
 * left out; `name` says whose they are (in measures' `by`).
 */
export interface AreaOracle {
  /** Whose areas they are, for people and measures' `by`. */
  readonly name: string;
  /**
   * `analysis` the model's analysis bytes where it was healed (an oracle may use its p-curves' deviations);
   * `projections` a backend's projections of the model's coedges without p-curves (tess-kerne's, as cad-geom's
   * writePcurve writes them), which an oracle may measure faces through (cad-oracle's does).
   */
  areas(model: BrepData, analysis?: Uint8Array, projections?: Float64Array): Map<number, FaceArea>;
}

/** A thread's deliberate lack of an area oracle (setAreaOracle): no areas, so faces it would judge are unverified. */
export const NO_AREA_ORACLE: AreaOracle = { name: 'none', areas: () => new Map() };

/** What an AreaOracleError says went wrong, by its `code`. */
export type AreaOracleErrorCode = 'noAreaOracle';

/** Each code's words, for people: nothing reads them back. */
export const AREA_ORACLE_ERROR_WORDS: { [C in AreaOracleErrorCode]: string } = {
  noAreaOracle: 'faces\' areas asked on a thread with no area oracle set (setAreaOracle; kerne-workers\' oracleHere), '
    + 'or NO_AREA_ORACLE where it can have none',
};

/** Areas asked on a thread whose host set no area oracle (`code`): a wiring bug, not the input's. */
export class AreaOracleError extends Error {
  /** What went wrong; its words are AREA_ORACLE_ERROR_WORDS'. */
  readonly code: AreaOracleErrorCode;

  constructor(code: AreaOracleErrorCode) {
    super(AREA_ORACLE_ERROR_WORDS[code]);
    this.name = 'AreaOracleError';
    this.code = code;
  }
}

let current: AreaOracle | undefined;

/** Sets the area oracle this thread's oracleAreas and oracleMeasures use: NO_AREA_ORACLE where it can have none. */
export function setAreaOracle(o: AreaOracle | undefined): void {
  current = o;
}

/** The area oracle this thread uses; none set throws AreaOracleError (noAreaOracle). */
export function areaOracle(): AreaOracle {
  if (!current) throw new AreaOracleError('noAreaOracle');
  return current;
}

/**
 * The model's faces' areas by this thread's area oracle (setAreaOracle), by face id, where it trusts them, independent
 * of any backend; none set throws AreaOracleError (noAreaOracle).
 */
export function oracleAreas(model: BrepData, analysis?: Uint8Array, projections?: Float64Array):
  Map<number, FaceArea> {
  return areaOracle().areas(model, analysis, projections);
}

/**
 * oracleAreas as a result's `oracle` (a backend's adapter adds it to a result with measures): from the model or its
 * buffer's bytes, the request's analysis where it has one, and the backend's projections where it made them.
 */
export function oracleMeasures(model: BrepData | Uint8Array, analysis?: Uint8Array, projections?: Float64Array):
  NonNullable<TessellationResult['oracle']> {
  return [...oracleAreas(model instanceof Uint8Array ? openBrep(model) : model, analysis, projections)]
    .map(([entityId, a]) => ({ entityId, ...a }));
}
