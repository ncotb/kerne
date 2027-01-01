// Walking a scene: the expanded tree of instances with their world transforms and resolved appearance, and a
// structural check.

import type { Mat4, Mesh, Part, PartRef, Scene } from './scene.ts';
import { isRigid } from './scene-builder.ts';
import { isNodeId, sceneNodes, type NodeAt } from './scene-ids.ts';
import { isMeshId } from './mesh-ids.ts';

/**
 * The scene's millimetres, Z up, to `unit` (millimetres per it), Y up: (x, y, z) mm -> (x, z, -y) / unit. Column-major.
 * The glTF exporter puts it on its top nodes.
 */
export function yUpFrame(unit: number): Mat4 {
  const k = 1 / unit;
  return Float64Array.of(k, 0, 0, 0, 0, 0, -k, 0, 0, k, 0, 0, 0, 0, 0, 1);
}

/**
 * The length units an export can be asked for, in millimetres per unit: what kerne-cli convert's --unit and the
 * viewer's export dialog offer. Each exporter's `unit` option takes the number; absent, its format's default.
 */
export const LENGTH_UNITS = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 } as const;
/** A name of `LENGTH_UNITS`: `mm`, `cm`, `m`, `in` or `ft`. */
export type LengthUnitName = keyof typeof LENGTH_UNITS;

/** Millimetres, Z up, to metres, Y up: glTF's convention. */
export const Y_UP_METRES: Mat4 = yUpFrame(1000);

/** A new identity matrix. */
export function identity(): Mat4 {
  const m = new Float64Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

/** A new matrix, the product `a * b` (`b` applied first). */
export function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Float64Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r]! * b[c * 4 + k]!;
      out[c * 4 + r] = s;
    }
  }
  return out;
}

/** A new matrix scaling evenly by `s` about the origin. */
export function scaling(s: number): Mat4 {
  const m = identity();
  m[0] = m[5] = m[10] = s;
  return m;
}

/** One instance of a component in the expanded tree. */
export interface ComponentInstance {
  /** Indices from the root: into `roots`, then into each component's `children`. */
  path: number[];
  /** Index into `Scene.components`. */
  component: number;
  /** From the component's coordinates to the scene's, in millimetres. */
  transform: Mat4;
}

/**
 * Every component instance, depth first in order. A component that (through a cycle) contains itself is not
 * expanded again inside itself.
 */
export function* instances(scene: Scene): Generator<ComponentInstance> {
  function* visit(component: number, path: number[], transform: Mat4,
    onPath: Set<number>): Generator<ComponentInstance> {
    yield { path, component, transform };
    const children = scene.components[component]!.children;
    for (let i = 0; i < children.length; i++) {
      const occ = children[i]!;
      if (onPath.has(occ.component)) continue;
      onPath.add(occ.component);
      yield* visit(occ.component, [...path, i], multiply(transform, occ.transform), onPath);
      onPath.delete(occ.component);
    }
  }
  for (let i = 0; i < scene.roots.length; i++) {
    const occ = scene.roots[i]!;
    yield* visit(occ.component, [i], occ.transform, new Set([occ.component]));
  }
}

/** Each definition's number among the placed ones (`placedNumbers`): -1 where placed nowhere. */
export interface PlacedNumbers {
  /** By index into `Scene.components`: its rank among the components the roots reach, in index order. */
  components: Int32Array;
  /** By index into `Scene.parts`: its rank among the parts placed by a reached component or a root part. */
  parts: Int32Array;
}

/**
 * The definitions the scene places, numbered in their tables' order with those placed nowhere skipped: what an
 * exporter writes where it names a part or component by number, so a definition placed nowhere changes no number of
 * the others (the output as for the scene without it). A component is placed when a root reaches it through
 * occurrences, a part when such a component or a root part reference places it.
 */
