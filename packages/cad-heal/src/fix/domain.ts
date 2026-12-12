// P-curves kept on their surface's domain: a fitted p-curve (a projection's, a trace's) can overshoot a side of a
// direction that isn't periodic (an end a hair past the iso-line it runs along or ends on), and a source's line can
// end past one by its rounding; evaluation there is refused as outside the domain, by the face API, whose use's ends
// then don't reach their vertices ("a p-curve's range off its domain"), and by every consumer. A B-spline's poles are
// clamped into the domain there; a line is passed through its ends clamped (at the edge's range, its parameter). The
// caller measures the move on the surface (curves.ts), which its edge's tolerance then covers. Other kinds (conics)
// are left. A direction the surface closes in fact (closesInFact) is periodic to every consumer of the healed face,
// so it's not a side to clamp to: a clamped curve there, read wrapped, lies elsewhere.

import { CURVE_KIND } from '@ncotb/cad-brep';
import type { Geometry, SurfaceInfo } from '@ncotb/cad-geom';
import type { Curve2 } from '../edit.ts';
import { spaced } from '../measure.ts';

/** cad-geom's closeInFact (surface_closed.cpp), which the face API applies at the face's tolerance: a direction with a
 * finite range closes where its two ends are one curve within tol at 9 points of the other range (of [-1, 1] where
 * that's infinite), and the surface is at least ACROSS x tol across it along one of those (64 steps). */
const ACROSS = 10, ACROSS_STEPS = 64;

/** Per direction (u, v) of surface row `surface` (its info `si`), its period as a consumer of a face at `tol` reads
 * it: the surface's own, else its range where it closes in fact, else 0; NaN where the surface isn't evaluated. */
export function closesInFact(g: Geometry, surface: number, si: SurfaceInfo, tol: number): [number, number] {
  const window = (r: [number, number]): [number, number] =>
    Number.isFinite(r[0]) && Number.isFinite(r[1]) ? r : [Math.max(r[0], -1), Math.min(r[1], 1)];
  const period = (isU: boolean) => {
    const own = isU ? si.uPeriod : si.vPeriod, r: [number, number] = isU ? si.u : si.v;
    if (own > 0) return own;
    if (!(Number.isFinite(r[0]) && Number.isFinite(r[1]))) return 0;
    const ys = spaced(...window(isU ? si.v : si.u), 9), xs = spaced(r[0], r[1], ACROSS_STEPS + 1), uv: number[] = [];
    for (const y of ys) for (const x of xs) uv.push(...(isU ? [x, y] : [y, x]));
    const S = g.evalSurface(surface, uv, 0);
    if (S.status !== 'ok' || S.statuses.some((x) => x !== 0)) return NaN;
    const P = S.values, at = (k: number, j: number) => 3 * (k * (ACROSS_STEPS + 1) + j);
    const dist = (i: number, j: number) => Math.hypot(P[i]! - P[j]!, P[i + 1]! - P[j + 1]!, P[i + 2]! - P[j + 2]!);
    let across = 0;
    for (let k = 0; k < ys.length; k++) {
      if (!(dist(at(k, 0), at(k, ACROSS_STEPS)) <= tol)) return 0;
      let len = 0;
      for (let j = 1; j <= ACROSS_STEPS; j++) len += dist(at(k, j - 1), at(k, j));
      across = Math.max(across, len);
    }
    return across >= ACROSS * tol ? r[1] - r[0] : 0;
  };
  return [period(true), period(false)];
}

/** x brought into [lo, lo + period) where period > 0 and x is outside [lo, hi]. */
export const wrapInto = (x: number, [lo, hi]: [number, number], period: number) =>
  period > 0 && (x < lo || x > hi) ? x - period * Math.floor((x - lo) / period) : x;

/** A 2D curve placed on [u0, u1] x [v0, v1] (a side left open where its bound isn't finite). */
export interface Placed {
  curve: Curve2;
  /** The largest pole's (or end's) move in u and in v (0, 0 where nothing moved). */
  du: number;
  dv: number;
}

