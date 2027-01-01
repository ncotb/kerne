// Whether each backend's meshes for manufacturing are fit for mesh booleans (Manifold) and slicers: every B-rep part's
// model through our own tessellator (tess-kerne), OCCT (its native route) and SMLib, each in a kerne-workers pool at
// the medium profile (PROFILE), healing off, each by cad-scene's tessellateScene under the manufacturing target with
// its defaults (the meshes as consumers get them: joined, filled, oriented, degenerate triangles dropped, the faces in
// error under the target withheld; measures not asked, which changes no mesh), each alone (no fallback). So it judges
// the meshes the manufacturing target keeps. Per part and backend, its mesh welded at exactly equal positions (float32
// minus the part's origin, as the scene holds them), then per closed shell of the model (cad-brep's SHELL_KIND closed:
// every edge its faces bound used twice, once each way), that shell's faces' triangles:
//   - an oriented 2-manifold: every edge used exactly twice, once each way; its defects counted as edges used once
//     (open), twice the same way (a face or triangle wound against its neighbours), more than twice; triangles with two
//     corners welded together (degenerate, left out of the rest); vertices whose triangles aren't one fan closed
//     around them;
//   - self-intersection, sampled: up to SAMPLE triangles of the shell (every k-th, from its first), each against every
//     triangle of the shell whose box overlaps its own and that shares no welded vertex with it, by a triangle-triangle
//     interval test in double; a crossing counted only where the interiors cross by more than 1e-9 of the triangle's
//     size (touching and coplanar pairs aren't), so a crossing between triangles the sample misses goes unseen.
// Beside those, per part meshed with every face's triangles, its whole mesh's non-manifold vertices by its own vertex
// classes (its splitOf; by position and fan where it has none, split.ts' splitByPosition): vertices whose triangles
// form more than one fan (split.ts' fansOf), the records' crit-manifold count, which a weld by position can't tell from
// touching shells. A part with a face without triangles (one its backend didn't mesh, or one the target withheld) is
// out of the check, counted apart: those with a face not meshed, and those with every face meshed and some withheld,
// by the criteria their withheld faces are in error by (target.summary's), those by crit-distance and crit-angle by
// their check's kind (the records' CHECK: measured, bounded, sampled, ...) and their ratio to the limit
// (face.verdict's); a part without a closed shell (sheets, wires) too. Ours's parts that aren't manifold are listed
// in full, each with the faces whose triangles hold most of its defects; the other backends' worst, and every
// backend's worst crossing rates.
// Usage: node corpus_checks/manufacturing_corpus.ts [list[,list...]] [max MB, default 1000]  (progress on stderr)
//   lists: comma-separated, each reported apart, then together (default test_corpus/third_party.txt and
//          test_corpus/demos.txt, the demo models of test_corpus/demos/pull.sh)
//   RAW=1       the backends' own results (Tessellator.tessellate, on tessellateScene's request: partRequest) in
//               place of tessellateScene's meshes, for debugging a backend
//   WORKERS=<n> workers per backend in each process (default: a third of the process's share, runner.ts)
//   SAMPLE=<n>  triangles tested for crossing per closed shell (default 4000)
//   CPU_MS=<ms> ours's limit per part in its worker thread's CPU time (default 120000, 4 x it in wall time the
//               backstop); TIMEOUT_MS=<ms> OCCT's and SMLib's in wall time (default 600000)
//   IDLE_MS=<ms> runner.ts's watchdog on a child silent on one file (its log's 0, none: every request has its
//               backend's limit, and one large part can take longer than any fixed watchdog in OCCT or SMLib)
//   PARTS=<file> each part's outcome per backend written to that file, one line each, sorted (tab-separated: the
//               file and part, the backend, then noFaces, failedWhole and its why, notMeshed, withheld and each
//               criterion with its faces' count, noClosedShell, or checked with manifold or not and crossing
//               triangles), for comparing two runs part by part; the log the same with or without it
//   PLANT=<bug> a bug planted in ours's mesh of about one checkable part in 10 (a part ours meshes whole with a closed
//               shell), each planted part checked for the verdict it must get, the missed ones listed: flip (the
//               shell's first triangle's winding reversed: not manifold, an edge twice the same way), drop (that
//               triangle left out: not manifold, an edge open), cross (a small triangle added through the middle of
//               that triangle, across its plane, its corners new points: crossing), pinch (in about one meshed
//               part in 10, a triangle added at the first triangle's first corner, its other corners new vertices:
//               one more vertex of two fans by the classes), unpair (a vertex of a class on a closed shell's edge
//               made its own: one more edge paired by position only), move (a split vertex's position moved by one
//               float step: one more vertex whose class's positions differ)
// Then, per part checked (its closed shells' triangles), its own classes against the weld by position (topologyCounts):
// closed (every edge used twice, once each way) by both, by position only, by topology only, or by neither; the edges
// paired by position whose two uses are apart by the classes, by where they lie (within one face; between faces that
// share a model edge, a pairing the producer missed; between faces that don't, points that only coincide); vertices
// whose class's positions differ, and parts whose classes are otherwise invalid (checkSplitOf: must be none); the
// parts by how their classes were made (splitOfBy); and the bytes splitOf adds to the meshes' positions, normals and
// indices.
// Several files at once (runner.ts: CHILDREN, MESH_WORKERS).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { CriterionFinding, DiagnosticData, FaceRecords, Mesh, TessellationResult }
  from '../packages/cad-scene/src/index.ts';
import { CHECK, TARGETS, checkSplitOf, faceNeighbours, fansOf, hasCode, KeyIndex, mergedIndices, MESH_PROFILES,
  partRequest, splitByPosition, tessellateScene, weld } from '../packages/cad-scene/src/index.ts';
import type { BrepData } from '../packages/cad-brep/src/index.ts';
import { wideIndices } from '../packages/cad-scene/src/index.ts';
import { importStep } from '../packages/step-import/src/index.ts';
import { KernePool, PooledTessellator } from '../packages/kerne-workers/src/node.ts';
import { checkHeader, corpusFiles, diagnosticKey, errorKey, judgeHere, plantedPart, plantVerdict, repoDir,
  shortName, triageIn } from './corpus.ts';
import { backendOptions, poolBuilds } from './run_as.ts';
import { addInto, initAll, runFiles, type FileCheck } from './runner.ts';
import { FULL, logDefaults, type CheckLogs } from './log-args.ts';

/** What its logs were made with (log-args.ts): its defaults. */
export const logs: CheckLogs = {
  manufacturing_corpus: { args: FULL, env: { IDLE_MS: '0' } },
};

