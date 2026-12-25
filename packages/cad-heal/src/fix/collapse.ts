// shortEdgeCollapse (off by default): an edge between two different vertices shorter than its tolerance (by the
// tolerance's meaning a point) collapsed: its uses dropped from their loops, its vertices merged into one (the
// cluster's lowest row, where it is, its tolerance grown to reach every merged vertex's point and tolerance), every
// other edge and vertex loop at them moved to it; a loop left with no uses removed, and a face left with no loop (a
// face smaller than the tolerance: bug24383 #11's 30 B-spline strips, their largest edge 0.036 mm at 0.0508). Its
// neighbours share the merged vertex, so no hole opens where it was. Off by default: the mesher fanning a face under
// the tolerance (tess-kerne's) is the default handling, and a collapse moves topology by up to the tolerance.
//
// Edges are taken shortest first, and an edge's vertices merged only where every vertex of the merged cluster stays
// within the tolerance of every other: a chain of short edges along a longer curve (a boundary sampled finely) would
// otherwise collapse into one point. An edge both of whose vertices are already in one cluster is collapsed only if it
// too is short; a longer one becomes a closed edge at the merged vertex. Not where it would leave a shell with no faces
// or remove a face an item names (those faces' edges are left).
//
// poleEdgeDrop (on by default) is the same collapse for the edges at a pole alone: an edge on a curve that is one
// point (its length within ONE_POINT of zero) lying within its tolerance of a pole of every face using it (a
// curve-bounded surface's boundary segment on a curve that is one point at its nose, trj3_s1-al-214's #1090 and #1098,
// sewn by edgeSew between two vertices there). At a pole the face API joins the uses meeting there along the pole
// line, so the edge stands for nothing the loop needs; written as it is, an edge from a vertex to one at the same
// point on a curve that is one point reads back as ambiguous (which end is which). A closed edge at one vertex is
// dropped too (no vertices merge).
//
// Both run before the curves' fixes, so edgeTolerance and vertexTolerance measure the edges at the merged vertices.
// Rows are removed and renumbered; the result carries each row's given row, as coincidentEdges' does.

import { type BrepData, ITEM_KIND, LOOP_KIND, rowCount } from '@ncotb/cad-brep';
import { Geometry, type GeomModule } from '@ncotb/cad-geom';
import { edgeRange, spaced, tolerances } from '../measure.ts';
import { type CoincidentResult, Topo } from './coincident.ts';

/** One edge collapsed, as said in the diagnostic (ids). */
export interface Collapsed {
  edge: number;
  /** Its length (mm, its curve sampled) and the tolerance it's within. */
  length: number;
  tolerance: number;
}

export type CollapseResult = Pick<CoincidentResult, 'model' | 'vertexFrom' | 'edgeFrom' | 'coedgeFrom' | 'faceFrom'>
  & { collapsed: Collapsed[]; vertices: number; removed: number[] };

/** Samples along an edge for its length. */
const SAMPLES = 16;
/** The length (relative to the point's distance from the origin, plus 1 mm) of a curve poleEdgeDrop takes as one
 * point. */
const ONE_POINT = 1e-9;

const dist = (a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number) =>
  Math.hypot(a[i]! - b[j]!, a[i + 1]! - b[j + 1]!, a[i + 2]! - b[j + 2]!);

/** An edge to collapse: its row, its length, the tolerance it's within. */
interface Short { e: number; length: number; tol: number }

/**
 * The edges shorter than their tolerance, shortest first, with their lengths; with `atPole`, only those on a curve that
 * is one point lying within their tolerance of a pole of every face using them (closed edges too).
 */
