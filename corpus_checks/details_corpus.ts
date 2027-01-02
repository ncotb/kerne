// The details matcher (cad-scene's matchPartDetails, detail-match.ts) over revisions of real parts. Each file is
// imported without healing; from each, up to PARTS_PER_FILE of its B-rep parts (the most faces, at most MAX_FACES),
// each meshed by tess-kerne (the earlier side's mesh, as the keep has it; where its module isn't built, none, and the
// overlap tier is skipped, said in the log). Every face, edge and vertex of the earlier part is held.
// - Revisions made here of each part with the truth known, from its model's rows (cad-brep's JSON): every id
//   renumbered (the control: each detail must be found at its new id), and with that one plane face moved off its
//   vertices, a hole removed (its faces, edges and vertices gone: each must be lost), a convex plane face split in two
//   by a new edge (the earlier face must be lost with both pieces its candidates). No detail may be found at an id
//   that isn't its own (a wrong match: the check fails on one); the rest is recall by tier and by kind.
// - Pairs with no ground truth, counted only: the same model exported by several systems (match_corpus.ts's
//   families), each file's part with the most faces against the others'.
// - How many faces carry a name unique in their part, from the STEP side (ADVANCED_FACE's name): the ids a file
//   could keep for faces.
// PLANT=wrong swaps the targets of two found details in every revision: each must be seen as wrong matches.
// Usage: node --max-old-space-size=8192 corpus_checks/details_corpus.ts [demo list] [max MB] [family list]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { type BrepJson, brepFromJson, brepToJson, type Coedge, type Face } from '../packages/cad-brep/src/index.ts';
import { DETAIL_TIERS, type DetailMatchOutput, matchPartDetails, type Mesh, type Part, type Scene,
  tessellateScene } from '../packages/cad-scene/src/index.ts';
import { parseStep } from '../packages/step-parser/src/index.ts';
import { importStep } from '../packages/step-import/src/index.ts';
import { KernePool, PooledTessellator } from '../packages/kerne-workers/src/node.ts';
import { checkHeader, corpusFiles, judgeHere, plantVerdict, shortName, triageIn } from './corpus.ts';
import { familyOf } from './match_corpus.ts';
import { backendOptions, poolBuilds } from './run_as.ts';

/** The parts taken from a file, and the most faces a part taken may have (the matcher runs on this thread). */
const PARTS_PER_FILE = 4, MAX_FACES = 4000;
/** What every id is renumbered by. */
/** The kinds' names in the log. */
const PLURAL = { face: 'faces', edge: 'edges', vertex: 'vertices' } as const;
const OFFSET = 1_000_000_000;
/** The ids the split's new faces get (above OFFSET's). */
const FRESH = 2_000_000_000;

type Kind = 'face' | 'edge' | 'vertex';
const GROUP = { face: 'faces', edge: 'edges', vertex: 'vertices' } as const;
const key = (k: Kind, id: number) => `${GROUP[k]}/${k}#${id}`;
const KEY = /^(faces|edges|vertices)\/(face|edge|vertex)#(\d+)$/;

/** A file read, gunzipped where it's an `.stpZ`. */
function bytesOf(file: string): Uint8Array {
  const b = new Uint8Array(fs.readFileSync(file));
  return /\.stpZ$/i.test(file) ? new Uint8Array(zlib.gunzipSync(b)) : b;
}

/** A revision: the model now and each earlier detail's id now (0: gone), by key; the split face's pieces. */
interface Revision { model: BrepJson; truth: Map<string, number>; pieces?: { face: string; ids: number[] } }

/** Every face, edge and vertex id renumbered by OFFSET: the truth each held key's id plus OFFSET. */
function renumbered(j0: BrepJson): Revision {
  const j = structuredClone(j0), truth = new Map<string, number>();
  const shift = <T extends { id?: number }>(rows: T[], k: Kind) => {
    for (const r of rows) if (r.id) { truth.set(key(k, r.id), r.id + OFFSET); r.id += OFFSET; }
  };
  shift(j.faces, 'face');
  shift(j.edges, 'edge');
  shift(j.vertices, 'vertex');
  return { model: j, truth };
}