const PROFILE = (process.env.PROFILE ?? 'medium') as keyof typeof MESH_PROFILES;
if (!MESH_PROFILES[PROFILE]) throw new Error(`PROFILE=${PROFILE}: one of ${Object.keys(MESH_PROFILES).join(', ')}`);
const { linearDeflection: LIN, angularDeflection: ANG } = MESH_PROFILES[PROFILE];
const SAMPLE = Number(process.env.SAMPLE ?? 4000);
const CPU_MS = Number(process.env.CPU_MS ?? 120_000);
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS ?? 600_000);
const RAW = process.env.RAW === '1';
const PLANT = process.env.PLANT ?? '';
const PARTS = process.env.PARTS ?? '';
const PLANTS = ['flip', 'drop', 'cross', 'pinch', 'unpair', 'move'];
if (PLANT && !PLANTS.includes(PLANT)) throw new Error(`PLANT=${PLANT}: one of ${PLANTS.join(', ')}`);
const DEFAULT_LISTS = ['test_corpus/third_party.txt', 'test_corpus/demos.txt'];
/** cad-brep's SHELL_KIND.closed. */
const CLOSED = 1;
/** Parts listed per backend for the worst defects and crossing rates. */
const WORST = 12;

const BACKENDS = ['kerne', 'occt', 'smlib'] as const;
type Backend = typeof BACKENDS[number];
const LABEL: Record<Backend, string> = { kerne: 'ours', occt: 'OCCT', smlib: 'SMLib' };
const PKG: Record<Backend, string> = { kerne: 'tess-kerne', occt: 'kerne-occt', smlib: 'kerne-smlib' };

/** A part's mesh's defects over its closed shells. */
interface Defects {
  shells: number;
  triangles: number;
  open: number;
  sameWay: number;
  moreThanTwice: number;
  degenerate: number;
  vertices: number;
  tested: number;
  crossing: number;
}
const DEFECTS = ['open', 'sameWay', 'moreThanTwice', 'degenerate', 'vertices'] as const;
const DEFECT_LABEL: Record<typeof DEFECTS[number], string> = { open: 'edges used once',
  sameWay: 'edges used twice the same way', moreThanTwice: 'edges used more than twice',
  degenerate: 'degenerate triangles', vertices: 'non-manifold vertices' };
const manifold = (c: Defects) => DEFECTS.every((k) => c[k] === 0);

/** One backend's tallies over the parts. */
export interface PerBackend {
  /** Parts: meshed (a result), failed whole (thrown, timed out), with a face without triangles, without a closed
   * shell. */
  /** Parts whose model has no faces (curves or points only): nothing to mesh. */
  noFaces: number;
  meshed: number;
  failedWhole: number;
  /** Parts failed whole by why: diagnosticKey of the part's error, or errorKey of what was thrown. */
  whyWhole: Record<string, number>;
  /** Each why's examples: the part and the error's words (for people, never a key). */
  whyExamples: Record<string, string[]>;
  /** Parts with a face its backend didn't mesh (no triangles, withheld or not). */
  withUnmeshed: number;
  /** Parts with every face meshed by their backend, some withheld by the target. */
  withWithheld: number;
  /** Those parts and their withheld faces by criterion in error (target.summary's), each with the parts' names. */
  withheldParts: Record<string, number>;
  withheldFaces: Record<string, number>;
  withheldWhere: Record<string, string[]>;
  /**
   * The withheld faces of crit-distance and crit-angle by how their value was found and its ratio to the limit
   * (withheldHow's keys): criterion -> "how ratio" -> faces.
   */
  withheldHow: Record<string, Record<string, number>>;
  noClosedShell: number;
  checked: number;
  manifold: number;
  crossing: number;
  fit: number;
  /** Parts with each defect, and their total counts. */
  partsWith: Record<string, number>;
  totals: Record<string, number>;
  /** Not manifold, crossing: "where\tdefects or rate\t...". */
  bad: { where: string; score: number; line: string }[];
  crossers: { where: string; rate: number; line: string }[];
  /**
   * Parts meshed with every face's triangles and a vertex of more than one fan by their vertex classes, their total,
   * and the parts.
   */
  classParts: number;
  classVertices: number;
  classWorst: { where: string; score: number; line: string }[];
  /** Parts meshed by how their classes were made (splitOfBy, 'unknown' where absent). */
  splitBy: Record<string, number>;
  /** Parts checked with classes, by closure: by both, by position only, by topology only, by neither. */
  closed: Record<'both' | 'positionOnly' | 'topologyOnly' | 'neither', number>;
  /** Edges paired by position and apart by the classes, by where (UNPAIRED), and the parts with any. */
  unpaired: Record<string, number>;
  unpairedParts: Record<string, number>;
  /** Parts with a class whose positions differ, and those vertices. */
  differParts: number;
  differVertices: number;
  /** Parts whose classes are otherwise invalid (checkSplitOf's other kinds), by kind. */
  invalid: Record<string, number>;
  /** splitOf's bytes, and the meshes' positions', normals' and indices'. */
  splitBytes: number;
  meshBytes: number;
  /** Closed by position only, most unpaired edges first. */
  positionOnly: { where: string; score: number; line: string }[];
}
/** A backend's tallies, all zero. */
export const freshBackend = (): PerBackend => ({ noFaces: 0, meshed: 0, failedWhole: 0, whyWhole: {}, whyExamples: {},
  withUnmeshed: 0, withWithheld: 0, withheldParts: {}, withheldFaces: {}, withheldWhere: {},
  withheldHow: {},
  noClosedShell: 0, checked: 0,
  manifold: 0, crossing: 0, fit: 0, partsWith: {}, totals: {}, bad: [], crossers: [], classParts: 0, classVertices: 0,
  classWorst: [], splitBy: {}, closed: { both: 0, positionOnly: 0, topologyOnly: 0, neither: 0 }, unpaired: {},
  unpairedParts: {}, differParts: 0, differVertices: 0, invalid: {}, splitBytes: 0, meshBytes: 0, positionOnly: [] });
function fresh() {
  return { files: 0, skippedBig: 0, failedFiles: 0, parts: 0,
    by: Object.fromEntries(BACKENDS.map((b) => [b, freshBackend()])) as Record<Backend, PerBackend>,
    planted: 0, plantedCaught: 0, plantedMissed: [] as string[],
    /** PARTS: each part's outcome per backend, "where\tbackend\toutcome". */
    perPart: [] as string[] };
}
type Tallies = ReturnType<typeof fresh>;

type V3 = [number, number, number];
const sub = (a: V3, c: V3): V3 => [a[0] - c[0], a[1] - c[1], a[2] - c[2]];
const cross = (a: V3, c: V3): V3 => [a[1] * c[2] - a[2] * c[1], a[2] * c[0] - a[0] * c[2], a[0] * c[1] - a[1] * c[0]];
const dot = (a: V3, c: V3) => a[0] * c[0] + a[1] * c[1] + a[2] * c[2];

/**
 * Whether triangles p and q cross: their interiors meeting along a segment of positive length, by Moller's test (each
 * triangle's corners' signed distances from the other's plane, then their intervals on the planes' line), with eps
 * the distance within which a corner counts as on a plane. Touching (a corner or edge on the other within eps,
 * coplanar pairs, intervals meeting at a point) isn't crossing.
 */
