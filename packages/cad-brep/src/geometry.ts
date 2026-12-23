// Evaluation of a B-rep's curves and surfaces by Part 42's parameterizations (README.md, "Rules every model keeps"):
// points and first derivatives, natural parameter ranges and periods, and closed-form inverses (a point's parameters)
// for the kinds that have them (the rest are cad-geom's to invert). Built once per row (an evaluator decodes its row)
// and called many times. B-splines by Piegl and Tiller (The NURBS Book, A2.1 and A2.3), rational ones through
// homogeneous coordinates. Where Part 42's parameterization isn't known to us or unused by OCCT, the choice is said: a
// polyline's segment k runs over [k, k + 1] (as OCCT reads it), a composite curve's segment k over [k, k + 1] mapped
// linearly onto the segment's own range, an offset curve is OCCT's (the basis plus d times the unit of tangent x
// reference direction; in 2D of the tangent turned -90 degrees). Swept surfaces with a directrix aren't evaluated.

import type { BrepData } from './data.ts';
import { curve as decodeCurve, surface as decodeSurface } from './decode.ts';
import type { Curve, Placement, Point, Surface } from './types.ts';

/** A point or vector: 2 numbers for p-curves, 3 otherwise. */
export type Vec = number[];

/** A curve's evaluation by its Part 42 parameterization, made once from its row. */
export interface CurveEvaluator {
  /** The curve's dimension: 2 (a p-curve's geometry) or 3. */
  dim: number;
  /** The natural parameter range ([-Infinity, Infinity] for lines, hyperbolas, parabolas, offsets of them). */
  range: [number, number];
  /** The period, for closed conics. */
  period?: number;
  /** The point at parameter `t`. */
  point(t: number): Vec;
  /** The first derivative. */
  d1(t: number): Vec;
  /** A point's parameter on the curve, in closed form (lines and conics); undefined for the rest (cad-geom's
   * Geometry inverts every kind). */
  param(p: Vec): number | undefined;
  /** Knot spans (B-spline curves): the builder's search samples each. */
  spans?: number;
}

/** A surface's evaluation by its Part 42 parameterization, made once from its row. */
export interface SurfaceEvaluator {
  /** The natural parameter ranges: u's. */
  u: [number, number];
  /** v's natural range. */
  v: [number, number];
  /** u's period, where the surface is periodic in u (2 pi for the revolved kinds; an extrusion's from its curve's). */
  uPeriod?: number;
  /** v's period, where the surface is periodic in v (a torus's). */
  vPeriod?: number;
  /** The point at (u, v). */
  point(u: number, v: number): Vec;
  /** The partial derivatives. */
  d1(u: number, v: number): [Vec, Vec];
  /** A point's parameters, in closed form, for planes, cylinders, cones, spheres and tori (and rectangular trims of
   * them); undefined where there's no closed form or the point is on an axis. */
  params?(p: Vec): [number, number] | undefined;
}

const add = (a: Vec, b: Vec) => a.map((x, i) => x + b[i]!);
const sub = (a: Vec, b: Vec) => a.map((x, i) => x - b[i]!);
const scale = (a: Vec, s: number) => a.map((x) => x * s);
const dot = (a: Vec, b: Vec) => a.reduce((s, x, i) => s + x * b[i]!, 0);
/** The cross product of two 3D vectors. */
export const cross = (a: Vec, b: Vec): Vec => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!,
  a[0]! * b[1]! - a[1]! * b[0]!];
const norm = (a: Vec) => Math.hypot(...a);
const unit = (a: Vec) => scale(a, 1 / norm(a));
/** A combination of vectors: sum of c_k v_k. */
const comb = (cs: number[], vs: Vec[]) => {
  const out = new Array<number>(vs[0]!.length).fill(0);
  cs.forEach((c, k) => { for (let i = 0; i < out.length; i++) out[i]! += c * vs[k]![i]!; });
  return out;
};
const TWO_PI = 2 * Math.PI;
const wrap = (a: number) => { const x = a % TWO_PI; return x < 0 ? x + TWO_PI : x; };

/** A placement's axes: x, y and (in 3D) z. */
function axes(p: Placement): { o: Vec; x: Vec; y: Vec; z?: Vec } {
  if (p.axis) return { o: p.origin, x: p.xDir, y: cross(p.axis, p.xDir), z: p.axis };
  return { o: p.origin, x: p.xDir, y: [-p.xDir[1]!, p.xDir[0]!] };
}

