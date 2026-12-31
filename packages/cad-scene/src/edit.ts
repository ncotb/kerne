// The scene editor: a scene's structure edited by node id (scene-ids.ts), for the operations of an operation tree.
// Its index (each id's kind and place, in typed arrays by id: ids come from one counter) is built once and kept by
// every edit, so a replay of many cheap edits costs about the edits plus the scene, not their product. Nothing is
// spliced while editing: a removed node, and a placement's old place when it moves, stay where they are, dead by the
// index (a node is live where its id's entry names its place, and, for a placement, its parent and what it places are
// live), and finish() compacts the tables and lists once. So between edits the scene holds what was removed: read it
// only after finish(). Each edit returns its value or a problem (edit-codes.ts), the scene unchanged on a problem.

import { appendScene, type Appended } from './append.ts';
import { coded, type CodedDiagnostic } from './codes.ts';
import type { EditDiagnosticData, SceneNodeKind } from './edit-codes.ts';
import type { Component, Diagnostic, InstanceOverride, Layer, Mat4, Occurrence, Part, PartRef, Scene }
  from './scene.ts';
import { isRigid } from './scene-builder.ts';
import { giveSceneIds, isNodeId } from './scene-ids.ts';
import { isLinearStretch, stretchPart } from './stretch.ts';
import { multiply } from './walk.ts';

/** A scene edit's problem code. */
export type EditCode = keyof EditDiagnosticData;
/** What an edit says instead of doing anything: an error diagnostic with its code and data. */
export type EditProblem = CodedDiagnostic<EditCode>;
/** An edit's outcome: its value, or the problem that stopped it (the scene then unchanged). */
export type EditResult<T> = { ok: true; value: T } | { ok: false; problem: EditProblem };

/**
 * Where a node is: a definition or table row by its index, a placement by its parent component's index (-1: at the
 * top, `Scene.roots` or `Scene.rootParts`) and its index in that list.
 */
export type SceneNodeRef = { kind: 'component' | 'part' | 'material' | 'layer'; index: number }
  | { kind: 'occurrence' | 'partRef'; parent: number; index: number };

/** What graft put where: appendScene's offsets, the fragment's ids in the scene, and what it placed under `under`. */
export interface Grafted extends Appended {
  /** A fragment node's id in the scene; undefined for an id the fragment didn't give. */
  sceneId(fragmentId: number): number | undefined;
  /** The ids of the placements graft made at the top under `under`: the fragment's roots, then its root parts. */
  placed: number[];
}

// Kinds by code (0: no node).
const COMPONENT = 1, PART = 2, OCCURRENCE = 3, PART_REF = 4, MATERIAL = 5, LAYER = 6;
const KIND_NAMES: readonly SceneNodeKind[] = ['component', 'part', 'occurrence', 'partRef', 'material', 'layer'];
const ALL: SceneNodeKind[] = [...KIND_NAMES];
const PLACEMENTS: SceneNodeKind[] = ['occurrence', 'partRef'];
/** An entry's flag: an occurrence retargeted since the last finish (overrides below it don't follow it). */
const RETARGETED = 1;

const fail = (code: EditCode, data: EditDiagnosticData[EditCode]): { ok: false; problem: EditProblem } =>
  ({ ok: false, problem: coded('error', code, data as never) as EditProblem });
const done = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });

/** The checked transform's copy, or the problem; a transform that isn't 16 numbers is the caller's bug. */
function rigidCopy(t: Mat4): Mat4 | { ok: false; problem: EditProblem } {
  if (t.length !== 16) throw new TypeError(`a transform of ${t.length} numbers, not 16`);
  if (!isRigid(t)) return fail('edit.notRigid', { transform: Array.from(t) });
  return Float64Array.from(t);
}
const isProblem = (x: unknown): x is { ok: false; problem: EditProblem } =>
  typeof x === 'object' && x !== null && (x as { ok?: unknown }).ok === false;

/**
 * Edits a scene by node id. Its index is built from the scene once (the scene numbered first where it has nodes
 * without ids) and kept by each edit; edit the scene through it only, and call finish() before reading the scene.
 *
 * @throws Error where two nodes of the scene hold one id (validate's idDuplicate): the index can't tell them apart.
 */
