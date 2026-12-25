// cornerSplit: a vertex standing for two corners of the solid, each within its tolerance of it (a tapered hex tip
// whose cap edges run between the hex sides' midpoints, the side faces' corner lines ending near the corners: one face
// of each pair a quad whose top runs half a side on past each corner, the other a triangle whose top collapses to the
// midpoint). Four edges and four faces meet at the vertex: in two of the faces (the crossing faces) two consecutive
// edges cross within the part's uncertainty near the vertex and run on past it, as trimOvershoot's pairs do, but at
// two crossings apart, X1 and X2, so no one point serves both and trimOvershoot leaves them; in the other two (the
// joining faces) the loop runs from an edge of one pair to an edge of the other. In (u, v) the crossing faces' loops
// cross themselves where their edges run on past the corners, and a mesher turns triangles there.
// The vertex is split at the corners: it moves to X1 and a new vertex stands at X2, each pair is trimmed at its
// crossing (their ranges, their uses' p-curves, as trimOvershoot trims), and a line from X1 to X2 is a new edge, used
// by both joining faces between their two edges (bare: the face API projects it, the pcurveMissing fixes make its
// p-curves where they're on). The vertices' tolerances are measured again over their ends. Only where:
// - each crossing is within the vertex's tolerance of it, and the two are more than the part's uncertainty apart;
// - in one joining face, both edges' stretches past their crossings (the half sides) lie within their edges'
//   tolerances of the segment X1 X2 (the new edge replaces them there, so they must be straight);
// - the segment lies within the vertex's tolerance of both joining faces' surfaces (its own tolerance covers that
//   distance and the stretches');
// - one crossing face's loop is in trouble, as trimOvershoot's gate (the face API sees it cross or overlap itself, or
//   its pair crosses in the face's (u, v));
// - the vertex is used by those four edges alone, each used twice, by four faces, in no vertex loop.
// Rows are added; the result carries each row's given row, as coincidentEdges' does.

import { type BrepData, CURVE_KIND, LOOP_KIND, ORIENTATION, rowCount } from '@ncotb/cad-brep';
import { Geometry, type GeomModule } from '@ncotb/cad-geom';
import { ModelEdit } from '../edit.ts';
import { tolerances } from '../measure.ts';
import { lineOff } from './close.ts';
import { faceOfCoedge, fromVertex, lastCrossing, type Params, Topo } from './coincident.ts';
import { crossing, imageAt, trimmedRange } from './overshoot.ts';
import { GROWTH } from './tolerance.ts';
import { type RowsFrom, rowsFrom } from './touch.ts';

/** The most splits one part takes (each measured on the model the last left). */
export const MAX_SPLITS = 200;
/** Points along each stretch past a crossing, for its distance from the new edge. */
const STRETCH_SAMPLES = 9;

/** One vertex split, as said in the diagnostic (ids). */
export interface CornerSplit {
  /** The vertex split: it stands at the first crossing after, a new vertex at the second. */
  vertex: number;
  /** The crossing faces, then the joining faces (the first the one whose stretches the new edge replaces). */
  faces: [number, number, number, number];
  /** The trimmed edges: the first crossing face's pair, then the second's. */
  edges: [number, number, number, number];
  /** How far each crossing is from the vertex (mm). */
  moved: [number, number];
  /** The lengths (chords) trimmed off each edge, in `edges`' order. */
  tails: [number, number, number, number];
  /** The new edge's length, its largest distance from the joining faces' surfaces, its tolerance (mm). */
  length: number;
  offFaces: number;
  tolerance: number;
  /** The vertex's tolerance before, and the two vertices' after. */
  tolBefore: number;
  tolAfter: [number, number];
}

/** cornerSplit's result: the model, each row's given row, the splits, how many trimmed uses lost their p-curves. */
export type CornerResult = RowsFrom & { split: CornerSplit[]; pcurvesDropped: number };