export function trianglesCross(p: V3[], q: V3[], eps: number): boolean {
  const distances = (t: V3[], o: V3[]) => {
    const n = cross(sub(t[1]!, t[0]!), sub(t[2]!, t[0]!));
    const ln = Math.hypot(...n);
    return ln > 0 ? o.map((x) => dot(n, sub(x, t[0]!)) / ln) : null;
  };
  const dq = distances(p, q), dp = distances(q, p);
  if (!dq || !dp) return false;
  const sign = (ds: number[]) => ds.map((x) => (x > eps ? 1 : x < -eps ? -1 : 0));
  const sq = sign(dq), sp = sign(dp);
  // (Either all on one side, or within eps of the plane: apart, or coplanar, or touching.)
  for (const s of [sq, sp]) if (s.every((x) => x >= 0) || s.every((x) => x <= 0)) return false;
  const D = cross(cross(sub(p[1]!, p[0]!), sub(p[2]!, p[0]!)), cross(sub(q[1]!, q[0]!), sub(q[2]!, q[0]!)));
  const interval = (t: V3[], ds: number[], s: number[]) => {
    const pr = t.map((x) => dot(D, x));
    const at: number[] = [];
    for (let i = 0; i < 3; i++) {
      const j = (i + 1) % 3;
      if (s[i]! * s[j]! < 0) at.push(pr[i]! + (pr[j]! - pr[i]!) * (ds[i]! / (ds[i]! - ds[j]!)));
      else if (s[i] === 0) at.push(pr[i]!);
    }
    return [Math.min(...at), Math.max(...at)];
  };
  const ip = interval(p, dp, sp), iq = interval(q, dq, sq);
  const overlap = Math.min(ip[1]!, iq[1]!) - Math.max(ip[0]!, iq[0]!);
  return overlap > eps * Math.hypot(...D);
}

/**
 * The defects of a mesh's closed shells: `shells` each a list of triangles as welded vertex triples, `at` the welded
 * vertices' positions; `faceOf` each triangle's face (parallel to the shells' lists), for naming the faces that hold
 * most edge defects in `byFace`.
 */
export function shellDefects(shells: [number, number, number][][], at: V3[], faceOf: number[][],
  byFace?: Map<number, number>, sample = SAMPLE): Defects {
  const c: Defects = { shells: shells.length, triangles: 0, open: 0, sameWay: 0, moreThanTwice: 0, degenerate: 0,
    vertices: 0, tested: 0, crossing: 0 };
  shells.forEach((tris, s) => {
    c.triangles += tris.length;
    const good: [number, number, number][] = [];
    const goodFace: number[] = [];
    // Directed edges: "a,b" -> the faces of the triangles using it that way.
    const dir = new Map<string, number[]>();
    tris.forEach((t, k) => {
      if (t[0] === t[1] || t[1] === t[2] || t[0] === t[2]) { c.degenerate++; return; }
      good.push(t);
      goodFace.push(faceOf[s]![k]!);
      for (let i = 0; i < 3; i++) {
        const key = `${t[i]},${t[(i + 1) % 3]}`;
        const fs2 = dir.get(key);
        if (fs2) fs2.push(faceOf[s]![k]!);
        else dir.set(key, [faceOf[s]![k]!]);
      }
    });
    for (const [key, fs2] of dir) {
      const [a, b] = key.split(',');
      const back = dir.get(`${b},${a}`) ?? [];
      // (Each undirected edge once: from its smaller-keyed direction, or the only one.)
      if (back.length && `${b},${a}` < key) continue;
      const n = fs2.length + back.length;
      if (fs2.length === 1 && back.length === 1) continue;
      if (n === 1) c.open++;
      else if (n === 2) c.sameWay++;
      else c.moreThanTwice++;
      if (byFace) for (const f of [...fs2, ...back]) byFace.set(f, (byFace.get(f) ?? 0) + 1);
    }
    // Vertices: each one's triangles' opposite edges chained into one closed cycle.
    const link = new Map<number, Map<number, number>>();
    const badLink = new Set<number>();
    for (const t of good)
      for (let i = 0; i < 3; i++) {
        const v = t[i]!, a = t[(i + 1) % 3]!, b = t[(i + 2) % 3]!;
        const m = link.get(v) ?? link.set(v, new Map()).get(v)!;
        if (m.has(a)) badLink.add(v);
        m.set(a, b);
      }
    for (const [v, m] of link) {
      if (badLink.has(v)) continue;
      const first = m.keys().next().value!;
      let w = first, n = 0;
      do { w = m.get(w)!; n++; } while (w !== undefined && w !== first && n <= m.size);
      if (w !== first || n !== m.size) badLink.add(v);
    }
    c.vertices += badLink.size;
    // Sampled self-intersection: a uniform grid over the shell's box, each triangle in the cells its box overlaps
    // (one overlapping too many cells kept in a list every sample meets).
    if (!good.length) return;
    const boxes = good.map((t) => {
      const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
      for (const v of t)
        for (let j = 0; j < 3; j++) lo[j] = Math.min(lo[j]!, at[v]![j]!), hi[j] = Math.max(hi[j]!, at[v]![j]!);
      return [lo, hi] as [V3, V3];
    });
    const glo: V3 = [Infinity, Infinity, Infinity], ghi: V3 = [-Infinity, -Infinity, -Infinity];
    for (const [lo, hi] of boxes)
      for (let j = 0; j < 3; j++) glo[j] = Math.min(glo[j]!, lo[j]!), ghi[j] = Math.max(ghi[j]!, hi[j]!);
    const cell = (Math.max(ghi[0] - glo[0], ghi[1] - glo[1], ghi[2] - glo[2]) || 1)
      / Math.max(1, 2 * Math.cbrt(good.length));
    const cellsOf = (lo: V3, hi: V3) => {
      const r0 = lo.map((x, j) => Math.floor((x - glo[j]!) / cell));
      const r1 = hi.map((x, j) => Math.floor((x - glo[j]!) / cell));
      if ((r1[0]! - r0[0]! + 1) * (r1[1]! - r0[1]! + 1) * (r1[2]! - r0[2]! + 1) > 4096) return null;
      const out: string[] = [];
      for (let x = r0[0]!; x <= r1[0]!; x++)
        for (let y = r0[1]!; y <= r1[1]!; y++) for (let z = r0[2]!; z <= r1[2]!; z++) out.push(`${x},${y},${z}`);
      return out;
    };
    const grid = new Map<string, number[]>(), big: number[] = [];
    boxes.forEach(([lo, hi], i) => {
      const cs = cellsOf(lo, hi);
      if (!cs) { big.push(i); return; }
      for (const k of cs) (grid.get(k) ?? grid.set(k, []).get(k)!).push(i);
    });
    const step = Math.max(1, Math.floor(good.length / sample));
    for (let i = 0; i < good.length; i += step) {
      c.tested++;
      const [lo, hi] = boxes[i]!;
      const candidates = new Set<number>(big);
      for (const k of cellsOf(lo, hi) ?? []) for (const j of grid.get(k) ?? []) candidates.add(j);
      const ti = good[i]!, pi = ti.map((v) => at[v]!);
      const eps = 1e-9 * (Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1);
      for (const j of candidates) {
        if (j === i) continue;
        const tj = good[j]!;
        if (tj.some((v) => ti.includes(v))) continue;
        const [lo2, hi2] = boxes[j]!;
        if (lo2.some((x, a) => x > hi[a]!) || hi2.some((x, a) => x < lo[a]!)) continue;
        if (trianglesCross(pi, tj.map((v) => at[v]!), eps)) { c.crossing++; break; }
      }
    }
  });
  return c;
}

