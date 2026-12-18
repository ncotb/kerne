// A sub-tree as a scene of its own (subScene): one node of the tree (tree-paths.ts names it) its only root, in its own
// frame (its placement the identity), with the components and parts it reaches and nothing else, renumbered, and the
// look it has in the whole model: what its ancestors gave it (their overrides, the topmost component colour above it,
// as partInstances resolves them) an override on the new root. Every exporter takes the result as it takes any scene;
// importing a sub-tree is this right after the importer, before tessellation, so only the sub-tree is meshed.

import { identity } from './walk.ts';
import type { Component, InstanceOverride, Layer, Part, PartRef, Scene } from './scene.ts';
import type { TreeNodeRef } from './tree-paths.ts';

/**
 * The occurrences along `path` (the root's then each child's); undefined if it names none, or goes through a cycle (a
 * component inside itself), which the tree never shows (instances, TreePaths).
 */
function along(scene: Scene, path: readonly number[]) {
  const occs = [];
  const seen = new Set<number>();
  let occ = scene.roots[path[0]!];
  for (let d = 0; occ && scene.components[occ.component] && !seen.has(occ.component); d++) {
    occs.push(occ);
    seen.add(occ.component);
    if (d + 1 >= path.length) break;
    occ = scene.components[occ.component]!.children[path[d + 1]!];
  }
  return occs.length === path.length ? occs : undefined;
}

const startsWith = (p: readonly number[], prefix: readonly number[]) => prefix.length <= p.length
  && prefix.every((x, i) => p[i] === x);

/**
 * The scene of one node and what's beneath it, the node in its own frame; undefined if the scene has no such node
 * (TreePaths.find gives nodes). The result's parts are copies holding the same B-rep models and meshes (their lists
 * copied, so meshing the result adds to its own); the source file's metadata, unit and axes kept, its bounds left out
 * (the importers' boundScene makes them again).
 */
