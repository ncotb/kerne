// The mesh judge: crit-distance and crit-angle for a result's faces its backend doesn't report (every backend's but
// tess-kerne's, and faces tess-kerne didn't mesh itself), measured against the faces' exact surfaces. cad-scene has no
// surface inversion of its own, so a judge is set per thread (setMeshJudge), as kerne-workers' worker sets
// cad-oracle's (its judge.ts, meshJudge; kerne-workers' oracleHere for any other thread). A thread that records or
// tidies results with faces to judge must have one: none set is a host's wiring bug (MeshJudgeError), since its
// records would silently differ from a worker's; a thread that can't have one (cad-oracle failed to load) sets
// NO_MESH_JUDGE, and those faces' checks stay CHECK.unmeasured.

import type { BrepData } from '@ncotb/cad-brep';
import type { TessellationResult } from './tessellator.ts';

/** A judge's answer: per face of the result's `faces`, in order, its id and values (NaN where not judged). */
export interface MeshJudgement {
  /** Each face's source id. */
  readonly entityId: ArrayLike<number>;
  /**
   * crit-distance's: the worst distance from the face's surface at samples, mm. Past the deflection it's the global
   * search's, a lower bound on the face's worst, so pass or fail is right; within it, it may overstate, where a
   * sample's nearest point was taken on a farther part of the surface (cad-oracle's judgeMesh).
   */
  readonly deviation: ArrayLike<number>;
  /** crit-angle's: the worst angle between a facet's normal and the surface's, turned by the face's sense, radians. */
  readonly normalAngle: ArrayLike<number>;
  /** The triangles the angle leaves out, counted apart (FaceRecords' angleExcludedTriangles); absent, none. */
  readonly angleExcluded?: ArrayLike<number>;
}

/**
 * A judge's answer for edges: a row per distinct edge id of the polylines it was given (a split edge's pieces one), in
 * order of first appearance, with its values (NaN where not judged: no 3D curve, no such edge, an id several edges
 * hold).
 */
export interface EdgeJudgement {
  /** Each row's edge id. */
  readonly entityId: ArrayLike<number>;
  /** crit-edge-distance's: the worst distance of its polyline from its 3D curve at samples, mm (a lower bound). */
  readonly deviation: ArrayLike<number>;
}

/**
 * What measures crit-distance and crit-angle for faces their backend doesn't report, against their exact surfaces
 * (setMeshJudge sets a thread's).
 */
export interface MeshJudge {
  /** Whose judge it is, for people. */
  readonly name: string;
  /**
   * The faces of `r` (its `faces`, which may be a subset of a result's) judged against `model`, `deflection` the linear
   * deflection the mesh was made for and `angle` its angular deflection, radians (crit-angle's loose corners: absent
   * or not finite, none left out).
   */
  judge(model: BrepData, r: Pick<TessellationResult, 'origin' | 'positions' | 'indices' | 'faces'>,
    deflection: number, angle?: number): MeshJudgement;
  /**
   * The edges' polylines of `r` (its `edges`, which may be a subset of a result's) judged against `model`'s 3D curves.
   * Absent: the judge doesn't judge edges, and their crit-edge-distance is unmeasured.
   */
  judgeEdges?(model: BrepData, r: { origin: ArrayLike<number>; edgePositions: Float32Array;
    edges: NonNullable<TessellationResult['edges']> }): EdgeJudgement;
}

/** A thread's deliberate lack of a judge (setMeshJudge): the faces it would judge stay CHECK.unmeasured. */
export const NO_MESH_JUDGE = null;

/** What a MeshJudgeError says went wrong, by its `code`. */
export type MeshJudgeErrorCode = 'noMeshJudge';

/** Each code's words, for people: nothing reads them back. */
export const MESH_JUDGE_ERROR_WORDS: { [C in MeshJudgeErrorCode]: string } = {
  noMeshJudge: 'faces to judge on a thread with no mesh judge set (setMeshJudge; kerne-workers\' oracleHere), '
    + 'or NO_MESH_JUDGE where it can have none',
};

/** Results recorded or tidied on a thread whose host set no mesh judge (`code`): a wiring bug, not the input's. */
export class MeshJudgeError extends Error {
  /** What went wrong; its words are MESH_JUDGE_ERROR_WORDS'. */
  readonly code: MeshJudgeErrorCode;

  constructor(code: MeshJudgeErrorCode) {
    super(MESH_JUDGE_ERROR_WORDS[code]);
    this.name = 'MeshJudgeError';
    this.code = code;
  }
}

let current: MeshJudge | typeof NO_MESH_JUDGE | undefined;

/** Sets this thread's mesh judge: NO_MESH_JUDGE where it can have none; undefined unsets it. */
export function setMeshJudge(j: MeshJudge | typeof NO_MESH_JUDGE | undefined): void {
  current = j;
}

/** This thread's mesh judge as set: a judge, NO_MESH_JUDGE, or undefined where none was set. */
export function meshJudge(): MeshJudge | typeof NO_MESH_JUDGE | undefined {
  return current;
}

/** The judge for faces to judge: this thread's, or NO_MESH_JUDGE; none set throws MeshJudgeError (noMeshJudge). */
export function requiredMeshJudge(): MeshJudge | typeof NO_MESH_JUDGE {
  if (current === undefined) throw new MeshJudgeError('noMeshJudge');
  return current;
}
