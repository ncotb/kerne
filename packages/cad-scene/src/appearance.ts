// Appearance overrides by node key (the viewer's hiding, opacity and reveal, saved as a file kerne-cli reads): the
// file's format (versioned JSON), keys naming the scene's tree nodes, and the scene's overrides and materials that make
// an export draw as the overrides say. The viewer's node model (kerne-gui's model.ts) resolves them the same way: a
// node's slot its own, else its nearest ancestor's that sets it; while any node is revealed, what isn't is a ghost at
// the reveal alpha.
//
// A key is `#<id>` (a placement, a part or a component by its scene id: every tree node it places), or a tree path
// (tree-paths.ts: names joined by `/`, `name:k` the k-th of one name), either followed below a part by the viewer's
// path of its detail (`faces`, `faces/face#12`, `edges`, ...). What a format can't say is said instead: a face hidden
// in a placement still shown, triangle edges.

import { coded } from './codes.ts';
import type { Diagnostic, InstanceOverride, Material, Mesh, Scene } from './scene.ts';
import { isNodeId } from './scene-ids.ts';
import { TreePaths, type TreeNodeRef } from './tree-paths.ts';
import { instances, partInstances } from './walk.ts';

/**
 * A node's own appearance, each slot inherited by the nodes below it that don't set it: hidden (true) or shown (false);
 * opacity, `transparent` true at `alpha` (0 to 1) or false the file's own; its triangles' edges drawn (true) or not;
 * revealed (true: drawn as it is while the rest is a ghost) or not. Absent: inherited.
 */
export interface AppearanceOverride {
  /** Hidden (true) or shown (false). */
  hidden?: boolean;
  /** Transparent at `alpha` (true), or the file's own opacity (false). */
  transparent?: boolean;
  /** The opacity while transparent, 0 to 1; absent: 1. */
  alpha?: number;
  /** Its triangles' edges drawn (true) or not (false): the viewer's alone, which no format writes. */
  triangleEdges?: boolean;
  /** Revealed (true: drawn as it is while the rest is a ghost), or not (false). */
  reveal?: boolean;
}

/** An override of the node a key names (the file's comment). */
export interface AppearanceEntry extends AppearanceOverride {
  /** The key of the node it overrides. */
  node: string;
}

/** An appearance file: its overrides in order (a later one's slots over an earlier one's), and the model it's for. */
export interface AppearanceFile {
  /** What the file is. */
  kerne: 'appearance';
  /** Its format's version (APPEARANCE_VERSION). */
  version: number;
  /** The model the overrides were made on: its file's name and SHA-256, where known; another model's warned of. */
  model?: { name?: string; sha256?: string };
  /** The alpha ghosts draw at while something is revealed; absent: DEFAULT_REVEAL_ALPHA. */
  revealAlpha?: number;
  /** The overrides, in order. */
  overrides: AppearanceEntry[];
}

/** The appearance file's version written, the only one read. */
export const APPEARANCE_VERSION = 1;
/** The colour of a part without a material (the viewer's), for its transparent copy. */
export const DEFAULT_PART_COLOR: readonly [number, number, number] = [0.8, 0.8, 0.8];
/** The alpha a ghost draws at while something is revealed (the viewer's Reveal alpha's default). */
export const DEFAULT_REVEAL_ALPHA = 0.25;

