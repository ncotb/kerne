// The details below one part matched across two of its models (an import made again from other source bytes): for
// each detail some key holds (`faces/face#12`, `edges/edge#7`, `edges/curve#3`, `vertices/vertex#5`,
// `vertices/point#9`), the detail of the part as it is now that is the same thing, or none. Only where unique on both
// sides: a tie matches nothing and keeps its candidates; never by file order or by `#n` (other bytes renumber).
//
// B-rep parts, faces in tiers, each closed to the later ones: 1 the file's persistent id for the face where given;
// 2 unchanged, the same surface with a coincident boundary (as many vertices and edges, each vertex and each edge's
// middle coincident one to one); 3 overlap, from the earlier side's mesh (the now side has none yet when the pipeline
// asks): up to OVERLAP_SAMPLES points strictly inside each earlier face on the held face's surface, classified on the
// now faces on that surface, a face matched to the one face holding its samples where no other earlier face's are
// there too (a split gives several candidates, a merge one for several, both lost); 4 neighbours, a face whose
// matched neighbours' images share exactly one unmatched neighbour of its surface's kind, from both sides. Edges by
// their two faces as matched, else the same curve with coincident ends and middle; vertices by their edges as
// matched, else by coincident position; points by position; curves by ends and middle. Mesh-only parts: by id where
// both sides' ids are the file's own and kept (Part.detailIdsKept), else by the content of the detail's triangles,
// segments or points. Lengths in millimetres in the part's frame; no moved frame is looked for. Tolerances are the
// models' (rows', the part's uncertainty), DETAIL_FALLBACK_TOLERANCE only where a model gives none.
//
// Its work grows with the part, so the pipeline runs it as a pool job (detailMatchJob); the work is counted, and
// stops at a budget (DETAIL_WORK_PER_ROW), which only loses matches and is said (`ended`).

import { type BrepData, CURVE_KIND, ITEM_KIND, BODY_KIND, LOOP_KIND, openBrep, SURFACE_KIND,
  surfaceEvaluator, type SurfaceEvaluator, curveEvaluator, type CurveEvaluator } from '@ncotb/cad-brep';
import { Geometry, type GeomModule, init, SIDE, STATUS } from '@ncotb/cad-geom';
import { KeyIndex } from './coincident.ts';
import type { Mesh, Vec3 } from './scene.ts';
import { sha256 } from './sha256.ts';
import { floatPositions, wideIndices } from './thin-mesh.ts';

/** The distance below which points are one where a model gives no tolerance (BrepBuilder's join default, mm). */
export const DETAIL_FALLBACK_TOLERANCE = 1e-6;

/**
 * The earlier face's samples for the overlap tier: few enough to stay cheap per held face, enough that an added hole
 * swallowing some leaves others.
 */
export const OVERLAP_SAMPLES = 8;

/**
 * The work budget per row of both models (faces, edges, vertices): each tier visits a row a few times, and the overlap
 * and neighbour tiers a few more per held face; past it the matching stops, what's left lost (never matched wrongly).
 */
export const DETAIL_WORK_PER_ROW = 64;

/** One side of a part: its model (a B-rep part), or its file meshes (a mesh-only part). */
export interface DetailSide {
  /** The B-rep model's buffer (copied to the job: the store's own isn't detached). */
  model?: ArrayBuffer;
  /** A mesh of the model, faces by their rows' ids (the earlier side's drawn mesh, where the keep has one). */
  mesh?: Mesh;
  /** A mesh-only part's file meshes. */
  fileMeshes?: Mesh[];
  /** Whether its detail ids are its file's own and kept across our writes (Part.detailIdsKept). */
  idsKept?: boolean;
  /** Each face's persistent id in its file, by face row, where its importer gives them (none does: AP242's could). */
  facePersistentIds?: readonly (string | undefined)[];
}

/** What to match: the part before and now, and the details held (`faces/face#12`, as keys below a part say them). */
export interface DetailMatchInput {
  /** The part as the held keys knew it. */
  was: DetailSide;
  /** The part now. */
  now: DetailSide;
  /** The details held, each once. */
  held: readonly string[];
}

/** The tiers' names, by their number in `byTier`. */
export const DETAIL_TIERS = ['', 'persistent', 'unchanged', 'overlap', 'neighbours', 'faces', 'curve', 'position',
  'kept', 'content'] as const;

/** What became of the held details. */
export interface DetailMatchOutput {
  /** Each held detail found at another id: before and after, in the held order. */
  moved: [string, string][];
  /** Each held detail found at the same id (the same row id on both sides and matched to it). */
  same: string[];
  /** Each held detail not found, with the details now it tied with or that overlap it, ascending. */
  lost: { detail: string; candidates: string[] }[];
  /** How many held details each tier found (DETAIL_TIERS' order). */
  byTier: number[];
  /** The faces the overlap tier couldn't try for want of the earlier side's mesh: held, or under held details. */
  overlapSkipped: number;
  /** Whether the work budget stopped the matching. */
  ended: boolean;
  /** The work done (rows visited, pairs tested, samples classified): what a test of its growth counts. */
  work: number;
  /** From anchors (matchAnchoredDetails): the held details no evidence is of, each lost with no candidates. */
  unanchored?: number;
}

export type V3 = [number, number, number];
export const dist = (a: V3, b: V3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;

/** A held detail's parts: its group and kind, its id, a sibling suffix (`:2`) kept as it is. */
export interface Held {
  /** Its group (`faces`). */
  group: string;
  /** Its kind (`face`). */
  kind: 'face' | 'edge' | 'curve' | 'vertex' | 'point';
  /** Its id. */
  id: number;
  /** A sibling suffix (`:2`), or empty. */
  suffix: string;
}
const HELD = /^(faces|edges|vertices)\/(face|edge|curve|vertex|point)#(\d+)(:\d+)?$/;
const GROUP_OF = { face: 'faces', edge: 'edges', curve: 'edges', vertex: 'vertices', point: 'vertices' } as const;

/** A held detail read as a key below a part; undefined for a group (`faces`) or `detected`, which need no matching. */
export function readHeld(detail: string): Held | undefined {
  const m = HELD.exec(detail);
  if (!m || GROUP_OF[m[2] as Held['kind']] !== m[1]) return undefined;
  return { group: m[1]!, kind: m[2] as Held['kind'], id: Number(m[3]), suffix: m[4] ?? '' };
}
export const keyOf = (kind: Held['kind'], id: number, suffix = '') => `${GROUP_OF[kind]}/${kind}#${id}${suffix}`;

/** Sorted ids with their rows, for lookups without a Map per row. */
export class ById {
  private readonly ids: Uint32Array;
  private readonly rows: Int32Array;
  constructor(ids: ArrayLike<number>, keep: (row: number) => boolean = () => true) {
    const rows: number[] = [];
    for (let r = 0; r < ids.length; r++) if (ids[r]! > 0 && keep(r)) rows.push(r);
    rows.sort((a, b) => ids[a]! - ids[b]! || a - b);
    this.rows = Int32Array.from(rows);
    this.ids = Uint32Array.from(rows, (r) => ids[r]!);
  }
  /** The row of an id; -1 where none has it, or where two do (an id isn't one thing then). */
  row(id: number): number {
    let lo = 0, hi = this.ids.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.ids[mid]! < id) lo = mid + 1;
      else hi = mid;
    }
    if (lo >= this.ids.length || this.ids[lo] !== id) return -1;
    return lo + 1 < this.ids.length && this.ids[lo + 1] === id ? -1 : this.rows[lo]!;
  }
}

/** A compressed list per row: row r's entries are list[at[r]] up to list[at[r + 1]]. */
export interface Csr { at: Int32Array; list: Int32Array }
export function csr(n: number, pairs: ArrayLike<number>): Csr {
  const at = new Int32Array(n + 1);
  for (let k = 0; k < pairs.length; k += 2) at[pairs[k]! + 1]!++;
  for (let r = 0; r < n; r++) at[r + 1]! += at[r]!;
  const fill = at.slice(0, n), list = new Int32Array(pairs.length / 2);
  for (let k = 0; k < pairs.length; k += 2) list[fill[pairs[k]!]!++] = pairs[k + 1]!;
  return { at, list };
}
export const each = (c: Csr, r: number) => c.list.subarray(c.at[r]!, c.at[r + 1]!);

