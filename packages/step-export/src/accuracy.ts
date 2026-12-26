// A mesh's accuracy as its records prove it, for a TESSELLATED_SHAPE_REPRESENTATION_WITH_ACCURACY_PARAMETERS: the
// worst over the faces written, each stated only where every face written has a measured worst or an upper bound on
// it, since what a file states another system may rely on. A sampled worst is a lower bound: it proves nothing about
// the true worst. The chordal deviation takes each face's edges too (crit-edge-distance): the faces' own distance
// leaves out their boundary's sides, which lie along the edges' polylines.

import { CHECK, edgesByFace, IdMap, type Mesh, positionError } from '@ncotb/cad-scene';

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
 * What `mesh`'s faceTriageRecords prove of the faces it writes (those with triangles): per face, crit-distance's and
 * crit-angle's worst where measured or bounded (records.ts's CHECK), the chordal deviation with its edges' polylines'
 * (crit-edge-distance's, each measured or bounded: none recorded, or any edge of it not, proves none), and the longest
 * edge. Each is the worst over the faces, and absent if a face written has no record, no such value, or the result
 * isn't positive. The chordal deviation adds the mesh's grid's error (positionError): the records were measured
 * before its positions were moved to the grid.
 */
export function measuredAccuracy(mesh: Mesh): MeshAccuracy {
  const rec = mesh.faceTriageRecords;
  if (!rec) return {};
  // (By IdMap: one row per face, and a part's faces aren't bounded below a Map's limit.)
  const rows = new IdMap<number>();
  rec.entityId.forEach((id, k) => rows.set(id, k));
  const edges = rec.edges, byFace = edgesByFace(rec);
  /** A face's edges' proven worst (0 for none), or undefined where it has no edge records or an edge isn't proven. */
  const edgeWorst = (id: number): number | undefined => {
    if (!edges || !byFace) return undefined;
    let worst = 0;
    for (const k of byFace.get(id) ?? []) {
      const v = proven(edges.edgeDeflectionCheck[k]!, edges.maxEdgeDeflectionMillimeters[k]!);
      if (v === undefined) return undefined;
      worst = Math.max(worst, v);
    }
    return worst;
  };
  let chordal: number | undefined = 0, angular: number | undefined = 0, edge: number | undefined = 0;
  /** A check's proven worst, or undefined: its value where measured or bounded. */
  const proven = (check: number, value: number) => (check === CHECK.measured || check === CHECK.bounded)
    && Number.isFinite(value) ? value : undefined;
  const ranges: { start: number; count: number }[] = [];
  for (const f of mesh.faces) {
    if (!f.count) continue;
    ranges.push(f);
    const k = f.source === null ? undefined : rows.get(f.source);
    if (k === undefined) return {};
    const surface = proven(rec.deflectionCheck[k]!, rec.maxSurfaceDeflectionMillimeters[k]!);
    const along = edgeWorst(f.source!);
    const d = surface === undefined || along === undefined ? undefined : Math.max(surface, along);
    // (The records' angles in degrees, STEP's plane angles in radians.)
    const deg = proven(rec.surfaceAngleCheck[k]!, rec.maxSurfaceAngleDeviationDegrees[k]!);
    const a = deg === undefined ? undefined : deg * Math.PI / 180;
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
  if (chordal !== undefined) chordal += positionError(mesh.tessParams);
  return { ...(chordal! > 0 ? { chordal } : {}), ...(angular! > 0 ? { angular } : {}),
    ...(edge! > 0 ? { maximumEdge: edge } : {}) };
}
