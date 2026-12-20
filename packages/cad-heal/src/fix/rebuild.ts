// lineOnVertices and curveFromFaces: an edge whose curve lies off its faces' surfaces by more than its tolerance while
// both its vertices lie on every one of them gets a new curve through its vertices, so the curve agrees with its faces
// rather than edgeTolerance growing the tolerance to cover the gap (bug25415 #418's lines, 0.56 to 3 mm off their
// planes; bug28444 #7107's B-spline, 0.93 mm off the sphere and cylinder it joins).
// - lineOnVertices: a line edge whose line runs along its chord (the chord's end within the vertex tolerance of the
//   line through the start) becomes the line through its vertices. It needs no surface intersection, so it also
//   reaches a line on one face (a seam, a sheet's boundary) or on a free-form face.
// - curveFromFaces: an edge between exactly two faces on elementary surfaces that meet, in closed form, in a line or a
//   circle through both vertices becomes the piece of it between them (the arc on the side the old curve runs): two
//   planes not parallel (a line); a plane across the axis of a cylinder, cone or torus, or any plane with a sphere (a
//   circle); two coaxial surfaces of revolution, a sphere's axis any line through its centre (circles).
// An edge qualifies only where each vertex lies on every surface within the vertex's tolerance, the old curve is off
// one of them by more than the edge's tolerance (sampled), and the new curve lies on all of them within it (sampled).
// The new curve keeps the edge's sense (it runs start to end where the edge's sameSense says the old one did), so a
// p-curve's direction still matches it; the curves' fixes then measure the uses' p-curves against it (pcurveReparam,
// pcurveReplace) as they measure any. An edge both fixes fit (a line between two planes) is lineOnVertices' where
// that's on and its line lies on the faces, else curveFromFaces' (a line along its chord across a cylinder's end).
// Runs after the topology's pre-passes and before the curves' fixes; no rows change, a curve row is appended per
// edge, the old one left for compactCurves.

import { type BrepData, CURVE_KIND, decode, LOOP_KIND, rowCount, type Surface } from '@ncotb/cad-brep';
import { Geometry, type GeomModule, type SurfaceInfo } from '@ncotb/cad-geom';
import { ModelEdit } from '../edit.ts';
import { edgeRange, SAMPLES, spaced, tolerances } from '../measure.ts';
import type { HealFix } from '../options.ts';

type V = [number, number, number];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V, b: V): V => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V, k: number): V => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: V): V => mul(a, 1 / len(a));
const vec = (p: ArrayLike<number>): V => [p[0]!, p[1]!, p[2]!];

/** Axes closer than this (radians) are parallel: a plane across an axis, two coaxial surfaces. */
export const ANGLE = 1e-6;

/** One edge given a new curve, as said in the diagnostic (`edge` its id) and kept for the analysis (`row`). */
export interface Rebuilt {
  row: number;
  edge: number;
  fix: 'lineOnVertices' | 'curveFromFaces';
  kind: 'line' | 'circle';
  /** The old curve's largest distance from the faces' surfaces (sampled), and the edge's tolerance it was past. */
  off: number;
  tolerance: number;
}

export interface RebuildResult {
  model: BrepData;
  rebuilt: Rebuilt[];
}

/** The new curve's shape before its sense and arc are chosen: the chord's line, or a circle (centre, unit axis,
 * radius) through both vertices. */
type Shape = { kind: 'line' } | { kind: 'circle'; centre: V; axis: V; radius: number };

/** A curve in the model's form with the edge's range on it. */
interface Made {
  reals: number[];
  kind: number;
  range: [number, number];
  /** Points along it from start to end. */
  points: (n: number) => V[];
}

const REVOLUTION = new Set(['cylinder', 'cone', 'sphere', 'torus']);

/** A surface of revolution's axis (a sphere's: the line through its centre along its placement's axis). */
function axisOf(s: Surface & { position: { origin: number[]; axis?: number[] } }): { o: V; a: V } {
  return { o: vec(s.position.origin), a: unit(vec(s.position.axis ?? [0, 0, 1])) };
}

/**
 * The circle about the axis (o, a) through P and Q: both at one height along it and one distance from it, within
 * `near`; undefined where they aren't, or the radius is under `near`.
 */
function circleAbout(o: V, a: V, P: V, Q: V, near: number): Shape | undefined {
  const h0 = dot(sub(P, o), a), h1 = dot(sub(Q, o), a);
  const r0 = len(sub(sub(P, o), mul(a, h0))), r1 = len(sub(sub(Q, o), mul(a, h1)));
  if (!(Math.abs(h0 - h1) <= near && Math.abs(r0 - r1) <= near)) return undefined;
  const radius = (r0 + r1) / 2;
  return radius > near ? { kind: 'circle', centre: add(o, mul(a, (h0 + h1) / 2)), axis: a, radius } : undefined;
}