/** Points near others: a grid of cells of at least the largest tolerance, the 27 cells around a point searched. */
export class Near {
  private readonly cells = new KeyIndex(3);
  private readonly rows: Csr;
  private readonly cell: number;
  private readonly points: readonly (V3 | undefined)[];
  constructor(cell: number, points: readonly (V3 | undefined)[]) {
    this.cell = cell;
    this.points = points;
    const pairs: number[] = [];
    points.forEach((p, i) => {
      if (!p) return;
      const [x, y, z] = this.cellOf(p);
      pairs.push(this.cells.add(x, y, z), i);
    });
    this.rows = csr(this.cells.size, pairs);
  }
  private cellOf(p: V3): [number, number, number] {
    return [Math.floor(p[0] / this.cell) | 0, Math.floor(p[1] / this.cell) | 0, Math.floor(p[2] / this.cell) | 0];
  }
  /** The points within `tol` of `p` (tol at most the cell), ascending. */
  within(p: V3, tol: number, count: { work: number }): number[] {
    const [x, y, z] = this.cellOf(p), out: number[] = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const c = this.cells.get(x + dx, y + dy, z + dz);
      if (c < 0) continue;
      for (const i of each(this.rows, c)) {
        count.work++;
        if (dist(this.points[i]!, p) <= tol) out.push(i);
      }
    }
    return out.sort((a, b) => a - b);
  }
}

/** One B-rep model as the tiers read it: its rows by id, its adjacency, its boundary points. */
export class Model {
  readonly d: BrepData;
  readonly uncertainty: number;
  readonly faces: ById;
  readonly edges: ById;
  readonly vertices: ById;
  readonly pointItems: ById;
  readonly curveItems: ById;
  /** Per face its edges and its vertices (each once); per edge its faces; per vertex its edges. */
  readonly faceEdges: Csr;
  readonly faceVertices: Csr;
  readonly edgeFaces: Csr;
  readonly vertexEdges: Csr;
  readonly vertexFaces: Csr;
  /**
   * Each edge's curve parameters at its start and end (its range where the model gives one, else its vertices
   * inverted onto its curve: a STEP edge has none of its own), NaN where there are none; set by `place`.
   */
  ranges = new Float64Array(0);
  /** Each edge's middle (its curve at the middle of its range), undefined where it has no curve or range. */
  mids: (V3 | undefined)[] = [];
  /** The vertices' points. */
  readonly points: V3[];
  private geometry?: Geometry;
  private readonly surfaces = new Map<number, SurfaceEvaluator | undefined>();
  private readonly curves = new Map<number, CurveEvaluator | undefined>();

  private readonly count: { work: number };

  constructor(buffer: ArrayBuffer, count: { work: number }) {
    this.count = count;
    const d = this.d = openBrep(buffer);
    const u = d.part.uncertainty[0]!;
    this.uncertainty = Number.isFinite(u) && u > 0 ? u : DETAIL_FALLBACK_TOLERANCE;
    this.faces = new ById(d.face.id);
    this.edges = new ById(d.edge.id);
    this.vertices = new ById(d.vertex.id);
    this.pointItems = new ById(d.item.id, (r) => d.item.kind[r] === ITEM_KIND.point);
    this.curveItems = new ById(d.item.id, (r) => d.item.kind[r] === ITEM_KIND.curve);
    const nf = d.face.id.length, ne = d.edge.id.length, nv = d.vertex.id.length;
    const fe: number[] = [], fv: number[] = [], ef: number[] = [], ve: number[] = [], vf: number[] = [];
    const seenE = new Int32Array(ne).fill(-1), seenV = new Int32Array(nv).fill(-1);
    for (let f = 0; f < nf; f++) {
      for (let l = d.face.firstLoop[f]!; l < d.face.firstLoop[f]! + d.face.loopCount[f]!; l++) {
        if (d.loop.kind[l] === LOOP_KIND.vertex) {
          const v = d.loop.first[l]!;
          if (v >= 0 && seenV[v] !== f) seenV[v] = f, fv.push(f, v), vf.push(v, f);
          continue;
        }
        for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) {
          const e = d.coedge.edge[c]!;
          count.work++;
          if (e < 0 || seenE[e] === f) continue;
          seenE[e] = f;
          fe.push(f, e), ef.push(e, f);
          for (const v of [d.edge.start[e]!, d.edge.end[e]!]) {
            if (v >= 0 && seenV[v] !== f) seenV[v] = f, fv.push(f, v), vf.push(v, f);
          }
        }
      }
    }
    for (let e = 0; e < ne; e++) {
      const a = d.edge.start[e]!, b = d.edge.end[e]!;
      if (a >= 0) ve.push(a, e);
      if (b >= 0 && b !== a) ve.push(b, e);
    }
    this.faceEdges = csr(nf, fe);
    this.faceVertices = csr(nf, fv);
    this.edgeFaces = csr(ne, ef);
    this.vertexEdges = csr(nv, ve);
    this.vertexFaces = csr(nv, vf);
    this.points = Array.from({ length: nv }, (_, v) => [d.vertex.point[3 * v]!, d.vertex.point[3 * v + 1]!,
      d.vertex.point[3 * v + 2]!] as V3);
    count.work += nf + ne + nv;
  }

  /** The module's queries on this model, made when first asked (the thread's cad-geom module, loaded). */
  geom(module: GeomModule): Geometry {
    return this.geometry ??= new Geometry(module, new Uint8Array(this.d.buffer));
  }
  dispose(): void {
    this.geometry?.dispose();
  }
  surface(f: number): SurfaceEvaluator | undefined {
    const s = this.d.face.surface[f]!;
    return s < 0 ? undefined : surfaceEvaluator(this.d, s, this.surfaces);
  }
  curve(c: number): CurveEvaluator | undefined {
    return c < 0 ? undefined : curveEvaluator(this.d, c, this.curves);
  }
  /** The edges' ranges and middles, from the model's ranges or else cad-geom's inversion of their vertices. */
  place(g: Geometry): void {
    const ne = this.d.edge.id.length, r = this.ranges = new Float64Array(2 * ne).fill(NaN);
    this.mids = Array.from({ length: ne }, (_, e) => {
      this.count.work++;
      let t0 = this.d.edge.range[2 * e]!, t1 = this.d.edge.range[2 * e + 1]!;
      if (!Number.isFinite(t0) || !Number.isFinite(t1)) {
        const q = this.d.edge.curve[e]! < 0 ? undefined : g.edgeParams(e);
        t0 = q?.status === 'ok' ? q.t0 : NaN, t1 = q?.status === 'ok' ? q.t1 : NaN;
      }
      const c = this.d.edge.curve[e]!;
      if (c < 0 || !Number.isFinite(t0) || !Number.isFinite(t1)) return undefined;
      r[2 * e] = t0, r[2 * e + 1] = t1;
      const p = g.evalCurve(c, [(t0 + t1) / 2], 0);
      if (p.status !== 'ok' || STATUS[p.statuses[0]!] !== 'ok') return undefined;
      return [p.values[0]!, p.values[1]!, p.values[2]!];
    });
  }
  /** The tolerance of a vertex, an edge or a face: its row's, at least the part's uncertainty. */
  tol(table: 'vertex' | 'edge' | 'face', r: number): number {
    const t = this.d[table].tolerance[r]!;
    return Number.isFinite(t) && t > this.uncertainty ? t : this.uncertainty;
  }
}

/** A point's (u, v) on a face's surface: closed form where the surface has one, else cad-geom's nearest. */
function uvOn(m: Model, g: () => Geometry, f: number, p: V3, tol: number): [number, number] | undefined {
  const s = m.surface(f);
  const uv = s?.params?.(p);
  if (uv) return uv;
  const row = m.d.face.surface[f]!;
  return row < 0 ? undefined : g().nearestParams(row, p, tol);
}