/** The points that bound curve c over `range` (a B-spline's poles; a line's ends there, given a finite range). */
export function hullOf(c: Curve2, range?: [number, number]): [number, number][] {
  if (c.kind === CURVE_KIND.bspline) {
    const n = c.ints[1]!, nk = c.ints[2]!;
    return Array.from({ length: n }, (_, j) => [c.reals[nk + 2 * j]!, c.reals[nk + 2 * j + 1]!]);
  }
  if (c.kind === CURVE_KIND.line && range && Number.isFinite(range[0]) && Number.isFinite(range[1])) {
    const [px, py, dx, dy, m] = [c.reals[0]!, c.reals[1]!, c.reals[2]!, c.reals[3]!, c.reals[4]!];
    return range.map((t) => [px + t * m * dx, py + t * m * dy]);
  }
  return [];
}

/** How far curve c's hull lies outside [u0, u1] and [v0, v1], per direction (0 inside, or a kind not handled). */
export function overshoot(c: Curve2, u: [number, number], v: [number, number], range?: [number, number]):
  [number, number] {
  let ou = 0, ov = 0;
  for (const [x, y] of hullOf(c, range)) {
    ou = Math.max(ou, u[0] - x, x - u[1]), ov = Math.max(ov, v[0] - y, y - v[1]);
  }
  return [ou, ov];
}

/** c placed in the box in the directions `clampU`, `clampV` (a line over `range`, its parameter). */
export function intoDomain(c: Curve2, u: [number, number], v: [number, number], clampU: boolean, clampV: boolean,
  range?: [number, number]): Placed {
  const pts = hullOf(c, range);
  if (!pts.length || (!clampU && !clampV)) return { curve: c, du: 0, dv: 0 };
  let du = 0, dv = 0;
  const moved = pts.map(([x, y]) => {
    const x2 = clampU ? Math.min(Math.max(x, u[0]), u[1]) : x, y2 = clampV ? Math.min(Math.max(y, v[0]), v[1]) : y;
    du = Math.max(du, Math.abs(x2 - x)), dv = Math.max(dv, Math.abs(y2 - y));
    return [x2, y2] as [number, number];
  });
  if (c.kind === CURVE_KIND.line) {
    // Through the ends moved, in the same parameter: p(t) = P + t m D.
    const [t0, t1] = range!, [a, b] = moved as [[number, number], [number, number]];
    const vx = (b[0] - a[0]) / (t1 - t0), vy = (b[1] - a[1]) / (t1 - t0), m = Math.hypot(vx, vy);
    if (!(m > 0)) return { curve: c, du: 0, dv: 0 };
    return { curve: { kind: c.kind, reals: [a[0] - t0 * vx, a[1] - t0 * vy, vx / m, vy / m, m], ints: [] }, du, dv };
  }
  // A B-spline's own reals only (a view of a model's pool runs on past them): knots, poles, weights.
  const n = c.ints[1]!, nk = c.ints[2]!, rational = c.ints[3]! !== 0, ni = 7 + nk;
  const reals = Array.from({ length: nk + 2 * n + (rational ? n : 0) }, (_, j) => c.reals[j]!);
  moved.forEach(([x, y], j) => { reals[nk + 2 * j] = x, reals[nk + 2 * j + 1] = y; });
  return { curve: { kind: c.kind, reals, ints: Array.from({ length: ni }, (_, j) => c.ints[j]!) }, du, dv };
}

/**
 * Curve c, a p-curve written on surface row `surface` (its info `si`) over `range` (its edge's parameter), placed on
 * the domain as every consumer of the face reads it: a direction past a side by more than rounding clamped unless
 * periodic (`periods()`: each direction's period as consumers read it, NaN where that isn't told; asked only where c
 * is past a side), and the move on the surface (the periodic directions wrapped, an evaluation past a side clamped
 * onto it, as consumers read it), sampled at `samples` points of the range. Undefined where nothing moves (or c isn't
 * evaluated); 'undecided' where c is past a side of a direction whose period isn't told: a clamp there could put the
 * curve elsewhere on a face read as periodic.
 */