/** The faces each edge row is used by (each once). */
function edgeFaces(j: BrepJson): number[][] {
  const out: number[][] = j.edges.map(() => []);
  j.faces.forEach((f, i) => {
    for (const l of f.loops) if (l.kind === 'edge') for (const c of l.coedges) {
      if (!out[c.edge]!.includes(i)) out[c.edge]!.push(i);
    }
  });
  return out;
}

/** The surface kind of a face row. */
const kindOf = (j: BrepJson, f: number) => j.surfaces[j.faces[f]!.surface]?.kind;

/** One plane face, its plane used by it alone, moved along its normal by 20 tolerances (its vertices stay). */
function planeMoved(r: Revision): boolean {
  const j = r.model, users = j.surfaces.map(() => 0);
  for (const f of j.faces) users[f.surface]!++;
  const f = j.faces.findIndex((x, i) => kindOf(j, i) === 'plane' && users[x.surface] === 1);
  if (f < 0) return false;
  const s = j.surfaces[j.faces[f]!.surface]!;
  const axis = s.kind === 'plane' ? s.position.axis : undefined;
  if (s.kind !== 'plane' || !axis) return false;
  const d = 20 * Math.max(j.uncertainty ?? 1e-6, j.faces[f]!.tolerance ?? 0);
  s.position.origin = s.position.origin.map((x, k) => x + d * axis[k]!);
  return true;
}

/** Rows removed from a model: faces (from the shells too), then the edges and vertices nothing uses any more. */
function removeFaces(r: Revision, gone: Set<number>): void {
  const j = r.model, faceAt: number[] = [];
  const faces: Face[] = [];
  j.faces.forEach((f, i) => {
    if (gone.has(i)) { if (f.id) r.truth.set(key('face', f.id - OFFSET), 0); faceAt.push(-1); }
    else { faceAt.push(faces.length); faces.push(f); }
  });
  j.faces = faces;
  for (const s of j.shells) s.faces = s.faces.filter((x) => faceAt[x.face]! >= 0).map((x) => ({ ...x,
    face: faceAt[x.face]! }));
  j.shells = j.shells.filter((s) => s.faces.length);
  const usedE = new Set<number>();
  for (const f of j.faces) for (const l of f.loops) if (l.kind === 'edge') for (const c of l.coedges) usedE.add(c.edge);
  const edgeAt: number[] = [], edges: BrepJson['edges'] = [];
  j.edges.forEach((e, i) => {
    if (usedE.has(i)) { edgeAt.push(edges.length); edges.push(e); }
    else { edgeAt.push(-1); if (e.id) r.truth.set(key('edge', e.id - OFFSET), 0); }
  });
  j.edges = edges;
  for (const f of j.faces) for (const l of f.loops) if (l.kind === 'edge') for (const c of l.coedges) {
    c.edge = edgeAt[c.edge]!;
  }
  const usedV = new Set<number>();
  for (const e of j.edges) for (const v of [e.start, e.end]) if (v !== undefined) usedV.add(v);
  for (const f of j.faces) for (const l of f.loops) if (l.kind === 'vertex') usedV.add(l.vertex);
  const vertexAt: number[] = [], vertices: BrepJson['vertices'] = [];
  j.vertices.forEach((v, i) => {
    if (usedV.has(i)) { vertexAt.push(vertices.length); vertices.push(v); }
    else { vertexAt.push(-1); if (v.id) r.truth.set(key('vertex', v.id - OFFSET), 0); }
  });
  j.vertices = vertices;
  for (const e of j.edges) {
    if (e.start !== undefined) e.start = vertexAt[e.start]!;
    if (e.end !== undefined) e.end = vertexAt[e.end]!;
  }
  for (const f of j.faces) for (const l of f.loops) if (l.kind === 'vertex') l.vertex = vertexAt[l.vertex]!;
  // (Items naming a removed face aren't in the demo models' parts, whose items are bodies.)
}