/** Where `p` lies on face f's surface (its foot) and the distance to it; undefined where it can't be said. */
export function onSurface(m: Model, g: () => Geometry, f: number, p: V3, tol: number):
  { uv: [number, number]; foot: V3; distance: number } | undefined {
  const s = m.surface(f), uv = s && uvOn(m, g, f, p, tol);
  if (!s || !uv) return undefined;
  const q = s.point(uv[0], uv[1]), foot: V3 = [q[0]!, q[1]!, q[2]!];
  return { uv, foot, distance: dist(foot, p) };
}

/**
 * A per-kind number the same surface has in any file (a plane's signed offset with its normal's sign fixed, a
 * cylinder's or sphere's radius, a cone's semi-angle, a torus's major radius; 0 for the rest), to index faces by.
 */
export function surfaceScalar(m: Model, f: number): { kind: number; value: number } {
  const s = m.d.face.surface[f]!;
  if (s < 0) return { kind: 0, value: 0 };
  const kind = m.d.surface.kind[s]!, r = m.d.surface.real[s]!, pool = m.d.pool.surfaceReal;
  if (kind === SURFACE_KIND.plane) {
    const o = [pool[r]!, pool[r + 1]!, pool[r + 2]!], n = [pool[r + 3]!, pool[r + 4]!, pool[r + 5]!];
    const sign = n[0] !== 0 ? Math.sign(n[0]!) : n[1] !== 0 ? Math.sign(n[1]!) : Math.sign(n[2]!) || 1;
    return { kind, value: sign * dot(n, o) };
  }
  if (kind === SURFACE_KIND.cylinder || kind === SURFACE_KIND.sphere || kind === SURFACE_KIND.torus) {
    return { kind, value: pool[r + 9]! };
  }
  if (kind === SURFACE_KIND.cone) return { kind, value: pool[r + 10]! };
  return { kind, value: 0 };
}

/** The work budget's state. */
export interface Budget { work: number; limit: number; ended: boolean }
export const over = (b: Budget) => (b.work > b.limit ? (b.ended = true) : false);

/** Each side's match by row (-1 none) with the tier it was found by, and the ties kept as candidates. */
export class Matches {
  readonly wasTo: Int32Array;
  readonly nowTo: Int32Array;
  readonly tier: Uint8Array;
  readonly ties = new Map<number, Set<number>>();
  constructor(was: number, now: number) {
    this.wasTo = new Int32Array(was).fill(-1);
    this.nowTo = new Int32Array(now).fill(-1);
    this.tier = new Uint8Array(was);
  }
  match(i: number, j: number, t: number): void {
    this.wasTo[i] = j;
    this.nowTo[j] = i;
    this.tier[i] = t;
  }
  tie(i: number, js: Iterable<number>): void {
    const s = this.ties.get(i) ?? new Set<number>();
    for (const j of js) s.add(j);
    this.ties.set(i, s);
  }
}

/**
 * Pairs proposed by a tier, each (was, now) once: matched where each side's row is in one pair only; the others kept
 * as ties. By a sort, no map per row.
 */
export function settle(pairs: [number, number][], m: Matches, t: number, count: { work: number }): void {
  pairs.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const uniq = pairs.filter((p, k) => k === 0 || p[0] !== pairs[k - 1]![0] || p[1] !== pairs[k - 1]![1]);
  const perNow = new Int32Array(m.nowTo.length);
  for (const [, j] of uniq) perNow[j]!++;
  count.work += pairs.length;
  for (let k = 0; k < uniq.length;) {
    const i = uniq[k]![0];
    let k2 = k + 1;
    while (k2 < uniq.length && uniq[k2]![0] === i) k2++;
    const js = uniq.slice(k, k2).map((p) => p[1]);
    if (m.wasTo[i]! < 0) {
      if (js.length === 1 && perNow[js[0]!] === 1 && m.nowTo[js[0]!]! < 0) m.match(i, js[0]!, t);
      else m.tie(i, js);
    }
    k = k2;
  }
}

/** The faces' tiers on two models; `heldFaces` the earlier rows needed, the only ones the overlap tier samples. */
async function matchFaces(was: Model, now: Model, input: DetailMatchInput, heldFaces: number[], b: Budget,
  out: { overlapSkipped: number }): Promise<Matches> {
  const nfw = was.d.face.id.length, nfn = now.d.face.id.length, m = new Matches(nfw, nfn), count = b;
  let module: GeomModule | undefined;
  const geomOf = async (x: Model) => x.geom(module ??= await init());
  const gw = await geomOf(was), gn = await geomOf(now);
  was.place(gw), now.place(gn);
  // 1: persistent ids, unique on both sides.
  const pw = input.was.facePersistentIds, pn = input.now.facePersistentIds;
  if (pw && pn) {
    const rows = new Map<string, number[]>();
    pn.forEach((id, j) => {
      if (id === undefined) return;
      const l = rows.get(id);
      if (l) l.push(j);
      else rows.set(id, [j]);
    });
    const once = new Map<string, number>();
    pw.forEach((id) => { if (id !== undefined) once.set(id, (once.get(id) ?? 0) + 1); });
    pw.forEach((id, i) => {
      const js = id === undefined ? undefined : rows.get(id);
      if (js && js.length === 1 && once.get(id!) === 1) m.match(i, js[0]!, 1);
      else if (js) m.tie(i, js);
    });
  }
  // 2: unchanged. Candidates by a vertex near the face's first (faces without vertices aren't tried).
  const tolV = Math.max(maxTol(was, 'vertex'), maxTol(now, 'vertex'), maxTol(was, 'edge'), maxTol(now, 'edge'));
  const nearV = new Near(2 * tolV, now.points), nearMid = new Near(2 * tolV, now.mids);
  const pairs: [number, number][] = [];
  for (let f = 0; f < nfw; f++) {
    if (m.wasTo[f]! >= 0 || over(b)) continue;
    const vs = each(was.faceVertices, f);
    if (!vs.length) continue;
    const cands = new Set<number>();
    for (const v of nearV.within(was.points[vs[0]!]!, tolV, count)) for (const g of each(now.vertexFaces, v)) {
      if (m.nowTo[g]! < 0) cands.add(g);
    }
    for (const g of cands) if (unchanged(was, now, f, g, tolV, nearV, nearMid, () => gw, () => gn, count)) {
      pairs.push([f, g]);
    }
  }
  settle(pairs, m, 2, count);
  // 3: overlap, for the held faces still unmatched, from the earlier side's mesh.
  const mesh = input.was.mesh;
  const unmatchedHeld = heldFaces.filter((f) => m.wasTo[f]! < 0);
  if (!mesh) out.overlapSkipped = unmatchedHeld.length;
  if (unmatchedHeld.length && mesh && !over(b)) overlap(was, now, mesh, unmatchedHeld, m, () => gw, () => gn, b);
  // 4: neighbours, to a fixed point.
  neighbours(was, now, m, b);
  return m;
}

/** The largest tolerance of a table's rows, at least the part's uncertainty. */
export function maxTol(x: Model, table: 'vertex' | 'edge' | 'face'): number {
  let t = x.uncertainty;
  const col = x.d[table].tolerance;
  for (let r = 0; r < col.length; r++) if (Number.isFinite(col[r]!) && col[r]! > t) t = col[r]!;
  return t;
}

/**
 * Whether now's face g is was's face f unchanged: as many vertices and edges, each vertex and each edge's middle
 * coincident one to one, and f's surface the same as g's at a point inside f's boundary, with the same facing.
 */