/** curveFromFaces' shape for two surfaces and the vertices P and Q, or undefined where no rule gives one. */
export function facesMeet(s1: Surface, s2: Surface, P: V, Q: V, near: number, tol: number):
  Shape | undefined {
  const k1 = s1.kind, k2 = s2.kind;
  const normal = (s: Surface) => unit(vec((s as { position: { axis?: number[] } }).position.axis ?? [0, 0, 1]));
  if (k1 === 'plane' && k2 === 'plane') {
    return len(cross(normal(s1), normal(s2))) > ANGLE ? { kind: 'line' } : undefined;
  }
  if ((k1 === 'plane') !== (k2 === 'plane')) {
    const [p, r] = k1 === 'plane' ? [s1, s2] : [s2, s1];
    if (!REVOLUTION.has(r.kind)) return undefined;
    const n = normal(p), ax = axisOf(r as never);
    if (r.kind === 'sphere') return circleAbout(ax.o, n, P, Q, near);
    return len(cross(n, ax.a)) <= ANGLE ? circleAbout(ax.o, ax.a, P, Q, near) : undefined;
  }
  if (!REVOLUTION.has(k1) || !REVOLUTION.has(k2)) return undefined;
  const a1 = axisOf(s1 as never), a2 = axisOf(s2 as never);
  if (k1 === 'sphere' && k2 === 'sphere') {
    const d = sub(a2.o, a1.o);
    return len(d) > tol ? circleAbout(a1.o, unit(d), P, Q, near) : undefined;
  }
  // (A sphere's axis is any line through its centre: the other's, where the centre lies on it.)
  const [ax, other] = k1 === 'sphere' ? [a2, a1] : [a1, a2];
  const otherIsSphere = k1 === 'sphere' || k2 === 'sphere';
  const offAxis = (p: V) => len(cross(sub(p, ax.o), ax.a));
  const coaxial = otherIsSphere ? offAxis(other.o) <= tol : len(cross(a1.a, a2.a)) <= ANGLE && offAxis(a2.o) <= tol;
  return coaxial ? circleAbout(ax.o, ax.a, P, Q, near) : undefined;
}

/**
 * The curve of `shape` from P to Q, running start to end where `forward` (else end to start), the arc the one through
 * M (a point of the old curve between its ends).
 */
function made(shape: Shape, P: V, Q: V, M: V, forward: boolean): Made {
  if (shape.kind === 'line') {
    const [from, to] = forward ? [P, Q] : [Q, P], L = len(sub(to, from)), d = unit(sub(to, from));
    return { kind: CURVE_KIND.line, reals: [...from, ...d, 1], range: forward ? [0, L] : [L, 0],
      points: (n) => spaced(0, 1, n).map((t) => add(P, mul(sub(Q, P), t))) };
  }
  const { centre: C, radius: r } = shape;
  let a = shape.axis;
  const angle = (p: V, x: V, y: V) => {
    const t = Math.atan2(dot(sub(p, C), y), dot(sub(p, C), x));
    return t < 0 ? t + 2 * Math.PI : t;
  };
  const frame = (from: V) => {
    const x = unit(sub(sub(from, C), mul(a, dot(sub(from, C), a))));
    return { x, y: cross(a, x) };
  };
  // Counter-clockwise about a from P: through M to Q, else about -a.
  let f = frame(P), sweep = angle(Q, f.x, f.y);
  if (!(angle(M, f.x, f.y) < sweep)) a = mul(a, -1), f = frame(P), sweep = angle(Q, f.x, f.y);
  const at = (x: V, y: V, t: number) => add(C, add(mul(x, r * Math.cos(t)), mul(y, r * Math.sin(t))));
  const points = (n: number) => spaced(0, sweep, n).map((t) => at(f.x, f.y, t));
  if (forward) return { kind: CURVE_KIND.circle, reals: [...C, ...a, ...f.x, r], range: [0, sweep], points };
  // Run from Q back to P: about the other way, from Q.
  a = mul(a, -1);
  const g = frame(Q);
  return { kind: CURVE_KIND.circle, reals: [...C, ...a, ...g.x, r], range: [sweep, 0], points };
}

/** Each edge's faces (each once), from their loops' coedges. */
function facesOfEdges(d: BrepData): number[][] {
  const out: number[][] = Array.from({ length: rowCount(d, 'edge') }, () => []);
  for (let f = 0; f < rowCount(d, 'face'); f++) {
    for (let l = d.face.firstLoop[f]!; l < d.face.firstLoop[f]! + d.face.loopCount[f]!; l++) {
      if (d.loop.kind[l] !== LOOP_KIND.edge) continue;
      for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) {
        const fs = out[d.coedge.edge[c]!]!;
        if (!fs.includes(f)) fs.push(f);
      }
    }
  }
  return out;
}

