// Curves on surfaces (T3 lane 1): each face's coedges measured against their edges' curves, and each fix decided per
// coedge. Its record is what the analysis buffer says of each p-curve and tolerance (PROVENANCE).

import { type BrepData, CURVE_KIND, LOOP_KIND, ORIENTATION, PROVENANCE, rowCount, SURFACE_KIND, TRACE_STATUS,
  TRACE_STOP } from '@ncotb/cad-brep';
import type { Geometry } from '@ncotb/cad-geom';
import { type CoedgeRef, coded, type Diagnostic, type PcurveWhy, type StopRef, type TraceWhy } from '@ncotb/cad-scene';
import type { Curve2, ModelEdit } from './edit.ts';
import { reparameterize, reparameterized } from './fix/reparam.ts';
import { projected, replacement } from './fix/replace.ts';
import { planeImage } from './fix/plane.ts';
import { curveEndGaps, gapTo } from './fix/ends.ts';
import { closesInFact, evalCurve2, placeOn, shifted, wrapInto } from './fix/domain.ts';
import { curveOffSurface, type Grids, GROWTH } from './fix/tolerance.ts';
import { Growth, smallLimit, startFrom } from './fix/growth.ts';
import { type HealFix, PCURVE_FIT_TOLERANCE } from './options.ts';
import { edgeRange, type GivenFit, givenEndGaps, measureGiven, spaced, tolerances } from './measure.ts';
import { stubTracer, type Trace, type Tracer } from './trace.ts';
import type { HealProgress } from './progress.ts';

/** What the pass did, for the analysis buffer: per coedge its p-curve's provenance and measured deviation. */
export interface CurvesRecord {
  pcurveFrom: Uint8Array;
  deviation: Float64Array;
  /** Per edge: PROVENANCE of its range (healed where the pass wrote one the source left out). */
  edgeRangeFrom: Uint8Array;
  /** Per edge: its curve's parameters at start and end as the face API derived them (2 each; NaN: not asked). */
  ranges: Float64Array;
  /** The coedges traced, as the analysis buffer's trace rows (TRACE_STATUS, TRACE_STOP), in the order traced. */
  traces: { coedge: number; status: number; tol: number; offSurface: number; stopAt: number; stopWhy: number }[];
}

/** The surface kinds whose inversion is closed form. */
const CLOSED_FORM = new Set<number>([SURFACE_KIND.plane, SURFACE_KIND.cylinder, SURFACE_KIND.cone, SURFACE_KIND.sphere,
  SURFACE_KIND.torus]);

/** The plane projection's statuses whose map stands (invalidModel: the curve off the plane, its image the foot). */
const USABLE_ON_PLANE = new Set(['ok', 'invalidModel']);
const STOP_NAME = Object.fromEntries(Object.entries(TRACE_STOP).map(([k, v]) => [v, k])) as Record<number, string>;

/** A fix's count and up to EXAMPLES of what it changed (as the model's ids). */
const EXAMPLES = 5;
class Tally<E = CoedgeRef> {
  n = 0;
  readonly ex: E[] = [];
  add(what: E) {
    this.n++;
    if (this.ex.length < EXAMPLES) this.ex.push(what);
  }
}

/** Tallies by why (keyed by its JSON), in the order first seen. */
type ByWhy<W> = Map<string, { why: W; t: Tally }>;

/**
 * A p-curve past a side of its surface's domain is placed on it (fix/domain.ts) only where that moves it at most this
 * many times its edge's tolerance (a fit's or a source's overshoot); farther, it's left as it is.
 */
const PLACE_AT_MOST = 10;
/** Samples along a placed p-curve's range where its move on the surface is measured. */
const PLACE_SAMPLES = 65;
/**
 * pcurveFitTolerance's default (PCURVE_FIT_TOLERANCE) is this times the fine profile's deflection: tess-kerne's
 * kMeshTolerance (edges.cpp) mirrored, how it projects a use the model gives no p-curve, which a stored one replaces
 * (trace.test.ts checks the two are equal). Fitted at the edge's tolerance alone (0.08 mm off on bug31711 #11), the
 * boundary's (u, v) skews against its 3D points enough to cross itself or turn small faces' triangles over.
 */
export const MESH_FIT = 0.05;

/** Whether two lists hold the same numbers (Object.is: -0 apart from 0, NaN equal to itself). */
function equalNumbers(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
}

/** Whether two 2D curves are the same in every number: their kind, reals and ints. */
export const sameCurve2 = (a: Curve2, b: Curve2): boolean => a.kind === b.kind && equalNumbers(a.reals, b.reals)
  && equalNumbers(a.ints, b.ints);

/**
 * Whether 2D curve `a` is p-curve row `row` of `d` but for rounding: the same kind and ints, each real within 1e-12 of
 * its magnitude (at least 1).
 */
function roundingApart(a: Curve2, d: BrepData, row: number): boolean {
  if (d.curve.kind[row] !== a.kind) return false;
  const R = d.pool.curveReal.subarray(d.curve.real[row]!), I = d.pool.curveInt.subarray(d.curve.int[row]!);
  for (let i = 0; i < a.ints.length; i++) if (a.ints[i] !== I[i]) return false;
  for (let i = 0; i < a.reals.length; i++) {
    const x = a.reals[i]!, y = R[i]!;
    if (!(Math.abs(x - y) <= 1e-12 * Math.max(1, Math.abs(x), Math.abs(y)))) return false;
  }
  return true;
}

/** The fix that makes face `f`'s bare uses a p-curve: by its surface's kind. */
export function missingFixOf(d: BrepData, f: number): HealFix {
  const kind = d.surface.kind[d.face.surface[f]!]!;
  return kind === SURFACE_KIND.plane ? 'pcurveMissingOnPlane' : CLOSED_FORM.has(kind) ? 'pcurveMissingOnElementary'
    : 'pcurveMissingOnFreeForm';
}

/**
 * Whether a use of `after` (the curves' fixes' result on `before`, the same rows) is left bare where its face's
 * pcurveMissing fix is on and its edge's tolerance grew (past the one `before` judges it by, the part's where it
 * gives none): the projection that failed was at the tolerance before.
 */