function unchanged(was: Model, now: Model, f: number, g: number, tol: number, nearV: Near, nearMid: Near,
  gw: () => Geometry, gn: () => Geometry, count: { work: number }): boolean {
  const fv = each(was.faceVertices, f), gv = each(now.faceVertices, g);
  const fe = each(was.faceEdges, f), ge = each(now.faceEdges, g);
  count.work += fv.length + fe.length;
  if (fv.length !== gv.length || fe.length !== ge.length) return false;
  const gvSet = new Set(gv), geSet = new Set(ge);
  // Searched within the part's largest tolerance (`tol`), each pair held to its own rows' (one sloppy row elsewhere
  // loosening no other).
  const vertexHits = (v: number) => nearV.within(was.points[v]!, tol, count).filter((w) => gvSet.has(w)
    && withinRows(dist(was.points[v]!, now.points[w]!), was.tol('vertex', v), now.tol('vertex', w)));
  if (!oneToOne(Array.from(fv, vertexHits))) return false;
  if (fe.some((e) => !was.mids[e])) return false;
  const edgeHits = (e: number) => nearMid.within(was.mids[e]!, tol, count).filter((x) => geSet.has(x)
    && withinRows(dist(was.mids[e]!, now.mids[x]!), was.tol('edge', e), now.tol('edge', x)));
  return oneToOne(Array.from(fe, edgeHits)) && sameSurface(was, now, f, g, tol, gw, gn);
}

/** Whether two rows are as near as the looser of their own tolerances allows. */
export const withinRows = (d: number, a: number, c: number) => d <= Math.max(a, c);

/**
 * Whether each point can be given one of its hits, no hit twice: points closer together than the tolerance (a short
 * edge's ends) each see the other's too, so those with the fewest hits are given theirs first.
 */
export function oneToOne(hits: number[][]): boolean {
  const order = hits.map((_, k) => k).sort((a, c) => hits[a]!.length - hits[c]!.length || a - c);
  const used = new Set<number>();
  for (const k of order) {
    const w = hits[k]!.find((x) => !used.has(x));
    if (w === undefined) return false;
    used.add(w);
  }
  return true;
}

/**
 * Whether g holds a point strictly inside f, on its surface and inside its loops, facing the same way there. The point
 * is taken from f itself (insidePoint): a boundary's average isn't a point of a curved face (a cylinder's lies near
 * its axis, a revolved face's on it), and taking it to the surface is ambiguous just there.
 */
function sameSurface(was: Model, now: Model, f: number, g: number, tol: number, gw: () => Geometry,
  gn: () => Geometry): boolean {
  const a = insidePoint(was, gw(), f, tol);
  const tg = Math.max(was.tol('face', f), now.tol('face', g), tol);
  const b = a && onSurface(now, gn, g, a.p, tg);
  if (!a || !b || b.distance > tg || !classifiedIn(gn(), g, b.uv, tg)) return false;
  const nb = facing(now, gn(), g, b.uv);
  return !!nb && dot(a.n, nb) > 0;
}

/** Steps inward from a loop piece's middle, as fractions of the piece's length in (u, v): the first inside is taken. */
export const INSIDE_STEPS = [0.1, 0.01, 0.001];
/** The loop pieces tried for a point inside a face. */
const INSIDE_PIECES = 4;

/**
 * A point strictly inside face f and its facing normal there: a step to the left of one of its loops' pieces (the
 * face API's pieces have the face on their left) from the piece's middle, in the face API's own (u, v), the first
 * step classifyOnFace puts inside; undefined where none is.
 */
export function insidePoint(m: Model, g: Geometry, f: number, tol: number): { p: V3; n: V3 } | undefined {
  const row = m.d.face.surface[f]!;
  const pieces = row < 0 ? undefined : g.facePieces(f);
  if (!pieces || pieces.status !== 'ok') return undefined;
  const uv: number[] = [];
  for (let k = 0; k < Math.min(pieces.coedge.length, INSIDE_PIECES); k++) {
    const t0 = pieces.travel[2 * k]!, t1 = pieces.travel[2 * k + 1]!;
    const e = g.evalCoedge(pieces.coedge[k]!, [(t0 + t1) / 2], 1);
    if (e.status !== 'ok' || STATUS[e.statuses[0]!] !== 'ok') continue;
    const d = [e.values[3]! * (t1 - t0), e.values[4]! * (t1 - t0)], len = Math.hypot(d[0]!, d[1]!);
    if (!(len > 0)) continue;
    for (const step of INSIDE_STEPS) uv.push(e.values[0]! - step * d[1]!, e.values[1]! + step * d[0]!);
  }
  if (!uv.length) return undefined;
  const sides = g.classifyOnFace(f, uv, tol);
  if (sides.status !== 'ok') return undefined;
  for (let k = 0; k < uv.length / 2; k++) {
    if (STATUS[sides.statuses[k]!] !== 'ok' || SIDE[sides.sides[k]!] !== 'in') continue;
    const at: [number, number] = [uv[2 * k]!, uv[2 * k + 1]!];
    const q = g.evalSurface(row, at, 0), n = facing(m, g, f, at);
    if (q.status !== 'ok' || STATUS[q.statuses[0]!] !== 'ok' || !n) continue;
    return { p: [q.values[0]!, q.values[1]!, q.values[2]!], n };
  }
  return undefined;
}

/** Face f's unit normal at (u, v), turned by its sense; undefined where the surface has none there. */
export function facing(m: Model, g: Geometry, f: number, uv: [number, number]): V3 | undefined {
  const row = m.d.face.surface[f]!;
  const r = row < 0 ? undefined : g.surfaceNormal(row, uv);
  if (!r || r.status !== 'ok' || STATUS[r.statuses[0]!] !== 'ok') return undefined;
  const k = m.d.face.sameSense[f] ? 1 : -1;
  return [k * r.values[0]!, k * r.values[1]!, k * r.values[2]!];
}

/**
 * Whether (u, v) on face f's surface is strictly inside f. The face API classifies a point against its loops' pieces
 * and their copies a period over where the surface is periodic, so a point's parameters needn't be in the period the
 * face's loops are in (a closed form's [0, 2 pi) against p-curves over [pi, 3 pi]).
 */
export function classifiedIn(g: Geometry, f: number, uv: [number, number], tol: number): boolean {
  const sides = g.classifyOnFace(f, uv, tol);
  return sides.status === 'ok' && STATUS[sides.statuses[0]!] === 'ok' && SIDE[sides.sides[0]!] === 'in';
}

/** The most grid cells a face is put in; a face whose box covers more is tried for every sample instead. */
const FACE_CELLS = 64;

/**
 * Faces by where they are, for the overlap tier's samples. A face on a plane, cylinder, cone or extrusion lies in the
 * box of its boundary (each of its points is on a ruling between two points of its boundary), so such a face is put
 * in the cells its boundary's box covers: its edges' curves' rigorous bounds over their ranges and its vertices,
 * grown by `tol`. A face on another surface is put in the cells of its surface's bound over its p-curves' (u, v)
 * box, else over the surface's domain where finite. The rest (a box unknown, one over FACE_CELLS cells) are
 * `everywhere`.
 */