/** lineOnVertices and curveFromFaces on a model (those of the two `fixes` has), or undefined where no edge fits. */
export function rebuildCurves(module: GeomModule, d: BrepData, fixes: ReadonlySet<HealFix>):
  RebuildResult | undefined {
  const onLine = fixes.has('lineOnVertices'), onFaces = fixes.has('curveFromFaces');
  if (!onLine && !onFaces) return undefined;
  using g = new Geometry(module, new Uint8Array(d.buffer));
  const tol = tolerances(d), faces = facesOfEdges(d), info = new Map<number, SurfaceInfo>();
  // The largest distance of the points from the surface (Infinity where an inversion fails).
  const offSurface = (surface: number, pts: ArrayLike<number>) => {
    let si = info.get(surface);
    if (!si) info.set(surface, si = g.surfaceInfo(surface));
    if (si.status !== 'ok') return Infinity;
    const x = g.invertSurface(surface, pts, [si.u[0], si.u[1], si.v[0], si.v[1]], 1e-9);
    if (x.status !== 'ok') return Infinity;
    let w = 0;
    for (let i = 0; i < x.distance.length; i++) w = Math.max(w, x.statuses[i] === 0 ? x.distance[i]! : Infinity);
    return w;
  };
  const point = (v: number) => vec(d.vertex.point.subarray(3 * v, 3 * v + 3));
  const plans: { e: number; m: Made; r: Rebuilt }[] = [];
  for (let e = 0; e < rowCount(d, 'edge'); e++) {
    const ci = d.edge.curve[e]!, s = d.edge.start[e]!, en = d.edge.end[e]!, fs = faces[e]!;
    if (ci < 0 || s < 0 || en < 0 || s === en || !fs.length) continue;
    const P = point(s), Q = point(en), near = tol.vertex(s) + tol.vertex(en), et = tol.edge(e);
    if (!(len(sub(Q, P)) > near)) continue;
    // Each fix's shape where its rule fits, lineOnVertices' first; the first whose curve lies on the faces taken.
    const shapes: { shape: Shape; fix: Rebuilt['fix'] }[] = [];
    if (onLine && d.curve.kind[ci] === CURVE_KIND.line) {
      const c = decode.curve(d, ci) as { direction: number[] };
      if (len(cross(unit(vec(c.direction)), sub(Q, P))) <= Math.max(tol.vertex(s), tol.vertex(en))) {
        shapes.push({ shape: { kind: 'line' }, fix: 'lineOnVertices' });
      }
    }
    if (onFaces && fs.length === 2) {
      const [s1, s2] = fs.map((f) => decode.surface(d, d.face.surface[f]!)) as [Surface, Surface];
      const shape = facesMeet(s1, s2, P, Q, near, et);
      if (shape) shapes.push({ shape, fix: 'curveFromFaces' });
    }
    if (!shapes.length) continue;
    const surfaces = [...new Set(fs.map((f) => d.face.surface[f]!))];
    if (!surfaces.every((sf) => offSurface(sf, P) <= tol.vertex(s) && offSurface(sf, Q) <= tol.vertex(en))) continue;
    const range = edgeRange(g, e);
    if (!range) continue;
    const C = g.evalCurve(ci, spaced(range[0], range[1], SAMPLES), 0);
    if (C.status !== 'ok' || C.statuses.some((x) => x !== 0)) continue;
    let off = 0;
    for (const sf of surfaces) off = Math.max(off, offSurface(sf, C.values));
    if (!(off > et) || off === Infinity) continue;
    const mid = (SAMPLES - 1) / 2, M = vec(C.values.subarray(3 * mid, 3 * mid + 3));
    for (const { shape, fix } of shapes) {
      const m = made(shape, P, Q, M, d.edge.sameSense[e] === 1);
      const pts = m.points(SAMPLES).flat();
      if (!surfaces.every((sf) => offSurface(sf, pts) <= et)) continue;
      plans.push({ e, m, r: { row: e, edge: d.edge.id[e]!, fix, kind: shape.kind, off, tolerance: et } });
      break;
    }
  }
  if (!plans.length) return undefined;
  const edit = new ModelEdit(d);
  for (const { e, m } of plans) {
    edit.set('edge', 'curve', e, edit.addCurve3({ kind: m.kind, reals: m.reals, ints: [] }));
    edit.set('edge', 'range', 2 * e, m.range[0]), edit.set('edge', 'range', 2 * e + 1, m.range[1]);
  }
  return { model: edit.finish(), rebuilt: plans.map((p) => p.r) };
}
