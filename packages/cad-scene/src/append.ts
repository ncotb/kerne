// Merging: a second scene loaded into a first, its nodes appended with their ids offset above the first's counter, so
// the first's ids stay as they were and no id is shared or given again (scene-ids.ts). B-rep rows and mesh faces and
// lines keep theirs: their ids are their part's own, so a part's bytes (its mesh cache key, its analysis's tie) don't
// change. Doing such a merge again after a source changed gives other ids: references across it aren't kept.

import type { Scene } from './scene.ts';
import { giveSceneIds, isNodeId, sceneNodes } from './scene-ids.ts';

/** Where an appended scene's nodes went: what to add to its indices and ids to find them in the merged scene. */
export interface Appended {
  /** Added to each of its node ids (every valid one: isNodeId). */
  idOffset: number;
  /** Added to its indices into `components`. */
  components: number;
  /** Added to its indices into `parts`. */
  parts: number;
  /** Added to its indices into `materials`. */
  materials: number;
  /** Added to its indices into `layers`. */
  layers: number;
  /** Added to its indices into `roots`. */
  roots: number;
  /** Added to its indices into `rootParts`. */
  rootParts: number;
}

/**
 * Appends `other`'s components, roots, root parts, parts, materials, layers and overrides to `scene` (both
 * millimetres), their indices moved to their new places and every node id of `other` offset by `scene`'s counter less
 * one, so each lands at or above it; then the counter raised above them all, and any node of either without an id
 * given one (giveSceneIds: `scene` first numbered so where it has no counter). `sources` are left as they are (they
 * name the files the nodes came from), as are B-rep rows' and meshes' ids (a part's own). `other`'s diagnostics are
 * appended to `scene`'s; its properties, units, axes and bounds are dropped for `scene`'s (the bounds then none:
 * boundScene measures them again). `firstFreshId` becomes the larger of the two. `other` is taken over, not copied:
 * don't use it after.
 */
export function appendScene(scene: Scene, other: Scene): Appended {
  if (scene.nextId === undefined) giveSceneIds(scene);
  const at: Appended = { idOffset: scene.nextId! - 1, components: scene.components.length, parts: scene.parts.length,
    materials: scene.materials.length, layers: scene.layers.length, roots: scene.roots.length,
    rootParts: scene.rootParts?.length ?? 0 };
  for (const { node } of sceneNodes(other)) if (isNodeId(node.id)) node.id += at.idOffset;
  const material = (m: number | undefined) => (m === undefined ? undefined : m + at.materials);
  const withMaterial = <T extends { material?: number }>(x: T): T => {
    if (x.material !== undefined) x.material = material(x.material);
    return x;
  };
  for (const p of other.parts) {
    withMaterial(p);
    for (const f of p.faceMaterials ?? []) f.material += at.materials;
  }
  for (const c of other.components) {
    withMaterial(c);
    for (const r of c.parts) withMaterial(r).part += at.parts;
    for (const o of c.children) o.component += at.components;
  }
  for (const o of other.roots) o.component += at.components;
  for (const r of other.rootParts ?? []) withMaterial(r).part += at.parts;
  for (const l of other.layers) {
    l.parts = l.parts.map((p) => p + at.parts);
    for (const f of l.faces) f.part += at.parts;
  }
  for (const o of other.overrides) {
    withMaterial(o);
    // (A root part's override: an empty path and its index among the root parts.)
    if (o.path.length) o.path[0]! += at.roots;
    else if (o.ref !== undefined) o.ref += at.rootParts;
    for (const f of o.faceMaterials ?? []) {
      f.part += at.parts;
      f.material += at.materials;
    }
  }
  // (By loops: a spread of an input-sized array overflows the stack.)
  const append = <T>(to: T[], from: readonly T[]) => { for (const x of from) to.push(x); };
  append(scene.components, other.components);
  append(scene.roots, other.roots);
  if (other.rootParts?.length) append(scene.rootParts ??= [], other.rootParts);
  append(scene.parts, other.parts);
  append(scene.materials, other.materials);
  append(scene.layers, other.layers);
  append(scene.overrides, other.overrides);
  append(scene.diagnostics, other.diagnostics);
  if (other.firstFreshId !== undefined) scene.firstFreshId = Math.max(scene.firstFreshId ?? 0, other.firstFreshId);
  delete scene.bounds;
  if (isNodeId(other.nextId)) scene.nextId = Math.max(scene.nextId!, other.nextId + at.idOffset);
  giveSceneIds(scene);
  return at;
}