// -- B-splines.

/** A knot vector in full, each knot repeated by its multiplicity. */
export function fullKnots(knots: number[], mults: number[]): number[] {
  return knots.flatMap((k, i) => Array<number>(mults[i]!).fill(k));
}

/** The span index for t (Piegl and Tiller A2.1): the last i with U[i] <= t < U[i + 1], clamped to [p, n - 1]. */
function findSpan(n: number, p: number, t: number, U: number[]): number {
  if (t >= U[n]!) return n - 1;
  if (t <= U[p]!) return p;
  let lo = p, hi = n;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (t < U[mid]!) hi = mid;
    else lo = mid;
  }
  return lo;
}

/** The non-zero basis functions at t and their first derivatives (A2.3 with n = 1): [N, N'] of length p + 1. */
function basis(span: number, t: number, p: number, U: number[]): [number[], number[]] {
  const ndu: number[][] = Array.from({ length: p + 1 }, () => new Array<number>(p + 1).fill(0));
  const left = new Array<number>(p + 1).fill(0), right = new Array<number>(p + 1).fill(0);
  ndu[0]![0] = 1;
  for (let j = 1; j <= p; j++) {
    left[j] = t - U[span + 1 - j]!;
    right[j] = U[span + j]! - t;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      ndu[j]![r] = right[r + 1]! + left[j - r]!;
      const temp = ndu[r]![j - 1]! / ndu[j]![r]!;
      ndu[r]![j] = saved + right[r + 1]! * temp;
      saved = left[j - r]! * temp;
    }
    ndu[j]![j] = saved;
  }
  const N = Array.from({ length: p + 1 }, (_, j) => ndu[j]![p]!);
  const D = new Array<number>(p + 1).fill(0);
  if (p > 0) {
    for (let r = 0; r <= p; r++) {
      // d/dt N_{span-p+r,p} = p (N_{span-p+r,p-1} / (U[i+p] - U[i]) - N_{span-p+r+1,p-1} / (U[i+p+1] - U[i+1]))
      let d = 0;
      if (r >= 1) d += ndu[r - 1]![p - 1]! / ndu[p]![r - 1]!;
      if (r <= p - 1) d -= ndu[r]![p - 1]! / ndu[p]![r]!;
      D[r] = p * d;
    }
  }
  return [N, D];
}

/** A B-spline curve's point and derivative, rational or not. */
function bsplineCurve(degree: number, U: number[], poles: Vec[], weights?: number[]) {
  const n = poles.length, p = degree;
  const at = (t: number): [Vec, Vec] => {
    const span = findSpan(n, p, t, U);
    const [N, D] = basis(span, t, p, U);
    const idx = Array.from({ length: p + 1 }, (_, j) => span - p + j);
    if (!weights) return [comb(N, idx.map((i) => poles[i]!)), comb(D, idx.map((i) => poles[i]!))];
    const w = idx.map((i) => weights[i]!);
    const W = dot(N, w), Wd = dot(D, w);
    const A = comb(N.map((x, j) => x * w[j]!), idx.map((i) => poles[i]!));
    const Ad = comb(D.map((x, j) => x * w[j]!), idx.map((i) => poles[i]!));
    const c = scale(A, 1 / W);
    return [c, scale(sub(Ad, scale(c, Wd)), 1 / W)];
  };
  // The point alone, as `at` computes it (the same operations in the same order, so the same numbers) without the
  // derivative or allocations but the result: most of the time of nearest-point searches and sampling.
  const ndu = new Float64Array((p + 1) * (p + 1)), left = new Float64Array(p + 1), right = new Float64Array(p + 1);
  const N = new Float64Array(p + 1);
  const dim = poles[0]?.length ?? 3;
  const point = (t: number): Vec => {
    const span = findSpan(n, p, t, U);
    ndu.fill(0);
    left.fill(0);
    right.fill(0);
    ndu[0] = 1;
    for (let j = 1; j <= p; j++) {
      left[j] = t - U[span + 1 - j]!;
      right[j] = U[span + j]! - t;
      let saved = 0;
      for (let r = 0; r < j; r++) {
        ndu[j * (p + 1) + r] = right[r + 1]! + left[j - r]!;
        const temp = ndu[r * (p + 1) + j - 1]! / ndu[j * (p + 1) + r]!;
        ndu[r * (p + 1) + j] = saved + right[r + 1]! * temp;
        saved = left[j - r]! * temp;
      }
      ndu[j * (p + 1) + j] = saved;
    }
    for (let j = 0; j <= p; j++) N[j] = ndu[j * (p + 1) + p]!;
    const out = new Array<number>(dim).fill(0);
    if (!weights) {
      for (let k = 0; k <= p; k++) {
        const q = poles[span - p + k]!;
        for (let i = 0; i < dim; i++) out[i]! += N[k]! * q[i]!;
      }
      return out;
    }
    let W = 0;
    for (let k = 0; k <= p; k++) W = W + N[k]! * weights[span - p + k]!;
    for (let k = 0; k <= p; k++) {
      const q = poles[span - p + k]!, c = N[k]! * weights[span - p + k]!;
      for (let i = 0; i < dim; i++) out[i]! += c * q[i]!;
    }
    const inv = 1 / W;
    for (let i = 0; i < dim; i++) out[i] = out[i]! * inv;
    return out;
  };
  return { range: [U[p]!, U[n]!] as [number, number], at, point };
}