/**
 * Each face's triangles (as indices into the mesh's indices, 3 each) by face id: a result's faces name it as
 * `entityId`, a scene mesh's as `source`; a face of several ranges joined.
 */
function faceTriangles(m: TessellationResult | Mesh): Map<number, number[]> {
  const out = new Map<number, number[]>();
  for (const f of m.faces as { entityId?: number | null; source?: number | null; start: number; count: number }[]) {
    const id = f.entityId ?? f.source ?? null;
    if (id === null || f.count === 0) continue;
    const t = out.get(id) ?? out.set(id, []).get(id)!;
    for (let k = f.start; k < f.start + f.count; k += 3) t.push(k);
  }
  return out;
}

/**
 * A mesh's vertices of more than one fan by its vertex classes (by position and fan where it has none); with `pinch`,
 * a triangle added at its first triangle's first corner, its other corners two new vertices (PLANT=pinch).
 */
function classVertices(r: TessellationResult | Mesh, pinch = false, merged = mergedOf(r)): number {
  let nv = r.positions!.length / 3, ix = merged;
  if (pinch && merged.length >= 3) {
    ix = new Uint32Array(merged.length + 3);
    ix.set(merged), ix[merged.length] = merged[0]!, ix[merged.length + 1] = nv, ix[merged.length + 2] = nv + 1;
    nv += 2;
  }
  return fansOf(ix, nv).multiFan.length;
}

/** A mesh's merged indices by its classes (by position and fan where it has none). */
function mergedOf(r: TessellationResult | Mesh): Uint32Array {
  const ix = wideIndices(r);
  return mergedIndices(r.splitOfBy ? { splitOf: r.splitOf, splitOfBy: r.splitOfBy, indices: ix }
    : { ...splitByPosition(r.positions!, ix), indices: ix });
}

/** Where an edge paired by position lies when the classes keep its two uses apart. */
export const UNPAIRED = ['inFace', 'sharedEdge', 'noSharedEdge'] as const;
const UNPAIRED_LABEL: Record<typeof UNPAIRED[number], string> = { inFace: 'within one face',
  sharedEdge: 'between faces sharing a model edge', noSharedEdge: 'between faces sharing none' };

/**
 * Triangles (`starts`: each one's first corner, `faces` its face) closed by two vertex numberings of their corners,
 * `topo` (the classes' merged indices) and `pos` (a weld by exact position, which joins at least what the classes
 * do): closed where every edge, its degenerate triangles left out, is used twice, once each way. And the edges closed
 * by position whose two uses are different edges by the classes, by where they lie (`near`: whether two faces share
 * a model edge). Linear: each numbering's edges in a KeyIndex.
 */
export function topologyCounts(topo: Uint32Array, pos: Uint32Array, starts: Uint32Array, faces: Float64Array,
  near: (a: number | null, b: number | null) => boolean) {
  const edges = (ids: Uint32Array) => {
    const index = new KeyIndex(2), n = starts.length;
    let uses = new Uint32Array(3 * n + 1), net = new Int32Array(3 * n + 1);
    // (Per triangle and side, its edge's number, -1 where the triangle is degenerate.)
    const of = new Int32Array(3 * n).fill(-1);
    for (let t = 0; t < n; t++) {
      const k = starts[t]!, a = ids[k]!, b = ids[k + 1]!, c = ids[k + 2]!;
      if (a === b || b === c || a === c) continue;
      for (let i = 0; i < 3; i++) {
        const p = ids[k + i]!, q = ids[k + (i + 1) % 3]!;
        const e = index.add(Math.min(p, q), Math.max(p, q));
        if (e >= uses.length) {
          const u = new Uint32Array(2 * uses.length), m = new Int32Array(2 * net.length);
          u.set(uses), m.set(net), uses = u, net = m;
        }
        uses[e]!++, net[e]! += p < q ? 1 : -1, of[3 * t + i] = e;
      }
    }
    let closed = true;
    for (let e = 0; e < index.size; e++) if (uses[e] !== 2 || net[e] !== 0) { closed = false; break; }
    return { closed, uses, net, of, size: index.size };
  };
  const T = edges(topo), P = edges(pos);
  const unpaired: Record<typeof UNPAIRED[number], number> = { inFace: 0, sharedEdge: 0, noSharedEdge: 0 };
  // (Per edge by position, its first use's edge by the classes and face.)
  const firstTopo = new Int32Array(P.size).fill(-1), firstFace = new Float64Array(P.size);
  for (let j = 0; j < P.of.length; j++) {
    const e = P.of[j]!;
    if (e < 0 || P.uses[e] !== 2 || P.net[e] !== 0) continue;
    const f = faces[Math.floor(j / 3)]!;
    if (firstTopo[e] === -1) { firstTopo[e] = T.of[j]!; firstFace[e] = f; continue; }
    if (T.of[j] === firstTopo[e]) continue;
    unpaired[f === firstFace[e] ? 'inFace' : near(f, firstFace[e]!) ? 'sharedEdge' : 'noSharedEdge']++;
  }
  return { closedByTopology: T.closed, closedByPosition: P.closed, unpaired };
}

/** A mesh's closed shells, welded: their triangles, each one's face, and the welded vertices' positions. */
function welded(r: TessellationResult | Mesh, d: BrepData, tris: Map<number, number[]>) {
  const pos = r.positions!, idx = r.indices;
  const key = new Map<string, number>(), weld = new Int32Array(pos.length / 3), at: V3[] = [];
  for (let i = 0; i < weld.length; i++) {
    const k = `${pos[3 * i]},${pos[3 * i + 1]},${pos[3 * i + 2]}`;
    let w = key.get(k);
    if (w === undefined) key.set(k, (w = key.size)), at.push([pos[3 * i]!, pos[3 * i + 1]!, pos[3 * i + 2]!]);
    weld[i] = w;
  }
  const shells: [number, number, number][][] = [], faceOf: number[][] = [];
  for (let s = 0; s < d.shell.kind.length; s++) {
    if (d.shell.kind[s] !== CLOSED) continue;
    const ts: [number, number, number][] = [], fs2: number[] = [];
    for (let i = 0; i < d.shell.count[s]!; i++) {
      const f = d.face.id[d.faceUse.face[d.shell.first[s]! + i]!]!;
      for (const t of tris.get(f) ?? []) ts.push([weld[idx[t]!]!, weld[idx[t + 1]!]!, weld[idx[t + 2]!]!]), fs2.push(f);
    }
    shells.push(ts);
    faceOf.push(fs2);
  }
  return { shells, faceOf, at };
}

/**
 * PLANT's bug in a part's welded shells (ours), on the first closed shell with a triangle; false if none (pinch: not
 * a shell's bug, planted in classVertices).
 */