export function subScene(scene: Scene, node: TreeNodeRef): Scene | undefined {
  const isPart = node.ref !== undefined;
  const occs = node.path.length ? along(scene, node.path) : [];
  if (!occs) return undefined;
  const refs = !isPart ? undefined : node.path.length ? scene.components[occs.at(-1)!.component]!.parts
    : scene.rootParts ?? [];
  const ref = refs?.[node.ref!];
  if (isPart ? !ref : !node.path.length) return undefined;

  // The components it reaches, from its own down (a cycle's: kept as definitions, never expanded by the walkers),
  // and the parts theirs place; each numbered in the order first reached.
  const compMap = new Map<number, number>(), partMap = new Map<number, number>();
  const placed = (r: PartRef) => { if (!partMap.has(r.part)) partMap.set(r.part, partMap.size); };
  if (isPart) placed(ref!);
  else {
    const queue = [occs.at(-1)!.component];
    compMap.set(queue[0]!, 0);
    for (let i = 0; i < queue.length; i++) {
      const c = scene.components[queue[i]!]!;
      c.parts.forEach(placed);
      for (const o of c.children) if (!compMap.has(o.component)) { compMap.set(o.component, compMap.size);
        queue.push(o.component); }
    }
  }

  // What the ancestors give it (partInstances' rules): the overrides above it for the whole sub-tree (and, for a part,
  // its own reference's), the deepest material first; any hiding; their per-face materials in order; else the topmost
  // component colour above it.
  const above = isPart ? node.path.length : node.path.length - 1;
  const ancestors = scene.overrides.filter((o) => (o.ref === undefined && o.path.length > 0 && o.path.length <= above
    && startsWith(node.path, o.path)) || (isPart && o.ref === node.ref && o.path.length === node.path.length
    && startsWith(node.path, o.path)));
  ancestors.sort((a, b) => a.path.length - b.path.length);
  const overMaterial = [...ancestors].reverse().find((o) => o.material !== undefined)?.material;
  const compMaterial = occs.slice(0, above).map((o) => scene.components[o.component]!.material)
    .find((m) => m !== undefined);
  const material = overMaterial ?? compMaterial;
  const hidden = ancestors.some((o) => o.visible === false);
  const faces = ancestors.flatMap((o) => o.faceMaterials ?? []).filter((f) => partMap.has(f.part));

  // Materials used by what's kept, numbered in the order first used.
  const matMap = new Map<number, number>();
  const mat = (m: number | undefined) => {
    if (m === undefined) return undefined;
    if (!matMap.has(m)) matMap.set(m, matMap.size);
    return matMap.get(m)!;
  };

  const newRef = (r: PartRef): PartRef => {
    const out: PartRef = { ...r, part: partMap.get(r.part)! };
    if (r.material !== undefined) out.material = mat(r.material)!;
    return out;
  };
  const components: Component[] = [];
  for (const [old, k] of compMap) {
    const c = scene.components[old]!;
    const out: Component = { ...c, parts: c.parts.map(newRef), children: c.children.map((o) => ({ ...o,
      component: compMap.get(o.component)! })) };
    if (c.material !== undefined) out.material = mat(c.material)!;
    components[k] = out;
  }
  const parts: Part[] = [];
  for (const [old, k] of partMap) {
    const p = scene.parts[old]!;
    const out: Part = { ...p, lods: [...p.lods],
      ...(p.meshesFromFile ? { meshesFromFile: [...p.meshesFromFile] } : {}) };
    if (p.material !== undefined) out.material = mat(p.material)!;
    if (p.faceMaterials) out.faceMaterials = p.faceMaterials.map((f) => ({ ...f, material: mat(f.material)! }));
    if (p.stretched) {
      const of = p.stretched.of === undefined ? undefined : partMap.get(p.stretched.of);
      out.stretched = { stretch: p.stretched.stretch, ...(of !== undefined ? { of } : {}) };
    }
    parts[k] = out;
  }

  // The overrides beneath it, their paths from the new root; the ancestors' as one on the new root.
  const at = isPart ? [] : [0];
  const overrides: InstanceOverride[] = [];
  const context: InstanceOverride = { path: at, ...(isPart ? { ref: 0 } : {}), sources: [] };
  if (material !== undefined) context.material = mat(material)!;
  if (hidden) context.visible = false;
  if (faces.length) context.faceMaterials = faces.map((f) => ({ part: partMap.get(f.part)!, face: f.face,
    material: mat(f.material)! }));
  if (context.material !== undefined || context.visible === false || context.faceMaterials) overrides.push(context);
  if (!isPart) {
    for (const o of scene.overrides) {
      if (o.path.length < node.path.length || !startsWith(o.path, node.path)) continue;
      const out: InstanceOverride = { ...o, path: [0, ...o.path.slice(node.path.length)] };
      if (o.material !== undefined) out.material = mat(o.material)!;
      if (o.faceMaterials) out.faceMaterials = o.faceMaterials.filter((f) => partMap.has(f.part)).map((f) => ({
        part: partMap.get(f.part)!, face: f.face, material: mat(f.material)! }));
      overrides.push(out);
    }
  }

  // Layers: their members kept here; a layer left with none dropped, unless it had none.
  const layers: Layer[] = [];
  for (const l of scene.layers) {
    const ps = l.parts.filter((p) => partMap.has(p)), fs = l.faces.filter((f) => partMap.has(f.part));
    if (!ps.length && !fs.length && (l.parts.length || l.faces.length)) continue;
    layers.push({ ...l, parts: ps.map((p) => partMap.get(p)!), faces: fs.map((f) => ({ ...f,
      part: partMap.get(f.part)! })) });
  }

  const { bounds: _b, rootParts: _r, ...rest } = scene;
  return {
    ...rest,
    components,
    roots: isPart ? [] : [{ ...occs.at(-1)!, component: 0, transform: identity() }],
    ...(isPart ? { rootParts: [{ ...newRef(ref!), transform: identity() }] } : {}),
    parts,
    materials: [...matMap.keys()].map((m) => scene.materials[m]!),
    layers,
    overrides,
  };
}