type Vec = [number, number, number];
const sub = (a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number) =>
  Math.hypot(a[i]! - b[j]!, a[i + 1]! - b[j + 1]!, a[i + 2]! - b[j + 2]!);

/** The distance of point p from the segment a b. */
function offSegment(p: ArrayLike<number>, a: Vec, b: Vec): number {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ap = [p[0]! - a[0], p[1]! - a[1], p[2]! - a[2]];
  const L = ab[0]! * ab[0]! + ab[1]! * ab[1]! + ab[2]! * ab[2]!;
  const s = L > 0 ? Math.min(1, Math.max(0, (ap[0]! * ab[0]! + ap[1]! * ab[1]! + ap[2]! * ab[2]!) / L)) : 0;
  return Math.hypot(ap[0]! - s * ab[0]!, ap[1]! - s * ab[1]!, ap[2]! - s * ab[2]!);
}

/** Two consecutive uses of a loop meeting at vertex v: coedge a runs into it, b out of it (rows). */
interface Joint { f: number; l: number; a: number; b: number; ea: number; eb: number }

/** A joint whose edges cross near the vertex: each edge's parameter at the crossing, the crossing's point. */
interface Crossed extends Joint { tA: number; tB: number; X: Vec; ends: [Vec, Vec]; tails: [number, number] }

/** The plan for one split, measured on d (rows). */
interface Plan {
  v: number;
  cross: [Crossed, Crossed];
  join: [Joint, Joint];
  length: number;
  off: number;
  tol: number;
}

/** Every vertex's joints, by vertex row, from one walk over the loops. */
function jointsOf(d: BrepData): Map<number, Joint[]> {
  const out = new Map<number, Joint[]>();
  for (let f = 0; f < rowCount(d, 'face'); f++) {
    for (let l = d.face.firstLoop[f]!; l < d.face.firstLoop[f]! + d.face.loopCount[f]!; l++) {
      if (d.loop.kind[l] !== LOOP_KIND.edge) continue;
      const n = d.loop.count[l]!, first = d.loop.first[l]!;
      if (n < 2) continue;
      for (let k = 0; k < n; k++) {
        const a = first + k, b = first + (k + 1) % n, ea = d.coedge.edge[a]!, eb = d.coedge.edge[b]!;
        if (ea < 0 || eb < 0) continue;
        const v = d.coedge.orientation[a] ? d.edge.start[ea]! : d.edge.end[ea]!;
        if (v >= 0) (out.get(v) ?? out.set(v, []).get(v)!).push({ f, l, a, b, ea, eb });
      }
    }
  }
  return out;
}