/**
 * A hole removed: an inner loop whose edges' other faces are cylinders or cones, with the faces of those reached
 * through their other edges (at most 8), each of which must be such a face or the other side of another inner loop;
 * those faces go, and the inner loops that bounded them.
 */
function holeRemoved(r: Revision): boolean {
  const j = r.model, ef = edgeFaces(j);
  const ruled = (f: number) => kindOf(j, f) === 'cylinder' || kindOf(j, f) === 'cone';
  for (let a = 0; a < j.faces.length; a++) {
    const inner = j.faces[a]!.loops.findIndex((l) => l.bound === 'inner' && l.kind === 'edge');
    if (inner < 0) continue;
    const loopEdges = (f: number, l: number) => {
      const x = j.faces[f]!.loops[l]!;
      return x.kind === 'edge' ? x.coedges.map((c) => c.edge) : [];
    };
    const hole = new Set<number>(), cut = new Map<number, Set<number>>([[a, new Set([inner])]]);
    const queue = loopEdges(a, inner).flatMap((e) => ef[e]!.filter((f) => f !== a));
    let ok = queue.length > 0;
    while (queue.length && ok) {
      const f = queue.pop()!;
      if (hole.has(f)) continue;
      if (!ruled(f) || hole.size >= 8) { ok = false; break; }
      hole.add(f);
      for (const l of j.faces[f]!.loops) if (l.kind === 'edge') for (const c of l.coedges) {
        for (const g of ef[c.edge]!) {
          if (g === f || hole.has(g)) continue;
          // (The other side: a loop of g holding this edge, an inner one, cut; else g is part of the hole.)
          const li = j.faces[g]!.loops.findIndex((x) => x.kind === 'edge' && x.coedges.some((y) => y.edge === c.edge));
          if (li >= 0 && j.faces[g]!.loops[li]!.bound === 'inner') {
            cut.set(g, (cut.get(g) ?? new Set()).add(li));
          } else queue.push(g);
        }
      }
    }
    if (!ok || !hole.size) continue;
    for (const [g, ls] of cut) j.faces[g]!.loops = j.faces[g]!.loops.filter((_, i) => !ls.has(i));
    removeFaces(r, hole);
    return true;
  }
  return false;
}

/**
 * A convex plane face (one outer loop of four or more line edges) split by a new line edge from its first vertex to
 * the one halfway round: two new faces with fresh ids, the earlier one gone.
 */