export function placedNumbers(scene: Scene): PlacedNumbers {
  const nc = scene.components.length, np = scene.parts.length;
  const reached = new Uint8Array(nc), used = new Uint8Array(np);
  const stack: number[] = [];
  const reach = (c: number) => {
    if (c >= 0 && c < nc && !reached[c]) reached[c] = 1, stack.push(c);
  };
  for (const o of scene.roots) reach(o.component);
  while (stack.length) {
    const c = scene.components[stack.pop()!]!;
    for (const o of c.children) reach(o.component);
    for (const r of c.parts) if (r.part >= 0 && r.part < np) used[r.part] = 1;
  }
  for (const r of scene.rootParts ?? []) if (r.part >= 0 && r.part < np) used[r.part] = 1;
  const rank = (flags: Uint8Array) => {
    const out = new Int32Array(flags.length).fill(-1);
    let n = 0;
    for (let i = 0; i < flags.length; i++) if (flags[i]) out[i] = n++;
    return out;
  };
  return { components: rank(reached), parts: rank(used) };
}

/**
 * Drops the definitions the scene places nowhere (placedNumbers), every index into the tables moved to its new place
 * (keepDefinitions). Overrides' paths run through placed components only, so they stay. For a caller with no use for
 * definitions placed nowhere (an export: exporters skip them), so none is healed, meshed or judged. Returns how many
 * of each it dropped.
 */
export function dropUnplaced(scene: Scene): { components: number; parts: number } {
  const n = placedNumbers(scene);
  return keepDefinitions(scene, { components: n.components.map((x) => (x >= 0 ? 1 : 0)),
    parts: n.parts.map((x) => (x >= 0 ? 1 : 0)) });
}

/**
 * Keeps the components and parts flagged (non-zero), dropping the rest, every index into the tables moved to its new
 * place: placements', layers', overrides' face materials', copies' `stretched.of` (an `of`, a layer's part or a face
 * material of a part dropped goes). The caller keeps what a kept placement places, roots' and root parts' included
 * (a placement of something dropped is left pointing at -1, which validate reports); overrides are left as they are.
 * Returns how many of each it dropped.
 */
export function keepDefinitions(scene: Scene, keep: { components: ArrayLike<number>; parts: ArrayLike<number> }):
  { components: number; parts: number } {
  const np = scene.parts.length, nc = scene.components.length;
  const rank = (flags: ArrayLike<number>, n: number) => {
    const out = new Int32Array(n).fill(-1);
    let k = 0;
    for (let i = 0; i < n; i++) if (flags[i]) out[i] = k++;
    return out;
  };
  const pr = rank(keep.parts, np), cr = rank(keep.components, nc);
  const comps = scene.components.filter((_, i) => cr[i]! >= 0), parts = scene.parts.filter((_, i) => pr[i]! >= 0);
  const dropped = { components: nc - comps.length, parts: np - parts.length };
  if (!dropped.components && !dropped.parts) return dropped;
  const part = (i: number) => (i >= 0 && i < np ? pr[i]! : i), kept = (i: number) => part(i) !== -1;
  const component = (i: number) => (i >= 0 && i < nc ? cr[i]! : i);
  for (const c of comps) {
    for (const o of c.children) o.component = component(o.component);
    for (const r of c.parts) r.part = part(r.part);
  }
  for (const o of scene.roots) o.component = component(o.component);
  for (const r of scene.rootParts ?? []) r.part = part(r.part);
  for (const l of scene.layers) {
    l.parts = l.parts.filter(kept).map(part);
    l.faces = l.faces.filter((f) => kept(f.part)).map((f) => ({ ...f, part: part(f.part) }));
  }
  for (const o of scene.overrides) {
    if (o.faceMaterials) o.faceMaterials = o.faceMaterials.filter((f) => kept(f.part)).map((f) => ({ ...f,
      part: part(f.part) }));
  }
  for (const p of parts) {
    if (p.stretched?.of === undefined) continue;
    p.stretched = kept(p.stretched.of) ? { ...p.stretched, of: part(p.stretched.of) }
      : { stretch: p.stretched.stretch };
  }
  scene.components = comps;
  scene.parts = parts;
  return dropped;
}

