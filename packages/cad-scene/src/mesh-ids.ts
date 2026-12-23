// Ids for a mesh-only part's faces, edges, curves and points (a part without a B-rep model: glTF, 3MF, STL, OBJ,
// AP242 tessellated): the source's where it has them (AP242's `#` numbers, the ids our extras wrote), else from the
// part's own counter (Part.nextId), above them, so each is unique in the part and none is given twice. Faces first,
// then edges, curves and points, so a file without ids has its faces numbered 1 to n in their order and its lines
// and points after them. A part with a B-rep model is left alone: its meshes carry its rows' ids, and its counter is
// the model's, except that its meshes' edges no row names take ids at and above it (tidy.ts' withEdgeIds), which
// partCounter counts. Ids are a part's own, not the scene's (scene-ids.ts numbers the nodes).

import type { Mesh, Part, Scene } from './scene.ts';

/** Whether a mesh id is one a face, edge, curve or point may hold: a positive integer below 2^32. */
export const isMeshId = (x: unknown): x is number => Number.isInteger(x) && (x as number) > 0 &&
  (x as number) < 2 ** 32;

/** Every id the part's meshes hold (faces', edges', curves', points'), each as often as it's held. */
function* heldIds(meshes: Mesh[]): Generator<number> {
  for (const m of meshes) {
    for (const f of m.faces) if (f.source !== null) yield f.source;
    for (const e of m.edges ?? []) if (e.source !== null) yield e.source;
    for (const c of m.curves ?? []) if (c.source !== null) yield c.source;
    for (const p of m.pointSources ?? []) if (p !== null) yield p;
  }
}

/**
 * The part's counter as our extras write it (`partNextId`): a B-rep part's model's, raised above every id its meshes
 * hold (the edge ids at and above it that tessellateScene gave), so a file read back numbers what it adds above
 * them; else Part.nextId.
 */
export function partCounter(part: Part): number | undefined {
  if (!part.brep) return part.nextId;
  let next = part.brep.model.part.nextId[0]!;
  const meshes = [part.meshForRendering, part.meshForManufacturing, part.meshForAnalysis, part.meshForExport,
    ...(part.meshesFromFile ?? [])].filter((m): m is Mesh => m !== undefined);
  for (const id of heldIds(meshes)) if (isMeshId(id) && id >= next) next = id + 1;
  return next;
}

/**
 * Gives every mesh-only part's file meshes' faces, edges, curves and points without an id one from the part's
 * counter, and sets the counter above every id they hold: what importers run last (before any other mesh is made
 * from them, so the meshes made after carry the same ids). The counter starts above the larger of the part's
 * counter, the ids its meshes hold and the scene's `firstFreshId` (one above a STEP file's largest `#`). A mesh of
 * triangles with no face ranges (one face the source didn't name) is given one face of all its triangles, points
 * without sources their sources. Ids already
 * held are kept, an invalid one (isMeshId) left for validate.
 */
export function giveMeshIds(scene: Scene): void {
  for (const part of scene.parts) {
    if (part.brep) continue;
    const meshes = part.meshesFromFile ?? [];
    if (!meshes.length) continue;
    let next = Math.max(part.nextId ?? 1, scene.firstFreshId ?? 1);
    for (const id of heldIds(meshes)) if (isMeshId(id) && id >= next) next = id + 1;
    for (const m of meshes) {
      if (!m.faces.length && m.indices.length) m.faces = [{ source: null, start: 0, count: m.indices.length }];
      for (const f of m.faces) if (f.source === null) f.source = next++;
    }
    for (const m of meshes) for (const e of m.edges ?? []) if (e.source === null) e.source = next++;
    for (const m of meshes) for (const c of m.curves ?? []) if (c.source === null) c.source = next++;
    for (const m of meshes) {
      if (m.points && !m.pointSources) m.pointSources = Array.from({ length: m.points.length / 3 }, () => null);
      const p = m.pointSources;
      if (p) for (let i = 0; i < p.length; i++) if (p[i] === null) p[i] = next++;
    }
    part.nextId = next;
  }
}