function faceSplit(r: Revision): boolean {
  const j = r.model;
  for (let f = 0; f < j.faces.length; f++) {
    const face = j.faces[f]!, loop = face.loops[0];
    if (face.loops.length !== 1 || loop?.kind !== 'edge' || loop.coedges.length < 4 || kindOf(j, f) !== 'plane') {
      continue;
    }
    const cs = loop.coedges;
    if (!cs.every((c) => j.edges[c.edge]!.curve !== undefined && j.curves[j.edges[c.edge]!.curve!]!.kind === 'line'
      && j.edges[c.edge]!.start !== undefined)) continue;
    // Each coedge's first vertex, in the loop's order.
    const from = (c: typeof cs[number]) => (c.orientation === 'forward' ? j.edges[c.edge]!.start!
      : j.edges[c.edge]!.end!);
    const vs = cs.map(from), pts = vs.map((v) => j.vertices[v]!.point);
    const n = pts.length, k = Math.floor(n / 2);
    // Convex: every turn the same way about the loop's normal.
    let sign = 0, convex = true;
    for (let i = 0; i < n && convex; i++) {
      const a = pts[i]!, b = pts[(i + 1) % n]!, c = pts[(i + 2) % n]!;
      const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!], w = [c[0]! - b[0]!, c[1]! - b[1]!, c[2]! - b[2]!];
      const x = [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!];
      const t = x[0]! + x[1]! + x[2]!;
      const s = Math.abs(t) < 1e-12 ? 0 : Math.sign(t);
      if (s && sign && s !== sign) convex = false;
      if (s) sign = s;
    }
    if (!convex) continue;
    const p0 = pts[k]!, p1 = pts[0]!, d = [p1[0]! - p0[0]!, p1[1]! - p0[1]!, p1[2]! - p0[2]!];
    const len = Math.hypot(d[0]!, d[1]!, d[2]!);
    if (len < 1e-6) continue;
    j.curves.push({ kind: 'line', point: [p0[0]!, p0[1]!, p0[2]!], direction: d.map((x) => x / len),
      magnitude: len } as BrepJson['curves'][number]);
    j.edges.push({ curve: j.curves.length - 1, start: vs[k]!, end: vs[0]!, sameSense: true, range: [0, 1] });
    const cut = j.edges.length - 1, strip = (c: typeof cs[number]) => ({ edge: c.edge, orientation: c.orientation });
    const piece = (coedges: Coedge[], id: number): Face => ({
      surface: face.surface, sameSense: face.sameSense, loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges }],
      id });
    const ids = [FRESH + 2 * f, FRESH + 2 * f + 1];
    j.faces.push(piece([...cs.slice(0, k).map(strip), { edge: cut, orientation: 'forward' }], ids[0]!));
    j.faces.push(piece([...cs.slice(k).map(strip), { edge: cut, orientation: 'reversed' }], ids[1]!));
    for (const s of j.shells) {
      const u = s.faces.find((x) => x.face === f);
      if (u) s.faces.push({ face: j.faces.length - 2, sense: u.sense ?? true }, { face: j.faces.length - 1,
        sense: u.sense ?? true });
    }
    r.pieces = { face: key('face', face.id! - OFFSET), ids };
    removeFaces(r, new Set([f]));
    return true;
  }
  return false;
}

/** The revisions of a part's model: the control, and each edit over it (where it applies). */
function revisionsOf(j: BrepJson): { name: string; rev: Revision }[] {
  const out = [{ name: 'renumbered', rev: renumbered(j) }];
  const edits: [string, (r: Revision) => boolean][] = [['a plane moved', planeMoved], ['a hole removed', holeRemoved],
    ['a face split', faceSplit]];
  for (const [name, edit] of edits) {
    const rev = renumbered(j);
    if (edit(rev)) out.push({ name, rev });
  }
  return out;
}

/** What one part's revision gave against the truth. */
interface Tally { held: Record<Kind, number>; found: Record<Kind, number>; gone: number; goneLost: number;
  wrong: number; byTier: number[]; lostTied: number; splits: number; splitsSeen: number; skipped: number;
  ended: number; work: number; unfound: Map<string, number> }
const tally = (): Tally => ({ held: { face: 0, edge: 0, vertex: 0 }, found: { face: 0, edge: 0, vertex: 0 }, gone: 0,
  goneLost: 0, wrong: 0, byTier: DETAIL_TIERS.map(() => 0), lostTied: 0, splits: 0, splitsSeen: 0, skipped: 0,
  ended: 0, work: 0, unfound: new Map() });
function addTo(t: Tally, u: Tally): void {
  for (const k of ['face', 'edge', 'vertex'] as const) t.held[k] += u.held[k], t.found[k] += u.found[k];
  t.gone += u.gone; t.goneLost += u.goneLost; t.wrong += u.wrong; t.lostTied += u.lostTied; t.splits += u.splits;
  t.splitsSeen += u.splitsSeen; t.skipped += u.skipped; t.ended += u.ended; t.work += u.work;
  u.byTier.forEach((n, i) => { t.byTier[i]! += n; });
  for (const [k, n] of u.unfound) t.unfound.set(k, (t.unfound.get(k) ?? 0) + n);
}

/**
 * What a face the matcher didn't find is: its surface's kind, its loops (e edges, v a vertex loop), how many distinct
 * vertices its edges have and how many of its edges have none, and whether it was lost with candidates.
 */