/** One placed part, with its appearance resolved. */
export interface PartInstance {
  /** The component instance's path; empty for a root part (`Scene.rootParts`). */
  path: number[];
  /** Index into `Scene.parts`. */
  part: number;
  /** The part reference that places it. */
  ref: PartRef;
  /** From the part's coordinates to the scene's. */
  transform: Mat4;
  /** The material of faces without one of their own; undefined: the viewer's default. */
  material?: number;
  /** Per-face materials, by face source id. */
  faceMaterials: Map<number, number>;
  /** False where an override on its path or its part reference hides it. */
  visible: boolean;
}

/**
 * Every placed part, with materials resolved top down, as the CAx-IF styling practice has it (an assembly's style
 * applies to everything in it, regardless of how the parts are styled):
 *
 * 1. an instance override with a material, the deepest on the path first, recolours the whole part instance;
 * 2. otherwise the topmost component on the path with a material does;
 * 3. otherwise the part reference's material, else the part's, with the part's per-face materials on top.
 *
 * Instance overrides' per-face materials apply last. A part instance is hidden if an override on its path or its part
 * reference says so.
 */
export function* partInstances(scene: Scene): Generator<PartInstance> {
  const overrides = new Map<string, Scene['overrides']>();
  for (const o of scene.overrides) {
    const key = o.path.join('/');
    let list = overrides.get(key);
    if (!list) overrides.set(key, (list = []));
    list.push(o);
  }
  // Component instances by path, for the components along each path.
  const byPath = new Map<string, ComponentInstance>();
  // (The root parts first, as a component's parts come before its children; their overrides at the empty path.)
  const tops = { path: [], component: -1, transform: identity() };
  for (const inst of [tops, ...instances(scene)]) {
    byPath.set(inst.path.join('/'), inst);
    const refs = inst.component < 0 ? scene.rootParts ?? [] : scene.components[inst.component]!.parts;
    const prefixes = inst.path.map((_, i) => inst.path.slice(0, i + 1).join('/'));
    const chain = prefixes.map((p) => byPath.get(p)!);
    const here = inst.path.join('/');
    const pathAll = inst.component < 0 ? overrides.get('') ?? [] : prefixes.flatMap((p) => overrides.get(p) ?? []);
    const componentMaterial = chain.map((c) => scene.components[c.component]!.material).find((m) => m !== undefined);
    for (const [r, ref] of refs.entries()) {
      // Overrides along the path, those for one part reference only where it's this one (at this component).
      const pathOverrides = pathAll.filter((o) => o.ref === undefined || (o.ref === r && o.path.join('/') === here));
      const visible = !pathOverrides.some((o) => o.visible === false);
      const overrideMaterial = [...pathOverrides].reverse().find((o) => o.material !== undefined)?.material;
      const part: Part = scene.parts[ref.part]!;
      const faceMaterials = new Map<number, number>();
      let material = overrideMaterial ?? componentMaterial;
      if (material === undefined) {
        material = ref.material ?? part.material;
        for (const f of part.faceMaterials ?? []) faceMaterials.set(f.face, f.material);
      }
      for (const o of pathOverrides) for (const f of o.faceMaterials ?? []) if (f.part === ref.part) faceMaterials.set(
        f.face, f.material);
      const pi: PartInstance = { path: inst.path, part: ref.part, ref,
        transform: multiply(inst.transform, ref.transform), faceMaterials, visible: visible && ref.visible !== false };
      if (material !== undefined) pi.material = material;
      yield pi;
    }
  }
}

/**
 * A structural problem: an index out of range (of a component, a part, a material, a root part reference, an
 * override's part reference), a transform not finite or not rigid, an override's path that leads nowhere, a component
 * that contains itself; a mesh's `tessParams` missing where its `provenance` is 'tessellated', or present where it
 * is neither that nor 'file' (`tessParams`), a mesh of `meshesFromFile` whose provenance isn't 'file'
 * (`fileMeshProvenance`), a slot (`meshForRendering`, ...) holding a mesh neither tessellated nor one of the part's
 * `meshesFromFile` (`slotMesh`).
 */