export class SceneEditor {
  /** The scene edited. */
  readonly scene: Scene;
  /** Index slots and list entries visited so far (index building, finishing, cycle searches): the work done. */
  visited = 0;
  private kind = new Uint8Array(0);
  private parent = new Int32Array(0);
  private slot = new Int32Array(0);
  private flags = new Uint8Array(0);
  /** Per component, the cycle search's mark (`generation` where seen in this search). */
  private stamp = new Uint32Array(0);
  private generation = 0;
  /** Whether a node was removed, moved or retargeted since the last finish. */
  private dirty = false;

  constructor(scene: Scene) {
    this.scene = scene;
    giveSceneIds(scene);
    this.build();
  }

  /** Where the live node with this id is; undefined where there's none. */
  find(id: number): SceneNodeRef | undefined {
    if (!isNodeId(id) || id >= this.kind.length) return undefined;
    const k = this.kind[id]!;
    if (!k) return undefined;
    if (k === OCCURRENCE || k === PART_REF) {
      const p = this.parent[id]!, i = this.slot[id]!;
      const node = this.list(k, p)[i];
      if (!node || !this.livePlacement(k, p, i, node)) return undefined;
      return { kind: KIND_NAMES[k - 1] as 'occurrence' | 'partRef', parent: p, index: i };
    }
    return { kind: KIND_NAMES[k - 1] as 'component' | 'part' | 'material' | 'layer', index: this.slot[id]! };
  }

  /** Names a node: any kind. */
  rename(id: number, name: string): EditResult<void> {
    const r = this.get(id, ALL);
    if (isProblem(r)) return r;
    this.node(r).name = name;
    return done(undefined);
  }

  /**
   * Removes a node: a component or part with every placement of it (and a component with what it holds), a
   * placement alone (what it placed stays, placed or not), a layer. A material can't be removed (others refer to it
   * by index).
   */
  remove(id: number): EditResult<void> {
    const r = this.get(id, ['component', 'part', 'occurrence', 'partRef', 'layer']);
    if (isProblem(r)) return r;
    this.kind[id] = 0;
    this.dirty = true;
    return done(undefined);
  }

  /**
   * Places a component under a component (`under`, an id; null: at the top) by a rigid transform, last among its
   * siblings; refused where the component would contain itself. Returns the new occurrence's id.
   */
  addOccurrence(component: number, under: number | null, transform: Mat4, name?: string): EditResult<number> {
    const c = this.get(component, ['component']);
    if (isProblem(c)) return c;
    const u = this.under(under);
    if (isProblem(u)) return u;
    const t = rigidCopy(transform);
    if (isProblem(t)) return t;
    if (this.cycle(c.index, u)) return fail('edit.cycle', { component, under: under! });
    const id = this.fresh();
    const o: Occurrence = { id, component: c.index, transform: t, sources: [], properties: {},
      ...(name !== undefined ? { name } : {}) };
    const list = this.list(OCCURRENCE, u) as Occurrence[];
    list.push(o);
    this.set(id, OCCURRENCE, u, list.length - 1);
    return done(id);
  }

  /** Places a part under a component (`under`, an id; null: at the top) by a rigid transform. Returns its id. */
  addPartRef(part: number, under: number | null, transform: Mat4, name?: string): EditResult<number> {
    const p = this.get(part, ['part']);
    if (isProblem(p)) return p;
    const u = this.under(under);
    if (isProblem(u)) return u;
    const t = rigidCopy(transform);
    if (isProblem(t)) return t;
    const id = this.fresh();
    const r: PartRef = { id, part: p.index, transform: t, ...(name !== undefined ? { name } : {}) };
    const list = this.list(PART_REF, u) as PartRef[];
    list.push(r);
    this.set(id, PART_REF, u, list.length - 1);
    return done(id);
  }