function faceShape(j: BrepJson, byId: Map<number, number>, id: number, tied: boolean): string {
  const f = j.faces[byId.get(id) ?? -1];
  if (!f) return 'no such face';
  const vs = new Set<number>();
  let open = 0;
  const loops = f.loops.map((l) => {
    if (l.kind !== 'edge') return 'v';
    for (const c of l.coedges) {
      const e = j.edges[c.edge]!, a = e.start ?? -1, z = e.end ?? -1;
      if (a < 0 || z < 0) open++;
      if (a >= 0) vs.add(a);
      if (z >= 0) vs.add(z);
    }
    return `${l.coedges.length}e`;
  });
  return `${j.surfaces[f.surface]?.kind ?? 'none'} loops [${loops.join(' ')}] vertices ${vs.size}`
    + `${open ? `, ${open} edges without ends` : ''}${tied ? ', tied' : ''}`;
}

/** A revision's output judged: each held detail found at its truth's id, or lost where its truth is 0. */
function judge(out: DetailMatchOutput, rev: Revision, was: BrepJson, plant: string | undefined): Tally {
  const t = tally(), found = new Map<string, number>();
  let faceRow: Map<number, number> | undefined, lostBy: Map<string, number> | undefined;
  const moved = out.moved.map(([a, b]) => [a, b] as [string, string]);
  if (plant === 'wrong' && moved.length >= 2) [moved[0]![1], moved[1]![1]] = [moved[1]![1], moved[0]![1]];
  for (const [a, b] of moved) found.set(a, Number(KEY.exec(b)![3]));
  for (const a of out.same) found.set(a, Number(KEY.exec(a)![3]));
  for (const [k, truth] of rev.truth) {
    const kind = KEY.exec(k)![2] as Kind, at = found.get(k);
    t.held[kind]++;
    if (truth === 0) { t.gone++; if (at === undefined) t.goneLost++; else t.wrong++; continue; }
    if (at === undefined) {
      if (kind !== 'face') continue;
      faceRow ??= new Map(was.faces.map((x, r) => [x.id ?? 0, r]));
      lostBy ??= new Map(out.lost.map((l) => [l.detail, l.candidates.length]));
      const shape = faceShape(was, faceRow, Number(KEY.exec(k)![3]), !!lostBy.get(k));
      t.unfound.set(shape, (t.unfound.get(shape) ?? 0) + 1);
      continue;
    }
    if (at === truth) t.found[kind]++;
    else t.wrong++;
  }
  for (const l of out.lost) if (l.candidates.length) t.lostTied++;
  if (rev.pieces) {
    t.splits++;
    const l = out.lost.find((x) => x.detail === rev.pieces!.face);
    if (l && rev.pieces.ids.every((id) => l.candidates.includes(key('face', id)))) t.splitsSeen++;
  }
  out.byTier.forEach((n, i) => { t.byTier[i]! += n; });
  t.skipped = out.overlapSkipped;
  t.ended = out.ended ? 1 : 0;
  t.work = out.work;
  return t;
}

/** The held keys of a model: every face, edge and vertex with an id. */
function heldOf(j: BrepJson): string[] {
  const out: string[] = [];
  for (const f of j.faces) if (f.id) out.push(key('face', f.id));
  for (const e of j.edges) if (e.id) out.push(key('edge', e.id));
  for (const v of j.vertices) if (v.id) out.push(key('vertex', v.id));
  return out;
}

/** The parts taken from a scene: B-rep ones with at most MAX_FACES faces, the most faces first. */
function partsTaken(s: Scene): number[] {
  const rows = s.parts.flatMap((p, i) => {
    const n = p.brep ? p.brep.model.face.id.length : 0;
    return n && n <= MAX_FACES ? [[i, n]] : [];
  });
  return rows.sort((a, b) => b[1]! - a[1]! || a[0]! - b[0]!).slice(0, PARTS_PER_FILE).map((r) => r[0]!);
}