export class FaceGrid {
  private readonly cells = new KeyIndex(3);
  private readonly rows: Csr;
  /** The faces tried wherever a sample is, ascending. */
  readonly everywhere: number[] = [];
  private readonly cell: number;
  constructor(x: Model, g: Geometry, faces: readonly number[], tol: (f: number) => number, size: number,
    count: { work: number }) {
    // The cell is the median face's box's largest side, so the grid follows the faces' own size whatever the part's
    // shape (a cell from the part's size alone grows with a part that is long in one direction).
    const boxes = faces.map((f) => this.boxOf(x, g, f, tol(f), count));
    const known = boxes.filter((b): b is number[] => !!b);
    const sides = Float64Array.from(known, (b) => Math.max(b[1]! - b[0]!, b[3]! - b[2]!, b[5]! - b[4]!)).sort();
    const median = sides.length ? sides[sides.length >> 1]! : size / Math.cbrt(Math.max(faces.length, 1));
    this.cell = Math.max(median, size * 1e-9, 1e-12);
    const pairs: number[] = [];
    faces.forEach((f, q) => {
      const b = boxes[q];
      const lo = b && this.cellOf([b[0]!, b[2]!, b[4]!]), hi = b && this.cellOf([b[1]!, b[3]!, b[5]!]);
      if (!lo || !hi || (hi[0] - lo[0] + 1) * (hi[1] - lo[1] + 1) * (hi[2] - lo[2] + 1) > FACE_CELLS) {
        this.everywhere.push(f);
        return;
      }
      for (let i = lo[0]; i <= hi[0]; i++) for (let j = lo[1]; j <= hi[1]; j++) for (let k = lo[2]; k <= hi[2]; k++) {
        count.work++;
        pairs.push(this.cells.add(i, j, k), f);
      }
    });
    this.rows = csr(this.cells.size, pairs);
  }
  private cellOf(p: V3): [number, number, number] {
    return [Math.floor(p[0] / this.cell) | 0, Math.floor(p[1] / this.cell) | 0, Math.floor(p[2] / this.cell) | 0];
  }
  /**
   * A face's box (x lo, x hi, y lo, y hi, z lo, z hi) grown by `tol`: a ruled face's its boundary's, another's its
   * surface's bound over its p-curves' (u, v) box (surfaceBound); undefined where neither can be said.
   */
  private boxOf(x: Model, g: Geometry, f: number, tol: number, count: { work: number }): number[] | undefined {
    const s = x.d.face.surface[f]!, kind = s < 0 ? -1 : x.d.surface.kind[s]!;
    if (kind < 0) return undefined;
    if (kind !== SURFACE_KIND.plane && kind !== SURFACE_KIND.cylinder && kind !== SURFACE_KIND.cone
      && kind !== SURFACE_KIND.extrusion) return this.uvBoxOf(x, g, f, s, tol, count);
    const b = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
    const grow = (lo: number[]) => {
      for (let k = 0; k < 3; k++) b[2 * k] = Math.min(b[2 * k]!, lo[2 * k]!), b[2 * k + 1] = Math.max(b[2 * k + 1]!,
        lo[2 * k + 1]!);
    };
    const edges = each(x.faceEdges, f);
    if (!edges.length) return undefined;
    for (const e of edges) {
      count.work++;
      const c = x.d.edge.curve[e]!, t0 = x.ranges[2 * e]!, t1 = x.ranges[2 * e + 1]!;
      if (c < 0 || !Number.isFinite(t0) || !Number.isFinite(t1)) return undefined;
      const r = g.curveBound(c, [Math.min(t0, t1), Math.max(t0, t1)]);
      if (r.status !== 'ok' || STATUS[r.statuses[0]!] !== 'ok') return undefined;
      grow(Array.from(r.boxes));
    }
    for (const v of each(x.faceVertices, f)) {
      const p = x.points[v]!;
      grow([p[0], p[0], p[1], p[1], p[2], p[2]]);
    }
    return b.map((v, k) => (k % 2 ? v + tol : v - tol));
  }
  /**
   * A face's box from its surface's bound over a (u, v) box the face lies within: its loops' pieces' p-curves' (their
   * rigorous bounds over the pieces' ranges), else, where a piece has no p-curve of the model's own (one the face API
   * projected), the surface's whole domain where it is finite. Undefined where neither can be said.
   */
  private uvBoxOf(x: Model, g: Geometry, f: number, s: number, tol: number, count: { work: number }):
    number[] | undefined {
    const uv = this.pcurvesBox(x, g, f, count) ?? (() => {
      const info = g.surfaceInfo(s);
      const d = [info.u[0], info.u[1], info.v[0], info.v[1]];
      return info.status === 'ok' && d.every((v) => Number.isFinite(v)) ? d : undefined;
    })();
    if (!uv) return undefined;
    const r = g.surfaceBound(s, uv);
    if (r.status !== 'ok' || STATUS[r.statuses[0]!] !== 'ok') return undefined;
    return Array.from(r.boxes.subarray(0, 6), (v, k) => (k % 2 ? v + tol : v - tol));
  }
  /** The (u, v) box of a face's loops' pieces' p-curves, the model's own; undefined where a piece has none. */
  private pcurvesBox(x: Model, g: Geometry, f: number, count: { work: number }): number[] | undefined {
    const pieces = g.facePieces(f);
    if (pieces.status !== 'ok' || !pieces.coedge.length) return undefined;
    const uv = [Infinity, -Infinity, Infinity, -Infinity];
    for (let k = 0; k < pieces.coedge.length; k++) {
      count.work++;
      const pc = x.d.coedge.pcurve[pieces.coedge[k]!]!, t0 = pieces.travel[2 * k]!, t1 = pieces.travel[2 * k + 1]!;
      if (pc < 0 || !Number.isFinite(t0) || !Number.isFinite(t1)) return undefined;
      const r = g.curveBound(pc, [Math.min(t0, t1), Math.max(t0, t1)]);
      if (r.status !== 'ok' || STATUS[r.statuses[0]!] !== 'ok') return undefined;
      uv[0] = Math.min(uv[0]!, r.boxes[0]!), uv[1] = Math.max(uv[1]!, r.boxes[1]!);
      uv[2] = Math.min(uv[2]!, r.boxes[2]!), uv[3] = Math.max(uv[3]!, r.boxes[3]!);
    }
    return uv;
  }
  /** The faces whose cell holds `p` (ascending), the `everywhere` ones aside. */
  at(p: V3): ArrayLike<number> & Iterable<number> {
    const [x, y, z] = this.cellOf(p), c = this.cells.get(x, y, z);
    return c < 0 ? [] : each(this.rows, c);
  }
}

/**
 * The overlap tier: the held faces' surfaces' earlier faces sampled from the mesh, each sample classified on the now
 * faces on the same surface (by surface kind and scalar, and where a grid of their boxes puts them); a face matched
 * to the one now face holding its samples when no other earlier face's are there; else lost, every now face holding
 * one of its samples a candidate.
 */