  /**
   * Moves a placement under another component (`under`, an id; null: the top), last among its siblings there, with
   * the transform it is to have there; refused where the component it places would contain itself. Its id, name and
   * the rest go with it; overrides on it and below it don't.
   */
  reparent(id: number, under: number | null, transform: Mat4): EditResult<void> {
    const r = this.get(id, PLACEMENTS);
    if (isProblem(r)) return r;
    const u = this.under(under);
    if (isProblem(u)) return u;
    const t = rigidCopy(transform);
    if (isProblem(t)) return t;
    const k = r.kind === 'occurrence' ? OCCURRENCE : PART_REF, old = this.node(r) as Occurrence | PartRef;
    if (k === OCCURRENCE && this.cycle((old as Occurrence).component, u)) {
      const component = this.scene.components[(old as Occurrence).component]!.id!;
      return fail('edit.cycle', { component, under: under! });
    }
    const list = this.list(k, u) as (Occurrence | PartRef)[];
    list.push({ ...old, transform: t });
    this.set(id, k, u, list.length - 1);
    this.dirty = true;
    return done(undefined);
  }

  /** Sets a placement's transform: rigid only. */
  setTransform(id: number, transform: Mat4): EditResult<void> {
    const r = this.get(id, PLACEMENTS);
    if (isProblem(r)) return r;
    const t = rigidCopy(transform);
    if (isProblem(t)) return t;
    (this.node(r) as Occurrence | PartRef).transform = t;
    return done(undefined);
  }

  /**
   * Points a placement at another definition: a part reference at a part, an occurrence at a component (refused where
   * the component would contain itself). It keeps its id, name, transform, sources and properties; overrides below an
   * occurrence (of the component it placed) are dropped.
   */
  retarget(id: number, definition: number): EditResult<void> {
    const r = this.get(id, PLACEMENTS);
    if (isProblem(r)) return r;
    if (r.kind === 'partRef') {
      const p = this.get(definition, ['part']);
      if (isProblem(p)) return p;
      (this.node(r) as PartRef).part = p.index;
      return done(undefined);
    }
    const c = this.get(definition, ['component']);
    if (isProblem(c)) return c;
    const parent = (r as { parent: number }).parent;
    if (this.cycle(c.index, parent)) {
      return fail('edit.cycle', { component: definition, under: this.scene.components[parent]!.id! });
    }
    (this.node(r) as Occurrence).component = c.index;
    this.flags[id] = this.flags[id]! | RETARGETED;
    this.dirty = true;
    return done(undefined);
  }

  /**
   * Grafts a fragment (a scene of its own, millimetres) under a component (`under`, an id; null: the top), by
   * appendScene: its definitions and tables appended, its ids offset, its roots and root parts placed under `under`
   * with `placement` (rigid) before each one's transform. Its overrides follow its roots: at the top as they are,
   * under a component once for each of that component's instances (none where it has none). The fragment is
   * numbered first where it has nodes without ids, and taken over, not copied.
   */
  graft(fragment: Scene, under: number | null, placement: Mat4): EditResult<Grafted> {
    const u = this.under(under);
    if (isProblem(u)) return u;
    const t = rigidCopy(placement);
    if (isProblem(t)) return t;
    const s = this.scene;
    giveSceneIds(fragment);
    const fragmentNext = fragment.nextId!;
    // (The instances of `under` before the fragment is in: its overrides' paths start at each.)
    const instancePaths = u >= 0 && fragment.overrides.length ? this.instancePaths(u) : [];
    const overridesBefore = s.overrides.length;
    const at = appendScene(s, fragment);
    this.ensure(s.nextId!);
    for (let i = at.materials; i < s.materials.length; i++) this.set(s.materials[i]!.id!, MATERIAL, -1, i);
    for (let i = at.layers; i < s.layers.length; i++) this.set(s.layers[i]!.id!, LAYER, -1, i);
    for (let i = at.parts; i < s.parts.length; i++) this.set(s.parts[i]!.id!, PART, -1, i);
    for (let i = at.components; i < s.components.length; i++) this.indexComponent(i);
    const placed: number[] = [];
    const roots = s.roots.splice(at.roots), rootParts = (s.rootParts ?? []).splice(at.rootParts);
    for (const o of roots) o.transform = multiply(t, o.transform);
    for (const r of rootParts) r.transform = multiply(t, r.transform);
    const children = this.list(OCCURRENCE, u) as Occurrence[], refs = this.list(PART_REF, u) as PartRef[];
    const childBase = children.length, refBase = refs.length;
    for (const o of roots) {
      children.push(o);
      this.set(o.id!, OCCURRENCE, u, children.length - 1);
      placed.push(o.id!);
    }
    for (const r of rootParts) {
      refs.push(r);
      this.set(r.id!, PART_REF, u, refs.length - 1);
      placed.push(r.id!);
    }
    if (u >= 0) {
      const moved = s.overrides.splice(overridesBefore);
      for (const path of instancePaths) {
        for (const o of moved) {
          if (o.path.length) {
            s.overrides.push({ ...structuredClone(o), path: [...path, childBase + o.path[0]! - at.roots,
              ...o.path.slice(1)] });
          } else if (o.ref !== undefined) {
            s.overrides.push({ ...structuredClone(o), path: [...path], ref: refBase + o.ref - at.rootParts });
          }
        }
      }
    }
    const offset = at.idOffset;
    return done({ ...at, placed,
      sceneId: (id: number) => (isNodeId(id) && id < fragmentNext ? id + offset : undefined) });
  }