// -- The builder's parameters (an edge's vertex on a closed B-spline, a trim given by a point).

/** Where the part states no uncertainty: how near a point must be to a curve to be on it, for paramOf, in mm. */
export const PARAM_TOLERANCE = 1e-6;

/** A point within tolerance of a curve at two separate parameters: which of them a source meant can't be told. */
export interface Ambiguous {
  /** The two parameters. */
  ambiguous: [number, number];
}

/**
 * A point's parameter on a curve, for the builder: the curve's closed form where it has one, else sampledParam over
 * its finite range (32 samples a knot span, at least 256); Ambiguous where the curve passes within `tol` of the point
 * twice; undefined where neither applies (an unbounded curve without a closed form).
 */
export function paramOf(c: CurveEvaluator, p: Vec, tol: number): number | Ambiguous | undefined {
  const t = c.param(p);
  if (t !== undefined) return t;
  if (!Number.isFinite(c.range[0]) || !Number.isFinite(c.range[1])) return undefined;
  return sampledParam(c, p, c.range, tol, Math.max(256, 32 * (c.spans ?? 0)));
}

/**
 * Nearest-point search on a curve over a finite range: dense samples, then bisection on the derivative of the squared
 * distance around each of the best few local minima among them (a curve can come back near itself), the nearest kept.
 * Where another of those minima, more than a sample's spacing away, is within `tol` of the point as well as the
 * nearest, Ambiguous (but not a closed curve's two ends where they meet: one point, its junction, which callers place
 * by the edge's sense). Sampled, so it can miss a minimum narrower than its spacing, and so an ambiguity there.
 */
function sampledParam(c: Pick<CurveEvaluator, 'point' | 'd1'>, p: Vec, range: [number, number], tol: number,
  samples: number): number | Ambiguous {
  const [a, b] = range, h = (b - a) / samples;
  const ts = Array.from({ length: samples + 1 }, (_, k) => a + (b - a) * k / samples);
  const ds = ts.map((t) => norm(sub(c.point(t), p)));
  const minima = ts.map((_, k) => k).filter((k) => (k === 0 || ds[k]! <= ds[k - 1]!) && (k === samples
    || ds[k]! <= ds[k + 1]!)).sort((i, j) => ds[i]! - ds[j]!).slice(0, 4);
  const g = (t: number) => dot(sub(c.point(t), p), c.d1(t));
  const found: [number, number][] = [];
  for (const k of minima) {
    let lo = Math.max(a, ts[k]! - h), hi = Math.min(b, ts[k]! + h);
    let t = ts[k]!;
    if (g(lo) <= 0 && g(hi) >= 0) {
      for (let i = 0; i < 60 && hi - lo > 1e-15 * Math.max(1, Math.abs(hi)); i++) {
        const m = (lo + hi) / 2;
        if (g(m) < 0) lo = m;
        else hi = m;
      }
      t = (lo + hi) / 2;
    }
    found.push([t, norm(sub(c.point(t), p))]);
  }
  // (The best sample itself unless a refinement is strictly nearer: a sample on the point stays exact.)
  let best: [number, number] = [ts[minima[0]!]!, ds[minima[0]!]!];
  for (const f of found) if (f[1] < best[1]) best = f;
  if (best[1] > tol) return best[0];
  const end = (t: number) => (Math.abs(t - a) <= h ? a : Math.abs(t - b) <= h ? b : undefined);
  const meet = norm(sub(c.point(a), c.point(b))) <= tol;
  for (const [t, d] of found) {
    if (d > tol || Math.abs(t - best[0]) <= h) continue;
    const e0 = end(best[0]), e1 = end(t);
    if (meet && e0 !== undefined && e1 !== undefined && e0 !== e1) continue;
    return { ambiguous: best[0] <= t ? [best[0], t] : [t, best[0]] };
  }
  return best[0];
}