/** The first split d takes (vertex rows in order, those in `done` skipped), measured; undefined where none. */
function planOne(g: Geometry, d: BrepData, P: Params, done: Set<number>, stats?: CornerStats): Plan | undefined {
  const tol = tolerances(d), joints = jointsOf(d);
  const edgesAt = new Map<number, Set<number>>(), uses = new Int32Array(rowCount(d, 'edge'));
  for (let e = 0; e < rowCount(d, 'edge'); e++) {
    for (const v of [d.edge.start[e]!, d.edge.end[e]!]) {
      if (v >= 0) (edgesAt.get(v) ?? edgesAt.set(v, new Set()).get(v)!).add(e);
    }
  }
  for (let c = 0; c < rowCount(d, 'coedge'); c++) if (d.coedge.edge[c]! >= 0) uses[d.coedge.edge[c]!]!++;
  const inVertexLoop = new Set<number>();
  for (let l = 0; l < rowCount(d, 'loop'); l++) {
    if (d.loop.kind[l] === LOOP_KIND.vertex) inVertexLoop.add(d.loop.first[l]!);
  }
  const at = (c: number, t: number): Vec | undefined => {
    const q = g.evalCurve(c, [t], 0);
    return q.status === 'ok' && !q.statuses[0] ? [q.values[0]!, q.values[1]!, q.values[2]!] : undefined;
  };
  // A joint's loop in trouble: the face API sees it cross or overlap itself (once per loop), or its pair crosses in
  // (u, v) along their stretch.
  const selfOf = new Map<number, boolean>();
  const troubled = (j: Joint, v: number) => {
    if (!selfOf.has(j.l)) {
      const self = g.selfIntersectFace(j.f, j.l - d.face.firstLoop[j.f]!);
      selfOf.set(j.l, self.status === 'ok' && (self.crossings > 0 || self.overlaps > 0));
    }
    const A = fromVertex(P, d, j.ea, v), B = fromVertex(P, d, j.eb, v);
    return selfOf.get(j.l)! || !!A && !!B && lastCrossing(g, P, d, { f: j.f, l: j.l, a: j.a, b: j.b, v }, A, B, A[1],
      B[1]) !== undefined;
  };
  for (const [v, js] of joints) {
    if (done.has(v) || inVertexLoop.has(v)) continue;
    const es = edgesAt.get(v);
    // (Four edges each used twice, none closed, make four joints at v: each use ends there once.)
    if (!es || es.size !== 4 || new Set(js.map((j) => j.f)).size !== 4) continue;
    if ([...es].some((e) => uses[e] !== 2 || d.edge.curve[e]! < 0 || d.edge.start[e] === d.edge.end[e])) continue;
    if (js.some((j) => j.ea === j.eb)) continue;
    const V = d.vertex.point.subarray(3 * v, 3 * v + 3), tolV = tol.vertex(v);
    // A split needs a crossing face's loop in trouble: the joints in trouble found first, so a vertex with none pays
    // no crossing() search (whose refinement is the fix's cost).
    const inTrouble = js.filter((j) => troubled(j, v));
    if (!inTrouble.length) continue;
    // Each joint's crossing near v, as trimOvershoot finds it.
    const crossed: Crossed[] = [];
    for (const j of js) {
      const A = fromVertex(P, d, j.ea, v), B = fromVertex(P, d, j.eb, v);
      if (!A || !B) continue;
      const ca = d.edge.curve[j.ea]!, cb = d.edge.curve[j.eb]!;
      if (stats) stats.searched++;
      const x = crossing(g, ca, A, cb, B, V, tolV, tol.part);
      if (!x) continue;
      const inside = (t: number, [t0, t1]: [number, number]) => (t - t0) * (t1 - t) >= 0 && t !== t1;
      if (!inside(x.tA, A) || !inside(x.tB, B)) continue;
      const pa = at(ca, x.tA), pb = at(cb, x.tB), ea = at(ca, A[0]), eb = at(cb, B[0]);
      if (!pa || !pb || !ea || !eb) continue;
      const X: Vec = [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, (pa[2] + pb[2]) / 2];
      const tails: [number, number] = [sub(ea, 0, X, 0), sub(eb, 0, X, 0)];
      if (!(tails[0] > tol.part || tails[1] > tol.part)) continue;
      crossed.push({ ...j, tA: x.tA, tB: x.tB, X, ends: [ea, eb], tails });
    }
    if (crossed.length !== 2) continue;
    const [c1, c2] = crossed as [Crossed, Crossed];
    if (new Set([c1.ea, c1.eb, c2.ea, c2.eb]).size !== 4) continue;
    // (Each within V's tolerance of it, as crossing() finds them.)
    if (!(sub(c1.X, 0, c2.X, 0) > tol.part)) continue;
    const others = js.filter((j) => j !== js.find((x) => x.a === c1.a) && j !== js.find((x) => x.a === c2.a));
    // (Each joining face runs from an edge of one pair to an edge of the other.)
    const of1 = (e: number) => e === c1.ea || e === c1.eb;
    if (others.length !== 2 || others.some((j) => of1(j.ea) === of1(j.eb))) continue;
    // The joining face whose two stretches past their crossings lie on the segment: the new edge replaces them there.
    const stretchOff = (e: number) => {
      const c = of1(e) ? c1 : c2, t = e === c.ea ? c.tA : c.tB, r = fromVertex(P, d, e, v)!;
      let worst = 0;
      for (let i = 0; i < STRETCH_SAMPLES; i++) {
        const p = at(d.edge.curve[e]!, t + (r[0] - t) * i / (STRETCH_SAMPLES - 1));
        worst = Math.max(worst, p ? offSegment(p, c1.X, c2.X) : Infinity);
      }
      return worst;
    };
    const straight = others.map((j) => Math.max(stretchOff(j.ea), stretchOff(j.eb)));
    // (The straighter where both are: a joining face whose own edges' tolerances are wide passes too.)
    let k = -1;
    others.forEach((j, i) => {
      if (stretchOff(j.ea) <= tol.edge(j.ea) && stretchOff(j.eb) <= tol.edge(j.eb)
        && (k < 0 || straight[i]! < straight[k]!)) k = i;
    });
    if (k < 0) continue;
    const join: [Joint, Joint] = [others[k]!, others[1 - k]!];
    // The segment's distance from both joining faces' surfaces.
    let off = 0;
    for (const j of join) {
      const s = d.face.surface[j.f]!, dom = g.surfaceInfo(s);
      off = Math.max(off, dom.status === 'ok' ? lineOff(g, s, dom, c1.X, c2.X) : Infinity);
    }
    if (!(off <= tolV)) continue;
    // A crossing face's loop in trouble.
    if (!crossed.some((c) => inTrouble.some((j) => j.a === c.a))) continue;
    return { v, cross: [c1, c2], join, length: sub(c1.X, 0, c2.X, 0), off,
      tol: GROWTH * Math.max(tol.part, straight[k]!, off) };
  }
  return undefined;
}