  /** Adds an empty component placed nowhere (placements of it, and in it, added after). Returns its id. */
  addComponent(name: string): EditResult<number> {
    const id = this.fresh();
    this.scene.components.push({ id, name, sources: [], properties: {}, parts: [], children: [] });
    this.set(id, COMPONENT, -1, this.scene.components.length - 1);
    return done(id);
  }

  /**
   * Makes a stretched copy of a part (stretch.ts's stretchPart: `stretch` a linear map, no translation), placed
   * nowhere, with its own id: retarget points placements at it. Returns its id and what stretching said (the B-rep
   * kept only under a similarity), for the caller to keep. `ready`: what an earlier stretchPart(part, stretch) made
   * of this part under this stretch (a replay's), added as it is without stretching again (the caller's to match);
   * its `stretched.of` set to the part here, its id given here.
   */
  stretchPart(id: number, stretch: Mat4, ready?: { part: Part; diagnostics: Diagnostic[] }):
    EditResult<{ id: number; diagnostics: Diagnostic[] }> {
    const r = this.get(id, ['part']);
    if (isProblem(r)) return r;
    if (!isLinearStretch(stretch)) return fail('edit.notStretch', { stretch: Array.from(stretch) });
    const original = this.scene.parts[r.index]!;
    const { part, diagnostics } = ready
      ? { part: { ...ready.part, stretched: { stretch: Float64Array.from(stretch), of: r.index } },
        diagnostics: ready.diagnostics }
      : stretchPart(original, stretch, { of: r.index });
    const copy = this.fresh();
    part.id = copy;
    this.scene.parts.push(part);
    this.set(copy, PART, -1, this.scene.parts.length - 1);
    const source = original.sources[0];
    return done({ id: copy, diagnostics: diagnostics.map((d) => (source ? { ...d, source } : d)) });
  }