export function placeOn(g: Geometry, surface: number, si: SurfaceInfo, c: Curve2, range: [number, number],
  periods: () => [number, number], samples: number): { placed: Placed; moved: number } | 'undecided' | undefined {
  const u: [number, number] = [si.u[0], si.u[1]], v: [number, number] = [si.v[0], si.v[1]];
  // Past by rounding is fine: the face API takes an end within 1e-12 of a bound as on it.
  const slack = (r: [number, number]) => 1e-12 * (1 + Math.max(Math.abs(r[0]), Math.abs(r[1])));
  const [ou, ov] = overshoot(c, u, v, range);
  if (!(ou > slack(u) || ov > slack(v))) return undefined;
  const [pu, pv] = periods();
  if (Number.isNaN(pu) || Number.isNaN(pv)) return 'undecided';
  const p = intoDomain(c, u, v, ou > slack(u) && !(pu > 0), ov > slack(v) && !(pv > 0), range);
  if (!(p.du > 0 || p.dv > 0)) return undefined;
  const uv: number[] = [];
  for (const cv of [c, p.curve]) {
    for (const t of spaced(range[0], range[1], samples)) {
      const q = evalCurve2(cv, t);
      if (!q) return undefined;
      uv.push(wrapInto(q[0], u, pu), wrapInto(q[1], v, pv));
    }
  }
  const S = g.evalSurface(surface, uv, 0).values;
  let moved = 0;
  for (let i = 0; i < samples; i++) {
    const a = 3 * i, b = 3 * (i + samples);
    moved = Math.max(moved, Math.hypot(S[b]! - S[a]!, S[b + 1]! - S[a + 1]!, S[b + 2]! - S[a + 2]!));
  }
  return { placed: p, moved };
}

/** Curve c (a 2D line or B-spline) moved by (du, dv) (a line's point, a B-spline's poles); another kind undefined. */
export function shifted(c: Curve2, du: number, dv: number): Curve2 | undefined {
  if (c.kind === CURVE_KIND.line) {
    const r = c.reals;
    return { kind: c.kind, reals: [r[0]! + du, r[1]! + dv, r[2]!, r[3]!, r[4]!], ints: [] };
  }
  if (c.kind !== CURVE_KIND.bspline) return undefined;
  // (Its own reals only, as intoDomain's.)
  const n = c.ints[1]!, nk = c.ints[2]!, rational = c.ints[3]! !== 0, ni = 7 + nk;
  const reals = Array.from({ length: nk + 2 * n + (rational ? n : 0) }, (_, j) => c.reals[j]!);
  for (let j = 0; j < n; j++) {
    reals[nk + 2 * j] = reals[nk + 2 * j]! + du, reals[nk + 2 * j + 1] = reals[nk + 2 * j + 1]! + dv;
  }
  return { kind: c.kind, reals, ints: Array.from({ length: ni }, (_, j) => c.ints[j]!) };
}

/** Curve c (a 2D line or B-spline in the model's form, rational or not) at t, or undefined for another kind. */
export function evalCurve2(c: Curve2, t: number): [number, number] | undefined {
  if (c.kind === CURVE_KIND.line) {
    const [px, py, dx, dy, m] = [c.reals[0]!, c.reals[1]!, c.reals[2]!, c.reals[3]!, c.reals[4]!];
    return [px + t * m * dx, py + t * m * dy];
  }
  if (c.kind !== CURVE_KIND.bspline) return undefined;
  const p = c.ints[0]!, n = c.ints[1]!, nk = c.ints[2]!, rational = c.ints[3]! !== 0;
  const U: number[] = [];
  for (let j = 0; j < nk; j++) for (let k = 0; k < c.ints[7 + j]!; k++) U.push(c.reals[j]!);
  t = Math.min(Math.max(t, U[p]!), U[n]!);
  let s = p;
  while (s < n - 1 && t >= U[s + 1]!) s++;
  // de Boor in homogeneous coordinates.
  const d = Array.from({ length: p + 1 }, (_, j) => {
    const i = s - p + j, w = rational ? c.reals[nk + 2 * n + i]! : 1;
    return [c.reals[nk + 2 * i]! * w, c.reals[nk + 2 * i + 1]! * w, w];
  });
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const i = s - p + j, den = U[i + p + 1 - r]! - U[i]!, a = den > 0 ? (t - U[i]!) / den : 0;
      for (let k = 0; k < 3; k++) d[j]![k] = (1 - a) * d[j - 1]![k]! + a * d[j]![k]!;
    }
  }
  return [d[p]![0]! / d[p]![2]!, d[p]![1]! / d[p]![2]!];
}