/** One split of d by its plan, on a copy: the topology written again, with what's said of it. */
function apply(g: Geometry, d: BrepData, P: Params, p: Plan, firstFreshId: number):
  { rows: ReturnType<Topo['write']>; said: CornerSplit; dropped: number } {
  const { v, cross: [c1, c2] } = p, tolBefore = tolerances(d).vertex(v);
  const usesOf = (e: number) => {
    const out: number[] = [];
    for (let c = 0; c < rowCount(d, 'coedge'); c++) if (d.coedge.edge[c] === e) out.push(c);
    return out;
  };
  // The new edge's line, from X1 to X2, appended before the topology's rows are.
  const edit = new ModelEdit(d), dir = [0, 1, 2].map((i) => (c2.X[i]! - c1.X[i]!) / p.length);
  const curve = edit.addCurve3({ kind: CURVE_KIND.line, reals: [...c1.X, ...dir, 1], ints: [] });
  const t = new Topo(edit.finish(), firstFreshId), nv = t.v.length, need = [0, 0];
  let dropped = 0;
  [c1, c2].forEach((c, k) => {
    const row = k ? nv : v, X = c.X;
    for (const [e, tNew] of [[c.ea, c.tA], [c.eb, c.tB]] as const) {
      const E = P(e)!, atStart = d.edge.start[e] === v;
      const E2: [number, number] = atStart ? [tNew, E[1]] : [E[0], tNew];
      const q = g.evalCurve(d.edge.curve[e]!, [tNew], 0);
      if (q.status === 'ok' && !q.statuses[0]) need[k] = Math.max(need[k]!, sub(q.values, 0, X, 0));
      for (const u of usesOf(e)) {
        if (d.coedge.pcurve[u]! < 0) continue;
        const fu = faceOfCoedge(d, u), r = fu < 0 ? undefined : trimmedRange(g, d, P, u, fu, E, E2, atStart, X);
        const img = r && imageAt(g, d, u, fu, atStart ? r[0] : r[1]);
        if (r && img) t.c[u]!.range = r, need[k] = Math.max(need[k]!, sub(img, 0, X, 0));
        else t.c[u]!.pcurve = -1, t.c[u]!.range = [NaN, NaN], dropped++;
      }
      t.e[e]!.range = E2;
      if (atStart) t.e[e]!.start = row;
      else t.e[e]!.end = row;
    }
  });
  const tolAfter: [number, number] = [GROWTH * need[0]!, GROWTH * need[1]!];
  t.v[v]!.point = [...c1.X], t.v[v]!.tol = tolAfter[0];
  t.v.push({ point: [...c2.X], tol: tolAfter[1], id: 0, from: -1 });
  const edge = t.e.length;
  t.e.push({ curve, start: v, end: nv, sameSense: 1, range: [0, p.length], tol: p.tol, id: 0, from: -1 });
  // The new edge between each joining face's two uses, run from the first's end to the second's start.
  for (const j of p.join) {
    const loop = t.l[j.l]!, k = loop.coedges.indexOf(j.a);
    t.c.push({ edge, orientation: t.ends(j.a)[1] === v ? ORIENTATION.forward : ORIENTATION.reversed, pcurve: -1,
      range: [NaN, NaN], id: 0, from: -1 });
    loop.coedges.splice(k + 1, 0, t.c.length - 1);
  }
  const id = (e: number) => d.edge.id[e]!, fid = (f: number) => d.face.id[f]!;
  return { rows: t.write(), dropped, said: { vertex: d.vertex.id[v]!,
    faces: [fid(c1.f), fid(c2.f), fid(p.join[0].f), fid(p.join[1].f)], edges: [id(c1.ea), id(c1.eb), id(c2.ea),
      id(c2.eb)], moved: [sub(c1.X, 0, d.vertex.point, 3 * v), sub(c2.X, 0, d.vertex.point, 3 * v)],
    tails: [c1.tails[0], c1.tails[1], c2.tails[0], c2.tails[1]], length: p.length, offFaces: p.off, tolerance: p.tol,
    tolBefore, tolAfter } };
}