// -- Curves.

/** An evaluator for curve row `i`, or undefined where the curve can't be evaluated (unbounded composite segments,
 * missing rows). */
export function curveEvaluator(d: BrepData, i: number, cache = new Map<number, CurveEvaluator | undefined>()):
  CurveEvaluator | undefined {
  if (cache.has(i)) return cache.get(i);
  cache.set(i, undefined); // a cycle ends here
  const u = d.part.uncertainty[0]!;
  const e = curveEvaluatorOf(decodeCurve(d, i), (j) => curveEvaluator(d, j, cache),
    Number.isFinite(u) ? u : PARAM_TOLERANCE);
  cache.set(i, e);
  return e;
}

/**
 * An evaluator for a curve given as its object, `resolve` giving the evaluators of the rows it refers to (a trimmed
 * curve's basis, a composite's segments): for curves not yet in a buffer (an importer's). A trim given by a point is
 * placed by paramOf within `tolerance` (the part's uncertainty); where that's ambiguous, the curve is its basis
 * untrimmed (the builder says so: brep.trimAmbiguous).
 */
export function curveEvaluatorOf(c: Curve, resolve: (row: number) => CurveEvaluator | undefined,
  tolerance = PARAM_TOLERANCE): CurveEvaluator | undefined {
  const finite = (e: Omit<CurveEvaluator, 'param'> & { param?: CurveEvaluator['param'] }): CurveEvaluator => ({
    ...e, param: e.param ?? (() => undefined),
  });
  switch (c.kind) {
    case 'line': {
      const v = scale(c.direction, c.magnitude);
      return finite({ dim: c.point.length, range: [-Infinity, Infinity], point: (t) => add(c.point, scale(v, t)),
        d1: () => v, param: (p) => dot(sub(p, c.point), c.direction) / c.magnitude });
    }
    case 'circle': case 'ellipse': {
      const { o, x, y } = axes(c.position);
      const a = c.kind === 'circle' ? c.radius : c.semiAxis1, b = c.kind === 'circle' ? c.radius : c.semiAxis2;
      return finite({ dim: o.length, range: [0, TWO_PI], period: TWO_PI,
        point: (t) => add(o, add(scale(x, a * Math.cos(t)), scale(y, b * Math.sin(t)))),
        d1: (t) => add(scale(x, -a * Math.sin(t)), scale(y, b * Math.cos(t))),
        param: (p) => { const q = sub(p, o); return wrap(Math.atan2(dot(q, y) / b, dot(q, x) / a)); } });
    }
    case 'hyperbola': {
      const { o, x, y } = axes(c.position), a = c.semiAxis, b = c.semiImagAxis;
      return finite({ dim: o.length, range: [-Infinity, Infinity],
        point: (t) => add(o, add(scale(x, a * Math.cosh(t)), scale(y, b * Math.sinh(t)))),
        d1: (t) => add(scale(x, a * Math.sinh(t)), scale(y, b * Math.cosh(t))),
        param: (p) => Math.asinh(dot(sub(p, o), y) / b) });
    }
    case 'parabola': {
      const { o, x, y } = axes(c.position), f = c.focalDist;
      return finite({ dim: o.length, range: [-Infinity, Infinity],
        point: (t) => add(o, scale(add(scale(x, t * t), scale(y, 2 * t)), f)),
        d1: (t) => scale(add(scale(x, 2 * t), scale(y, 2)), f),
        param: (p) => dot(sub(p, o), y) / (2 * f) });
    }
    case 'bspline': {
      const s = bsplineCurve(c.degree, fullKnots(c.knots, c.multiplicities), c.poles, c.weights);
      return { dim: c.poles[0]!.length, range: s.range, point: s.point, d1: (t: number) => s.at(t)[1],
        param: () => undefined, spans: c.knots.length - 1 };
    }
    case 'polyline': {
      const P = c.points, n = P.length;
      const seg = (t: number) => Math.min(Math.max(Math.floor(t), 0), n - 2);
      return finite({ dim: P[0]!.length, range: [0, n - 1],
        point: (t) => { const k = seg(t); return add(P[k]!, scale(sub(P[k + 1]!, P[k]!), t - k)); },
        d1: (t) => { const k = seg(t); return sub(P[k + 1]!, P[k]!); } });
    }
    case 'trimmed': {
      const b = resolve(c.basis);
      if (!b) return undefined;
      const at = (x: typeof c.trim1) => {
        const t = x.parameter ?? (x.point ? paramOf(b, x.point, tolerance) : undefined);
        return typeof t === 'number' ? t : undefined;
      };
      const t1 = at(c.trim1);
      let t2 = at(c.trim2);
      if (t1 === undefined || t2 === undefined) return { ...b };
      // On a closed curve, the trim runs from t1 to t2 in the curve's sense if `sense`, else against it.
      if (b.period) {
        if (c.sense && t2 <= t1) t2 += b.period;
        if (!c.sense && t2 >= t1) t2 -= b.period;
      }
      return { ...b, range: t1 <= t2 ? [t1, t2] : [t2, t1] };
    }
    case 'composite': {
      const segs = c.segments.map((s) => ({ s, e: resolve(s.curve) }));
      if (segs.some(({ e }) => !e || !Number.isFinite(e.range[0]) || !Number.isFinite(e.range[1]))) return undefined;
      const n = segs.length;
      const local = (t: number) => {
        const k = Math.min(Math.max(Math.floor(t), 0), n - 1), { s, e } = segs[k]!, [a, b] = e!.range;
        const f = t - k, len = b - a;
        return { e: e!, u: s.sameSense ? a + f * len : b - f * len, k: s.sameSense ? len : -len };
      };
      return finite({ dim: segs[0]!.e!.dim, range: [0, n], point: (t) => { const l = local(t); return l.e.point(l.u); },
        d1: (t) => { const l = local(t); return scale(l.e.d1(l.u), l.k); } });
    }
    case 'offset': {
      const b = resolve(c.basis);
      if (!b) return undefined;
      const dir = (t: number) => {
        const tan = b.d1(t);
        return unit(b.dim === 3 ? cross(tan, c.refDirection!) : [tan[1]!, -tan[0]!]);
      };
      const point = (t: number) => add(b.point(t), scale(dir(t), c.distance));
      const h = 1e-7;
      return finite({ dim: b.dim, range: b.range, ...(b.period ? { period: b.period } : {}), point,
        d1: (t) => scale(sub(point(t + h), point(t - h)), 1 / (2 * h)) });
    }
  }
}

