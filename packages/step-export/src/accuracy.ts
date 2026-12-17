// A mesh's accuracy as its records prove it, for a TESSELLATED_SHAPE_REPRESENTATION_WITH_ACCURACY_PARAMETERS: the
// worst over the faces written, each stated only where every face written has a proven value or bound, since what a
// file states another system may rely on. A sampled worst or a lower bound proves nothing about the true worst.

import { CHECK, IdMap, type Mesh } from '@ncotb/cad-scene';

/** Accuracy parameters in millimetres and radians, each absent where not proven or not positive. */
export interface MeshAccuracy {
  /** CHORDAL_DEVIATION: the mesh's greatest distance from its faces. */
  chordal?: number;
  /** ANGULAR_DEVIATION: the greatest angle between a facet's normal and its face's. */
  angular?: number;
  /** MAXIMUM_EDGE_LENGTH: its longest triangle edge. */
  maximumEdge?: number;
}

/**
 * What `mesh`'s faceTriageRecords prove of the faces it writes (those with triangles): per face, crit-distance's
 * measured worst, or where it passed with no value the limit it passed (the larger of its tessParams' deflection and
 * the face's tolerance); crit-angle's the same against the surface angle limit; and the longest edge. Each is the
 * worst over the faces, and absent if a face written has no record, no such value, or the result isn't positive.
 */
export function measuredAccuracy(mesh: Mesh): MeshAccuracy {
  const rec = mesh.faceTriageRecords, params = mesh.tessParams;
  if (!rec) return {};
  // (By IdMap: one row per face, and a part's faces aren't bounded below a Map's limit.)
  const rows = new IdMap<number>();
  rec.entityId.forEach((id, k) => rows.set(id, k));
  let chordal: number | undefined = 0, angular: number | undefined = 0, edge: number | undefined = 0;
  /** A check's proven worst, or undefined: its value where measured, its limit where passed. */
  const proven = (check: number, value: number, limit: number | undefined) => check === CHECK.measured
    && Number.isFinite(value) ? value : check === CHECK.passed && limit !== undefined && Number.isFinite(limit)
    ? limit : undefined;
  const ranges: { start: number; count: number }[] = [];
  for (const f of mesh.faces) {
    if (!f.count) continue;
    ranges.push(f);
    const k = f.source === null ? undefined : rows.get(f.source);
    if (k === undefined) return {};
    const tol = rec.tolerance[k]!;
    const d = proven(rec.deviationCheck[k]!, rec.deviation[k]!, params === undefined ? undefined
      : Math.max(params.deflectionLimitMillimeters, Number.isFinite(tol) ? tol : 0));
    const a = proven(rec.normalCheck[k]!, rec.normalAngle[k]!, params === undefined ? undefined
      : params.surfaceAngleLimitDegrees * Math.PI / 180);
    const e = rec.longestEdge[k]!;
    chordal = d === undefined || chordal === undefined ? undefined : Math.max(chordal, d);
    angular = a === undefined || angular === undefined ? undefined : Math.max(angular, a);
    edge = !(e > 0) || edge === undefined ? undefined : Math.max(edge, e);
  }
  // (Triangles in no face's range are written as a face with no record: nothing is proven of them.)
  if (!ranges.length) return {};
  ranges.sort((x, y) => x.start - y.start);
  let at = 0;
  for (const f of ranges) {
    if (f.start > at) return {};
    at = Math.max(at, f.start + f.count);
  }
  if (at < mesh.indices.length) return {};
  return { ...(chordal! > 0 ? { chordal } : {}), ...(angular! > 0 ? { angular } : {}),
    ...(edge! > 0 ? { maximumEdge: edge } : {}) };
}