/** Work counted for tests of growth: the joints whose crossing near their vertex was searched for. */
export interface CornerStats {
  /** crossing() calls, every round's. */
  searched: number;
}

/**
 * cornerSplit on a model (`ranges` the curves' fixes' edge ranges, by row, NaN where not asked; `firstFreshId` the
 * least fresh id Topo takes; `stats`, where given, counts the work): every vertex standing for two corners split, one
 * at a time, or undefined where there's none.
 */
export function splitCorners(module: GeomModule, given: BrepData, ranges?: Float64Array, firstFreshId = 1,
  stats?: CornerStats): CornerResult | undefined {
  let d = given, maps: RowsFrom | undefined, dropped = 0;
  const split: CornerSplit[] = [], done = new Set<number>();
  for (let round = 0; round < MAX_SPLITS; round++) {
    const g = new Geometry(module, new Uint8Array(d.buffer));
    try {
      const P: Params = (e) => {
        const r0 = d.edge.range[2 * e]!, r1 = d.edge.range[2 * e + 1]!;
        if (Number.isFinite(r0) && Number.isFinite(r1)) return r0 !== r1 ? [r0, r1] : undefined;
        const from = maps ? maps.edgeFrom[e]! : e, k0 = ranges?.[2 * from], k1 = ranges?.[2 * from + 1];
        if (from >= 0 && Number.isFinite(k0) && Number.isFinite(k1)) return k0 !== k1 ? [k0!, k1!] : undefined;
        const r = g.edgeParams(e);
        return r.status === 'ok' && Number.isFinite(r.t0) && Number.isFinite(r.t1) && r.t0 !== r.t1 ? [r.t0, r.t1]
          : undefined;
      };
      const plan = planOne(g, d, P, done, stats);
      if (!plan) break;
      const r = apply(g, d, P, plan, firstFreshId);
      // (Vertex rows keep their order through a split, the new one last: both corners are done.)
      done.add(plan.v), done.add(rowCount(d, 'vertex'));
      split.push(r.said), dropped += r.dropped;
      maps = rowsFrom(maps, r.rows);
      d = r.rows.model;
    } finally {
      g.dispose();
    }
  }
  return maps && { ...maps, split, pcurvesDropped: dropped };
}
