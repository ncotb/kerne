// What a pipeline's run of an optree needs beside the executor: each part of the run's scene traced to the fragment
// part it is a copy of (so to its geometry key in the part store, which the mesh keep is keyed by), the stretches
// whose copy lacks a mesh its part could have given it, and the fragments the import runner is given for one run with
// such parts' slots set. A fragment's own parts are never changed: they are shared with the fragments' table, a save
// and the executor's checkpoints.

import { copyStructure, giveSceneIds, type Part, type Scene, TreePaths } from '@ncotb/cad-scene';
import type { Slot } from './mesh-lending.ts';
import type { Names } from '@ncotb/kerne-optree';
import type { Fragment } from './fragment.ts';
import type { KeptPart } from './mesh-keep.ts';

/** Where a run's part came from: the import that grafted it, its fragment, its index there and its geometry key. */
export interface PartOrigin {
  /** The import's operation id. */
  operation: string;
  /** The fragment grafted. */
  fragment: Fragment;
  /** The part's index in the fragment's scene. */
  index: number;
  /** The fragment part's geometry key in the part store (the fragment's partKeys'). */
  key: string;
  /**
   * Whether the part's geometry is the fragment part's (its B-rep record and file meshes the same objects), so `key`
   * is its key too; not where an operation changed it in place (a stretch of a part placed once).
   */
  same: boolean;
}

/** Each fragment's part indices by the ids a graft numbers them by (its copy's, once giveSceneIds has run). */
const byId = new WeakMap<Scene, Map<number, number>>();

/** A fragment's part index by the number a graft of it gives the part (its id in the graft's copy). */
export function partIndexOf(fragment: Scene, id: number): number | undefined {
  let m = byId.get(fragment);
  if (!m) {
    // (As the executor's graft numbers them: a copy given ids where it lacks them.)
    const copy = copyStructure(fragment);
    giveSceneIds(copy);
    m = new Map();
    for (let i = 0; i < copy.parts.length; i++) {
      const pid = copy.parts[i]!.id;
      if (pid !== undefined) m.set(pid, i);
    }
    byId.set(fragment, m);
  }
  return m.get(id);
}

/**
 * Each part of a run's scene traced to the fragment part it is a copy of, by the names table (a grafted node's
 * number is its id in the fragment's copy the graft numbers); undefined for a part no import grafted (a stretch's
 * copy) or one whose import's fragment `fragmentOf` doesn't give.
 */
export function partOrigins(scene: Scene, names: Names, fragmentOf: (operation: string) => Fragment | undefined):
  (PartOrigin | undefined)[] {
  return scene.parts.map((p) => {
    if (p.id === undefined) return undefined;
    const ref = names.refOf(p.id);
    const fragment = ref && fragmentOf(ref.operation);
    if (!ref || !fragment) return undefined;
    const index = partIndexOf(fragment.scene, ref.number);
    const key = index === undefined ? undefined : fragment.partKeys[index];
    if (index === undefined || key === undefined) return undefined;
    const f = fragment.scene.parts[index]!;
    return { operation: ref.operation, fragment, index, key,
      same: p.brep === f.brep && p.meshesFromFile === f.meshesFromFile };
  });
}

/**
 * The fragment parts a run's stretches needed meshed: a part stretched (Part.stretched) that has neither a B-rep
 * (the stretch couldn't keep it: a shear, an uneven scale) nor a mesh in `slot`, where what it was stretched from is
 * a fragment's part with a B-rep: the part it's a copy of (`of`, as the fragment has it), else the one it was (a
 * stretch in place: the fragment part its id names). Each once, in the scene's order.
 */
export function stretchNeeds(scene: Scene, origins: readonly (PartOrigin | undefined)[], slot: Slot): PartOrigin[] {
  const out: PartOrigin[] = [], seen = new Set<string>();
  for (const [i, p] of scene.parts.entries()) {
    if (!p.stretched || p.brep || p[slot]) continue;
    const of = p.stretched.of;
    const src = of === undefined ? origins[i] : origins[of]?.same ? origins[of] : undefined;
    if (!src || !src.fragment.scene.parts[src.index]!.brep || seen.has(`${src.operation} ${src.index}`)) continue;
    seen.add(`${src.operation} ${src.index}`);
    out.push(src);
  }
  return out;
}

/**
 * For one run, the fragments of the imports whose parts a stretch needs meshed, each a shallow copy: a new parts
 * array, those parts alone copied with `slot` set from what `kept` has for their keys (the mesh meshing made, else
 * the file mesh drawn); the fragment itself, its parts and its scene's other fields as they were. Only the fragments
 * with at least one such part set come back, by operation id.
 */
export function withSlots(needs: readonly PartOrigin[], kept: (key: string) => KeptPart | undefined, slot: Slot):
  Map<string, Fragment> {
  const out = new Map<string, Fragment>();
  for (const n of needs) {
    const k = kept(n.key), src = n.fragment.scene.parts[n.index]!;
    const mesh = k?.mesh ?? (k?.drawn !== undefined ? src.meshesFromFile?.[k.drawn] : undefined);
    if (!mesh) continue;
    let f = out.get(n.operation);
    if (!f) {
      f = { ...n.fragment, scene: { ...n.fragment.scene, parts: n.fragment.scene.parts.slice() } };
      out.set(n.operation, f);
    }
    const part: Part = { ...src, [slot]: mesh };
    f.scene.parts[n.index] = part;
  }
  return out;
}

/** The most tree nodes firstPaths visits: a shared component's instances can be many more than the scene's nodes. */
export const FIRST_PATHS_VISITS = 1_000_000;

/**
 * The first tree path, depth first from the roots, of each node these scene ids name (an occurrence or component at
 * the instance, a part reference or part at the reference); an id met nowhere within FIRST_PATHS_VISITS nodes is left
 * out. For readers (a saved line's comment), never read back.
 */
export function firstPaths(scene: Scene, ids: ReadonlySet<number>, visits = FIRST_PATHS_VISITS): Map<number, string> {
  const out = new Map<number, string>(), paths = new TreePaths(scene);
  let left = visits;
  const found = (id: number | undefined, at: () => string | undefined) => {
    if (id === undefined || !ids.has(id) || out.has(id)) return;
    const p = at();
    if (p !== undefined) out.set(id, p);
  };
  const refs = (path: number[], parts: readonly { id?: number; part: number }[]) => parts.forEach((r, k) => {
    const at = () => paths.pathOf({ path, ref: k });
    found(r.id, at);
    found(scene.parts[r.part]?.id, at);
  });
  refs([], scene.rootParts ?? []);
  const stack: { path: number[]; occurrence: { id?: number; component: number } }[] = [];
  for (let i = scene.roots.length - 1; i >= 0; i--) stack.push({ path: [i], occurrence: scene.roots[i]! });
  while (stack.length && out.size < ids.size && left-- > 0) {
    const { path, occurrence } = stack.pop()!;
    const c = scene.components[occurrence.component];
    const at = () => paths.pathOf({ path });
    found(occurrence.id, at);
    if (!c) continue;
    found(c.id, at);
    refs(path, c.parts);
    for (let j = c.children.length - 1; j >= 0; j--) stack.push({ path: [...path, j], occurrence: c.children[j]! });
  }
  return out;
}