function plant(shells: [number, number, number][][], faceOf: number[][], at: V3[]): boolean {
  if (PLANT === 'pinch' || PLANT === 'unpair' || PLANT === 'move') return false;
  const s = shells.findIndex((t) => t.length > 0);
  if (s < 0) return false;
  const t = shells[s]![0]!;
  if (PLANT === 'flip') shells[s]![0] = [t[0], t[2], t[1]];
  if (PLANT === 'drop') shells[s]!.shift(), faceOf[s]!.shift();
  if (PLANT === 'cross') {
    // (A triangle a tenth of t's size straddling t's plane at its centroid, at right angles to it: put first, so
    // the sample, which starts at the shell's first triangle, meets it.)
    const [a, b, c] = t.map((v) => at[v]!) as [V3, V3, V3];
    const n = cross(sub(b, a), sub(c, a)), ln = Math.hypot(...n);
    if (!(ln > 0)) return false;
    const size = Math.max(Math.hypot(...sub(b, a)), Math.hypot(...sub(c, a))) / 10;
    const u = sub(b, a).map((x) => x / Math.hypot(...sub(b, a))) as V3, nn = n.map((x) => x / ln) as V3;
    const g: V3 = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
    const p = (du: number, dn: number): V3 => [g[0] + size * (du * u[0] + dn * nn[0]), g[1] + size * (du * u[1]
      + dn * nn[1]), g[2] + size * (du * u[2] + dn * nn[2])];
    const base = at.length;
    at.push(p(-0.5, -1), p(0.5, -1), p(0, 1));
    shells[s]!.unshift([base, base + 1, base + 2]);
    faceOf[s]!.unshift(faceOf[s]![0]!);
  }
  return true;
}

/**
 * The topology section's counts for a part checked: its closed shells' triangles by its classes and by position, its
 * classes' positions, its bytes; with PLANT unpair or move on a planted part, the bug planted in a copy and the counts
 * that must rise compared.
 */
function topologySection(T: Tallies, B: PerBackend, where: string, r: TessellationResult | Mesh, d: BrepData,
  tris: Map<number, number[]>, merged: Uint32Array, planted: boolean): void {
  const by = r.splitOfBy ?? 'unknown';
  B.splitBy[by] = (B.splitBy[by] ?? 0) + 1;
  B.splitBytes += r.splitOf?.byteLength ?? 0;
  B.meshBytes += r.positions!.byteLength + (r.normals?.byteLength ?? 0) + r.indices.byteLength;
  if (!r.splitOfBy) return;
  // (The closed shells' triangles: each one's first corner and face.)
  let n = 0;
  const shellFaces: number[] = [];
  for (let s = 0; s < d.shell.kind.length; s++) {
    if (d.shell.kind[s] !== CLOSED) continue;
    for (let i = 0; i < d.shell.count[s]!; i++) {
      const f = d.face.id[d.faceUse.face[d.shell.first[s]! + i]!]!;
      shellFaces.push(f), n += tris.get(f)?.length ?? 0;
    }
  }
  const starts = new Uint32Array(n), faces = new Float64Array(n);
  n = 0;
  for (const f of shellFaces) for (const t of tris.get(f) ?? []) starts[n] = t, faces[n++] = f;
  const near = faceNeighbours(d);
  const counts = (m: Uint32Array, positions: Float32Array) => {
    const { remap } = weld(positions), pos = new Uint32Array(r.indices.length);
    for (let k = 0; k < pos.length; k++) pos[k] = remap[r.indices[k]!]!;
    return topologyCounts(m, pos, starts, faces, near);
  };
  const c = counts(merged, r.positions!);
  const differ = (splitOf: Uint32Array | undefined, positions: Float32Array) => checkSplitOf({ splitOf,
    splitOfBy: r.splitOfBy, positions }).reduce((a, p) => a + (p.kind === 'positionDiffers' ? p.count : 0), 0);
  const nd = differ(r.splitOf, r.positions!);
  if (nd) B.differParts++, B.differVertices += nd;
  const kinds = new Set(checkSplitOf({ ...r, positions: r.positions! }).filter((p) => p.kind !== 'positionDiffers')
    .map((p) => p.kind));
  for (const k of kinds) B.invalid[k] = (B.invalid[k] ?? 0) + 1;
  const kind = c.closedByTopology ? (c.closedByPosition ? 'both' : 'topologyOnly')
    : c.closedByPosition ? 'positionOnly' : 'neither';
  B.closed[kind]++;
  let total = 0;
  for (const k of UNPAIRED) if (c.unpaired[k]) {
    B.unpaired[k] = (B.unpaired[k] ?? 0) + c.unpaired[k], B.unpairedParts[k] = (B.unpairedParts[k] ?? 0) + 1;
    total += c.unpaired[k];
  }
  if (kind === 'positionOnly') B.positionOnly.push({ where, score: total, line: `${where}: by ${r.splitOfBy}; `
    + UNPAIRED.filter((k) => c.unpaired[k]).map((k) => `${UNPAIRED_LABEL[k]} ${c.unpaired[k]}`).join(', ') });
  if (!planted || !r.splitOf || (PLANT !== 'unpair' && PLANT !== 'move')) return;
  // (A split vertex on a closed shell's triangle: the first by corner.)
  let v = -1;
  for (let t = 0; t < starts.length && v < 0; t++) {
    for (let i = 0; i < 3; i++) {
      const w = r.indices[starts[t]! + i]!;
      if (r.splitOf[w] !== w) { v = w; break; }
    }
  }
  if (v < 0) return;
  T.planted++;
  let caught: boolean;
  if (PLANT === 'unpair') {
    // (v is no class's smallest: its own, the rest of its class as it was.)
    const s = r.splitOf.slice(), rep0 = s[v]!;
    s[v] = v;
    const m = new Uint32Array(r.indices.length);
    for (let k = 0; k < m.length; k++) m[k] = s[r.indices[k]!]!;
    const p = counts(m, r.positions!);
    const sum = (x: typeof c) => UNPAIRED.reduce((a, k) => a + x.unpaired[k], 0);
    caught = sum(p) > total;
    if (!caught) T.plantedMissed.push(`${where}: unpair of ${v} (class ${rep0}) not seen`);
  } else {
    const positions = r.positions!.slice(), bits = new Uint32Array(positions.buffer);
    bits[3 * v]!++;
    caught = differ(r.splitOf, positions) > nd;
    if (!caught) T.plantedMissed.push(`${where}: move of ${v} not seen`);
  }
  if (caught) T.plantedCaught++;
}

let maxBytes = 1000e6;
let pools: Record<Backend, PooledTessellator>;
let workers = 1;

function readStep(f: string): Uint8Array {
  const b = fs.readFileSync(f);
  return new Uint8Array(b[0] === 0x1f && b[1] === 0x8b ? zlib.gunzipSync(b) : b);
}

/** Each backend's pool's workers in a child, given the child's meshing workers (WORKERS overrides). */
const workersEach = (meshWorkers: number) => Number(process.env.WORKERS ?? Math.max(1, Math.floor(meshWorkers / 3)));