export function bareOnGrown(before: BrepData, after: BrepData, fixes: ReadonlySet<HealFix>): boolean {
  const tol = tolerances(before);
  for (let f = 0; f < rowCount(after, 'face'); f++) {
    if (!fixes.has(missingFixOf(after, f))) continue;
    for (let l = after.face.firstLoop[f]!; l < after.face.firstLoop[f]! + after.face.loopCount[f]!; l++) {
      if (after.loop.kind[l] !== LOOP_KIND.edge) continue;
      for (let c = after.loop.first[l]!; c < after.loop.first[l]! + after.loop.count[l]!; c++) {
        const e = after.coedge.edge[c]!;
        if (after.coedge.pcurve[c]! < 0 && after.edge.tolerance[e]! > tol.edge(e)) return true;
      }
    }
  }
  return false;
}

/** Whether the curves' fixes grew a tolerance: `after` their result on `before` (the same rows), an edge's or a
 * vertex's past the one `before` judges it by (the part's where it gives none). */
export function grewFrom(before: BrepData, after: BrepData): boolean {
  const tol = tolerances(before);
  for (let e = 0; e < rowCount(after, 'edge'); e++) if (after.edge.tolerance[e]! > tol.edge(e)) return true;
  for (let v = 0; v < rowCount(after, 'vertex'); v++) if (after.vertex.tolerance[v]! > tol.vertex(v)) return true;
  return false;
}

/**
 * A 2D curve's domain as the face API gives it for the curve's row (curveInfo): a B-spline's [U[p], U[n]] of its knots
 * expanded by their multiplicities, a circle's or ellipse's one turn from 0, every other kind unbounded.
 */
function domainOf(c: Curve2): [number, number] {
  if (c.kind === CURVE_KIND.circle || c.kind === CURVE_KIND.ellipse) return [0, 2 * Math.PI];
  if (c.kind !== CURVE_KIND.bspline) return [-Infinity, Infinity];
  const p = c.ints[0]!, n = c.ints[1]!, nk = c.ints[2]!, U: number[] = [];
  for (let j = 0; j < nk; j++) for (let k = 0; k < c.ints[7 + j]!; k++) U.push(c.reals[j]!);
  return [U[p]!, U[n]!];
}

/** Coedges between progress reports. */
export const PROGRESS_EVERY = 200;

/**
 * `tracer`: what traces a bare coedge's curve where the grid can't bound it (trace.ts; its stub by default);
 * `progress`: told where the pass is, every PROGRESS_EVERY coedges and at each step after; `fitTolerance` what a
 * p-curve for a bare use is fitted within where that's tighter than its edge's tolerance (HealOptions'
 * pcurveFitTolerance).
 */