// -- Surfaces.

/**
 * An evaluator for surface row `i`, or undefined where the surface can't be evaluated (swept surfaces with a
 * directrix, a basis or curve that doesn't evaluate). `cache` and `curves` hold the evaluators made, by row, for
 * calls on the same model to share.
 */
export function surfaceEvaluator(d: BrepData, i: number, cache = new Map<number, SurfaceEvaluator | undefined>(),
  curves = new Map<number, CurveEvaluator | undefined>()): SurfaceEvaluator | undefined {
  if (cache.has(i)) return cache.get(i);
  cache.set(i, undefined);
  const e = makeSurface(d, decodeSurface(d, i), cache, curves);
  cache.set(i, e);
  return e;
}

function makeSurface(d: BrepData, s: Surface, cache: Map<number, SurfaceEvaluator | undefined>,
  curves: Map<number, CurveEvaluator | undefined>): SurfaceEvaluator | undefined {
  const inf: [number, number] = [-Infinity, Infinity];
  switch (s.kind) {
    case 'plane': {
      const { o, x, y } = axes(s.position);
      return { u: inf, v: inf, point: (u, v) => add(o, add(scale(x, u), scale(y, v))), d1: () => [x, y],
        params: (p) => { const q = sub(p, o); return [dot(q, x), dot(q, y)]; } };
    }
    case 'cylinder': case 'cone': {
      const { o, x, y, z } = axes(s.position);
      const R = s.radius, k = s.kind === 'cone' ? Math.tan(s.semiAngle) : 0;
      const ring = (u: number) => add(scale(x, Math.cos(u)), scale(y, Math.sin(u)));
      return { u: [0, TWO_PI], v: inf, uPeriod: TWO_PI,
        point: (u, v) => add(o, add(scale(ring(u), R + v * k), scale(z!, v))),
        d1: (u, v) => [scale(add(scale(x, -Math.sin(u)), scale(y, Math.cos(u))), R + v * k),
          add(scale(ring(u), k), z!)],
        params: (p) => {
          const q = sub(p, o), v = dot(q, z!), qx = dot(q, x), qy = dot(q, y);
          if (Math.hypot(qx, qy) <= 1e-12 * Math.max(1, R)) return undefined;
          // Past a cone's apex the radius R + v tan(a) is negative: the point is reached from across the axis.
          return [wrap(Math.atan2(qy, qx) + (R + v * k < 0 ? Math.PI : 0)), v];
        } };
    }
    case 'sphere': {
      const { o, x, y, z } = axes(s.position), R = s.radius;
      return { u: [0, TWO_PI], v: [-Math.PI / 2, Math.PI / 2], uPeriod: TWO_PI,
        point: (u, v) => add(o, scale(add(scale(add(scale(x, Math.cos(u)), scale(y, Math.sin(u))), Math.cos(v)),
          scale(z!, Math.sin(v))), R)),
        d1: (u, v) => [scale(add(scale(x, -Math.sin(u)), scale(y, Math.cos(u))), R * Math.cos(v)),
          scale(add(scale(add(scale(x, Math.cos(u)), scale(y, Math.sin(u))), -Math.sin(v)), scale(z!, Math.cos(v))),
            R)],
        params: (p) => {
          const q = sub(p, o), qx = dot(q, x), qy = dot(q, y), rho = Math.hypot(qx, qy);
          return rho <= 1e-12 * R ? undefined : [wrap(Math.atan2(qy, qx)), Math.atan2(dot(q, z!), rho)];
        } };
    }
    case 'torus': {
      const { o, x, y, z } = axes(s.position), R = s.majorRadius, r = s.minorRadius;
      const ring = (u: number) => add(scale(x, Math.cos(u)), scale(y, Math.sin(u)));
      return { u: [0, TWO_PI], v: [0, TWO_PI], uPeriod: TWO_PI, vPeriod: TWO_PI,
        point: (u, v) => add(o, add(scale(ring(u), R + r * Math.cos(v)), scale(z!, r * Math.sin(v)))),
        d1: (u, v) => [scale(add(scale(x, -Math.sin(u)), scale(y, Math.cos(u))), R + r * Math.cos(v)),
          add(scale(ring(u), -r * Math.sin(v)), scale(z!, r * Math.cos(v)))],
        params: (p) => {
          const q = sub(p, o), qx = dot(q, x), qy = dot(q, y), rho = Math.hypot(qx, qy);
          if (rho <= 1e-12 * Math.max(1, R)) return undefined;
          // Inside a spindle torus (minor radius over major) a point is reached from the far side of the axis, R + r
          // cos v negative: the branch whose tube circle the point is on.
          const qz = dot(q, z!), u = Math.atan2(qy, qx);
          if (Math.abs(Math.hypot(-rho - R, qz) - r) < Math.abs(Math.hypot(rho - R, qz) - r)) {
            return [wrap(u + Math.PI), wrap(Math.atan2(qz, -rho - R))];
          }
          return [wrap(u), wrap(Math.atan2(qz, rho - R))];
        } };
    }
    case 'bspline': {
      const U = fullKnots(s.uKnots, s.uMultiplicities), V = fullKnots(s.vKnots, s.vMultiplicities);
      const nu = s.poles.length, nv = s.poles[0]!.length, p = s.uDegree, q = s.vDegree;
      const at = (u: number, v: number): [Vec, Vec, Vec] => {
        const su = findSpan(nu, p, u, U), sv = findSpan(nv, q, v, V);
        const [Nu, Du] = basis(su, u, p, U), [Nv, Dv] = basis(sv, v, q, V);
        let A = [0, 0, 0], Au = [0, 0, 0], Av = [0, 0, 0], W = 0, Wu = 0, Wv = 0;
        for (let a = 0; a <= p; a++) for (let b = 0; b <= q; b++) {
          const i = su - p + a, j = sv - q + b, w = s.weights ? s.weights[i]![j]! : 1, P = s.poles[i]![j]!;
          const f = Nu[a]! * Nv[b]! * w, fu = Du[a]! * Nv[b]! * w, fv = Nu[a]! * Dv[b]! * w;
          A = add(A, scale(P, f)); Au = add(Au, scale(P, fu)); Av = add(Av, scale(P, fv));
          W += f; Wu += fu; Wv += fv;
        }
        const c = scale(A, 1 / W);
        return [c, scale(sub(Au, scale(c, Wu)), 1 / W), scale(sub(Av, scale(c, Wv)), 1 / W)];
      };
      return { u: [U[p]!, U[nu]!], v: [V[q]!, V[nv]!],
        point: (u, v) => at(u, v)[0],
        d1: (u, v) => { const r = at(u, v); return [r[1], r[2]]; } };
    }
    case 'extrusion': {
      const c = curveEvaluator(d, s.curve, curves);
      if (!c) return undefined;
      const V = scale(s.direction, s.magnitude);
      return { u: c.range, v: inf, ...(c.period ? { uPeriod: c.period } : {}),
        point: (u, v) => add(c.point(u), scale(V, v)), d1: (u) => [c.d1(u), V] };
    }
    case 'revolution': {
      const c = curveEvaluator(d, s.curve, curves);
      if (!c) return undefined;
      const A = s.axisOrigin, a = s.axisDirection;
      // Rodrigues: q turned by u about the axis, and the derivative of that in u.
      const turn = (q: Vec, u: number) => add(add(scale(q, Math.cos(u)), scale(cross(a, q), Math.sin(u))),
        scale(a, dot(a, q) * (1 - Math.cos(u))));
      const dturn = (q: Vec, u: number) => add(add(scale(q, -Math.sin(u)), scale(cross(a, q), Math.cos(u))),
        scale(a, dot(a, q) * Math.sin(u)));
      return { u: [0, TWO_PI], v: c.range, uPeriod: TWO_PI, point: (u, v) => add(A, turn(sub(c.point(v), A), u)),
        d1: (u, v) => [dturn(sub(c.point(v), A), u), turn(c.d1(v), u)] };
    }
    case 'offset': {
      const b = surfaceEvaluator(d, s.basis, cache, curves);
      if (!b) return undefined;
      const point = (u: number, v: number) => {
        const [su, sv] = b.d1(u, v);
        return add(b.point(u, v), scale(unit(cross(su, sv)), s.distance));
      };
      const h = 1e-7;
      return { ...b, point, d1: (u, v) => [scale(sub(point(u + h, v), point(u - h, v)), 1 / (2 * h)),
        scale(sub(point(u, v + h), point(u, v - h)), 1 / (2 * h))],
      params: undefined };
    }
    case 'rectangularTrimmed': {
      const b = surfaceEvaluator(d, s.basis, cache, curves);
      if (!b) return undefined;
      const [u1, u2] = s.u1 <= s.u2 ? [s.u1, s.u2] : [s.u2, s.u1];
      const [v1, v2] = s.v1 <= s.v2 ? [s.v1, s.v2] : [s.v2, s.v1];
      return { ...b, u: [u1, u2], v: [v1, v2] };
    }
    case 'curveSwept': case 'fixedReferenceSwept': return undefined;
  }
}