export const check: FileCheck<string, Tallies> = {
  pools: (meshWorkers) => (['tess-kerne', 'kerne-occt', 'kerne-smlib'] as const).map((backend) => ({ backend,
    workers: workersEach(meshWorkers) })),
  async setup({ meshWorkers }) {
    await judgeHere();
    workers = workersEach(meshWorkers);
    const pool = (b: Backend, cls: string) => new PooledTessellator(new KernePool({ ...poolBuilds(),
      backend: { module: import.meta.resolve(`../packages/${PKG[b]}/src/index.ts`), export: cls,
        ...backendOptions(PKG[b]) }, workers,
      ...(b === 'kerne' ? { cpuTimeoutMs: CPU_MS, timeoutMs: 4 * CPU_MS } : { timeoutMs: TIMEOUT_MS }) }));
    pools = { kerne: pool('kerne', 'KerneTessellator'), occt: pool('occt', 'OcctTessellator'),
      smlib: pool('smlib', 'SmlibTessellator') };
    await initAll(Object.fromEntries(BACKENDS.map((b) => [`${LABEL[b]} (${PKG[b]})`, pools[b]])));
  },
  async teardown() {
    await Promise.all(BACKENDS.map((b) => pools[b].dispose()));
  },
  async file(f, list, ctx) {
    void list;
    const T = fresh();
    if (fs.statSync(f).size > maxBytes) { T.skippedBig++; return T; }
    T.files++;
    const name = shortName(f);
    const { scene } = await importStep(readStep(f), { heal: { heal: false } });
    const parts = scene.parts.filter((p) => p.brep);
    // Each part's mesh per backend (undefined where the part failed whole): tessellateScene's, or with RAW the
    // backend's own result.
    let results: (TessellationResult | Mesh | undefined)[][];
    // (Why a part failed whole, per backend by part index: the key and words of the thrown error, or of
    // tessellateScene's error diagnostic, mesh.partFailed's before any other.)
    const why: Map<number, { key: string; words: string }>[] = BACKENDS.map(() => new Map());
    // (The parts, per backend by part index, with an error that faces failed to mesh: mesh.facesFailed.)
    const facesFailed: Set<number>[] = BACKENDS.map(() => new Set());
    // (Each part's faces in error under the target, per backend by part index: target.summary's, absent in RAW.)
    const summary: Map<number, DiagnosticData['target.summary']>[] = BACKENDS.map(() => new Map());
    // (Each face in error's findings, per backend by face id: face.verdict's, a face's id one part's in a file.)
    const findings: Map<number, CriterionFinding[]>[] = BACKENDS.map(() => new Map());
    if (RAW) results = await Promise.all(parts.map((p) => {
      // (tessellateScene's request under manufacturing at PROFILE: cad-scene's partRequest.)
      const req = partRequest({ origin: p.origin, brep: p.brep! }, { target: TARGETS.manufacturing, profile: PROFILE });
      return Promise.all(BACKENDS.map((b, bi) => pools[b].tessellate(req).catch((e: Error) => {
        why[bi]!.set(parts.indexOf(p), { key: errorKey(e), words: e.message });
        return undefined;
      })))
        .then((rs) => (ctx.progress(`${name} #${p.sources[0]!.id}`), rs));
    }));
    else {
      // (Three runs over one scene at once: each only adds its levels to the parts, and its meshes come back by part.)
      const index = new Map(parts.map((p, k) => [scene.parts.indexOf(p), k]));
      const byBackend = await Promise.all(BACKENDS.map((b) => tessellateScene(scene, pools[b],
        { target: 'manufacturing',
        linearDeflection: LIN, angularDeflection: ANG, parts: [...index.keys()], concurrency: 4 * workers,
        measures: false, triage: triageIn(pools[b]),
        onPart: (i) => ctx.progress(`${LABEL[b]} ${name} #${scene.parts[i]!.sources[0]!.id}`) })));
      results = parts.map((p) => byBackend.map((r) => r.meshes.get(scene.parts.indexOf(p))));
      const bySource = new Map(parts.map((p, k) => [p.sources[0], k]));
      byBackend.forEach((r, bi) => {
        for (const d of r.diagnostics) {
          const k = d.source ? bySource.get(d.source) : undefined;
          if (k !== undefined && d.severity === 'error' && (!why[bi]!.has(k) || hasCode(d, 'mesh.partFailed'))) {
            why[bi]!.set(k, { key: diagnosticKey(d), words: d.message });
          }
          if (k !== undefined && d.severity === 'error' && hasCode(d, 'mesh.facesFailed')) facesFailed[bi]!.add(k);
          if (k !== undefined && hasCode(d, 'target.summary')) summary[bi]!.set(k, d.data);
          if (hasCode(d, 'face.verdict') && d.data.error) findings[bi]!.set(d.data.face, d.data.findings);
        }
      });
    }
    parts.forEach((p, k) => {
      T.parts++;
      const where = `${name} #${p.sources[0]!.id}`;
      const d: BrepData = p.brep!.model;
      BACKENDS.forEach((b, bi) => {
        const r = results[k]![bi], B = T.by[b];
        const outcome = (o: string) => { if (PARTS) T.perPart.push(`${where}\t${b}\t${o}`); };
        if (!d.face.id.length) { B.noFaces++; outcome('noFaces'); return; }
        // (No mesh because every face failed or was withheld: out of the check, as a part with some.)
        if (!r && facesFailed[bi]!.has(k)) {
          outcome(withoutTriangles(B, where, d, undefined, summary[bi]!.get(k), findings[bi]!));
          return;
        }
        if (!r) {
          B.failedWhole++;
          const w = why[bi]!.get(k) ?? { key: 'no error said', words: '' };
          outcome(`failedWhole\t${w.key}`);
          B.whyWhole[w.key] = (B.whyWhole[w.key] ?? 0) + 1;
          (B.whyExamples[w.key] ??= []).push(`${where}: ${w.words.split('\n')[0]!.slice(0, 120)}`);
          return;
        }
        B.meshed++;
        // (A face without triangles puts the part out of every count below: the faces left meet only at its corners,
        // their fans apart there, which the classes rightly keep.)
        const tris = faceTriangles(r);
        if ([...d.face.id].some((f) => !tris.get(f)?.length)) {
          const records = (r as Mesh).faceTriageRecords;
          outcome(withoutTriangles(B, where, d, tris, summary[bi]!.get(k), findings[bi]!, records));
          return;
        }
        const merged = mergedOf(r);
        const nv = classVertices(r, false, merged);
        if (nv) {
          B.classParts++, B.classVertices += nv;
          B.classWorst.push({ where, score: nv, line: `${where}: ${nv} vertices of more than one fan` });
        }
        if (PLANT === 'pinch' && b === 'kerne' && plantedPart(where)) {
          T.planted++;
          if (classVertices(r, true, merged) > nv) T.plantedCaught++;
          else T.plantedMissed.push(`${where}: pinch not seen (${nv} before)`);
        }
        const { shells, faceOf, at } = welded(r, d, tris);
        if (!shells.length) { B.noClosedShell++; outcome('noClosedShell'); return; }
        topologySection(T, B, where, r, d, tris, merged, b === 'kerne' && plantedPart(where));
        const planted = b === 'kerne' && PLANT !== '' && plantedPart(where) && plant(shells, faceOf, at);
        const byFace = new Map<number, number>();
        const c = shellDefects(shells, at, faceOf, byFace);
        B.checked++;
        const ok = manifold(c);
        if (ok) B.manifold++;
        if (c.crossing) B.crossing++;
        if (ok && !c.crossing) B.fit++;
        outcome(`checked\t${ok ? 'manifold' : 'not manifold'}\tcrossing ${c.crossing}`);
        for (const k2 of DEFECTS)
          if (c[k2]) B.partsWith[k2] = (B.partsWith[k2] ?? 0) + 1, B.totals[k2] = (B.totals[k2] ?? 0) + c[k2];
        const defects = DEFECTS.filter((k2) => c[k2]).map((k2) => `${DEFECT_LABEL[k2]} ${c[k2]}`).join(', ');
        if (!ok) {
          const faces = [...byFace].sort((x, y) => y[1] - x[1] || x[0] - y[0]).slice(0, 4)
            .map(([f, n]) => `#${f} (${n})`);
          B.bad.push({ where, score: DEFECTS.reduce((a, k2) => a + c[k2], 0), line: `${where}: ${defects}; `
            + `${c.triangles} triangles in ${c.shells} closed shell${c.shells > 1 ? 's' : ''}`
            + `${faces.length ? `; faces with most: ${faces.join(', ')}` : ''}`
            + `${c.crossing ? `; crossing ${c.crossing} of ${c.tested} tested` : ''}` });
        }
        if (c.crossing) B.crossers.push({ where, rate: c.crossing / c.tested, line: `${where}: ${c.crossing} of `
          + `${c.tested} sampled triangles crossing${ok ? '' : `; not manifold (${defects})`}` });
        if (planted) {
          T.planted++;
          const caught = PLANT === 'flip' ? c.sameWay > 0 : PLANT === 'drop' ? c.open > 0 : c.crossing > 0;
          if (caught) T.plantedCaught++;
          else T.plantedMissed.push(`${where}: ${PLANT} not seen (${defects || 'no defects'}, crossing ${c.crossing})`);
        }
      });
    });
    return T;
  },
};