export function healCurves(g: Geometry, d: BrepData, fixes: ReadonlySet<HealFix>, edit: ModelEdit,
  diagnostics: Diagnostic[], tracer: Tracer = stubTracer(g), progress: (p: HealProgress) => void = () => {},
  fitTolerance: number = PCURVE_FIT_TOLERANCE, tight: ReadonlyMap<number, number> = new Map()): CurvesRecord {
  const nc = rowCount(d, 'coedge'), tol = tolerances(d), nan = () => new Float64Array(nc).fill(NaN);
  const record: CurvesRecord = { pcurveFrom: new Uint8Array(nc), deviation: nan(),
    edgeRangeFrom: new Uint8Array(rowCount(d, 'edge')), ranges: new Float64Array(2 * rowCount(d, 'edge')).fill(NaN),
    traces: [] };
  // The traces: p-curves kept at the edge's tolerance, kept with it grown, none kept (by why), stops (where, why).
  const tracedAtTol = new Tally(), tracedGrown = new Tally(), tracedBare: ByWhy<TraceWhy> = new Map();
  const stopped = new Tally<StopRef>();
  let worstTraced = 0;
  for (let e = 0; e < record.edgeRangeFrom.length; e++) {
    if (Number.isFinite(d.edge.range[2 * e]!)) record.edgeRangeFrom[e] = PROVENANCE.given;
  }
  const reparam = new Tally(), reparamKind = new Tally(), replaced = new Tally(), dropped = new Tally();
  const toRange = new Tally();
  // The edges whose range misses a kept or written p-curve's domain by rounding, and per edge the interval those
  // p-curves' domains share.
  const clampTo = new Set<number>(), domains = new Map<number, [number, number]>();
  // Per edge, the p-curves the pass writes for its uses (as placed on their surface's domain, over the range before
  // the clamp), to place again where the clamp moves the range.
  const writtenOn = new Map<number, { c: number; surface: number; curve: Curve2; error: number;
    periods: () => [number, number] }[]>();
  // pcurveMissingOnElementary's and pcurveMissingOnFreeForm's p-curves made, and the uses left without (by why).
  const made = new Map<HealFix, { t: Tally; worst: number }>(), notMade = new Map<HealFix, ByWhy<PcurveWhy>>();
  // (Kept off their edges' curves by at most smallLimit both ways: an info apart from the warning.)
  const notReplaced: ByWhy<PcurveWhy> = new Map(), notReplacedSmall: ByWhy<PcurveWhy> = new Map();
  const small = smallLimit(tol.part);
  const madeOnPlane = new Tally(), notMadeOnPlane: ByWhy<PcurveWhy> = new Map();
  let worstOnPlane = 0;
  const add = <W>(m: ByWhy<W>, why: W, c: number) => {
    const k = JSON.stringify(why);
    (m.get(k) ?? m.set(k, { why, t: new Tally() }).get(k)!).t.add(coedgeRef(c));
  };
  // Per fix that wrote a p-curve: those put on their surface's domain, and how far.
  const onDomain = new Map<HealFix, { t: Tally; past: number; moved: number }>(), undecided = new Tally();
  // Per edge: the largest disagreement measured along it (edgeTolerance's).
  const need = new Float64Array(rowCount(d, 'edge')), grids: Grids = new Map();
  const needs = (e: number, x: number) => {
    if (x > need[e]!) need[e] = x;
  };
  // Per vertex and per edge: the largest gap from a kept source p-curve's end, or one the pass writes, to its vertex
  // (pcurveEnds').
  const endNeedV = new Float64Array(rowCount(d, 'vertex')), endNeedE = new Float64Array(rowCount(d, 'edge'));
  let worstGiven = 0, worstNew = 0;
  let visited = 0;
  // The p-curves the pass writes, by edge and surface row: an edge's two uses on one surface given p-curves equal in
  // every number share one row. Two rows that coincide aren't a seam's two but one curve given twice, which is how a
  // reader takes them (step-import's seamPcurve: every use the first), so written apart they'd read back as one.
  const madeOn = new Map<string, { curve: Curve2; row: number }[]>();
  const pcurveRow = (e: number, surface: number, curve: Curve2): number => {
    const key = `${e}:${surface}`, rows = madeOn.get(key) ?? [];
    const same = rows.find((x) => sameCurve2(x.curve, curve));
    if (same) return same.row;
    const row = edit.addCurve2(curve);
    rows.push({ curve, row }), madeOn.set(key, rows);
    return row;
  };
  const coedgeRef = (c: number): CoedgeRef => ({ coedge: d.coedge.id[c]!, edge: d.edge.id[d.coedge.edge[c]!]! });
  for (let f = 0; f < rowCount(d, 'face'); f++) {
    const surface = d.face.surface[f]!, onPlane = d.surface.kind[surface] === SURFACE_KIND.plane;
    const closedForm = CLOSED_FORM.has(d.surface.kind[surface]!);
    const missing = missingFixOf(d, f);
    // Each coedge's p-curve parameters along its use, where it's one piece, and the face's periods: the face API's,
    // asked only where needed, since the face API's first query on a face projects every coedge of it that has no
    // p-curve (the cost the pcurveMissing fixes' switches are for).
    let travel: Map<number, [number, number] | null> | undefined, periods: [number, number] | undefined;
    const travelOf = (c: number) => {
      if (!travel) {
        travel = new Map();
        const pieces = g.facePieces(f);
        if (pieces.status === 'ok') {
          for (let k = 0; k < pieces.coedge.length; k++) {
            const x = pieces.coedge[k]!;
            travel.set(x, travel.has(x) ? null : [pieces.travel[2 * k]!, pieces.travel[2 * k + 1]!]);
          }
        }
      }
      return travel.get(c) ?? undefined;
    };
    const periodsOf = () => {
      if (!periods) {
        const info = g.faceInfo(f);
        periods = info.status === 'ok' ? [info.uPeriod, info.vPeriod] : [0, 0];
      }
      return periods;
    };
    let surfInfo: ReturnType<Geometry['surfaceInfo']> | undefined, closes: [number, number] | undefined;
    // Each direction's period as every consumer of the healed face reads it (fix/domain.ts): the surface's, else the
    // face API's, else the surface's range where it closes in fact at the face's tolerance (asked of the bare
    // surface: the face API can't take every face before healing); NaN where the surface isn't made. Asked only where
    // a point is past a side.
    const readPeriods = (): [number, number] => {
      surfInfo ??= g.surfaceInfo(surface);
      const [pu, pv] = periodsOf(), si = surfInfo;
      const own = [si.uPeriod > 0 ? si.uPeriod : pu, si.vPeriod > 0 ? si.vPeriod : pv];
      if (own[0]! > 0 && own[1]! > 0) return own as [number, number];
      const ft = d.face.tolerance[f]!;
      closes ??= closesInFact(g, surface, Number.isFinite(ft) && ft > tol.part ? ft : tol.part);
      return [own[0]! > 0 ? own[0]! : closes[0], own[1]! > 0 ? own[1]! : closes[1]];
    };
    // A p-curve the pass writes (in its edge's parameter, `range` from the start vertex): its ends through the surface
    // against the edge's vertices go into pcurveEnds' needs, as a kept source p-curve's do, since the healed model
    // stores it and every consumer (healing again from that model among them) takes its ends as the boundary's.
    const written = new Map<number, { curve: Curve2; range: [number, number] }>();
    const wrote = (curve: Curve2, e: number, range: [number, number], c: number, error: number) => {
      written.set(c, { curve, range });
      const on = writtenOn.get(e) ?? writtenOn.set(e, []).get(e)!;
      on.push({ c, surface, curve, error, periods: readPeriods });
      // Its domain bounds the edge's range as a kept p-curve's does, where healing the healed model keeps it as it is
      // (within its edge's tolerance, edgeTolerance growing that to cover `error`, its deviation) and would clamp the
      // range onto it there.
      if (fixes.has('pcurveReparam') && (fixes.has('edgeTolerance') || error <= tol.edge(e))) {
        const [lo, hi] = domainOf(curve), [dl, dh] = domains.get(e) ?? [-Infinity, Infinity];
        domains.set(e, [Math.max(dl, lo), Math.min(dh, hi)]);
        const r0 = Math.min(...range), r1 = Math.max(...range), sl = 1e-9 * (r1 - r0);
        const apart = (x: number, y: number) => x !== y && Math.abs(x - y) <= sl;
        if (apart(r0, lo) || apart(r1, hi)) clampTo.add(e);
      }
      if (!fixes.has('pcurveEnds')) return;
      const a = evalCurve2(curve, range[0]), b = evalCurve2(curve, range[1]);
      if (!a || !b) return;
      // (An end past a side of a periodic direction (read as consumers read it) brought into the domain, as
      // pcurveImage does; not measured where the surface isn't evaluated to tell.)
      surfInfo ??= g.surfaceInfo(surface);
      const si = surfInfo, past = [a, b].some((q) => q[0] < si.u[0] || q[0] > si.u[1] || q[1] < si.v[0]
        || q[1] > si.v[1]);
      const [pu, pv] = past ? readPeriods() : [0, 0];
      if (Number.isNaN(pu) || Number.isNaN(pv)) return;
      const S = g.evalSurface(surface, [a, b].flatMap((q) => [wrapInto(q[0], si.u, pu), wrapInto(q[1], si.v, pv)]),
        0);
      if (S.status !== 'ok' || S.statuses.some((x) => x !== 0)) return;
      [d.edge.start[e]!, d.edge.end[e]!].forEach((v, i) => {
        if (v < 0) return;
        const gap = gapTo(d, v, S.values, i);
        if (gap > endNeedV[v]!) endNeedV[v] = gap;
        if (gap > endNeedE[e]!) endNeedE[e] = gap;
      });
    };
    // Coedge c's p-curve's ends in (u, v) in its use's order (start, end): the one this pass wrote, else the given
    // one's (at its own parameters for the edge's start and end: its range, its finite domain, the face API's
    // travel), unless dropped; else undefined.
    const useEnds = (c: number): [number, number][] | undefined => {
      const w = written.get(c);
      let ends: [number, number][] | undefined;
      if (w) {
        const a = evalCurve2(w.curve, w.range[0]), b = evalCurve2(w.curve, w.range[1]);
        ends = a && b ? [a, b] : undefined;
      } else {
        const pc = d.coedge.pcurve[c]!;
        if (pc < 0 || edit.get('coedge', 'pcurve', c) === -1) return undefined;
        const r0 = d.coedge.range[2 * c]!, r1 = d.coedge.range[2 * c + 1]!, own = g.curveInfo(pc);
        const t = Number.isFinite(r0) && Number.isFinite(r1) ? [r0, r1]
          : Number.isFinite(own.lo) && Number.isFinite(own.hi) ? [own.lo, own.hi] : travelOf(c);
        if (!t) return undefined;
        const G = g.evalCurve(pc, t, 0);
        if (G.status !== 'ok' || G.statuses.some((x) => x !== 0)) return undefined;
        ends = [[G.values[0]!, G.values[1]!], [G.values[3]!, G.values[4]!]];
      }
      return ends && d.coedge.orientation[c] === ORIENTATION.reversed ? [ends[1]!, ends[0]!] : ends;
    };
    // A p-curve made where the source gave none (over `range`), on a face periodic in u or v, moved by whole periods
    // so its use's start meets the end of the use before it in its loop, else its end the start of the use after (a
    // closed curve's ends are a period apart: only the order tells which copy): a projection or a trace lands on the
    // copy its search starts from, which can be a period from its neighbours (trj4_k1_geo-tc-214 #5203's face
    // #5200). A seam's use so takes the side its loop runs along.
    const aligned = (curve: Curve2, c: number, range: [number, number], prev: number, next: number): Curve2 => {
      const [pu, pv] = readPeriods();
      if (!(pu > 0) && !(pv > 0)) return curve;
      const a = evalCurve2(curve, range[0]), b = evalCurve2(curve, range[1]);
      if (!a || !b) return curve;
      const [start, end] = d.coedge.orientation[c] === ORIENTATION.reversed ? [b, a] : [a, b];
      const before = prev !== c ? useEnds(prev) : undefined, after = next !== c ? useEnds(next) : undefined;
      const [x, y] = before ? [start, before[1]!] : after ? [end, after[0]!] : [undefined, undefined];
      if (!x || !y) return curve;
      const whole = (dx: number, p: number) => p > 0 && Number.isFinite(dx) ? p * Math.round(dx / p) : 0;
      const du = whole(y[0] - x[0], pu), dv = whole(y[1] - x[1], pv);
      return du || dv ? shifted(curve, du, dv) ?? curve : curve;
    };
    // A p-curve the pass writes, placed on the surface's domain (fix/domain.ts): poles past a side of a direction that
    // isn't periodic on the face clamped, the 3D move that makes (by the surface's first derivatives over the poles'
    // box) added to what its edge needs. The face's periods asked only where a pole is past a side. `own`: what the
    // curve itself needs of its edge (its fit's error, its deviation), which the edge's tolerance grows to cover in
    // this pass: the move is judged against that too, as healing the healed model again would judge it.
    const placed = (curve: Curve2, c: number, by: HealFix, range: [number, number], own = 0):
      { curve: Curve2; moved: number } => {
      surfInfo ??= g.surfaceInfo(surface);
      const r = placeOn(g, surface, surfInfo, curve, range, readPeriods, PLACE_SAMPLES);
      if (r === 'undecided') undecided.add(coedgeRef(c));
      if (!r || r === 'undecided') return { curve, moved: 0 };
      const { placed: p, moved } = r;
      // A hair past, not a curve elsewhere: within PLACE_AT_MOST of its edge's tolerance (as this pass leaves it).
      if (!(moved <= PLACE_AT_MOST * Math.max(tol.edge(d.coedge.edge[c]!), own))) return { curve, moved: 0 };
      const o = onDomain.get(by) ?? onDomain.set(by, { t: new Tally(), past: 0, moved: 0 }).get(by)!;
      o.t.add(coedgeRef(c)), o.past = Math.max(o.past, p.du, p.dv), o.moved = Math.max(o.moved, moved);
      return { curve: p.curve, moved };
    };
    for (let l = d.face.firstLoop[f]!; l < d.face.firstLoop[f]! + d.face.loopCount[f]!; l++) {
      if (d.loop.kind[l] !== LOOP_KIND.edge) continue;
      const l0 = d.loop.first[l]!, l1 = l0 + d.loop.count[l]!;
      for (let c = l0; c < l1; c++) {
        const before = c === l0 ? l1 - 1 : c - 1, after = c + 1 === l1 ? l0 : c + 1;
        if (++visited % PROGRESS_EVERY === 0) {
          progress({ stage: 'curves', done: visited, total: nc, face: f, coedge: d.coedge.id[c]!,
            edge: d.edge.id[d.coedge.edge[c]!]! });
        }
        const e = d.coedge.edge[c]!, pc = d.coedge.pcurve[c]!;
        if (pc >= 0) record.pcurveFrom[c] = PROVENANCE.given;
        const range = d.edge.curve[e]! >= 0 ? edgeRange(g, e) : undefined;
        if (!range) continue;
        record.ranges[2 * e] = range[0], record.ranges[2 * e + 1] = range[1];
        const newRange = () => {
          if (Number.isNaN(edit.get('edge', 'range', 2 * e))) {
            edit.set('edge', 'range', 2 * e, range[0]), edit.set('edge', 'range', 2 * e + 1, range[1]);
            record.edgeRangeFrom[e] = PROVENANCE.healed;
          }
          if (Number.isFinite(d.coedge.range[2 * c]!)) {
            edit.set('coedge', 'range', 2 * c, range[0]), edit.set('coedge', 'range', 2 * c + 1, range[1]);
          }
        };
        // A projection's parameter onto `range`'s: equal, or a period apart (the face API's edge range may be).
        const onRange = (curve: Curve2, from: [number, number]) => {
          const shift = from[0] - range[0];
          return Math.abs(from[1] - range[1] - shift) <= 1e-9 * Math.max(1, Math.abs(range[1] - range[0]))
            ? reparameterize(curve, 1, shift, range) ?? (shift === 0 ? curve : undefined) : undefined;
        };
        // A coedge left without a p-curve: its curve's distance from the surface is what its edge's tolerance needs,
        // bounded on a grid where it can be, else traced (on a surface whose inversion is closed form, a plane, a
        // cylinder, a cone, a sphere or a torus, that inversion instead: no global search to replace), the trace's
        // p-curve kept where its fit is within the tolerance (grown to cover the curve's own distance where that's
        // past it). `traceable` false: a projection already tried and failed (a pcurveMissing fix's).
        const bare = (traceable = true) => {
          if (!fixes.has('edgeTolerance')) return;
          const tolE = tol.edge(e), curve = d.edge.curve[e]!;
          // First the face API's own projection of the use (made at the edge's tolerance when the face is first
          // asked, and kept): where it finds the curve within the tolerance, the edge needs nothing and the use stays
          // bare, as imported (the healed model stores a p-curve only where healing changes the edge: grown, or the
          // mesher's own projection failing; the pcurveMissing fixes make them all), without the grid or a trace (on
          // a large surface the grid is too coarse to bound a correct curve, and every such use was traced: LMP1's).
          // Not on a closed-form surface, measured exactly. Where that projection measured the curve farther than the
          // tolerance from the surface, the grid's bound (an upper bound on the distance) can't be within it: traced
          // without the grid (building a fine one over a large surface is most of the bound's cost).
          if (!closedForm && traceable) {
            const p = g.projectCoedge(c);
            const within = withinAsProjected(p, tolE);
            if (within !== undefined) return needs(e, within);
            if ('offSurface' in p && p.offSurface > tolE) return needs(e, traced(tolE));
          }
          needs(e, curveOffSurface(g, curve, range, surface, tolE, grids,
            closedForm || !traceable ? undefined : () => traced(tolE), closedForm));
        };
        /** The curve's distance from the surface by the face API's projection, where that's within tolE; else none. */
        const withinAsProjected = (p: ReturnType<Geometry['projectCoedge']>, tolE: number): number | undefined => {
          // (Its fit's error within the edge's tolerance as the pass judges it, which covers the curve's distance from
          // the surface: the face API projects at its own edge tolerance, the same today, so this only guards them
          // drifting apart.)
          return 'pieces' in p && p.status === 'ok' && p.error <= tolE ? p.offSurface : undefined;
        };
        const traced = (tolE: number) => {
          const fine = Math.min(tolE, fitTolerance);
          let tr = tracer.trace(c, fine), at = fine;
          if (fine < tolE && (tr.status !== 'ok' || 'why' in tr.fit || !tr.fit.within)) {
            tr = tracer.trace(c, tolE), at = tolE;
          }
          return keepTrace(tr, at, tolE);
        };
        // A trace's outcome recorded, its p-curve kept where its fit is within: the need it measures.
        const keepTrace = (tr: Trace, at: number, tolE: number) => {
          record.traces.push({ coedge: c, status: TRACE_STATUS[tr.status], tol: at, offSurface: tr.offSurface,
            stopAt: tr.stopAt, stopWhy: tr.stopWhy });
          if (tr.status === 'stopped') {
            stopped.add({ ...coedgeRef(c), at: tr.stopAt, stop: STOP_NAME[tr.stopWhy]! });
          }
          const fit = tr.fit, made = 'why' in fit ? undefined : onRange(fit.curve, fit.range);
          if (!made || 'why' in fit || !fit.within || tr.status !== 'ok') {
            add<TraceWhy>(tracedBare, 'why' in fit ? fit.why : !made ? 'onAnotherRange' : tr.status !== 'ok' ? 'stopped'
              : 'fitShort', c);
            return tr.offSurface;
          }
          const pl = placed(pc < 0 ? aligned(made, c, range, before, after) : made, c, 'edgeTolerance', range,
            Math.max(fit.error, Number.isNaN(tr.offSurface) ? 0 : tr.offSurface));
          edit.set('coedge', 'pcurve', c, pcurveRow(e, surface, pl.curve));
          wrote(pl.curve, e, range, c, fit.error + pl.moved);
          newRange();
          record.pcurveFrom[c] = PROVENANCE.healed;
          record.deviation[c] = fit.error + pl.moved;
          const need = Math.max(fit.error + pl.moved, Number.isNaN(tr.offSurface) ? 0 : tr.offSurface);
          (need > tolE ? tracedGrown : tracedAtTol).add(coedgeRef(c));
          worstTraced = Math.max(worstTraced, need);
          return need;
        };
        // (pcurveTight's faces' bare uses made p-curves as the pcurveMissing fixes make them, within its fit.)
        const tightFit = fixes.has(missing) ? undefined : tight.get(f), by: HealFix = tightFit === undefined ? missing
          : 'pcurveTight';
        if (pc < 0 && !fixes.has(missing) && tightFit === undefined) {
          bare();
          continue;
        }
        // The p-curve's own parameters at the use's ends: the source's range for the use; else the p-curve's finite
        // domain (a B-spline's knots: usually the use's), then the face API's pieces (which can cost the face's
        // projections), a line having no domain to offer.
        const r0 = d.coedge.range[2 * c]!, r1 = d.coedge.range[2 * c + 1]!;
        function* candidates(): Generator<[number, number]> {
          if (Number.isFinite(r0) && Number.isFinite(r1)) return yield [r0, r1];
          const own = g.curveInfo(pc);
          if (Number.isFinite(own.lo) && Number.isFinite(own.hi)) yield [own.lo, own.hi];
          const t = travelOf(c);
          if (t) yield t;
        }
        const ends = () => {
          let last: [number, number] | undefined;
          for (const x of candidates()) last = x;
          return last;
        };
        // A p-curve written in place of the given one, on the copy the given one is on where the face is periodic: the
        // whole periods between the two's ends' midpoints taken off (a projection or a fit lands on the copy its search
        // starts from, a period from its loop's neighbours: bm2_pe_t4-B #877's #193). Not where the given one isn't
        // evaluated at its ends, nor a kind not shifted.
        const copied = (curve: Curve2): Curve2 => {
          const t = pc >= 0 ? ends() : undefined;
          if (!t) return curve;
          const [pu, pv] = readPeriods();
          if (!(pu > 0) && !(pv > 0)) return curve;
          const G = g.evalCurve(pc, t, 0), a = evalCurve2(curve, range[0]), b = evalCurve2(curve, range[1]);
          if (G.status !== 'ok' || G.statuses.some((x) => x !== 0) || !a || !b) return curve;
          const P = G.values;
          const off = (i: number, p: number) => {
            const x = (P[i]! + P[3 + i]! - (a[i]! + b[i]!)) / 2;
            return p > 0 && Number.isFinite(x) ? p * Math.round(x / p) : 0;
          };
          const du = off(0, pu), dv = off(1, pv);
          return du || dv ? shifted(curve, du, dv) ?? curve : curve;
        };
        let m: GivenFit = pc >= 0 ? measureGiven(g, d, c, surface, range, candidates, tol.edge(e), periodsOf)
          : { kind: 'unmeasured' as const, why: 'none' };
        if (m.kind !== 'unmeasured') record.deviation[c] = m.deviation;
        // What the coedge's p-curve needs if it's kept; a fix that changes it says what the new one needs.
        let kept = m.kind === 'unmeasured' ? NaN : m.deviation;
        const keep = () => {
          needs(e, kept);
          if (!fixes.has('pcurveEnds')) return;
          const gaps = givenEndGaps(g, d, c, surface, range, m, ends, periodsOf);
          [d.edge.start[e]!, d.edge.end[e]!].forEach((v, i) => {
            const gap = gaps[i]!;
            if (v < 0 || !(gap >= 0)) return;
            if (gap > endNeedV[v]!) endNeedV[v] = gap;
            if (gap > endNeedE[e]!) endNeedE[e] = gap;
          });
        };
        // A bare use given its p-curve by its surface's pcurveMissing fix (or pcurveTight's): on a plane the
        // curve's image, else a fit. Also a use whose off p-curve replacement drops, where that fix is on, so
        // healing the healed model finds nothing left to make.
        // A p-curve the pass writes is in the parameter of `range`, so the edge gets that range where the source
        // gave none: consumers derive ranges by their own searches, which can differ by a period on a closed curve,
        // and the p-curve would be a period off for them. The use's range, in the p-curve's old parameter, becomes
        // the edge's.
        const make = () => {
          if (onPlane) {
            // pcurveMissingOnPlane: the curve's image by the plane's map, exact (the face API's projection on a plane:
            // the image in the model's form where it has one, else the map, which fix/plane.ts applies; its error the
            // curve's distance from the plane), in the edge's parameter.
            const p = g.projectCoedge(c), q = 'pieces' in p && USABLE_ON_PLANE.has(p.status) && p.pieces.length === 1
              ? p.pieces[0]! : undefined;
            const own = q?.kind ? projected(g, c, p) : undefined;
            const image = own && !('why' in own) ? onRange(own.curve, own.range) ?? { why: 'onAnotherRange' as const }
              : q ? planeImage(d, d.edge.curve[e]!, q.affine) : { why: 'notMade' as const };
            if ('why' in image) {
              add(notMadeOnPlane, image.why, c);
              bare(false);
              return;
            }
            const error = (p as { error: number }).error;
            edit.set('coedge', 'pcurve', c, pcurveRow(e, surface, image)), wrote(image, e, range, c, error);
            newRange();
            record.pcurveFrom[c] = PROVENANCE.healed;
            record.deviation[c] = error;
            needs(e, error);
            worstOnPlane = Math.max(worstOnPlane, error);
            madeOnPlane.add(coedgeRef(c));
            return;
          }
          // Fitted as a trace is, as the mesher projects a use it isn't given (within fitTolerance where that's
          // tighter than the edge's tolerance), valid while within the edge's tolerance (a curve farther than `fine`
          // from its surface still fitted at `fine`, so the p-curve doesn't slide along the surface by up to the
          // edge's tolerance, as a fit at that tolerance can); else at the edge's (the face API's own projection).
          const tolE = tol.edge(e), fine = Math.min(tolE, fitTolerance, tightFit ?? Infinity);
          let p = fine < tolE ? projected(g, c, g.projectCoedge(c, fine, [], tolE)) : undefined;
          if (!p || 'why' in p) p = projected(g, c);
          const curve = 'why' in p ? undefined : onRange(p.curve, p.range);
          if (!curve) {
            add<PcurveWhy>(notMade.get(by) ?? notMade.set(by, new Map()).get(by)!, 'why' in p ? p.why
              : 'onAnotherRange', c);
            bare(false);
            return;
          }
          const pl = placed(aligned(curve, c, range, before, after), c, by, range, p.error);
          const error = p.error + pl.moved;
          edit.set('coedge', 'pcurve', c, pcurveRow(e, surface, pl.curve)), wrote(pl.curve, e, range, c, error);
          newRange();
          record.pcurveFrom[c] = PROVENANCE.healed;
          record.deviation[c] = error;
          needs(e, error);
          const t = made.get(by) ?? made.set(by, { t: new Tally(), worst: 0 }).get(by)!;
          t.worst = Math.max(t.worst, error);
          t.t.add(coedgeRef(c));
        };
        if (pc < 0) {
          make();
          continue;
        }
        // A given p-curve within its edge's tolerance at the curve's parameter or an affine map of it: kept, or
        // rewritten in the curve's parameter (true); else, off, false (replacement's to try).
        const asGiven = (): boolean => {
          // The same parameter, but its domain's end apart from the edge's range's by rounding, either way (vertices
          // a hair off the curve put the range's end past the p-curve's, or short of it): past, evaluation at the
          // range's end is refused as outside the domain, for the face API and every consumer; short, the trims of a
          // trimmed p-curve miss the range, so rule 4 keeps the trim, and which way the rounding falls changes with
          // the file's unit. The domains of the edge's kept p-curves are written onto its range after the loop (a
          // change of at most 1e-9 of its span), any kind of p-curve (a trimmed curve can't take a knot snap).
          if (m.kind === 'same' && fixes.has('pcurveReparam')) {
            const own = g.curveInfo(pc), lo = Math.min(...range), hi = Math.max(...range), sl = 1e-9 * (hi - lo);
            const [dl, dh] = domains.get(e) ?? [-Infinity, Infinity];
            domains.set(e, [Math.max(dl, own.lo), Math.min(dh, own.hi)]);
            const apart = (x: number, y: number) => x !== y && Math.abs(x - y) <= sl;
            if (apart(lo, own.lo) || apart(hi, own.hi)) {
              clampTo.add(e);
              toRange.add(coedgeRef(c));
            }
          }
          if (m.kind === 'affine' && fixes.has('pcurveReparam')) {
            const curve = reparameterized(d, pc, m.a, m.b, range);
            if (curve) {
              const pl = placed(copied(curve), c, 'pcurveReparam', range, m.deviation);
              edit.set('coedge', 'pcurve', c, pcurveRow(e, surface, pl.curve));
              wrote(pl.curve, e, range, c, m.deviation + pl.moved);
              newRange();
              record.pcurveFrom[c] = PROVENANCE.healed;
              reparam.add(coedgeRef(c));
              needs(e, m.deviation + pl.moved);
              return true;
            }
            reparamKind.add(coedgeRef(c));
            // Not representable in the curve's parameter: off for consumers that take it as the curve's.
            return false;
          }
          if (m.kind === 'off') return false;
          // A source's p-curve in the curve's parameter whose ends (or poles) lie past a side of the domain, by its
          // rounding or more: placed on the domain (pcurveEnds'), so the face API and consumers can evaluate its ends.
          if (m.kind === 'same' && fixes.has('pcurveEnds')) {
            const own: Curve2 = { kind: d.curve.kind[pc]!, reals: d.pool.curveReal.subarray(d.curve.real[pc]!),
              ints: d.pool.curveInt.subarray(d.curve.int[pc]!) };
            const pl = placed(own, c, 'pcurveEnds', range, kept);
            if (pl.moved > 0) {
              edit.set('coedge', 'pcurve', c, pcurveRow(e, surface, pl.curve));
              wrote(pl.curve, e, range, c, kept + pl.moved);
              record.pcurveFrom[c] = PROVENANCE.healed;
              record.deviation[c] = kept + pl.moved;
              needs(e, kept + pl.moved);
            }
          }
          keep();
          return true;
        };
        if (asGiven()) continue;
        // An off p-curve kept grows its edge's tolerance (edgeTolerance's) to GROWTH times its deviation at least,
        // and healing the healed model judges it against that: measured again at that tolerance, it's the curve's
        // parameter or an affine map of it there (rewritten in the curve's, as that heal would), or kept as off.
        const keepOff = () => {
          if (m.kind === 'off' && fixes.has('edgeTolerance') && m.deviation >= 0
            && GROWTH * m.deviation > tol.edge(e)) {
            const again = measureGiven(g, d, c, surface, range, candidates, GROWTH * m.deviation, periodsOf, true);
            if (again.kind === 'same' || again.kind === 'affine') {
              m = again, kept = again.deviation, record.deviation[c] = again.deviation;
              if (asGiven()) return;
            }
          }
          keep();
        };
        if (!fixes.has('pcurveReplace')) {
          keepOff();
          continue;
        }
        const given = m.kind === 'off' ? Math.max(m.deviation, Number.isNaN(m.ends) ? 0 : m.ends) : Infinity;
        const r = replacement(g, c, onPlane, given);
        // Where it's kept: an info within smallLimit, else a warning.
        const keptBy = given <= small ? notReplacedSmall : notReplaced;
        if (r.kind === 'none') {
          add(keptBy, r.why, c);
          keepOff();
          continue;
        }
        if (Number.isFinite(given)) worstGiven = Math.max(worstGiven, given);
        worstNew = Math.max(worstNew, r.error);
        record.deviation[c] = r.error;
        if (r.kind === 'drop') {
          edit.set('coedge', 'pcurve', c, -1);
          edit.set('coedge', 'range', 2 * c, NaN), edit.set('coedge', 'range', 2 * c + 1, NaN);
          record.pcurveFrom[c] = PROVENANCE.none;
          dropped.add(coedgeRef(c));
          needs(e, r.error);
          if (fixes.has(missing)) make();
        } else {
          const curve = onRange(r.curve, r.range);
          if (!curve) {
            add(keptBy, 'on another range', c);
            keepOff();
            continue;
          }
          const pl = placed(copied(curve), c, 'pcurveReplace', range, r.error);
          // The given p-curve itself, to rounding (one this fix wrote, where no tolerance grew to cover it): its
          // deviation counts its ends' gaps, the projection's error doesn't, so it would be replaced by itself at
          // every healing.
          if (roundingApart(pl.curve, d, pc)) {
            add(keptBy, 'notNearer', c);
            keepOff();
            continue;
          }
          edit.set('coedge', 'pcurve', c, pcurveRow(e, surface, pl.curve));
          wrote(pl.curve, e, range, c, r.error + pl.moved);
          newRange();
          record.pcurveFrom[c] = PROVENANCE.healed;
          record.deviation[c] = r.error + pl.moved;
          replaced.add(coedgeRef(c));
          needs(e, r.error + pl.moved);
        }
      }
    }
  }
  // The edges whose kept or written p-curves' domains miss their ranges by rounding: each end of the range within
  // 1e-9 of its span of the domains' shared end taken onto it, either way (in the edge's own order, start to end);
  // an end farther off kept.
  for (const e of clampTo) {
    const r0 = edit.get('edge', 'range', 2 * e), r1 = edit.get('edge', 'range', 2 * e + 1);
    const range = Number.isFinite(r0) && Number.isFinite(r1) ? [r0, r1] as [number, number] : edgeRange(g, e);
    const [dl, dh] = domains.get(e)!;
    if (!range) continue;
    const up = range[1] >= range[0], lo0 = Math.min(...range), hi0 = Math.max(...range), sl = 1e-9 * (hi0 - lo0);
    const lo = Math.abs(lo0 - dl) <= sl ? dl : lo0, hi = Math.abs(hi0 - dh) <= sl ? dh : hi0;
    if (!(lo < hi)) continue;
    edit.set('edge', 'range', 2 * e, up ? lo : hi), edit.set('edge', 'range', 2 * e + 1, up ? hi : lo);
    record.edgeRangeFrom[e] = PROVENANCE.healed;
    if (lo === lo0 && hi === hi0) continue;
    // The edge's written p-curves placed again over the range as clamped (a line's end a rounding past its surface's
    // side there where it wasn't over the range before), as healing the result would place them.
    const moved: [number, number] = up ? [lo, hi] : [hi, lo];
    for (const w of writtenOn.get(e) ?? []) {
      const r = placeOn(g, w.surface, g.surfaceInfo(w.surface), w.curve, moved, w.periods, PLACE_SAMPLES);
      if (!r || r === 'undecided' || !(r.moved <= PLACE_AT_MOST * Math.max(tol.edge(e), w.error))) continue;
      edit.set('coedge', 'pcurve', w.c, pcurveRow(e, w.surface, r.placed.curve));
      record.deviation[w.c] = w.error + r.moved;
      needs(e, w.error + r.moved);
      const o = onDomain.get('pcurveReparam')
        ?? onDomain.set('pcurveReparam', { t: new Tally(), past: 0, moved: 0 }).get('pcurveReparam')!;
      o.t.add(coedgeRef(w.c)), o.past = Math.max(o.past, r.placed.du, r.placed.dv);
      o.moved = Math.max(o.moved, r.moved);
    }
  }
  progress({ stage: 'ranges' });
  // vertexTolerance: each edge's curve's ends against its vertices, over the range its p-curves are in.
  const vNeed = new Float64Array(rowCount(d, 'vertex')), vNeedE = new Float64Array(rowCount(d, 'edge'));
  if (fixes.has('vertexTolerance')) {
    for (let e = 0; e < need.length; e++) {
      if (d.edge.curve[e]! < 0) continue;
      const r0 = edit.get('edge', 'range', 2 * e), r1 = edit.get('edge', 'range', 2 * e + 1);
      const range = Number.isFinite(r0) && Number.isFinite(r1) ? [r0, r1] as [number, number] : edgeRange(g, e);
      if (!range) continue;
      const [a, b] = curveEndGaps(g, d, e, range), [s0, s1] = [d.edge.start[e]!, d.edge.end[e]!];
      if (a > vNeed[s0]!) vNeed[s0] = a;
      if (b > vNeed[s1]!) vNeed[s1] = b;
      // The edge's too: the face API and the tessellator judge a vertex's gaps by its edges' tolerances.
      const gap = Math.max(Number.isNaN(a) ? 0 : a, Number.isNaN(b) ? 0 : b);
      if (gap > vNeedE[e]!) vNeedE[e] = gap;
    }
  }
  // The tolerances grown, edges' and vertices', in the part's diagnostics (growth.ts's rule for their severities).
  const growth = new Growth(tol.size, tol.part);
  for (let v = 0; v < vNeed.length; v++) {
    const byV = fixes.has('vertexTolerance') && vNeed[v]! > tol.vertex(v);
    const byEnds = fixes.has('pcurveEnds') && endNeedV[v]! > tol.vertex(v);
    if (!byV && !byEnds) continue;
    const grown = GROWTH * Math.max(byV ? vNeed[v]! : 0, byEnds ? endNeedV[v]! : 0);
    edit.set('vertex', 'tolerance', v, grown);
    growth.add('vertex', d.vertex.id[v]!, tol.vertex(v), grown,
      [...byV ? ['vertexTolerance' as const] : [], ...byEnds ? ['pcurveEnds' as const] : []],
      startFrom(d.vertex.tolerance[v]!, tol.part));
  }
  // edgeTolerance: grown where what's measured is past what the edge is judged by; pcurveEnds' and vertexTolerance's
  // gaps grow the edges at them too, since the face API and the tessellator judge a vertex's gaps by its edges'.
  for (let e = 0; e < need.length; e++) {
    const byE = fixes.has('edgeTolerance') && need[e]! > tol.edge(e);
    const byEnds = fixes.has('pcurveEnds') && endNeedE[e]! > tol.edge(e);
    const byV = fixes.has('vertexTolerance') && vNeedE[e]! > tol.edge(e);
    if (!byE && !byEnds && !byV) continue;
    const grown = GROWTH * Math.max(byE ? need[e]! : 0, byEnds ? endNeedE[e]! : 0, byV ? vNeedE[e]! : 0);
    edit.set('edge', 'tolerance', e, grown);
    growth.add('edge', d.edge.id[e]!, tol.edge(e), grown, [...byE ? ['edgeTolerance' as const] : [],
      ...byV ? ['vertexTolerance' as const] : [], ...byEnds ? ['pcurveEnds' as const] : []],
      startFrom(d.edge.tolerance[e]!, tol.part));
  }
  diagnostics.push(...growth.diagnostics());
  if (tracedAtTol.n || tracedGrown.n) {
    diagnostics.push(coded('warning', 'heal.tracesKept', { count: tracedAtTol.n + tracedGrown.n,
      examples: [...tracedAtTol.ex, ...tracedGrown.ex].slice(0, EXAMPLES), grown: tracedGrown.n, worst: worstTraced }));
  }
  for (const { why, t } of tracedBare.values()) {
    diagnostics.push(coded('warning', 'heal.tracesBare', { count: t.n, examples: [...t.ex], why }));
  }
  if (stopped.n) {
    diagnostics.push(coded('warning', 'heal.tracesStopped', { count: stopped.n, examples: [...stopped.ex] }));
  }
  for (const [fix, { t, worst }] of made) {
    diagnostics.push(coded('warning', 'heal.pcurvesMade', { count: t.n, examples: [...t.ex], fix, worst }));
  }
  for (const [fix, { why, t }] of [...notMade].flatMap(([fix, m]) => [...m.values()].map((w) => [fix, w] as const))) {
    diagnostics.push(coded('warning', 'heal.pcurvesNotMade', { count: t.n, examples: [...t.ex], fix, why }));
  }
  if (madeOnPlane.n) {
    diagnostics.push(coded('warning', 'heal.pcurvesOnPlane', { count: madeOnPlane.n, examples: [...madeOnPlane.ex],
      worst: worstOnPlane }));
  }
  for (const { why, t } of notMadeOnPlane.values()) {
    diagnostics.push(coded('warning', 'heal.pcurvesNotOnPlane', { count: t.n, examples: [...t.ex], why }));
  }
  // An info: the rewrite is exact, the p-curve's image unchanged (any growth is said by growth's own diagnostics).
  if (reparam.n) {
    diagnostics.push(coded('info', 'heal.pcurvesReparam', { count: reparam.n, examples: [...reparam.ex] }));
  }
  // An info: the range moves by rounding alone, far under any tolerance (the smallLimit rule's reason).
  if (toRange.n) {
    diagnostics.push(coded('info', 'heal.pcurvesToRange', { count: toRange.n, examples: [...toRange.ex] }));
  }
  if (undecided.n) {
    diagnostics.push(coded('info', 'heal.pcurvesUndecided', { count: undecided.n, examples: [...undecided.ex] }));
  }
  for (const [by, o] of onDomain) {
    diagnostics.push(coded('warning', 'heal.pcurvesOnDomain', { count: o.t.n, examples: [...o.t.ex], fix: by,
      past: o.past, moved: o.moved }));
  }
  if (reparamKind.n) {
    diagnostics.push(coded('warning', 'heal.pcurvesReparamKind', { count: reparamKind.n,
      examples: [...reparamKind.ex] }));
  }
  if (replaced.n || dropped.n) {
    diagnostics.push(coded('warning', 'heal.pcurvesReplaced', { replaced: replaced.n, dropped: dropped.n, worstGiven,
      worstNew, examples: [...replaced.ex, ...dropped.ex].slice(0, EXAMPLES) }));
  }
  for (const { why, t } of notReplaced.values()) {
    diagnostics.push(coded('warning', 'heal.pcurvesKept', { count: t.n, examples: [...t.ex], why }));
  }
  for (const { why, t } of notReplacedSmall.values()) {
    diagnostics.push(coded('info', 'heal.pcurvesKeptSmall', { count: t.n, examples: [...t.ex], small, why }));
  }
  return record;
}