function overlap(was: Model, now: Model, mesh: Mesh, held: number[], m: Matches, gw: () => Geometry,
  gn: () => Geometry, b: Budget): void {
  const count = b;
  const pos = floatPositions(mesh), idx = wideIndices(mesh), o = mesh.origin;
  const rangeOf = new Map<number, { start: number; count: number }[]>();
  for (const r of mesh.faces) {
    if (r.source === null) continue;
    const l = rangeOf.get(r.source);
    if (l) l.push(r);
    else rangeOf.set(r.source, [r]);
  }
  // A face's samples: triangles by a stride over its ranges, their centroids taken to its surface, strictly inside.
  const sampled = new Map<number, { p: V3 }[]>();
  const samples = (f: number): { p: V3 }[] => {
    const had = sampled.get(f);
    if (had) return had;
    const ranges = rangeOf.get(was.d.face.id[f]!) ?? [];
    const tris: number[] = [];
    for (const r of ranges) for (let t = r.start; t < r.start + r.count; t += 3) tris.push(t);
    const out: { p: V3 }[] = [], step = Math.max(1, Math.floor(tris.length / OVERLAP_SAMPLES));
    const tol = was.tol('face', f);
    for (let k = Math.floor(step / 2); k < tris.length && out.length < OVERLAP_SAMPLES; k += step) {
      count.work++;
      const t = tris[k]!, c: V3 = [0, 0, 0];
      for (let q = 0; q < 3; q++) {
        const v = idx[t + q]!;
        c[0] += pos[3 * v]! / 3, c[1] += pos[3 * v + 1]! / 3, c[2] += pos[3 * v + 2]! / 3;
      }
      const at = onSurface(was, gw, f, [c[0] + o[0], c[1] + o[1], c[2] + o[2]], tol);
      if (!at) continue;
      if (classifiedIn(gw(), f, at.uv, tol)) out.push({ p: at.foot });
    }
    sampled.set(f, out);
    return out;
  };
  const size = Math.max(partSize(was), 1);
  // Each side's unmatched faces by surface kind, then scalar, for a window search: those of f's kind whose scalar is
  // within tolerance of f's (a cone's semi-angle within the tolerance over the part's size).
  const windowOf = (x: Model, free: Int32Array) => {
    const rows = Array.from({ length: x.d.face.id.length }, (_, g) => g).filter((g) => free[g]! < 0);
    const key = rows.map((g) => surfaceScalar(x, g));
    const order = rows.map((_, k) => k).sort((p, q) => key[p]!.kind - key[q]!.kind || key[p]!.value - key[q]!.value);
    return (f: number, tol: number): number[] => {
      const s = surfaceScalar(was, f), w = s.kind === SURFACE_KIND.cone ? tol / size : tol;
      let lo = 0, hi = order.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1, k = key[order[mid]!]!;
        if (k.kind < s.kind || (k.kind === s.kind && k.value < s.value - w)) lo = mid + 1;
        else hi = mid;
      }
      const out: number[] = [];
      for (let i = lo; i < order.length; i++) {
        const k = key[order[i]!]!;
        if (k.kind !== s.kind || k.value > s.value + w) break;
        out.push(rows[order[i]!]!);
      }
      count.work += out.length;
      return out.sort((p, q) => p - q);
    };
  };
  const wasWindow = windowOf(was, m.wasTo);
  const free = Array.from({ length: now.d.face.id.length }, (_, g) => g).filter((g) => m.nowTo[g]! < 0);
  const grid = new FaceGrid(now, gn(), free, (g) => now.tol('face', g), size, count);
  const nowKey: ({ kind: number; value: number } | undefined)[] = [];
  for (const g of free) nowKey[g] = surfaceScalar(now, g);
  const done = new Set<number>();
  for (const f of held) {
    if (done.has(f) || over(b)) continue;
    const tol = was.tol('face', f);
    const mine = samples(f);
    // The earlier faces on f's surface: unmatched, of its kind and scalar, their samples on f's surface.
    const group: { f: number; s: { p: V3 }[] }[] = [{ f, s: mine }];
    for (const h of wasWindow(f, tol)) {
      if (h === f) continue;
      count.work++;
      const s = samples(h);
      if (s.length && s.every(({ p }) => (onSurface(was, gw, f, p, tol)?.distance ?? Infinity) <= tol)) {
        group.push({ f: h, s });
      }
    }
    // Each earlier face's now faces: those of f's kind and scalar holding any of its samples.
    const sf = surfaceScalar(was, f), w = sf.kind === SURFACE_KIND.cone ? tol / size : tol;
    const fits = (g: number) => {
      const k = nowKey[g]!;
      return k.kind === sf.kind && Math.abs(k.value - sf.value) <= w;
    };
    const holds = group.map(() => new Set<number>());
    group.forEach(({ s }, k) => {
      for (const { p } of s) {
        const near = grid.at(p);
        for (const list of [near, grid.everywhere]) for (const g of list) {
          count.work++;
          if (holds[k]!.has(g) || !fits(g)) continue;
          const tg = Math.max(now.tol('face', g), tol);
          const at = onSurface(now, gn, g, p, tg);
          if (!at || at.distance > tg) continue;
          if (classifiedIn(gn(), g, at.uv, tg)) holds[k]!.add(g);
        }
      }
    });
    // How many of the group's faces each now face holds samples of.
    const holders = new Map<number, number>();
    for (const hs of holds) for (const g of hs) holders.set(g, (holders.get(g) ?? 0) + 1);
    group.forEach(({ f: h }, k) => {
      if (m.wasTo[h]! >= 0) return;
      const mineHolds = holds[k]!;
      const only = mineHolds.size === 1 ? [...mineHolds][0]! : -1;
      const shared = only >= 0 && holders.get(only)! > 1;
      if (only >= 0 && !shared && m.nowTo[only]! < 0) m.match(h, only, 3);
      else if (mineHolds.size) m.tie(h, mineHolds);
      done.add(h);
    });
  }
}

/** About the model's size: its vertices' box's diagonal. */
export function partSize(x: Model): number {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const p of x.points) {
    for (let k = 0; k < 3; k++) lo[k] = Math.min(lo[k]!, p[k]!), hi[k] = Math.max(hi[k]!, p[k]!);
  }
  return x.points.length ? Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!) : 0;
}

/** A face's neighbours (the other faces of its edges), each once. */
function neighboursOf(x: Model, f: number): number[] {
  const out = new Set<number>();
  for (const e of each(x.faceEdges, f)) for (const h of each(x.edgeFaces, e)) if (h !== f) out.add(h);
  return [...out];
}

/**
 * The neighbour tier: an unmatched face f with at least two matched neighbours, C(f) the unmatched faces of f's
 * surface kind next to every one of their images; f and g matched where C(f) = {g} and C(g) = {f}. Rounds until none
 * is matched, each from the faces next to the last round's.
 */
function neighbours(was: Model, now: Model, m: Matches, b: Budget): void {
  const kindOf = (x: Model, f: number) => {
    const s = x.d.face.surface[f]!;
    return s < 0 ? -1 : x.d.surface.kind[s]!;
  };
  const cands = (x: Model, y: Model, f: number, to: Int32Array, yTo: Int32Array): number[] | undefined => {
    const imgs = neighboursOf(x, f).filter((h) => to[h]! >= 0).map((h) => to[h]!);
    b.work += imgs.length;
    if (imgs.length < 2) return undefined;
    let c: Set<number> | undefined;
    for (const img of imgs) {
      const next = new Set(neighboursOf(y, img).filter((g) => yTo[g]! < 0 && kindOf(y, g) === kindOf(x, f)));
      b.work += next.size;
      c = c ? new Set([...c].filter((g) => next.has(g))) : next;
      if (!c.size) break;
    }
    return c ? [...c] : undefined;
  };
  let frontier = Array.from({ length: was.d.face.id.length }, (_, f) => f).filter((f) => m.wasTo[f]! < 0);
  while (frontier.length && !over(b)) {
    const next = new Set<number>();
    for (const f of frontier) {
      if (m.wasTo[f]! >= 0 || over(b)) continue;
      const c = cands(was, now, f, m.wasTo, m.nowTo);
      if (!c || !c.length) continue;
      if (c.length > 1) { m.tie(f, c); continue; }
      const back = cands(now, was, c[0]!, m.nowTo, m.wasTo);
      if (back && back.length === 1 && back[0] === f) {
        m.match(f, c[0]!, 4);
        for (const h of neighboursOf(was, f)) if (m.wasTo[h]! < 0) next.add(h);
      } else m.tie(f, c);
    }
    frontier = [...next];
  }
}

/** Edges: by their two faces as matched (one unmatched edge between the images), else the same curve's ends. */
function matchEdges(was: Model, now: Model, faces: Matches, rows: number[], b: Budget): Matches {
  const m = new Matches(was.d.edge.id.length, now.d.edge.id.length), count = b;
  const tolV = Math.max(maxTol(was, 'vertex'), maxTol(now, 'vertex'), maxTol(was, 'edge'), maxTol(now, 'edge'));
  const nearMid = new Near(2 * tolV, now.mids);
  const between = (x: Model, a: number, c: number) => each(x.faceEdges, a).filter((e) => each(x.edgeFaces, e)
    .includes(c));
  const byFaces: [number, number][] = [];
  for (const e of rows) {
    const fs = each(was.edgeFaces, e);
    if (fs.length !== 2) continue;
    const ga = faces.wasTo[fs[0]!]!, gb = faces.wasTo[fs[1]!]!;
    if (ga < 0 || gb < 0) continue;
    const mine = between(was, fs[0]!, fs[1]!), theirs = between(now, ga, gb);
    count.work += mine.length + theirs.length;
    if (mine.length === 1 && theirs.length === 1) byFaces.push([e, theirs[0]!]);
    else if (theirs.length) m.tie(e, theirs);
  }
  settle(byFaces, m, 5, count);
  const byCurve: [number, number][] = [];
  for (const e of rows) {
    if (m.wasTo[e]! >= 0 || over(b)) continue;
    const p = was.mids[e];
    if (!p) continue;
    const ends = [was.d.edge.start[e]!, was.d.edge.end[e]!].filter((v) => v >= 0).map((v) => was.points[v]!);
    for (const g of nearMid.within(p, tolV, count)) {
      const theirs = [now.d.edge.start[g]!, now.d.edge.end[g]!].filter((v) => v >= 0).map((v) => now.points[v]!);
      if (theirs.length !== ends.length) continue;
      const same = ends.every((q) => theirs.some((r) => dist(q, r) <= tolV))
        && theirs.every((r) => ends.some((q) => dist(q, r) <= tolV));
      if (same && m.nowTo[g]! < 0) byCurve.push([e, g]);
    }
  }
  settle(byCurve, m, 6, count);
  return m;
}

