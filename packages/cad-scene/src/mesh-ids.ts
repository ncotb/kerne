// Ids for a mesh-only part's faces, curves and points (a part without a B-rep model: glTF, 3MF, STL, OBJ, AP242
// tessellated), at the level where the source partitions its mesh, never per triangle, segment or point: a face per
// glTF primitive or group, 3MF colour group, STL solid, OBJ group and material, AP242 tessellated face; one id for a
// line or points object (a glTF primitive, an OBJ group and material's lines or points, an AP242 curve set or point
// set), held by each of its ranges or points. The source's where it has them (AP242's `#` numbers, the ids our extras
// wrote), else from the part's own counter (Part.nextId), above them, so each is unique in the part and none is given
// twice; an importer that knows the source's objects numbers them itself (faces first), giveMeshIds the rest. Faces
// first, then curves and points, so a file without ids has its faces numbered 1 to n in their order and its lines and
// points after them. Edges are a part's B-rep edges or ones derived from its mesh: they keep the source's id where it
// has one (AP242's TESSELLATED_EDGE, our extras) and are otherwise left without, not referable. A part with a B-rep
// model is left alone: its meshes carry its rows' ids (what no row names, a backend's seam say, has none), its
// counter is the model's. Ids are a part's own, not the scene's (scene-ids.ts numbers the nodes).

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
 * Gives every mesh-only part's file meshes' faces, curves and points without an id ids from the part's counter, and
 * sets the counter above every id they hold: what importers run last (before any other mesh is made from them, so
 * the meshes made after carry the same ids). The counter starts above the larger of the part's counter, the ids its
 * meshes hold and the scene's `firstFreshId` (one above a STEP file's largest `#`). Each face range without an id is
 * given one (a mesh of triangles with no face ranges, one face the source didn't name, given one range of all its
 * triangles); a mesh's curves without an id share one, as do its points without one (a source object each: an
 * importer that puts several in one mesh numbers them itself). Edges aren't given ids. Ids already held are kept, an
 * invalid one (isMeshId) left for validate.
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
    for (const m of meshes) {
      const curves = m.curves ?? [];
      if (!curves.some((c) => c.source === null)) continue;
      const id = next++;
      for (const c of curves) if (c.source === null) c.source = id;
    }
    for (const m of meshes) {
      if (m.points && !m.pointSources) m.pointSources = Array.from({ length: m.points.length / 3 }, () => null);
      const p = m.pointSources;
      if (!p?.includes(null)) continue;
      const id = next++;
      for (let i = 0; i < p.length; i++) if (p[i] === null) p[i] = id;
    }
    part.nextId = next;
  }
}
