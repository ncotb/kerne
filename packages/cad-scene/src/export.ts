// What every exporter needs from a scene and its meshes, computed once (README.md):
//
//   looks: each part as it appears, with its materials resolved. All three formats share geometry between instances,
//     but a mesh carries its materials, so instances whose resolved materials differ (an assembly's colour applied
//     top down, an instance override) get different looks; instances with equal looks share one. A look's triangles
//     are reordered so faces with the same material are contiguous: one group per material.
//   nodes: the expanded instance tree, with local transforms and each instance's parts as looks.

import type { Component, Mat4, Mesh, Occurrence, PartRef, Scene } from './scene.ts';
import { assertRigid } from './scene-builder.ts';
import { identity, multiply, partInstances, type PartInstance } from './walk.ts';

/** What the view keeps of each part's export mesh (`meshForExport`, the only mesh it draws). */
export interface ExportViewOptions {
  /** Keep B-rep edges. Default false (the package's README.md). */
  edges?: boolean;
  /** Keep wireframe curves and isolated points. Default false (the package's README.md). */
  curves?: boolean;
  /**
   * Also list the placed parts with nothing to draw (no export mesh, or one without triangles, edges or curves
   * kept), in `ExportNode.bare` and `ExportView.bare`, for formats that write a node without geometry (a part
   * failing its target, written without meshes). Default false: such parts are left out.
   */
  bare?: boolean;
}

/** A part as it appears: its mesh, and its triangles grouped by material. */
export interface Look {
  /** Index into `Scene.parts`. */
  part: number;
  /** The part's `meshForExport`, shared, not copied (its positions minus the part's origin). */
  mesh: Mesh;
  /**
   * The material of faces without one of their own, and of edges, curves and points; undefined: the viewer's default.
   */
  material?: number;
  /**
   * The mesh's triangles, reordered so each group is contiguous (the mesh's own when there's one group), as wide as
   * the mesh's: 16 bits where a thin mesh's are.
   */
  indices: Uint16Array | Uint32Array;
  /** Ranges of `indices`, in the order their materials first appear; they partition `indices`. */
  groups: { material: number | undefined; start: number; count: number }[];
  /** The mesh's face ranges, moved with their triangles: ranges of `indices`, for picking. */
  faces: Mesh['faces'];
  /** Whether its B-rep edges are kept: `ExportViewOptions.edges` asked and the mesh has some. */
  edges: boolean;
  /** Whether its curves and points are kept: `ExportViewOptions.curves` asked and the mesh has some. */
  curves: boolean;
}

/** One component instance in the expanded tree. */
export interface ExportNode {
  /** Indices from the root: into `Scene.roots`, then into each component's `children`. */
  path: number[];
  /** Index into `Scene.components`. */
  component: number;
  /** The occurrence it's an instance of. */
  occurrence: Occurrence;
  /** The occurrence's name, else the component's. */
  name: string;
  /** From this node's coordinates to its parent's (or the scene's, for a root), in millimetres. */
  transform: Mat4;
  /** The component's parts that have something to draw. */
  parts: ExportPart[];
  /** With `ExportViewOptions.bare`, the component's parts with nothing to draw. */
  bare?: ExportBare[];
  /** The component's children, as walk.ts's instances walks them (a component inside itself not again). */
  children: ExportNode[];
}

/** A placed part with nothing to draw (`ExportViewOptions.bare`). */
export interface ExportBare {
  /** Index into `Scene.parts`. */
  part: number;
  /** From the part's coordinates to the node's (or the scene's, at the top). */
  transform: Mat4;
  /** False where an override on its path or its part reference hides it. */
  visible: boolean;
  /** Its part reference. */
  ref: PartRef;
  /** Its part reference's index in its component's `parts` (or, at the top, `Scene.rootParts`). */
  index: number;
}

/** A placed part that has something to draw. */
export interface ExportPart {
  /** Index into `ExportView.looks`. */
  look: number;
  /** From the look's mesh coordinates (the part's minus its origin) to the node's (or the scene's, at the top). */
  transform: Mat4;
  /** False where an override on its path or its part reference hides it. */
  visible: boolean;
  /** Its part reference (its name, sources and product: a placed part is a node of its own), and its index. */
  ref: PartRef;
  /** Its part reference's index in its component's `parts` (or, at the top, `Scene.rootParts`). */
  index: number;
}

/** What every exporter needs from a scene: its parts' looks and the expanded tree (exportView). */
export interface ExportView {
  /** Each part as it appears, shared by the instances whose resolved materials are equal. */
  looks: Look[];
  /** The scene's root parts that have something to draw. */
  parts: ExportPart[];
  /** With `ExportViewOptions.bare`, the scene's root parts with nothing to draw. */
  bare?: ExportBare[];
  /** The tree's roots, one for each of `Scene.roots`. */
  roots: ExportNode[];
}

/** A placed part's name in a tree: its own, else its product's, else its part's. */
export function placedName(scene: Scene, ref: PartRef): string {
  return ref.name ?? ref.product?.name ?? scene.parts[ref.part]?.name ?? '';
}

function translation(v: readonly number[]): Mat4 {
  const m = identity();
  m[12] = v[0]!; m[13] = v[1]!; m[14] = v[2]!;
  return m;
}

/**
 * The export view of a scene: each part as its `meshForExport` draws it (a part without one draws nothing). Throws
 * unless the scene's placements are rigid (assertRigid).
 */