  /**
   * Compacts the scene once after edits: what was removed, and what a removed definition held or was placed by,
   * dropped from the tables and lists; every index moved to its new place (placements' definitions, layers' parts,
   * overrides' paths and parts, copies' `stretched.of`); overrides through a removed or moved placement, and below a
   * retargeted occurrence, dropped. The index is built again. Nothing to do where nothing was removed, moved or
   * retargeted.
   */
  finish(): void {
    if (!this.dirty) return;
    const s = this.scene;
    const number = (rows: { id?: number }[], k: number) => {
      const out = new Int32Array(rows.length).fill(-1);
      let n = 0;
      for (let i = 0; i < rows.length; i++) {
        this.visited++;
        if (this.liveDef(k, i)) out[i] = n++;
      }
      return out;
    };
    const comps = number(s.components, COMPONENT), parts = number(s.parts, PART), layers = number(s.layers, LAYER);
    // Each list's live entries' new indices (-1: dropped), by its parent (-1: the top).
    const listMap = (k: number, p: number) => {
      const list = this.list(k, p), out = new Int32Array(list.length).fill(-1);
      let n = 0;
      for (let i = 0; i < list.length; i++) {
        this.visited++;
        if (this.livePlacement(k, p, i, list[i]!)) out[i] = n++;
      }
      return out;
    };
    const childMaps: (Int32Array | undefined)[] = [], refMaps: (Int32Array | undefined)[] = [];
    for (let c = 0; c < s.components.length; c++) {
      if (comps[c]! < 0) continue;
      childMaps[c] = listMap(OCCURRENCE, c);
      refMaps[c] = listMap(PART_REF, c);
    }
    const rootMap = listMap(OCCURRENCE, -1), rootRefMap = listMap(PART_REF, -1);
    // Overrides, walked through the lists as they are.
    const overrides: InstanceOverride[] = [];
    for (const o of s.overrides) {
      this.visited++;
      const kept = this.overrideMoved(o, rootMap, rootRefMap, childMaps, refMaps);
      if (!kept) continue;
      if (kept.faceMaterials) {
        kept.faceMaterials = kept.faceMaterials.filter((f) => !(f.part >= 0 && f.part < parts.length)
          || parts[f.part]! >= 0).map((f) => (f.part >= 0 && f.part < parts.length ? { ...f, part: parts[f.part]! }
          : f));
      }
      overrides.push(kept);
    }
    const compact = <T>(list: T[], map: Int32Array): T[] => list.filter((_, i) => map[i]! >= 0);
    const moveOccurrence = (o: Occurrence) => { o.component = comps[o.component]!; return o; };
    const moveRef = (r: PartRef) => { r.part = parts[r.part]!; return r; };
    for (let c = 0; c < s.components.length; c++) {
      if (comps[c]! < 0) continue;
      const comp = s.components[c]!;
      comp.children = compact(comp.children, childMaps[c]!).map(moveOccurrence);
      comp.parts = compact(comp.parts, refMaps[c]!).map(moveRef);
    }
    s.roots = compact(s.roots, rootMap).map(moveOccurrence);
    if (s.rootParts) s.rootParts = compact(s.rootParts, rootRefMap).map(moveRef);
    s.components = compact(s.components, comps);
    s.parts = compact(s.parts, parts);
    for (const p of s.parts) {
      if (p.stretched?.of === undefined) continue;
      const of = p.stretched.of >= 0 && p.stretched.of < parts.length ? parts[p.stretched.of]! : -1;
      p.stretched = of >= 0 ? { ...p.stretched, of } : { stretch: p.stretched.stretch };
    }
    s.layers = compact(s.layers, layers);
    for (const l of s.layers) {
      const inRange = (p: number) => p >= 0 && p < parts.length;
      l.parts = l.parts.filter((p) => !inRange(p) || parts[p]! >= 0).map((p) => (inRange(p) ? parts[p]! : p));
      l.faces = l.faces.filter((f) => !inRange(f.part) || parts[f.part]! >= 0)
        .map((f) => (inRange(f.part) ? { ...f, part: parts[f.part]! } : f));
    }
    s.overrides = overrides;
    this.build();
  }

  // -- The index.

  private build(): void {
    const s = this.scene, n = s.nextId!;
    this.kind = new Uint8Array(n);
    this.parent = new Int32Array(n);
    this.slot = new Int32Array(n);
    this.flags = new Uint8Array(n);
    this.dirty = false;
    this.building = true;
    s.materials.forEach((m, i) => this.set(m.id!, MATERIAL, -1, i));
    s.layers.forEach((l, i) => this.set(l.id!, LAYER, -1, i));
    s.parts.forEach((p, i) => this.set(p.id!, PART, -1, i));
    for (let i = 0; i < s.components.length; i++) this.indexComponent(i);
    s.roots.forEach((o, i) => this.set(o.id!, OCCURRENCE, -1, i));
    (s.rootParts ?? []).forEach((r, i) => this.set(r.id!, PART_REF, -1, i));
    this.building = false;
  }

  private indexComponent(i: number): void {
    const c = this.scene.components[i]!;
    this.set(c.id!, COMPONENT, -1, i);
    c.children.forEach((o, k) => this.set(o.id!, OCCURRENCE, i, k));
    c.parts.forEach((r, k) => this.set(r.id!, PART_REF, i, k));
  }

  private set(id: number, k: number, p: number, i: number): void {
    this.visited++;
    if (!isNodeId(id)) throw new Error(`a node without a valid id (${id})`);
    this.ensure(id + 1);
    if (this.building && this.kind[id]) throw new Error(`id #${id} held by two nodes`);
    this.kind[id] = k, this.parent[id] = p, this.slot[id] = i;
  }

  /** Set while build() runs: an id seen twice then is two nodes holding it. */
  private building = false;