function lists(arg: string | undefined): string[] {
  return (arg ? arg.split(',') : DEFAULT_LISTS).map((l) => path.resolve(repoDir, l));
}

/**
 * A part with a face without triangles, counted apart: not meshed where a face its backend didn't mesh is among them
 * (crit-complete in error, or not withheld at all), else withheld, its withheld faces tallied by each criterion they're
 * in error by. `tris` its mesh's triangles by face (undefined: no mesh), `said` the part's target.summary (none in
 * RAW, where nothing is withheld). Returns the part's outcome for PARTS: notMeshed, or withheld and each criterion
 * with its withheld faces' count.
 */
export function withoutTriangles(B: PerBackend, where: string, d: BrepData, tris: Map<number, number[]> | undefined,
  said: DiagnosticData['target.summary'] | undefined, found?: Map<number, CriterionFinding[]>,
  records?: FaceRecords): string {
  const empty = said?.errors.find((e) => e.criterion === 'crit-complete')?.faces ?? [];
  const held = new Set(said?.withheld ?? []);
  for (const f of empty) held.delete(f);
  if ([...d.face.id].some((f) => !tris?.get(f)?.length && !held.has(f))) { B.withUnmeshed++; return 'notMeshed'; }
  B.withWithheld++;
  let outcome = 'withheld';
  // (Each face's row in records, made once.)
  let rows: Map<number, number> | undefined;
  for (const e of said!.errors) {
    const n = e.faces.filter((f) => held.has(f)).length;
    if (!n) continue;
    B.withheldParts[e.criterion] = (B.withheldParts[e.criterion] ?? 0) + 1;
    B.withheldFaces[e.criterion] = (B.withheldFaces[e.criterion] ?? 0) + n;
    (B.withheldWhere[e.criterion] ??= []).push(`${where} (${n})`);
    outcome += `\t${e.criterion} ${n}`;
    if (e.criterion !== 'crit-distance' && e.criterion !== 'crit-angle') continue;
    const how = (B.withheldHow[e.criterion] ??= {});
    rows ??= new Map(records ? Array.from(records.entityId, (id, k) => [id, k]) : []);
    for (const f of e.faces) {
      if (!held.has(f)) continue;
      const x = found?.get(f)?.find((y) => y.criterion === e.criterion);
      const key = withheldHow(e.criterion, x, records, rows.get(f));
      how[key] = (how[key] ?? 0) + 1;
    }
  }
  return outcome;
}

/** Ratio bands of a withheld value to its limit, by their upper ends, then past the last (the error level is 2). */
const RATIO_BANDS = [3, 5, 10];
/** A check code's name (CHECK's), for withheldHow. */
const CHECK_NAME = new Map<number, string>(Object.entries(CHECK).map(([k, v]) => [v, k]));

/**
 * How a face withheld by crit-distance or crit-angle got its value, and the value's ratio to the limit: the check's
 * kind from its row `k` of the part's records (CHECK's names: measured, bounded, sampled, ...; 'no records' without
 * them, 'no row' where the face has none), and its ratio band ('<=3x', '<=5x', '<=10x', '>10x'; 'no ratio' where its
 * finding has none).
 */
export function withheldHow(criterion: 'crit-distance' | 'crit-angle', finding: CriterionFinding | undefined,
  records: FaceRecords | undefined, k: number | undefined): string {
  let kind = 'no records';
  if (records) {
    const code = k === undefined ? undefined
      : (criterion === 'crit-distance' ? records.deflectionCheck : records.surfaceAngleCheck)[k];
    kind = code === undefined ? 'no row' : CHECK_NAME.get(code) ?? `check ${code}`;
  }
  const r = finding?.ratio, top = RATIO_BANDS[RATIO_BANDS.length - 1]!;
  const band = r === undefined ? 'no ratio' : r > top ? `>${top}x` : `<=${RATIO_BANDS.find((b) => r <= b)}x`;
  return `${kind} ${band}`;
}

/** A file's (or a list's) tallies into another's: addInto's rules (counts summed, lists appended). */
function merge(into: Tallies, r: Tallies): void {
  addInto(into, r);
}