function shortEdges(g: Geometry, d: BrepData, atPole = false): Short[] {
  const tol = tolerances(d), p = d.vertex.point, out: Short[] = [];
  const faces = atPole ? facesOfEdges(d) : undefined, poles = new Map<number, Float64Array>();
  for (let e = 0; e < rowCount(d, 'edge'); e++) {
    const s = d.edge.start[e]!, en = d.edge.end[e]!, c = d.edge.curve[e]!, t = tol.edge(e);
    if (s < 0 || en < 0 || (s === en && !atPole) || c < 0) continue;
    if (faces && !faces[e]!.length) continue;
    // (A curve is no shorter than its chord.)
    if (dist(p, 3 * s, p, 3 * en) > t) continue;
    const r = edgeRange(g, e);
    if (!r) continue;
    const ts = spaced(r[0], r[1], SAMPLES + 1);
    const q = g.evalCurve(c, ts, 0);
    if (q.status !== 'ok' || q.statuses.some((x) => x !== 0)) continue;
    let length = 0;
    for (let i = 0; i < SAMPLES; i++) length += dist(q.values, 3 * i, q.values, 3 * i + 3);
    if (!(length <= t)) continue;
    // (At a pole, only a curve that is one point: an edge of any length up to the tolerance near a pole may bound the
    // face, as poleClose's lines do on a part whose tolerance is wide.)
    if (faces && !(length <= ONE_POINT * (1 + Math.hypot(q.values[0]!, q.values[1]!, q.values[2]!)))) continue;
    if (faces && !faces[e]!.every((f) => {
      const P = poles.get(f) ?? poles.set(f, polesOf(g, d, f)).get(f)!;
      // (Some one pole of the face's within t of every sample.)
      for (let k = 0; k < P.length; k += 3) {
        let all = true;
        for (let i = 0; i <= SAMPLES && all; i++) all = dist(q.values, 3 * i, P, k) <= t;
        if (all) return true;
      }
      return false;
    })) continue;
    out.push({ e, length, tol: t });
  }
  return out.sort((a, b) => a.length - b.length || a.e - b.e);
}

/** Each edge's faces (rows, each once), by edge row, from one walk over the loops. */
function facesOfEdges(d: BrepData): number[][] {
  const out = Array.from({ length: rowCount(d, 'edge') }, (): number[] => []);
  for (let f = 0; f < rowCount(d, 'face'); f++) {
    for (let l = d.face.firstLoop[f]!; l < d.face.firstLoop[f]! + d.face.loopCount[f]!; l++) {
      if (d.loop.kind[l] !== LOOP_KIND.edge) continue;
      for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) {
        const e = d.coedge.edge[c]!;
        if (e >= 0 && !out[e]!.includes(f)) out[e]!.push(f);
      }
    }
  }
  return out;
}

/** The points of face f's surface's poles (the face API's), three numbers each; none where it can't say. */
function polesOf(g: Geometry, d: BrepData, f: number): Float64Array {
  const info = g.faceInfo(f), surface = d.face.surface[f]!, dom = g.surfaceInfo(surface);
  if (info.status !== 'ok' || dom.status !== 'ok') return new Float64Array(0);
  const out: number[] = [];
  for (const pole of info.poles) {
    // (A pole is one point along its iso line: its middle stands for it, as poleClose takes it.)
    const [lo, hi] = pole.isoU ? dom.v : dom.u;
    const mid = Number.isFinite(lo) && Number.isFinite(hi) ? (lo + hi) / 2 : 0;
    const S = g.evalSurface(surface, pole.isoU ? [pole.at, mid] : [mid, pole.at], 0);
    if (S.status === 'ok' && S.statuses[0] === 0) out.push(S.values[0]!, S.values[1]!, S.values[2]!);
  }
  return Float64Array.from(out);
}

/** shortEdgeCollapse on a model: every edge shorter than its tolerance collapsed, or undefined where there's none. */
export function collapseShortEdges(module: GeomModule, given: BrepData): CollapseResult | undefined {
  return collapseEdges(module, given, false);
}

/**
 * poleEdgeDrop on a model: every edge on a curve that is one point at a pole of each of its faces collapsed, or
 * undefined where there's none.
 */