export function exportView(scene: Scene, opts: ExportViewOptions = {}): ExportView {
  assertRigid(scene);
  const edges = opts.edges ?? false, curves = opts.curves ?? false;
  const looks: Look[] = [];
  const lookByKey = new Map<string, number>();

  const lookFor = (part: number, material: number | undefined,
    faceMaterials: ReadonlyMap<number, number>): number | undefined => {
    const mesh = scene.parts[part]?.meshForExport;
    if (!mesh) return undefined;
    const hasEdges = edges && !!mesh.edges?.length;
    const hasCurves = curves && (!!mesh.curves?.length || !!mesh.pointSources?.length);
    if (!mesh.indices.length && !hasEdges && !hasCurves) return undefined;
    // Each face range's material (its own, else the default); these and the default decide the look.
    const perFace = mesh.faces.map((f) => (f.source === null ? undefined : faceMaterials.get(f.source)) ?? material);
    const key = `${part}:${material}:${perFace.join(',')}`;
    const known = lookByKey.get(key);
    if (known !== undefined) return known;
    const look: Look = { part, mesh, ...group(mesh, perFace, material), edges: hasEdges, curves: hasCurves };
    if (material !== undefined) look.material = material;
    lookByKey.set(key, looks.length);
    looks.push(look);
    return looks.length - 1;
  };

  // Resolved appearance per component instance, in its parts' order (partInstances yields them so).
  const resolved = new Map<string, PartInstance[]>();
  for (const pi of partInstances(scene)) {
    const key = pi.path.join('/');
    let list = resolved.get(key);
    if (!list) resolved.set(key, (list = []));
    list.push(pi);
  }

  // A component instance's placed parts (the empty path's: the root parts), those with nothing to draw in `bare`
  // where asked.
  const placedParts = (refs: readonly PartRef[], path: number[], bare?: ExportBare[]): ExportPart[] => {
    const out: ExportPart[] = [];
    for (const pi of resolved.get(path.join('/')) ?? []) {
      const look = lookFor(pi.part, pi.material, pi.faceMaterials);
      if (look === undefined) {
        bare?.push({ part: pi.part, transform: pi.ref.transform, visible: pi.visible, ref: pi.ref,
          index: refs.indexOf(pi.ref) });
        continue;
      }
      out.push({ look, transform: multiply(pi.ref.transform, translation(looks[look]!.mesh.origin)),
        visible: pi.visible, ref: pi.ref, index: refs.indexOf(pi.ref) });
    }
    return out;
  };

  // The tree, as `instances` walks it (a component inside itself isn't expanded again).
  const visit = (occ: Occurrence, path: number[], onPath: Set<number>): ExportNode => {
    const comp: Component = scene.components[occ.component]!;
    const node: ExportNode = {
      path, component: occ.component, occurrence: occ, name: occ.name ?? comp.name, transform: occ.transform, parts: [],
      children: [],
    };
    const bare = opts.bare ? [] as ExportBare[] : undefined;
    node.parts = placedParts(comp.parts, path, bare);
    if (bare?.length) node.bare = bare;
    comp.children.forEach((child, i) => {
      if (onPath.has(child.component)) return;
      onPath.add(child.component);
      node.children.push(visit(child, [...path, i], onPath));
      onPath.delete(child.component);
    });
    return node;
  };
  const bare = opts.bare ? [] as ExportBare[] : undefined;
  const parts = placedParts(scene.rootParts ?? [], [], bare);
  const roots = scene.roots.map((occ, i) => visit(occ, [i], new Set([occ.component])));
  return { looks, parts, ...(bare?.length ? { bare } : {}), roots };
}

/**
 * The view without the tree nodes that have nothing beneath them for which `keep` holds (by default any placed part),
 * or for whose bare parts (`ExportViewOptions.bare`) `keepBare` holds (by default any): exporters leave out empty
 * nodes unless asked to keep them. Kept nodes keep all their parts.
 */
export function pruneView(view: ExportView, keep: (p: ExportPart) => boolean = () => true,
  keepBare: (p: ExportBare) => boolean = () => true): ExportView {
  const prune = (n: ExportNode): ExportNode | undefined => {
    const children = n.children.map(prune).filter((c) => c !== undefined);
    if (!children.length && !n.parts.some(keep) && !n.bare?.some(keepBare)) return undefined;
    return { ...n, children };
  };
  return { looks: view.looks, parts: view.parts, ...(view.bare ? { bare: view.bare } : {}),
    roots: view.roots.map(prune).filter((r) => r !== undefined) };
}

/**
 * A mesh's triangles reordered by face material, groups in order of first appearance; a mesh without faces is one
 * group.
 */
function group(mesh: Mesh, perFace: (number | undefined)[],
  material: number | undefined): Pick<Look, 'indices' | 'groups' | 'faces'> {
  const order: (number | undefined)[] = [];
  const ranges = new Map<number | undefined, number[]>();
  mesh.faces.forEach((f, k) => {
    const m = perFace[k];
    let list = ranges.get(m);
    if (!list) { ranges.set(m, (list = [])); order.push(m); }
    list.push(k);
  });
  if (order.length <= 1) {
    const m = order.length ? order[0] : material;
    return { indices: mesh.indices,
      groups: mesh.indices.length ? [{ material: m, start: 0, count: mesh.indices.length }] : [], faces: mesh.faces };
  }
  const indices = mesh.indices instanceof Uint16Array ? new Uint16Array(mesh.indices.length)
    : new Uint32Array(mesh.indices.length);
  const groups: Look['groups'] = [];
  const faces: Look['faces'] = [];
  let at = 0;
  for (const m of order) {
    const start = at;
    for (const k of ranges.get(m)!) {
      const f = mesh.faces[k]!;
      indices.set(mesh.indices.subarray(f.start, f.start + f.count), at);
      faces.push({ source: f.source, start: at, count: f.count });
      at += f.count;
    }
    if (at > start) groups.push({ material: m, start, count: at - start });
  }
  return { indices, groups, faces };
}