  private ensure(n: number): void {
    if (this.kind.length >= n) return;
    const size = Math.max(n, 2 * this.kind.length);
    const grow = <T extends Uint8Array | Int32Array>(a: T, make: (n: number) => T): T => {
      const b = make(size);
      b.set(a);
      return b;
    };
    this.kind = grow(this.kind, (k) => new Uint8Array(k));
    this.parent = grow(this.parent, (k) => new Int32Array(k));
    this.slot = grow(this.slot, (k) => new Int32Array(k));
    this.flags = grow(this.flags, (k) => new Uint8Array(k));
  }

  /** A fresh id from the scene's counter. */
  private fresh(): number {
    const id = this.scene.nextId!;
    this.scene.nextId = id + 1;
    this.ensure(id + 1);
    return id;
  }

  private table(k: number): { id?: number }[] {
    const s = this.scene;
    return k === COMPONENT ? s.components : k === PART ? s.parts : k === MATERIAL ? s.materials : s.layers;
  }

  private list(k: number, p: number): (Occurrence | PartRef)[] {
    const s = this.scene;
    if (p < 0) return k === OCCURRENCE ? s.roots : (s.rootParts ??= []);
    const c = s.components[p]!;
    return k === OCCURRENCE ? c.children : c.parts;
  }

  private liveDef(k: number, i: number): boolean {
    const n = this.table(k)[i];
    return n !== undefined && isNodeId(n.id) && n.id < this.kind.length && this.kind[n.id] === k
      && this.slot[n.id] === i;
  }

  private livePlacement(k: number, p: number, i: number, node: Occurrence | PartRef): boolean {
    const id = node.id;
    if (!isNodeId(id) || id >= this.kind.length || this.kind[id] !== k || this.parent[id] !== p
      || this.slot[id] !== i) return false;
    if (p >= 0 && !this.liveDef(COMPONENT, p)) return false;
    return k === OCCURRENCE ? this.liveDef(COMPONENT, (node as Occurrence).component)
      : this.liveDef(PART, (node as PartRef).part);
  }

  private get(id: number, wanted: SceneNodeKind[]): SceneNodeRef | { ok: false; problem: EditProblem } {
    const r = this.find(id);
    if (!r) return fail('edit.notFound', { id });
    if (!wanted.includes(r.kind)) return fail('edit.wrongKind', { id, kind: r.kind, wanted });
    return r;
  }

  /** `under` as a component's index, -1 for the top. */
  private under(under: number | null): number | { ok: false; problem: EditProblem } {
    if (under === null) return -1;
    const r = this.get(under, ['component']);
    return isProblem(r) ? r : r.index;
  }

  private node(r: SceneNodeRef): Component | Part | Occurrence | PartRef | Layer | Scene['materials'][number] {
    if (r.kind === 'occurrence' || r.kind === 'partRef') {
      return this.list(r.kind === 'occurrence' ? OCCURRENCE : PART_REF, r.parent)[r.index]!;
    }
    const k = KIND_NAMES.indexOf(r.kind) + 1;
    return this.table(k)[r.index] as Component | Part | Layer | Scene['materials'][number];
  }

  /** Whether placing component `c` under `u` (-1: the top) makes a component contain itself. */
  private cycle(c: number, u: number): boolean {
    if (u < 0) return false;
    if (c === u) return true;
    const s = this.scene;
    if (this.stamp.length < s.components.length) {
      const b = new Uint32Array(Math.max(s.components.length, 2 * this.stamp.length));
      b.set(this.stamp);
      this.stamp = b;
    }
    if (++this.generation === 0xffffffff) this.stamp.fill(0), this.generation = 1;
    const g = this.generation, stack = [c];
    this.stamp[c] = g;
    while (stack.length) {
      const at = stack.pop()!;
      const children = s.components[at]!.children;
      for (let i = 0; i < children.length; i++) {
        this.visited++;
        const o = children[i]!;
        if (!this.livePlacement(OCCURRENCE, at, i, o)) continue;
        if (o.component === u) return true;
        if (this.stamp[o.component] !== g) this.stamp[o.component] = g, stack.push(o.component);
      }
    }
    return false;
  }