export function dropPoleEdges(module: GeomModule, given: BrepData): CollapseResult | undefined {
  return collapseEdges(module, given, true);
}

/** The collapse, of the short edges or of those at a pole alone. */
function collapseEdges(module: GeomModule, given: BrepData, atPole: boolean): CollapseResult | undefined {
  const g = new Geometry(module, new Uint8Array(given.buffer));
  let short: Short[];
  try {
    short = shortEdges(g, given, atPole);
  } finally {
    g.dispose();
  }
  if (!short.length) return undefined;
  const d = given, tol = tolerances(d), p = d.vertex.point, nv = rowCount(d, 'vertex');
  const items = new Set<number>();
  for (let i = 0; i < d.item.kind.length; i++) if (d.item.kind[i] === ITEM_KIND.face) items.add(d.item.ref[i]!);
  // Edges left alone (a face of theirs needed); planned again without them until nothing's refused.
  const keep = new Set<number>();
  for (;;) {
    const parent = Int32Array.from({ length: nv }, (_, i) => i), members = new Map<number, number[]>();
    const find = (v: number): number => parent[v] === v ? v : parent[v] = find(parent[v]!);
    const of = (v: number) => members.get(v) ?? [v];
    const taken: Short[] = [];
    for (const x of short) {
      if (keep.has(x.e)) continue;
      const a = find(d.edge.start[x.e]!), b = find(d.edge.end[x.e]!);
      if (a !== b) {
        const A = of(a), B = of(b);
        if (!A.every((u) => B.every((w) => dist(p, 3 * u, p, 3 * w) <= x.tol))) continue;
        const [lo, hi] = a < b ? [a, b] : [b, a];
        parent[hi] = lo, members.set(lo, [...A, ...B]), members.delete(hi);
      }
      taken.push(x);
    }
    if (!taken.length) return undefined;
    const t = new Topo(d), dead = new Set(taken.map((x) => x.e));
    for (const e of t.e) {
      if (e.start >= 0) e.start = find(e.start);
      if (e.end >= 0) e.end = find(e.end);
    }
    for (const l of t.l) if (l.kind !== LOOP_KIND.edge && l.vertex >= 0) l.vertex = find(l.vertex);
    for (const l of t.l) l.coedges = l.coedges.filter((c) => !dead.has(t.c[c]!.edge));
    for (const e of dead) t.deadEdges.add(e);
    for (let f = 0; f < t.f.length; f++) {
      const face = t.f[f]!;
      face.loops = face.loops.filter((l) => t.l[l]!.kind !== LOOP_KIND.edge || t.l[l]!.coedges.length > 0);
      if (!face.loops.length) t.removedFaces.add(f);
    }
    // A shell left with no faces, or an item's face removed: that face's edges left, planned again.
    const refused = [...t.removedFaces].filter((f) => items.has(f) || t.shellFaces.some((fs) => fs.includes(f)
      && fs.every((x) => t.removedFaces.has(x))));
    if (refused.length) {
      for (const f of refused) {
        for (let l = d.face.firstLoop[f]!; l < d.face.firstLoop[f]! + d.face.loopCount[f]!; l++) {
          for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) keep.add(d.coedge.edge[c]!);
        }
      }
      continue;
    }
    // Each cluster's vertex (its lowest row, where it is): its tolerance to reach every member's point and tolerance.
    let vertices = 0;
    for (const [v, ms] of members) {
      vertices += ms.length - 1;
      const need = ms.reduce((m, u) => Math.max(m, dist(p, 3 * v, p, 3 * u) + (u === v ? 0 : tol.vertex(u))),
        -Infinity);
      if (need > tol.vertex(v)) t.v[v]!.tol = need;
    }
    const removed = [...t.removedFaces].map((f) => d.face.id[f]!);
    return { ...t.write(), collapsed: taken.map((x) => ({ edge: d.edge.id[x.e]!, length: x.length, tolerance: x.tol })),
      vertices, removed };
  }
}