/** Vertices: the one vertex the images of their matched edges share, else by coincident position. */
function matchVertices(was: Model, now: Model, edges: Matches, rows: number[], b: Budget): Matches {
  const m = new Matches(was.d.vertex.id.length, now.d.vertex.id.length), count = b;
  const tolV = Math.max(maxTol(was, 'vertex'), maxTol(now, 'vertex'));
  const nearNow = new Near(2 * tolV, now.points), nearWas = new Near(2 * tolV, was.points);
  const byEdges: [number, number][] = [];
  for (const v of rows) {
    const imgs = [...each(was.vertexEdges, v)].filter((e) => edges.wasTo[e]! >= 0).map((e) => edges.wasTo[e]!);
    count.work += imgs.length;
    if (imgs.length < 2) continue;
    let c: number[] | undefined;
    for (const g of imgs) {
      const ends = [now.d.edge.start[g]!, now.d.edge.end[g]!].filter((w) => w >= 0);
      c = c ? c.filter((w) => ends.includes(w)) : ends;
    }
    if (c && c.length === 1) byEdges.push([v, c[0]!]);
  }
  settle(byEdges, m, 5, count);
  const byPosition: [number, number][] = [];
  for (const v of rows) {
    if (m.wasTo[v]! >= 0) continue;
    // Within the largest tolerance, each pair held to its own rows'.
    const close = (a: number, c: number) => withinRows(dist(was.points[a]!, now.points[c]!), was.tol('vertex', a),
      now.tol('vertex', c));
    const there = nearNow.within(was.points[v]!, tolV, count).filter((w) => m.nowTo[w]! < 0 && close(v, w));
    if (there.length === 1 && nearWas.within(now.points[there[0]!]!, tolV, count).filter((a) => close(a,
      there[0]!)).length === 1) {
      byPosition.push([v, there[0]!]);
    } else if (there.length) m.tie(v, there);
  }
  settle(byPosition, m, 7, count);
  return m;
}

/** Point and curve items: by position (a point's; a curve's ends and middle), unique both ways. */
export function itemPlaces(x: Model): (V3[] | undefined)[] {
  const d = x.d, out: (V3[] | undefined)[] = [];
  for (let k = 0; k < d.item.kind.length; k++) {
    if (d.item.kind[k] === ITEM_KIND.point) {
      const r = d.item.ref[k]!, p = d.pool.itemReal;
      out.push([[p[r]!, p[r + 1]!, p[r + 2]!]]);
    } else if (d.item.kind[k] === ITEM_KIND.curve) {
      const c = x.curve(d.item.ref[k]!);
      if (!c || !Number.isFinite(c.range[0]) || !Number.isFinite(c.range[1]) || d.curve.kind[d.item.ref[k]!]
        === CURVE_KIND.line) { out.push(undefined); continue; }
      const at = (t: number): V3 => { const q = c.point(t); return [q[0]!, q[1]!, q[2]!]; };
      out.push([at(c.range[0]), at((c.range[0] + c.range[1]) / 2), at(c.range[1])]);
    } else out.push(undefined);
  }
  return out;
}

/** Whether a body is a wire whose edges are curve# details (missingWires' reading). */
export const wireEdge = (x: Model, id: number): number => {
  const d = x.d;
  for (let k = 0; k < d.item.kind.length; k++) {
    if (d.item.kind[k] !== ITEM_KIND.body || d.body.kind[d.item.ref[k]!] !== BODY_KIND.wire) continue;
    const body = d.item.ref[k]!;
    for (let j = 0; j < d.body.count[body]!; j++) {
      const e = d.member.ref[d.body.first[body]! + j]!;
      if (d.edge.id[e] === id) return e;
    }
  }
  return -1;
};

/** What a held detail became; the lost with their candidates. */
export interface Found { to?: number; tier: number; candidates: number[] }

/** The B-rep part's held details matched. */
async function matchBrep(input: DetailMatchInput, held: Held[], b: Budget, out: DetailMatchOutput):
  Promise<Found[]> {
  const was = new Model(input.was.model!, b), now = new Model(input.now.model!, b);
  try {
    b.limit = DETAIL_WORK_PER_ROW * (was.d.face.id.length + was.d.edge.id.length + was.d.vertex.id.length
      + now.d.face.id.length + now.d.edge.id.length + now.d.vertex.id.length + was.d.item.id.length
      + now.d.item.id.length + 1);
    // Edges: the held ones and those at held vertices; vertices: the held ones.
    const heldVertices = held.filter((h) => h.kind === 'vertex').map((h) => was.vertices.row(h.id))
      .filter((r) => r >= 0);
    const edgeRows = new Set(held.filter((h) => h.kind === 'edge').map((h) => was.edges.row(h.id))
      .filter((r) => r >= 0));
    for (const h of held) if (h.kind === 'curve') { const e = wireEdge(was, h.id); if (e >= 0) edgeRows.add(e); }
    for (const v of heldVertices) for (const e of each(was.vertexEdges, v)) edgeRows.add(e);
    // Faces: the held ones and those the edges lie between, which the edges are matched by.
    const faceRows = new Set(held.filter((h) => h.kind === 'face').map((h) => was.faces.row(h.id))
      .filter((r) => r >= 0));
    for (const e of edgeRows) for (const f of each(was.edgeFaces, e)) faceRows.add(f);
    const faces = await matchFaces(was, now, input, [...faceRows].sort((x, y) => x - y), b, out);
    const edges = matchEdges(was, now, faces, [...edgeRows].sort((x, y) => x - y), b);
    const vertices = matchVertices(was, now, edges, heldVertices, b);
    const wasItems = itemPlaces(was), nowItems = itemPlaces(now);
    const tolV = Math.max(maxTol(was, 'vertex'), maxTol(now, 'vertex'));
    // Items by their first place's position, each side on a grid, so an item's search is near it, not over all.
    const nearItemNow = new Near(2 * tolV, nowItems.map((p) => p?.[0])), nearItemWas = new Near(2 * tolV,
      wasItems.map((p) => p?.[0]));
    const itemMatch = (k: number): Found => {
      const mine = wasItems[k];
      if (!mine) return { tier: 0, candidates: [] };
      const fits = (a: V3[] | undefined, c: V3[]) => !!a && a.length === c.length && a.every((p, q) => dist(p, c[q]!)
        <= tolV);
      const there = nearItemNow.within(mine[0]!, tolV, b).filter((j) => fits(nowItems[j], mine));
      const theirs = there.length ? nowItems[there[0]!]! : undefined;
      const back = theirs ? nearItemWas.within(theirs[0]!, tolV, b).filter((i) => fits(wasItems[i], theirs)).length
        : 0;
      return there.length === 1 && back === 1 ? { to: there[0]!, tier: 7, candidates: [] } : { tier: 0,
        candidates: there };
    };
    const result = (m: Matches, r: number): Found => (r < 0 ? { tier: 0, candidates: [] } : m.wasTo[r]! >= 0
      ? { to: m.wasTo[r]!, tier: m.tier[r]!, candidates: [] } : { tier: 0, candidates: [...m.ties.get(r) ?? []] });
    const rowsNow = (m: Found, ids: ArrayLike<number>): Found => ({ ...m, ...(m.to !== undefined ? { to: ids[m.to] }
      : {}), candidates: m.candidates.map((j) => ids[j]!) });
    return held.map((h) => {
      if (h.kind === 'face') return rowsNow(result(faces, was.faces.row(h.id)), now.d.face.id);
      if (h.kind === 'edge') return rowsNow(result(edges, was.edges.row(h.id)), now.d.edge.id);
      if (h.kind === 'vertex') return rowsNow(result(vertices, was.vertices.row(h.id)), now.d.vertex.id);
      if (h.kind === 'point') {
        const r = was.pointItems.row(h.id);
        return r < 0 ? { tier: 0, candidates: [] } : rowsNow(itemMatch(r), now.d.item.id);
      }
      const r = was.curveItems.row(h.id);
      if (r >= 0) return rowsNow(itemMatch(r), now.d.item.id);
      const e = wireEdge(was, h.id);
      return rowsNow(result(edges, e), now.d.edge.id);
    });
  } finally {
    was.dispose();
    now.dispose();
  }
}