  /** Every instance path of component `u` (indices into the lists as they are), through live placements. */
  private instancePaths(u: number): number[][] {
    const s = this.scene, out: number[][] = [];
    const visit = (c: number, path: number[], onPath: Set<number>) => {
      if (c === u) { out.push(path); return; }
      const children = s.components[c]!.children;
      for (let i = 0; i < children.length; i++) {
        this.visited++;
        const o = children[i]!;
        if (!this.livePlacement(OCCURRENCE, c, i, o) || onPath.has(o.component)) continue;
        onPath.add(o.component);
        visit(o.component, [...path, i], onPath);
        onPath.delete(o.component);
      }
    };
    s.roots.forEach((o, i) => {
      if (this.livePlacement(OCCURRENCE, -1, i, o)) visit(o.component, [i], new Set([o.component]));
    });
    return out;
  }

  /**
   * An override moved to the lists' new indices, or undefined where it's dropped: its path through a dead placement,
   * or past a retargeted occurrence. One whose path leads nowhere as it is stays as it is (validate's to say).
   */
  private overrideMoved(o: InstanceOverride, rootMap: Int32Array, rootRefMap: Int32Array,
    childMaps: (Int32Array | undefined)[], refMaps: (Int32Array | undefined)[]): InstanceOverride | undefined {
    const s = this.scene;
    if (!o.path.length) {
      if (o.ref === undefined || !(o.ref >= 0 && o.ref < rootRefMap.length)) return o;
      return rootRefMap[o.ref]! < 0 ? undefined : { ...o, ref: rootRefMap[o.ref]! };
    }
    const path: number[] = [];
    let comp = -1;
    for (let j = 0; j < o.path.length; j++) {
      const k = o.path[j]!, map = comp < 0 ? rootMap : childMaps[comp];
      const list = comp < 0 ? s.roots : s.components[comp]?.children;
      if (!map || !list || !(k >= 0 && k < map.length)) return o;
      if (map[k]! < 0) return undefined;
      const occ = list[k]!;
      if (this.flags[occ.id!]! & RETARGETED && (j < o.path.length - 1 || o.ref !== undefined)) return undefined;
      path.push(map[k]!);
      comp = occ.component;
    }
    if (o.ref === undefined) return { ...o, path };
    const refs = refMaps[comp];
    if (!refs || !(o.ref >= 0 && o.ref < refs.length)) return o;
    return refs[o.ref]! < 0 ? undefined : { ...o, path, ref: refs[o.ref]! };
  }
}

/** A scene editor for `scene` (SceneEditor). */
export const sceneEditor = (scene: Scene): SceneEditor => new SceneEditor(scene);

/**
 * A copy of a scene's structure, for a checkpoint: components, placements, overrides, layers and materials copied
 * (each node a new object, its transform copied), so editing the copy (names, transforms, lists) leaves the scene as
 * it is; each part a shallow copy (its face materials copied), its B-rep, meshes and measures shared (never edited in
 * place). Sources and properties are shared, diagnostics copied as a list. A copy grafted (SceneEditor.graft) leaves
 * the scene it was copied from as it was.
 */
export function copyStructure(scene: Scene): Scene {
  const occurrence = (o: Occurrence): Occurrence => ({ ...o, transform: Float64Array.from(o.transform) });
  const ref = (r: PartRef): PartRef => ({ ...r, transform: Float64Array.from(r.transform) });
  const out: Scene = {
    ...scene,
    components: scene.components.map((c) => ({ ...c, parts: c.parts.map(ref), children: c.children.map(occurrence) })),
    roots: scene.roots.map(occurrence),
    // (Face materials copied: appendScene, so graft, offsets them in place.)
    parts: scene.parts.map((p) => ({ ...p, ...(p.faceMaterials ? { faceMaterials: p.faceMaterials.map((f) => ({ ...f }))
      } : {}) })),
    materials: scene.materials.map((m) => ({ ...m })),
    layers: scene.layers.map((l) => ({ ...l, parts: l.parts.slice(), faces: l.faces.map((f) => ({ ...f })) })),
    overrides: scene.overrides.map((o) => ({ ...o, path: o.path.slice(),
      ...(o.faceMaterials ? { faceMaterials: o.faceMaterials.map((f) => ({ ...f })) } : {}) })),
    properties: { ...scene.properties },
    diagnostics: scene.diagnostics.slice(),
  };
  if (scene.rootParts) out.rootParts = scene.rootParts.map(ref);
  return out;
}