export type SceneProblemKind = 'componentRange' | 'partRange' | 'materialRange' | 'rootPartRefRange' | 'partRefRange'
  | 'transformNotFinite' | 'transformNotRigid' | 'pathNowhere' | 'cycle' | 'tessParams' | 'fileMeshProvenance'
  | 'slotMesh' | 'idMissing' | 'idInvalid' | 'idDuplicate' | 'idPastCounter' | 'meshIdMissing' | 'meshIdInvalid'
  | 'meshIdPastCounter' | 'meshIdShared';

/** A part's mesh slots, in the order they're checked. */
const SLOTS = ['meshForRendering', 'meshForManufacturing', 'meshForAnalysis', 'meshForExport'] as const;
/** A structural problem: its kind (what logic reads), where in the scene (`at`, a path for people) and its words. */
export interface SceneProblem {
  /** What's wrong: what logic reads. */
  kind: SceneProblemKind;
  /** Where in the scene, as a path for people (`components[2].parts[0]`); empty for a cycle. */
  at: string;
  /** For people: `at` and what's wrong in words; never read by logic. */
  message: string;
}

/**
 * Structural problems in words: indices out of range, transforms not finite or not rigid (a rotation and a
 * translation), components that contain themselves, parts' meshes whose provenance and slots disagree
 * (sceneProblems' messages).
 */
export const validate = (scene: Scene): string[] => sceneProblems(scene).map((p) => p.message);