/** A path below a part: its groups and their items (the viewer's detail paths). */
const DETAIL = /^((faces|edges|vertices)(\/(face|edge|curve|vertex|point)(#\d+)?(:\d+)?)?|detected(:\d+)?)$/;
const SLOTS = ['hidden', 'transparent', 'alpha', 'triangleEdges', 'reveal'] as const;

/**
 * The file's text for these overrides (each with only the slots it sets), the model they're for, and the reveal alpha
 * where it isn't the default.
 */
export function writeAppearance(overrides: readonly AppearanceEntry[], model?: AppearanceFile['model'],
  revealAlpha?: number): string {
  const file: AppearanceFile = { kerne: 'appearance', version: APPEARANCE_VERSION, ...(model ? { model } : {}),
    ...(revealAlpha !== undefined && revealAlpha !== DEFAULT_REVEAL_ALPHA ? { revealAlpha } : {}),
    overrides: overrides.map((o) => ({ node: o.node, ...Object.fromEntries(SLOTS.flatMap((k) => o[k] === undefined ? []
      : [[k, o[k]]])) })) };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/**
 * An appearance file read: its overrides, each well formed (`appearance.malformed` for one that isn't, left out), or
 * none where the file isn't one of this version (`appearance.malformed`, `appearance.version`: errors).
 */
export function readAppearance(text: string): { file?: AppearanceFile; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const bad = (at: string, reason: 'json' | 'notAppearance' | 'notList' | 'type' | 'range' | 'unknown') =>
    coded('error', 'appearance.malformed', { at, reason });
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { diagnostics: [bad('', 'json')] };
  }
  const o = json as Partial<AppearanceFile> | null;
  if (!o || typeof o !== 'object' || o.kerne !== 'appearance') return { diagnostics: [bad('kerne', 'notAppearance')] };
  if (o.version !== APPEARANCE_VERSION) {
    return { diagnostics: [coded('error', 'appearance.version', { version: String(o.version),
      supported: [APPEARANCE_VERSION] })] };
  }
  if (!Array.isArray(o.overrides)) return { diagnostics: [bad('overrides', 'notList')] };
  const reveal = o.revealAlpha;
  if (reveal !== undefined && (typeof reveal !== 'number' || !(reveal >= 0 && reveal <= 1))) {
    return { diagnostics: [bad('revealAlpha', typeof reveal === 'number' ? 'range' : 'type')] };
  }
  const overrides: AppearanceEntry[] = [];
  o.overrides.forEach((e: unknown, i) => {
    const at = `overrides[${i}]`, x = e as Record<string, unknown> | null;
    if (!x || typeof x !== 'object' || typeof x.node !== 'string') {
      return void diagnostics.push(bad(`${at}.node`, 'type'));
    }
    for (const [k, v] of Object.entries(x)) {
      if (k === 'node') continue;
      if (!(SLOTS as readonly string[]).includes(k)) return void diagnostics.push(bad(`${at}.${k}`, 'unknown'));
      if (k === 'alpha' ? typeof v !== 'number' : typeof v !== 'boolean') {
        return void diagnostics.push(bad(`${at}.${k}`, 'type'));
      }
      if (k === 'alpha' && !((v as number) >= 0 && (v as number) <= 1)) {
        return void diagnostics.push(bad(`${at}.${k}`, 'range'));
      }
    }
    overrides.push(x as unknown as AppearanceEntry);
  });
  const model = o.model && typeof o.model === 'object' ? { ...typeof o.model.name === 'string' ? { name: o.model.name }
    : {}, ...typeof o.model.sha256 === 'string' ? { sha256: o.model.sha256 } : {} } : undefined;
  return { file: { kerne: 'appearance', version: APPEARANCE_VERSION, ...(model ? { model } : {}),
    ...(reveal !== undefined ? { revealAlpha: reveal } : {}), overrides },
    diagnostics };
}

/**
 * `appearance.otherModel` where the file was made on another model than `model` (the file being applied to): another
 * SHA-256 where both say one, else another name where both say one; undefined otherwise.
 */
export function otherModel(file: AppearanceFile, model: { name?: string; sha256?: string }): Diagnostic | undefined {
  const made = file.model;
  const other = made?.sha256 !== undefined && model.sha256 !== undefined ? made.sha256 !== model.sha256
    : made?.name !== undefined && model.name !== undefined && made.name !== model.name;
  return other ? coded('warning', 'appearance.otherModel', made?.name !== undefined ? { name: made.name } : {})
    : undefined;
}

/** What a key names: tree nodes (a placement in each instance of its component), and the path below a part. */
export interface KeyTarget {
  /** The tree nodes, in the tree's order (a placement in every instance of its component). */
  nodes: TreeNodeRef[];
  /** Below a part: its detail's path (`faces/face#12`); absent: the nodes themselves. */
  detail?: string;
}

/** Keys resolved against one scene (its tree paths and its ids, each worked out once). */
export class AppearanceKeys {
  /** The scene's tree paths. */
  readonly paths: TreePaths;
  private readonly scene: Scene;
  private byId?: Map<number, TreeNodeRef[]>;

  constructor(scene: Scene) {
    this.scene = scene;
    this.paths = new TreePaths(scene);
  }

  /** The nodes a key names; undefined where it names none (a detail path only below a part). */
  resolve(key: string): KeyTarget | undefined {
    const id = /^#(\d+)(?:\/(.*))?$/.exec(key);
    if (id) {
      const nodes = this.ids().get(Number(id[1]));
      if (!nodes?.length) return undefined;
      if (id[2] === undefined) return { nodes };
      if (!DETAIL.test(id[2]) || nodes.some((n) => n.ref === undefined)) return undefined;
      return { nodes, detail: id[2] };
    }
    const node = this.paths.find(key);
    if (node) return { nodes: [node] };
    // (The part: the path's longest beginning that names one, the rest its detail.)
    const segs = key.split('/');
    for (let i = segs.length - 1; i > 0; i--) {
      const p = this.paths.find(segs.slice(0, i).join('/'));
      if (p?.ref !== undefined) {
        const rest = segs.slice(i).join('/');
        return DETAIL.test(rest) ? { nodes: [p], detail: rest } : undefined;
      }
    }
    return undefined;
  }

  /**
   * The bare names in a path key that name the first of several siblings of that name (`Bolt` where there's also
   * `Bolt:2`), each with how many there are: a key written by hand may mean another.
   */
  firstOfSeveral(key: string): { segment: string; count: number }[] {
    if (key.startsWith('#')) return [];
    const out: { segment: string; count: number }[] = [];
    const segs = key.split('/');
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i]!, parent = segs.slice(0, i);
      if (/:\d+$/.test(seg) || !this.paths.find([...parent, seg].join('/'))) continue;
      let count = 1;
      while (this.paths.find([...parent, `${seg}:${count + 1}`].join('/'))) count++;
      if (count > 1) out.push({ segment: seg, count });
    }
    return out;
  }

  /** Every tree node by the id of what places it: its occurrence or part reference, its component, its part. */
  private ids(): Map<number, TreeNodeRef[]> {
    if (this.byId) return this.byId;
    const s = this.scene, out = new Map<number, TreeNodeRef[]>();
    const add = (id: number | undefined, n: TreeNodeRef) => {
      if (!isNodeId(id)) return;
      let list = out.get(id);
      if (!list) out.set(id, (list = []));
      list.push(n);
    };
    (s.rootParts ?? []).forEach((ref, r) => {
      add(ref.id, { path: [], ref: r });
      add(s.parts[ref.part]?.id, { path: [], ref: r });
    });
    for (const inst of instances(s)) {
      const occ = inst.path.length === 1 ? s.roots[inst.path[0]!] : this.occurrenceAt(inst.path);
      add(occ?.id, { path: inst.path });
      add(s.components[inst.component]?.id, { path: inst.path });
      s.components[inst.component]!.parts.forEach((ref, r) => {
        add(ref.id, { path: inst.path, ref: r });
        add(s.parts[ref.part]?.id, { path: inst.path, ref: r });
      });
    }
    return (this.byId = out);
  }

  private occurrenceAt(path: readonly number[]) {
    let occ = this.scene.roots[path[0]!];
    for (const i of path.slice(1)) occ = occ && this.scene.components[occ.component]?.children[i];
    return occ;
  }
}

/** A tree node's key in maps: its path, and its part reference's index where it's a part's node. */
const nodeKey = (n: TreeNodeRef) => `${n.path.join('/')}|${n.ref ?? ''}`;

/** A look: each slot resolved (alpha absent: the file's opacity). */
interface Look {
  hidden: boolean;
  alpha?: number;
  triangleEdges?: boolean;
  reveal?: boolean;
}

/** An override's opacity as a look's: a number, or undefined for the file's; null where it doesn't set it. */
const opacityOf = (o: AppearanceOverride | undefined): number | undefined | null => o?.transparent === undefined
  ? null : o.transparent ? o.alpha ?? 1 : undefined;

/** One override's slots over another's (an alpha only with transparent: true), as the viewer's node model puts them. */
function merged(was: AppearanceOverride | undefined, o: AppearanceOverride): AppearanceOverride {
  const out: AppearanceOverride = { ...was };
  for (const k of SLOTS) if (o[k] !== undefined) (out as Record<string, unknown>)[k] = o[k];
  if (out.transparent !== true) delete out.alpha;
  return out;
}

/** How appearanceEdits starts and what it draws ghosts with. */
export interface AppearanceEditOptions {
  /**
   * Start from the scene's own hiding (its overrides' and part references' `visible: false`), the entries over it;
   * else the entries are the whole of it (a saved appearance: the viewer's node model, which started from the scene's,
   * as it was). Default false.
   */
  keepScene?: boolean;
  /** The alpha a ghost draws at (DEFAULT_REVEAL_ALPHA). */
  revealAlpha?: number;
  /**
   * The mesh a part is drawn with (its faces, for those hidden; its edges and points, for what keeps it shown);
   * default its export mesh, else its rendering one, else its file's first. A host whose meshes aren't on the scene
   * (the viewer's page: its scene graph's) gives them.
   */
  meshOf?: (part: number) => Mesh | undefined;
}

/** The scene's overrides and added materials that make an export draw as the entries say, and what couldn't. */
export interface AppearanceEdits {
  /** Materials to add after the scene's (indices from its count on). */
  materials: Material[];
  /** The scene's overrides to use instead of its own. */
  overrides: InstanceOverride[];
  /**
   * `appearance.noMatch` for a key naming nothing (its entry left out), `appearance.firstOfSeveral` for a bare name
   * among several of that name, `appearance.unwritable` for what the formats can't say.
   */
  diagnostics: Diagnostic[];
}

/**
 * The scene's overrides and materials for an export drawn as the entries say: each placed part's visibility and
 * materials by an instance override of its part reference (InstanceOverride.ref), opacity as copies of its materials at
 * the alpha it draws with, its faces' too, a face's own opacity a per-face material of the placement; the scene's own
 * material overrides kept. A placement is written hidden where nothing of it is drawn: its faces hidden, none of its
 * faces' own overrides showing one, and its edges and vertices hidden (or a ghost's, or none). While something is
 * revealed, what isn't is at `revealAlpha`, whatever its own opacity.
 */
export function appearanceEdits(scene: Scene, entries: readonly AppearanceEntry[],
  opts: AppearanceEditOptions = {}): AppearanceEdits {
  const revealAlpha = opts.revealAlpha ?? DEFAULT_REVEAL_ALPHA;
  const keys = new AppearanceKeys(scene), diagnostics: Diagnostic[] = [];
  // Each node's own override, and each part node's details' (by their path below it).
  const own = new Map<string, AppearanceOverride>(), details = new Map<string, Map<string, AppearanceOverride>>();
  const put = (n: TreeNodeRef, o: AppearanceOverride, detail?: string) => {
    const k = nodeKey(n);
    if (detail === undefined) return void own.set(k, merged(own.get(k), o));
    let d = details.get(k);
    if (!d) details.set(k, (d = new Map()));
    d.set(detail, merged(d.get(detail), o));
  };
  if (opts.keepScene) {
    for (const o of scene.overrides) {
      if (o.visible === false) {
        put(o.ref === undefined ? { path: o.path } : { path: o.path, ref: o.ref }, { hidden: true });
      }
    }
    (scene.rootParts ?? []).forEach((ref, r) => {
      if (ref.visible === false) put({ path: [], ref: r }, { hidden: true });
    });
    for (const inst of instances(scene)) {
      scene.components[inst.component]!.parts.forEach((ref, r) => {
        if (ref.visible === false) put({ path: inst.path, ref: r }, { hidden: true });
      });
    }
  }
  let triangleEdges = false;
  for (const e of entries) {
    const { node, ...o } = e;
    const t = keys.resolve(node);
    if (!t) {
      diagnostics.push(coded('warning', 'appearance.noMatch', { key: node }));
      continue;
    }
    for (const f of keys.firstOfSeveral(node)) {
      diagnostics.push(coded('info', 'appearance.firstOfSeveral', { key: node, segment: f.segment, count: f.count }));
    }
    for (const n of t.nodes) put(n, o, t.detail);
  }
  const reveals = [...own.values()].some((o) => o.reveal === true)
    || [...details.values()].some((d) => [...d.values()].some((o) => o.reveal === true));
  // A node's look: each slot its own, else its nearest ancestor's (the component instances along its path, top last).
  const look = (n: TreeNodeRef): Look => {
    let hidden: boolean | undefined, alpha: number | undefined | null = null, edges: boolean | undefined;
    let reveal: boolean | undefined;
    const chain = [...(n.ref !== undefined ? [n] : []), ...n.path.map((_, i) => ({ path: n.path.slice(0, n.path.length
      - i) }))];
    for (const c of chain) {
      const o = own.get(nodeKey(c));
      hidden ??= o?.hidden;
      edges ??= o?.triangleEdges;
      reveal ??= o?.reveal;
      if (alpha === null) alpha = opacityOf(o);
    }
    return { hidden: hidden ?? false, ...(alpha === null || alpha === undefined ? {} : { alpha }),
      ...(edges === undefined ? {} : { triangleEdges: edges }), ...(reveal === undefined ? {} : { reveal }) };
  };
  const materials: Material[] = [];
  const made = new Map<string, number>();
  // A material at an alpha (undefined: the default colour), each once.
  const at = (m: number | undefined, alpha: number): number => {
    const key = `${m}@${alpha}`;
    let i = made.get(key);
    if (i === undefined) {
      const base = m === undefined ? undefined : scene.materials[m];
      i = scene.materials.length + materials.length;
      materials.push({ ...(base?.name ? { name: base.name } : {}), color: base ? [...base.color]
        : [...DEFAULT_PART_COLOR], opacity: alpha, sources: base ? [...base.sources] : [] });
      made.set(key, i);
    }
    return i;
  };
  // The scene's overrides but for visibility, which the looks give.
  const overrides: InstanceOverride[] = scene.overrides.flatMap((o) => {
    const { visible: _, ...rest } = o;
    return rest.material === undefined && !rest.faceMaterials?.length ? [] : [rest];
  });
  const ghost = (reveal: boolean | undefined) => reveals && reveal !== true;
  let hiddenFaces = 0;
  for (const pi of partInstances(scene)) {
    const component = pi.path.length ? componentAt(scene, pi.path) : undefined;
    const refs = pi.path.length ? component === undefined ? [] : scene.components[component]!.parts
      : scene.rootParts ?? [];
    const ref = refs.indexOf(pi.ref);
    if (ref < 0) continue;
    const node: TreeNodeRef = { path: [...pi.path], ref }, mine = details.get(nodeKey(node));
    // (Its faces as their group resolves them, its own face overrides by source id.)
    const p = look(node), fo = mine?.get('faces'), opacity = opacityOf(fo);
    const alpha = opacity === null ? p.alpha : opacity, reveal = fo?.reveal ?? p.reveal;
    const fl: Look = { hidden: fo?.hidden ?? p.hidden, ...(alpha === undefined ? {} : { alpha }),
      ...(reveal === undefined ? {} : { reveal }) };
    // (Triangle edges drawn, by the faces' look or a face's own: the formats have no such setting.)
    triangleEdges ||= (fo?.triangleEdges ?? p.triangleEdges) === true;
    const faceOwn = new Map<number, AppearanceOverride>();
    for (const [rel, o] of mine ?? []) {
      const m = /^faces\/face#(\d+)$/.exec(rel);
      if (!m) continue;
      faceOwn.set(Number(m[1]), o);
      triangleEdges ||= o.triangleEdges === true;
    }
    const base = { path: [...pi.path], ref, sources: [] };
    const part = scene.parts[pi.part]!, mesh = opts.meshOf ? opts.meshOf(pi.part)
      : part.meshForExport ?? part.meshForRendering ?? part.meshesFromFile?.[0];
    // Shown where its faces are, or a face's own override shows one, or its edges or vertices are (not a ghost's),
    // as the viewer draws it: hidden only where nothing of it is drawn.
    const lines = (['edges', 'vertices'] as const).some((g) => {
      const has = g === 'edges' ? (mesh?.edges?.length ?? 0) + (mesh?.curves?.length ?? 0) : mesh?.points?.length;
      const o = mine?.get(g);
      return !!has && !(o?.hidden ?? p.hidden) && !ghost(o?.reveal ?? p.reveal);
    });
    const shown = !fl.hidden || lines || [...faceOwn.values()].some((o) => (o.hidden !== undefined
      || o.transparent !== undefined || o.reveal !== undefined) && !(o.hidden ?? fl.hidden));
    if (!shown) {
      overrides.push({ ...base, visible: false });
      continue;
    }
    // Faces it draws with nothing (each by its own override, else its faces'), written shown.
    const sources = new Set((mesh?.faces ?? []).flatMap((f) => f.source === null ? [] : [f.source]));
    for (const f of sources) if (faceOwn.get(f)?.hidden ?? fl.hidden) hiddenFaces++;
    const placementAlpha = ghost(fl.reveal) ? revealAlpha : fl.alpha;
    const faces: { part: number; face: number; material: number }[] = [];
    for (const [face, o] of faceOwn) {
      if (o.transparent === undefined && o.reveal === undefined) continue;
      const m = pi.faceMaterials.get(face) ?? pi.material;
      const alpha = ghost(o.reveal ?? fl.reveal) ? revealAlpha : o.transparent === undefined ? fl.alpha
        : o.transparent ? o.alpha ?? 1 : undefined;
      faces.push({ part: pi.part, face, material: alpha === undefined ? m ?? at(undefined, 1) : at(m, alpha) });
    }
    if (placementAlpha !== undefined) {
      // The placement at its alpha, its faces' own colours too (the override's material recolours them all).
      const listed = new Set(faces.map((f) => f.face));
      for (const [face, m] of pi.faceMaterials) {
        if (!listed.has(face)) faces.push({ part: pi.part, face, material: at(m, placementAlpha) });
      }
      overrides.push({ ...base, material: at(pi.material, placementAlpha), ...(faces.length
        ? { faceMaterials: faces } : {}) });
    } else if (faces.length) overrides.push({ ...base, faceMaterials: faces });
  }
  if (hiddenFaces) {
    diagnostics.push(coded('warning', 'appearance.unwritable', { what: 'faceHidden', count: hiddenFaces }));
  }
  if (triangleEdges) diagnostics.push(coded('warning', 'appearance.unwritable', { what: 'triangleEdges', count: 1 }));
  return { materials, overrides, diagnostics };
}

/** The component at an instance path (into the roots, then each component's children). */
function componentAt(scene: Scene, path: readonly number[]): number | undefined {
  let c = scene.roots[path[0]!]?.component;
  for (const i of path.slice(1)) c = c === undefined ? undefined : scene.components[c]?.children[i]?.component;
  return c;
}