/** A mesh-only part's details by their content: each id's triangles', segments' or points' positions, hashed. */
export async function contentKeys(meshes: readonly Mesh[], kind: Held['kind'], count: { work: number }):
  Promise<Map<number, string>> {
  // Each id's coordinates, over every mesh in order, in one typed array per id: sized in a first pass, written in a
  // second (a face can be a whole imported mesh, past what a number[] holds).
  const visit = (put: (id: number, pos: ArrayLike<number>, v: number, o: readonly number[]) => void) => {
    for (const m of meshes) {
      const o = m.origin;
      if (kind === 'face') {
        const pos = floatPositions(m), idx = wideIndices(m);
        for (const r of m.faces) {
          if (r.source === null) continue;
          for (let k = r.start; k < r.start + r.count; k++) put(r.source, pos, idx[k]!, o);
        }
      } else if (kind === 'curve') {
        const pos = m.curvePositions ?? new Float32Array(0);
        for (const c of m.curves ?? []) {
          if (c.source === null) continue;
          for (let k = c.start; k < c.start + c.count; k++) put(c.source, pos, k, o);
        }
      } else if (kind === 'point') {
        const pos = m.points ?? new Float32Array(0), ids = m.pointSources ?? [];
        for (let k = 0; k < ids.length; k++) if (ids[k] !== null) put(ids[k]!, pos, k, o);
      }
    }
  };
  const size = new Map<number, number>();
  visit((id) => { count.work++; size.set(id, (size.get(id) ?? 0) + 3); });
  const flat = new Map<number, { xs: Float64Array<ArrayBuffer>; at: number }>();
  for (const [id, n] of size) flat.set(id, { xs: new Float64Array(n), at: 0 });
  visit((id, pos, v, o) => {
    const f = flat.get(id)!;
    f.xs[f.at++] = pos[3 * v]! + o[0]!, f.xs[f.at++] = pos[3 * v + 1]! + o[1]!, f.xs[f.at++] = pos[3 * v + 2]! + o[2]!;
  });
  const out = new Map<number, string>();
  for (const [id, f] of flat) {
    const h = await sha256(f.xs);
    out.set(id, Array.from(h, (x) => x.toString(16).padStart(2, '0')).join(''));
  }
  return out;
}

/** The ids a mesh-only part's meshes hold for a kind. */
export function meshIds(meshes: readonly Mesh[], kind: Held['kind']): Set<number> {
  const out = new Set<number>();
  for (const m of meshes) {
    if (kind === 'face') for (const r of m.faces) if (r.source !== null) out.add(r.source);
    if (kind === 'curve') for (const c of m.curves ?? []) if (c.source !== null) out.add(c.source);
    if (kind === 'point') for (const p of m.pointSources ?? []) if (p !== null) out.add(p);
    if (kind === 'edge') for (const e of m.edges ?? []) if (e.source !== null) out.add(e.source);
  }
  return out;
}

/** A mesh-only part's held details: by id where both sides keep their file's ids, else by content, unique. */
async function matchMeshes(input: DetailMatchInput, held: Held[], b: Budget): Promise<Found[]> {
  const was = input.was.fileMeshes ?? [], now = input.now.fileMeshes ?? [];
  const kept = input.was.idsKept === true && input.now.idsKept === true;
  // Per kind: each content's ids now and its count before, made once (not a scan per held detail).
  const keys = new Map<string, { was: Map<number, string>; now: Map<string, number[]>; back: Map<string, number> }>();
  const idsBy = new Map<string, { was: Set<number>; now: Set<number> }>();
  const out: Found[] = [];
  for (const h of held) {
    b.work++;
    if (kept) {
      let ids = idsBy.get(h.kind);
      if (!ids) idsBy.set(h.kind, ids = { was: meshIds(was, h.kind), now: meshIds(now, h.kind) });
      out.push(ids.was.has(h.id) && ids.now.has(h.id) ? { to: h.id, tier: 8,
        candidates: [] } : { tier: 0, candidates: [] });
      continue;
    }
    if (h.kind === 'edge' || h.kind === 'vertex') { out.push({ tier: 0, candidates: [] }); continue; }
    let k = keys.get(h.kind);
    if (!k) {
      const w = await contentKeys(was, h.kind, b), n = await contentKeys(now, h.kind, b);
      const byKey = new Map<string, number[]>(), back = new Map<string, number>();
      for (const [id, v] of n) { const l = byKey.get(v); if (l) l.push(id); else byKey.set(v, [id]); }
      for (const v of w.values()) back.set(v, (back.get(v) ?? 0) + 1);
      b.work += w.size + n.size;
      keys.set(h.kind, k = { was: w, now: byKey, back });
    }
    const mine = k.was.get(h.id);
    const there = mine === undefined ? [] : [...k.now.get(mine) ?? []];
    const back = mine === undefined ? 0 : k.back.get(mine) ?? 0;
    out.push(there.length === 1 && back === 1 ? { to: there[0]!, tier: 9, candidates: [] }
      : { tier: 0, candidates: there.sort((x, y) => x - y) });
  }
  return out;
}

/**
 * The held details of one part matched from its earlier model (or meshes) to its model now: what moved, what stayed,
 * what's lost with its candidates. B-rep parts need the thread's cad-geom module (init()).
 */
export async function matchPartDetails(input: DetailMatchInput): Promise<DetailMatchOutput> {
  const out: DetailMatchOutput = { moved: [], same: [], lost: [], byTier: DETAIL_TIERS.map(() => 0),
    overlapSkipped: 0, ended: false, work: 0 };
  const held: Held[] = [], heldAt: number[] = [];
  input.held.forEach((d, k) => {
    const h = readHeld(d);
    if (h) held.push(h), heldAt.push(k);
  });
  const b: Budget = { work: 0, limit: Infinity, ended: false };
  const brep = input.was.model !== undefined && input.now.model !== undefined;
  const found = !held.length ? [] : brep ? await matchBrep(input, held, b, out)
    : input.was.model === undefined && input.now.model === undefined ? await matchMeshes(input, held, b)
      : held.map((): Found => ({ tier: 0, candidates: [] }));
  found.forEach((f, k) => {
    const h = held[k]!, before = input.held[heldAt[k]!]!;
    if (f.to === undefined) {
      const cands = [...new Set(f.candidates)].sort((x, y) => x - y).map((id) => keyOf(h.kind, id));
      out.lost.push({ detail: before, candidates: cands });
      return;
    }
    out.byTier[f.tier]!++;
    if (f.to === h.id) out.same.push(before);
    else out.moved.push([before, keyOf(h.kind, f.to, h.suffix)]);
  });
  out.ended = b.ended;
  out.work = b.work;
  return out;
}

/** matchPartDetails as a pool's job (kerne-workers' `run`): its input copied in, the thread's cad-geom module. */
export function detailMatchJob(input: DetailMatchInput): Promise<DetailMatchOutput> {
  return matchPartDetails(input);
}