/** Structural problems as data (validate's, with their kinds). */
export function sceneProblems(scene: Scene): SceneProblem[] {
  const problems: SceneProblem[] = [];
  const say = (kind: SceneProblemKind, at: string, words: string) =>
    problems.push({ kind, at, message: at ? `${at}: ${words}` : words });
  const nc = scene.components.length, np = scene.parts.length, nm = scene.materials.length;
  const finite = (m: Mat4, where: string) => {
    if (m.length !== 16 || !m.every(Number.isFinite)) {
      say('transformNotFinite', where, 'transform is not 16 finite numbers');
    } else if (!isRigid(m)) say('transformNotRigid', where, 'transform isn\'t a rotation and a translation');
  };
  const material = (m: number | undefined, where: string) => {
    if (m !== undefined && !(Number.isInteger(m) && m >= 0 && m < nm)) {
      say('materialRange', where, `material ${m} out of range`);
    }
  };
  scene.roots.forEach((o, i) => {
    if (!(o.component >= 0 && o.component < nc)) {
      say('componentRange', `roots[${i}]`, `component ${o.component} out of range`);
    }
    finite(o.transform, `roots[${i}]`);
  });
  (scene.rootParts ?? []).forEach((r, k) => {
    if (!(r.part >= 0 && r.part < np)) say('partRange', `rootParts[${k}]`, `part ${r.part} out of range`);
    finite(r.transform, `rootParts[${k}]`);
    material(r.material, `rootParts[${k}]`);
  });
  scene.components.forEach((c, i) => {
    material(c.material, `components[${i}]`);
    c.children.forEach((o, k) => {
      if (!(o.component >= 0 && o.component < nc)) {
        say('componentRange', `components[${i}].children[${k}]`, `component ${o.component} out of range`);
      }
      finite(o.transform, `components[${i}].children[${k}]`);
    });
    c.parts.forEach((r, k) => {
      if (!(r.part >= 0 && r.part < np)) {
        say('partRange', `components[${i}].parts[${k}]`, `part ${r.part} out of range`);
      }
      finite(r.transform, `components[${i}].parts[${k}]`);
      material(r.material, `components[${i}].parts[${k}]`);
    });
  });
  scene.parts.forEach((p, i) => {
    material(p.material, `parts[${i}]`);
    for (const f of p.faceMaterials ?? []) material(f.material, `parts[${i}].faceMaterials`);
    const params = (m: Mesh, at: string) => {
      // (A file mesh may carry the parameters its file recorded, our own export read back; a mesh whose provenance
      // isn't said may not.)
      if (m.provenance === 'tessellated' ? m.tessParams === undefined
        : m.provenance !== 'file' && m.tessParams !== undefined) {
        say('tessParams', at, m.tessParams ? 'tessParams on a mesh neither tessellated nor from a file'
          : 'tessellated mesh without tessParams');
      }
    };
    const files = new Set(p.meshesFromFile ?? []);
    (p.meshesFromFile ?? []).forEach((m, k) => {
      if (m.provenance !== 'file') {
        say('fileMeshProvenance', `parts[${i}].meshesFromFile[${k}]`, 'provenance isn\'t file');
      }
      params(m, `parts[${i}].meshesFromFile[${k}]`);
    });
    for (const slot of SLOTS) {
      const m = p[slot];
      if (!m) continue;
      params(m, `parts[${i}].${slot}`);
      if (!(m.provenance === 'tessellated' || (m.provenance === 'file' && files.has(m)))) {
        say('slotMesh', `parts[${i}].${slot}`, 'neither tessellated nor one of the part\'s meshesFromFile');
      }
    }
  });
  // Overrides: a path that leads somewhere, a part reference that's there, materials in range.
  scene.overrides.forEach((o, i) => {
    if (!o.path.length && o.ref !== undefined) {
      if (!(o.ref !== undefined && o.ref >= 0 && o.ref < (scene.rootParts?.length ?? 0))) {
        say('rootPartRefRange', `overrides[${i}]`, `root part reference ${o.ref} out of range`);
      }
      material(o.material, `overrides[${i}]`);
      for (const f of o.faceMaterials ?? []) material(f.material, `overrides[${i}].faceMaterials`);
      return;
    }
    let comp = scene.roots[o.path[0] ?? -1]?.component;
    for (const k of o.path.slice(1)) {
      comp = comp === undefined ? undefined : scene.components[comp]?.children[k]?.component;
    }
    if (comp === undefined || !o.path.length) {
      say('pathNowhere', `overrides[${i}]`, `path ${o.path.join('/')} leads nowhere`);
    } else if (o.ref !== undefined && !(o.ref >= 0 && o.ref < (scene.components[comp]?.parts.length ?? 0))) {
      say('partRefRange', `overrides[${i}]`, `part reference ${o.ref} out of range`);
    }
    material(o.material, `overrides[${i}]`);
    for (const f of o.faceMaterials ?? []) material(f.material, `overrides[${i}].faceMaterials`);
  });
  // Cycles: a component reachable from itself.
  const state = new Uint8Array(nc); // 0 new, 1 on the stack, 2 done
  const visit = (c: number): void => {
    state[c] = 1;
    for (const o of scene.components[c]!.children) {
      if (!(o.component >= 0 && o.component < nc)) continue;
      if (state[o.component] === 1) say('cycle', '', `component ${o.component} contains itself`);
      else if (state[o.component] === 0) visit(o.component);
    }
    state[c] = 2;
  };
  for (let c = 0; c < nc; c++) if (state[c] === 0) visit(c);
  nodeIds(scene, say);
  meshIds(scene, say);
  return problems;
}

/**
 * Mesh-only parts' ids (mesh-ids.ts), for a part with a counter (Part.nextId) and no B-rep model: every face, curve
 * and point of its file meshes has a valid id below the counter (a mesh of triangles with no face ranges, a face
 * without one, as are points without sources), an edge an id like them or none (one the source doesn't name isn't
 * referable), and no id is held by two kinds (a face's and an edge's, say); one kind may hold an id more than once (a
 * face in several ranges, a line object's segments, a curve in several meshes). By one sort of each
 * part's ids, not a hash.
 */