/** A surface's unit normal at (u, v) as Part 42 orients it (S_u x S_v), or undefined where it vanishes. */
export function normalAt(s: SurfaceEvaluator, u: number, v: number): Vec | undefined {
  const [su, sv] = s.d1(u, v), n = cross(su, sv), l = norm(n);
  return l > 0 ? scale(n, 1 / l) : undefined;
}

/**
 * An edge between two vertices on a curve that closes without a period (closesAt): its parameters at start and end
 * (its `range` where given, else its vertices'), an end at the junction (its parameter one of the curve's ends, or its
 * vertex within the closing distance of them) taken as the end of the curve that runs the edge the way `sameSense`
 * says; and where the edge still runs across the junction, `split`: the parameters it
 * reaches the junction at and leaves it from (the curve's end and start, or start and end against the curve), and the
 * point there, between the curve's two ends. Undefined where the curve doesn't close so, or a parameter is missing.
 * An edge with one vertex (`oneVertex`, `start` its point) and no range runs a whole turn from its vertex: where the
 * vertex is on the curve (within the closing distance) but off the junction, across it, its range the vertex's
 * parameter at both ends; else (at the junction: the whole curve) undefined. A vertex's parameter is paramOf's
 * within the closing distance; where that's ambiguous (the curve passes the vertex twice), `ambiguous` and the
 * vertex's point, the edge left as it is (the builder says so: brep.edgeEndAmbiguous).
 */
