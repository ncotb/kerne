// The mesh judge: crit-distance and crit-angle for a result's faces its backend doesn't report (every backend's but
// tess-kerne's, and faces tess-kerne didn't mesh itself), measured against the faces' exact surfaces. cad-scene has no
// surface inversion of its own, so a judge is set per thread (setMeshJudge), as kerne-workers' worker sets
// cad-oracle's (its judge.ts, meshJudge); without one those faces stay unchecked.

import type { BrepData } from '@ncotb/cad-brep';
import type { TessellationResult } from './tessellator.ts';

/** A judge's answer: per face of the result's `faces`, in order, its id and values (NaN where not judged). */
export interface MeshJudgement {
  readonly entityId: ArrayLike<number>;
  /** crit-distance's: the worst distance from the face's surface at samples, mm (a lower bound). */
  readonly deviation: ArrayLike<number>;
  /** crit-angle's: the worst angle between a facet's normal and the surface's, turned by the face's sense, radians. */
  readonly normalAngle: ArrayLike<number>;
}

export interface MeshJudge {
  readonly name: string;
  /**
   * The faces of `r` (its `faces`, which may be a subset of a result's) judged against `model`, `deflection` the linear
   * deflection the mesh was made for.
   */
  judge(model: BrepData, r: Pick<TessellationResult, 'origin' | 'positions' | 'indices' | 'faces'>,
    deflection: number): MeshJudgement;
}

let current: MeshJudge | undefined;

/** Sets this thread's mesh judge; none: faces no backend reports left unchecked. */
export function setMeshJudge(j: MeshJudge | undefined): void {
  current = j;
}

/** This thread's mesh judge, if one is set. */
export function meshJudge(): MeshJudge | undefined {
  return current;
}