function meshIds(scene: Scene, say: (kind: SceneProblemKind, at: string, words: string) => void): void {
  const KINDS = ['faces', 'edges', 'curves', 'points'] as const;
  scene.parts.forEach((part, p) => {
    const next = part.nextId;
    if (part.brep || next === undefined) return;
    if (!isMeshId(next) && next !== 2 ** 32) say('meshIdInvalid', `parts[${p}].nextId`, `counter ${next} isn't valid`);
    const meshes = part.meshesFromFile ?? [];
    const listsOf = (m: Mesh): ArrayLike<number | null>[] => [m.faces.map((f) => f.source),
      (m.edges ?? []).map((e) => e.source), (m.curves ?? []).map((c) => c.source), m.pointSources ?? []];
    const lists = meshes.map(listsOf);
    let n = 0;
    for (const ls of lists) for (const l of ls) n += l.length;
    // Each valid id with its kind (id * 4 + kind) and its place (mesh, index), typed: a part's points can be many.
    const keys = new Float64Array(n), mesh = new Uint32Array(n), index = new Uint32Array(n);
    const at = (k: number, kind: number, i: number) => `parts[${p}].meshesFromFile[${k}].${KINDS[kind]}[${i}]`;
    let m = 0;
    lists.forEach((ls, k) => {
      if (!meshes[k]!.faces.length && meshes[k]!.indices.length) {
        say('meshIdMissing', `parts[${p}].meshesFromFile[${k}].faces`, 'triangles of no face');
      }
      if (meshes[k]!.points?.length && !meshes[k]!.pointSources) {
        say('meshIdMissing', `parts[${p}].meshesFromFile[${k}].pointSources`, 'points without sources');
      }
      ls.forEach((ids, kind) => {
        for (let i = 0; i < ids.length; i++) {
          const id = ids[i]!;
          if (id === null) { if (KINDS[kind] !== 'edges') say('meshIdMissing', at(k, kind, i), 'no id'); }
          else if (!isMeshId(id)) say('meshIdInvalid', at(k, kind, i), `id ${id} isn't a valid id`);
          else {
            if (isMeshId(next) && id >= next) {
              say('meshIdPastCounter', at(k, kind, i), `id #${id} not below the counter, ${next}`);
            }
            keys[m] = id * 4 + kind, mesh[m] = k, index[m] = i, m++;
          }
        }
      });
    });
    const order = Uint32Array.from({ length: m }, (_, i) => i).sort((a, b) => keys[a]! - keys[b]!);
    for (let k = 1; k < order.length; k++) {
      const a = order[k - 1]!, b = order[k]!, x = keys[a]!, y = keys[b]!;
      if (Math.floor(x / 4) === Math.floor(y / 4) && x !== y) {
        say('meshIdShared', at(mesh[b]!, y % 4, index[b]!), `id #${Math.floor(y / 4)}, as ${at(mesh[a]!, x % 4,
          index[a]!)}`);
      }
    }
  });
}

/**
 * Scene node ids (scene-ids.ts): each a valid id, no two nodes sharing one; with a counter, every node has one below
 * it. Duplicates by one sort, each node after the first holding an id said.
 */
function nodeIds(scene: Scene, say: (kind: SceneProblemKind, at: string, words: string) => void): void {
  const counted = scene.nextId !== undefined;
  if (counted && !isNodeId(scene.nextId)) say('idInvalid', 'nextId', `counter ${scene.nextId} isn't a valid id`);
  const held: NodeAt[] = [];
  for (const n of sceneNodes(scene)) {
    const id = n.node.id;
    if (id === undefined) {
      if (counted) say('idMissing', n.at, 'no id');
    } else if (!isNodeId(id)) say('idInvalid', n.at, `id ${id} isn't a valid id`);
    else {
      if (counted && isNodeId(scene.nextId) && id >= scene.nextId) {
        say('idPastCounter', n.at, `id #${id} not below the counter, ${scene.nextId}`);
      }
      held.push(n);
    }
  }
  const order = Uint32Array.from(held.keys());
  // (A stable sort: the first holder in scene order comes first.)
  order.sort((a, b) => held[a]!.node.id! - held[b]!.node.id!);
  let first: NodeAt | undefined;
  for (let k = 0; k < order.length; k++) {
    const b = held[order[k]!]!;
    if (first && first.node.id === b.node.id) say('idDuplicate', b.at, `id #${b.node.id!}, as ${first.at}`);
    else first = b;
  }
}