export function acrossJunction(c: CurveEvaluator, range: readonly [number, number] | undefined, start: Point,
  end: Point, sameSense: boolean, given: readonly number[], oneVertex = false):
  { range: [number, number]; split?: { at: [number, number]; point: Point; gap: number } }
  | Ambiguous & { at: Point } | undefined {
  const closed = closesAt(c, given);
  if (!closed) return undefined;
  const [lo, hi] = c.range, { a, b, tol } = closed;
  const near = (q: Point) => norm(sub(q, a)) <= tol || norm(sub(q, b)) <= tol;
  const split = { at: (sameSense ? [hi, lo] : [lo, hi]) as [number, number], point: a.map((x, i) => (x + b[i]!) / 2),
    gap: norm(sub(a, b)) };
  if (oneVertex) {
    if (range && (Number.isFinite(range[0]) || Number.isFinite(range[1])) || near(start)) return undefined;
    const t = paramOf(c, start, tol);
    if (typeof t === 'object') return { ...t, at: start };
    if (t === undefined || !(t > lo && t < hi) || !(norm(sub(c.point(t), start)) <= tol)) return undefined;
    return { range: [t, t], split };
  }
  const hasRange = range && Number.isFinite(range[0]) && Number.isFinite(range[1]);
  const ps = hasRange ? range[0] : paramOf(c, start, tol), pe = hasRange ? range[1] : paramOf(c, end, tol);
  if (typeof ps === 'object') return { ...ps, at: start };
  if (typeof pe === 'object') return { ...pe, at: end };
  let ts = ps, te = pe;
  const startAt = ts === lo || ts === hi || near(start), endAt = te === lo || te === hi || near(end);
  if (ts === undefined || te === undefined) return undefined;
  if (sameSense ? te < ts : te > ts) {
    if (endAt) te = sameSense ? hi : lo;
    else if (startAt) ts = sameSense ? lo : hi;
  }
  if (!(sameSense ? te < ts : te > ts)) return { range: [ts, te] };
  return { range: [ts, te], split };
}

/** A curve's ends closer than this, relative to its size, close it where no tolerance is given (or this is larger). */
const CLOSED = 1e-9;

/**
 * Where a curve with a finite range and no period closes (a closed B-spline): its ends' points and the distance
 * within which they're one, the largest of `given` (the part's uncertainty, the vertices' tolerances: the distance
 * within which the source makes points one, bug25166_piston.stp's ends 6.6e-4 apart, uncertainty 1e-3) and CLOSED
 * of its size; undefined where it doesn't close so, or has a period.
 */
export function closesAt(c: CurveEvaluator, given: readonly number[]): { a: Point; b: Point; tol: number } | undefined {
  if (c.period || !Number.isFinite(c.range[0]) || !Number.isFinite(c.range[1])) return undefined;
  const [lo, hi] = c.range, a = c.point(lo), b = c.point(hi);
  const at = (f: number) => c.point(lo + f * (hi - lo));
  const size = Math.max(...[0.25, 0.5, 0.75].map((f) => norm(sub(at(f), a))));
  const tol = Math.max(CLOSED * size, ...given.filter(Number.isFinite));
  return norm(sub(a, b)) <= tol ? { a, b, tol } : undefined;
}