function report(label: string, T: Tallies): void {
  const pct = (a: number, b: number) => `${a} of ${b} (${b ? ((100 * a) / b).toFixed(1) : '0'}%)`;
  console.log(`## ${label}${PLANT ? `, PLANT=${PLANT}` : ''}`);
  console.log(`${T.files} files (${T.skippedBig} over ${maxBytes / 1e6} MB skipped, ${T.failedFiles} failed), `
    + `${T.parts} B-rep parts`);
  for (const b of BACKENDS) {
    const B = T.by[b];
    console.log(`  ${LABEL[b]}: parts without faces ${B.noFaces}; meshed ${B.meshed}, failed whole ${B.failedWhole}; `
      + `with a face without triangles (not checked): not meshed ${B.withUnmeshed}, every face meshed and some `
      + `withheld ${B.withWithheld}; without a closed shell ${B.noClosedShell}; `
      + `checked ${B.checked}: `
      + `manifold ${pct(B.manifold, B.checked)}, crossing (sampled) ${B.crossing}, manifold and no crossing `
      + `${pct(B.fit, B.checked)}`);
    const held = Object.entries(B.withheldParts).sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1));
    if (held.length) console.log('    withheld with every face meshed, parts (faces) by criterion in error:');
    for (const [c, n] of held) {
      console.log(`      ${c} ${n} (${B.withheldFaces[c]})  e.g. ${B.withheldWhere[c]!.toSorted().slice(0, 3)
        .join('; ')}`);
      const how = Object.entries(B.withheldHow[c] ?? {}).sort((x, y) => (x[0] < y[0] ? -1 : 1));
      if (how.length) console.log(`        faces by check and ratio to the limit: ${how.map(([h, m]) => `${h} ${m}`)
        .join(', ')}`);
    }
    const whys = Object.entries(B.whyWhole).sort((x, y) => y[1] - x[1]);
    if (whys.length) console.log('    failed whole, by why:');
    for (const [w, n] of whys) console.log(`      ${n} ${w}  e.g. ${B.whyExamples[w]!.toSorted()[0]}`);
    console.log(`    parts with (total): ${DEFECTS.map((k) => `${DEFECT_LABEL[k]} ${B.partsWith[k] ?? 0} `
      + `(${B.totals[k] ?? 0})`).join(', ')}`);
    console.log(`    parts with every face meshed and vertices of more than one fan by their vertex classes (total): `
      + `${B.classParts} (${B.classVertices})`);
    const cl = B.closed, withClasses = cl.both + cl.positionOnly + cl.topologyOnly + cl.neither;
    console.log(`    by its classes: parts meshed by how their classes were made: ${Object.entries(B.splitBy)
      .sort((x, y) => (x[0] < y[0] ? -1 : 1)).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}; parts checked `
      + `with classes ${withClasses}, closed by both ${cl.both}, by position only ${cl.positionOnly}, by topology `
      + `only ${cl.topologyOnly}, by neither ${cl.neither}`);
    console.log(`      edges paired by position, apart by the classes, parts (edges): ${UNPAIRED.map((k) =>
      `${UNPAIRED_LABEL[k]} ${B.unpairedParts[k] ?? 0} (${B.unpaired[k] ?? 0})`).join(', ')}`);
    console.log(`      classes whose positions differ, parts (vertices): ${B.differParts} (${B.differVertices}); `
      + `parts with classes otherwise invalid: ${Object.entries(B.invalid).sort((x, y) => (x[0] < y[0] ? -1 : 1))
        .map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}; `
      + `splitOf ${(B.splitBytes / 1e6).toFixed(1)} MB beside the meshes' ${(B.meshBytes / 1e6).toFixed(1)} MB `
      + `(${B.meshBytes ? ((100 * B.splitBytes) / B.meshBytes).toFixed(1) : '0'}%)`);
  }
  if (PLANT) console.log(`  PLANT=${PLANT}: planted ${T.planted}, caught ${T.plantedCaught}, missed `
    + `${T.planted - T.plantedCaught}${T.plantedMissed.length ? `: ${T.plantedMissed.join('; ')}` : ''}`);
  console.log();
}

/** The parts listed: ours's not manifold in full, the others' worst, and the worst crossing rates. */
function listed(T: Tallies): void {
  const bad = T.by.kerne.bad.sort((x, y) => (x.where < y.where ? -1 : x.where > y.where ? 1 : 0));
  console.log(`### Ours's parts not manifold (${bad.length}), with the faces holding most of their edge defects`);
  for (const x of bad) console.log(`  ${x.line}`);
  for (const b of ['occt', 'smlib'] as const) {
    console.log(`\n### ${LABEL[b]}'s ${WORST} worst parts by defects (of ${T.by[b].bad.length} not manifold)`);
    const worst = [...T.by[b].bad].sort((p, q) => q.score - p.score || (p.where < q.where ? -1 : 1));
    for (const x of worst.slice(0, WORST)) console.log(`  ${x.line}`);
  }
  for (const b of BACKENDS) {
    console.log(`\n### ${LABEL[b]}'s ${WORST} worst crossing rates (of ${T.by[b].crossers.length} parts crossing)`);
    const worst = [...T.by[b].crossers].sort((p, q) => q.rate - p.rate || (p.where < q.where ? -1 : 1));
    for (const x of worst.slice(0, WORST)) console.log(`  ${x.line}`);
  }
  for (const b of BACKENDS) {
    console.log(`\n### ${LABEL[b]}'s ${WORST} parts with most vertices of more than one fan by their vertex classes `
      + `(of ${T.by[b].classWorst.length})`);
    const worst = [...T.by[b].classWorst].sort((p, q) => q.score - p.score || (p.where < q.where ? -1 : 1));
    for (const x of worst.slice(0, WORST)) console.log(`  ${x.line}`);
  }
  for (const b of BACKENDS) {
    console.log(`\n### ${LABEL[b]}'s ${WORST} parts closed by position only with most edges apart by their classes `
      + `(of ${T.by[b].positionOnly.length})`);
    const worst = [...T.by[b].positionOnly].sort((p, q) => q.score - p.score || (p.where < q.where ? -1 : 1));
    for (const x of worst.slice(0, WORST)) console.log(`  ${x.line}`);
  }
}

if (import.meta.main) {
  const argv = logDefaults(import.meta.filename, logs);
  console.log(await checkHeader(undefined, { backends: ['tess-kerne', 'kerne-smlib', 'kerne-occt'] }));
  maxBytes = Number(argv[1] ?? 1000) * 1e6;
  const ls = lists(argv[0]);
  const label = (l: string) => (l.startsWith(repoDir + path.sep) ? path.relative(repoDir, l) : path.basename(l));
  const files = ls.flatMap((l) => corpusFiles(l).map((f) => ({ path: f, job: label(l) })));
  const listOf = new Map(files.map((f) => [f.path, f.job]));
  const per = new Map(ls.map((l) => [label(l), fresh()]));
  const errors: string[] = [];
  const t0 = performance.now();
  const { children, meshWorkers } = await runFiles(import.meta.url, check, files, argv, (f, out) => {
    const into = per.get(listOf.get(f)!)!;
    if ('error' in out) {
      into.failedFiles++;
      errors.push(`${shortName(f)}: failed: ${out.error.split('\n')[0]}`);
      return;
    }
    merge(into, out.result);
  });
  const checked = [...per.values()].reduce((a, T) => a + T.files, 0);
  if (!checked) throw new Error(`manufacturing: no file ran: ${files.length} listed, ${errors.length} failed`);
  console.log(`manufacturing: tess-kerne, OCCT (native route) and SMLib, ${RAW ? 'their own results (RAW)'
    : 'tessellateScene\'s meshes'}, ${PROFILE} profile (${LIN} mm, ${ANG} rad), healing off, welded at the meshes' `
    + `positions, per closed shell; crossing sampled at ${SAMPLE} triangles a shell; ours's limit ${CPU_MS / 1000} s `
    + `of CPU, the references' ${TIMEOUT_MS / 1000} s of wall; ${((performance.now() - t0) / 1000).toFixed(0)} s, `
    + `${children || 1} processes x ${workersEach(meshWorkers)} workers per backend`);
  console.log();
  for (const [l, T] of per) report(l, T);
  const all = fresh();
  for (const T of per.values()) merge(all, T);
  if (per.size > 1) report('all lists', all);
  if (PLANT) plantVerdict(all.planted, all.plantedCaught);
  listed(all);
  for (const e of errors) console.log(e);
  if (PARTS) fs.writeFileSync(PARTS, all.perPart.toSorted().map((l) => `${l}\n`).join(''));
}