/** The faces of a part whose STEP name is not empty and no other face of the part has. */
function uniqueNames(names: Map<number, string>, p: Part): { faces: number; named: number; unique: number } {
  const ids = Array.from(p.brep!.model.face.id).filter((id) => id > 0);
  const count = new Map<string, number>();
  for (const id of ids) {
    const n = names.get(id);
    if (n) count.set(n, (count.get(n) ?? 0) + 1);
  }
  let named = 0, unique = 0;
  for (const id of ids) {
    const n = names.get(id);
    if (!n) continue;
    named++;
    if (count.get(n) === 1) unique++;
  }
  return { faces: ids.length, named, unique };
}

/** Each ADVANCED_FACE's name by its instance number (the face ids the importer gives). */
function faceNames(bytes: Uint8Array): Map<number, string> {
  const out = new Map<number, string>();
  for (const inst of parseStep(bytes).instances()) {
    const parts = 'type' in inst ? [{ type: inst.type, attrs: inst.attrs }] : inst.parts;
    const f = parts.find((p) => p.type === 'ADVANCED_FACE');
    const a = f?.attrs[0];
    if (a?.k === 'str' && a.v.trim()) out.set(inst.id, a.v);
  }
  return out;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  console.log(await checkHeader(undefined, { runner: false }));
  const maxMB = Number(argv[1] ?? 1000), plant = process.env.PLANT;
  const fits = (f: string) => fs.statSync(f).size <= maxMB * 1e6;
  const demos = corpusFiles(argv[0] ?? 'test_corpus/demos.txt').filter(fits);
  await judgeHere();
  const meshing = fs.existsSync(new URL('../packages/tess-kerne/dist/tess_kerne.wasm', import.meta.url));
  const tess = meshing ? new PooledTessellator(new KernePool({ ...poolBuilds(),
    backend: { module: import.meta.resolve('../packages/tess-kerne/src/index.ts'), export: 'KerneTessellator',
      ...backendOptions('tess-kerne') }, workers: 2 })) : undefined;
  await tess?.init();
  console.log(meshing ? 'Earlier meshes: tess-kerne, rendering target' : 'Earlier meshes: none (tess-kerne isn\'t '
    + 'built here): the overlap tier skipped');
  /** A file's parts taken, with their earlier meshes. */
  const load = async (f: string) => {
    const bytes = bytesOf(f);
    const { scene } = await importStep(bytes, { heal: { heal: false } });
    const taken = partsTaken(scene), meshes = new Map<number, Mesh>();
    if (tess && taken.length) {
      const r = await tessellateScene(scene, tess, { target: 'rendering', parts: taken, measures: false,
        triage: triageIn(tess) });
      for (const [i, m] of r.meshes) meshes.set(i, m);
    }
    return { bytes, scene, taken, meshes };
  };
  const failed: string[] = [];
  const byEdit = new Map<string, Tally>(), wrongAt: string[] = [];
  let revisions = 0, seen = 0, parts = 0;
  const names = { faces: 0, named: 0, unique: 0 };
  for (const f of demos) {
    process.stderr.write(`${shortName(f)}\n`);
    let file;
    try {
      file = await load(f);
    } catch (e) {
      failed.push(`${shortName(f)}: ${(e as Error).name}`);
      continue;
    }
    const fn = faceNames(file.bytes);
    for (const i of file.taken) {
      const p = file.scene.parts[i]!, j = brepToJson(p.brep!.model);
      parts++;
      const u = uniqueNames(fn, p);
      names.faces += u.faces; names.named += u.named; names.unique += u.unique;
      const held = heldOf(j), mesh = file.meshes.get(i);
      for (const { name, rev } of revisionsOf(j)) {
        let now;
        try {
          now = brepFromJson(rev.model);
        } catch (e) {
          failed.push(`${shortName(f)} part ${i}, ${name}: ${(e as Error).name}`);
          continue;
        }
        const out = await matchPartDetails({ was: { model: p.brep!.model.buffer, ...(mesh ? { mesh } : {}) },
          now: { model: now.buffer }, held });
        const t = judge(out, rev, j, plant);
        const sum = byEdit.get(name) ?? tally();
        addTo(sum, t);
        byEdit.set(name, sum);
        revisions++;
        if (!t.wrong) continue;
        seen++;
        if (wrongAt.length < 20) wrongAt.push(`${shortName(f)} part ${i}, ${name}: ${t.wrong}`);
      }
    }
  }
  const pct = (a: number, b: number) => (b ? `${(100 * a / b).toFixed(1)}%` : '-');
  console.log(`\nRevisions (${demos.length} files, ${parts} parts, ${revisions} revisions; truth known)`);
  for (const [name, t] of byEdit) {
    const kinds = (['face', 'edge', 'vertex'] as const).map((k) => `${PLURAL[k]} ${t.found[k]}/${t.held[k]} `
      + `(${pct(t.found[k], t.held[k])})`).join(', ');
    const tiers = DETAIL_TIERS.slice(1).map((n, i) => `${n} ${t.byTier[i + 1]}`).join(', ');
    const split = t.splits ? `; splits ${t.splits}, each piece a candidate ${t.splitsSeen}` : '';
    const unfound = [...t.unfound].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 12);
    console.log(`  ${name}: ${kinds}; gone ${t.gone}, lost ${t.goneLost}${split}; lost with candidates ${t.lostTied}; `
      + `by tier: ${tiers}; overlap skipped ${t.skipped}; budget ended ${t.ended}; work ${t.work}; WRONG ${t.wrong}`);
    for (const [shape, n] of unfound) console.log(`    not found: ${n} x ${shape}`);
  }
  for (const w of wrongAt) console.log(`  wrong matches: ${w}`);
  console.log(`\nSTEP face names: ${names.faces} faces, named ${names.named}, a name unique in its part `
    + `${names.unique}`);

  // Pairs across systems: each family's files' largest parts against each other, counted only.
  const families = new Map<string, string[]>();
  for (const f of corpusFiles(argv[2] ?? 'test_corpus/third_party.txt')) {
    const k = familyOf(f);
    if (k !== undefined && fits(f)) families.set(k, [...families.get(k) ?? [], f]);
  }
  console.log('\nPairs across systems (no ground truth: counted only; each file\'s part with the most faces)');
  for (const [family, files] of [...families].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (files.length < 2) continue;
    process.stderr.write(`${family}\n`);
    const loaded: { f: string; p: Part; mesh?: Mesh }[] = [];
    for (const f of files.sort()) {
      try {
        const x = await load(f), i = x.taken[0];
        const mesh = i === undefined ? undefined : x.meshes.get(i);
        if (i !== undefined) loaded.push({ f, p: x.scene.parts[i]!, ...(mesh ? { mesh } : {}) });
      } catch (e) {
        failed.push(`${shortName(f)}: ${(e as Error).name}`);
      }
    }
    for (let a = 0; a < loaded.length; a++) for (let b = a + 1; b < loaded.length; b++) {
      const w = loaded[a]!, n = loaded[b]!, held = heldOf(brepToJson(w.p.brep!.model));
      const out = await matchPartDetails({ was: { model: w.p.brep!.model.buffer, ...(w.mesh ? { mesh: w.mesh } : {}) },
        now: { model: n.p.brep!.model.buffer }, held });
      const found = out.moved.length + out.same.length;
      const tiers = DETAIL_TIERS.slice(1).map((x, i) => `${x} ${out.byTier[i + 1]}`).join(', ');
      console.log(`  ${path.basename(w.f)} -> ${path.basename(n.f)}: ${held.length} held, found ${found} (${tiers}), `
        + `lost ${out.lost.length} (with candidates ${out.lost.filter((l) => l.candidates.length).length})`);
    }
  }
  await tess?.dispose();
  if (failed.length) console.log(`\nFailed: ${failed.join('; ')}`);
  if (plant) {
    console.log(`planted (${plant}): ${revisions} revisions, ${seen} seen`);
    plantVerdict(revisions, seen);
  } else if (seen) {
    process.stderr.write(`wrong matches in ${seen} revisions\n`);
    process.exitCode = 1;
  }
}
