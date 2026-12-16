import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BrepBuilder, type BrepData, type Curve, rowCount, type Surface } from '../src/index.ts';
import { curveEvaluator, fullKnots, normalAt, surfaceEvaluator, type Vec } from '../src/geometry.ts';
import { cone, everyKind, keepCurves, seamCylinder } from './models.ts';

const dist = (a: Vec, b: Vec) => Math.hypot(...a.map((x, i) => x - b[i]!));
const near = (a: Vec, b: Vec, tol = 1e-12, what = '') =>
  assert.ok(dist(a, b) <= tol * Math.max(1, Math.hypot(...b)), `${what}: ${a} vs ${b}`);
let seed = 7;
const rand = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32);

/** A curve's dimension, a trim's, composite's or offset's its first basis's (among `curves`). */
function dimOf(curves: Curve[], c: Curve): number {
  switch (c.kind) {
    case 'line': return c.point.length;
    case 'bspline': return c.poles[0]!.length;
    case 'polyline': return c.points[0]!.length;
    case 'trimmed': case 'offset': return dimOf(curves, curves[c.basis]!);
    case 'composite': return dimOf(curves, curves[c.segments[0]!.curve]!);
    default: return c.position.origin.length;
  }
}

/** One curve or surface in a buffer of its own (bases first), each curve given a use so it's kept at its index. */
function one(curves: Curve[], surfaces: Surface[] = []): BrepData {
  const b = new BrepBuilder();
  for (const c of curves) b.addCurve(c);
  for (const s of surfaces) b.addSurface(s);
  keepCurves(b, curves.map((c, row) => ({ row, dim: dimOf(curves, c) })));
  return b.finish();
}
/** Parameters to test at: inside the range, or [-2, 2] where it's unbounded; off the knots and corners (which are at
 * simple fractions of the range in these fixtures). */
const params = (r: [number, number], n = 7) => {
  const a = Number.isFinite(r[0]) ? r[0] : -2, b = Number.isFinite(r[1]) ? r[1] : 2;
  return Array.from({ length: n }, (_, k) => a + (b - a) * (k + 0.3711) / n);
};

test('derivatives agree with finite differences, for every kind evaluated', () => {
  let curves = 0, surfaces = 0;
  for (const make of [everyKind, seamCylinder, cone]) {
    const d = make().finish();
    for (let i = 0; i < rowCount(d, 'curve'); i++) {
      const c = curveEvaluator(d, i);
      if (!c) continue;
      curves++;
      for (const t of params(c.range)) {
        const h = 1e-6 * Math.max(1, Math.abs(t));
        const fd = c.point(t + h).map((x, k) => (x - c.point(t - h)[k]!) / (2 * h));
        near(c.d1(t), fd, 1e-5, `curve ${i} at ${t}`);
      }
    }
    for (let i = 0; i < rowCount(d, 'surface'); i++) {
      const s = surfaceEvaluator(d, i);
      if (!s) continue;
      surfaces++;
      for (const u of params(s.u, 4)) for (const v of params(s.v, 4)) {
        const h = 1e-6;
        const [su, sv] = s.d1(u, v);
        near(su, s.point(u + h, v).map((x, k) => (x - s.point(u - h, v)[k]!) / (2 * h)), 1e-5, `surface ${i} u`);
        near(sv, s.point(u, v + h).map((x, k) => (x - s.point(u, v - h)[k]!) / (2 * h)), 1e-5, `surface ${i} v`);
      }
    }
  }
  // everyKind's 22 curves and 12 of its 14 surfaces (the two swept with a directrix aren't evaluated), and the rest.
  assert.ok(curves >= 22 && surfaces >= 12, `${curves} curves, ${surfaces} surfaces`);
});

const P3 = { origin: [1, 2, 3], axis: [0, 0, 1], xDir: [1, 0, 0] };

test('conics and elementary surfaces at known points', () => {
  const d = one([
    { kind: 'line', point: [1, 1, 1], direction: [0, 0.6, 0.8], magnitude: 5 },
    { kind: 'circle', position: P3, radius: 2 },
    { kind: 'ellipse', position: P3, semiAxis1: 3, semiAxis2: 1 },
    { kind: 'hyperbola', position: P3, semiAxis: 2, semiImagAxis: 1 },
    { kind: 'parabola', position: P3, focalDist: 0.5 },
    { kind: 'circle', position: { origin: [1, 1], xDir: [0, 1] }, radius: 2 },
  ], [
    { kind: 'cylinder', position: P3, radius: 2 },
    { kind: 'cone', position: P3, radius: 1, semiAngle: Math.PI / 4 },
    { kind: 'sphere', position: P3, radius: 2 },
    { kind: 'torus', position: P3, majorRadius: 5, minorRadius: 1 },
    { kind: 'plane', position: { origin: [0, 0, 0], axis: [1, 0, 0], xDir: [0, 1, 0] } },
  ]);
  const c = (i: number) => curveEvaluator(d, i)!, s = (i: number) => surfaceEvaluator(d, i)!;
  near(c(0).point(2), [1, 1 + 6, 1 + 8]);
  near(c(1).point(Math.PI / 2), [1, 4, 3]);
  near(c(2).point(Math.PI), [-2, 2, 3]);
  near(c(2).point(Math.PI / 2), [1, 3, 3]);
  near(c(3).point(0), [3, 2, 3]);
  near(c(3).point(1), [1 + 2 * Math.cosh(1), 2 + Math.sinh(1), 3]);
  near(c(4).point(1), [1.5, 3, 3]);
  // 2D: y is x turned +90 degrees, so x (0, 1) has y (-1, 0).
  near(c(5).point(Math.PI / 2), [-1, 1]);
  near(s(0).point(Math.PI / 2, 4), [1, 4, 7]);
  near(s(1).point(0, 1), [1 + 2, 2, 4]);
  near(s(2).point(0, Math.PI / 2), [1, 2, 5]);
  near(s(3).point(0, Math.PI), [1 + 4, 2, 3]);
  near(s(3).point(Math.PI / 2, Math.PI / 2), [1, 2 + 5, 4]);
  // A plane's (u, v) along its x and y; its normal its axis; a sphere's at a point, outward.
  near(s(4).point(2, 3), [0, 2, 3]);
  near(normalAt(s(4), 0, 0)!, [1, 0, 0]);
  near(normalAt(s(2), 0, 0)!, [1, 0, 0]);
  assert.deepEqual(c(1).range, [0, 2 * Math.PI]);
  assert.equal(c(1).period, 2 * Math.PI);
});

test('closed-form inverses give back the parameters', () => {
  const d = one([
    { kind: 'line', point: [1, 1, 1], direction: [0, 0.6, 0.8], magnitude: 5 },
    { kind: 'circle', position: P3, radius: 2 },
    { kind: 'ellipse', position: P3, semiAxis1: 3, semiAxis2: 1 },
    { kind: 'hyperbola', position: P3, semiAxis: 2, semiImagAxis: 1 },
    { kind: 'parabola', position: P3, focalDist: 0.5 },
  ], [
    { kind: 'plane', position: P3 },
    { kind: 'cylinder', position: P3, radius: 2 },
    { kind: 'cone', position: P3, radius: 1, semiAngle: 0.3 },
    { kind: 'sphere', position: P3, radius: 2 },
    { kind: 'torus', position: P3, majorRadius: 5, minorRadius: 1 },
    { kind: 'rectangularTrimmed', basis: 1, u1: 0, u2: 1, v1: 0, v2: 1, uSense: true, vSense: true },
  ]);
  for (let i = 0; i < 5; i++) {
    const c = curveEvaluator(d, i)!;
    for (let k = 0; k < 20; k++) {
      const t = i >= 1 && i <= 2 ? rand() * 2 * Math.PI : rand() * 4 - 2;
      assert.ok(Math.abs(c.param(c.point(t))! - t) < 1e-9, `curve ${i} at ${t}`);
    }
  }
  for (let i = 0; i < 6; i++) {
    const s = surfaceEvaluator(d, i)!;
    for (let k = 0; k < 20; k++) {
      const u = rand() * 2 * Math.PI, v = i === 3 ? rand() * 3 - 1.5 : i >= 4 && i < 5 ? rand() * 2 * Math.PI
        : rand() * 4 - 2;
      const [pu, pv] = s.params!(s.point(u, v))!;
      near([pu, pv], [i === 0 ? u : u, v], 1e-9, `surface ${i} at ${u}, ${v}`);
    }
  }
  // On the axis there's no u.
  assert.equal(surfaceEvaluator(d, 3)!.params!([1, 2, 5]), undefined);
});

/** The Bernstein form of a Bezier curve, independent of de Boor's algorithm. */
function bernstein(poles: Vec[], t: number): Vec {
  const n = poles.length - 1;
  const choose = (k: number) => { let c = 1; for (let i = 0; i < k; i++) c = c * (n - i) / (i + 1); return c; };
  return poles.reduce((acc, p, k) => acc.map((x, i) => x + choose(k) * t ** k * (1 - t) ** (n - k) * p[i]!),
    new Array<number>(poles[0]!.length).fill(0));
}

/** Boehm's knot insertion on a full knot vector: the same curve with one more knot and pole. */
function insert(U: number[], P: Vec[], p: number, t: number): [number[], Vec[]] {
  let k = p;
  while (U[k + 1]! <= t) k++;
  const Q: Vec[] = [];
  for (let i = 0; i <= P.length; i++) {
    if (i <= k - p) Q.push(P[i]!);
    else if (i > k) Q.push(P[i - 1]!);
    else {
      const a = (t - U[i]!) / (U[i + p]! - U[i]!);
      Q.push(P[i]!.map((x, j) => a * x + (1 - a) * P[i - 1]![j]!));
    }
  }
  return [[...U.slice(0, k + 1), t, ...U.slice(k + 1)], Q];
}

test('B-splines: Bernstein, knot insertion, a rational circle, a rational surface', () => {
  const poles = [[0, 0, 0], [1, 2, 0], [3, 2, 1], [4, 0, 2]];
  const bez = one([{ kind: 'bspline', degree: 3, knots: [0, 1], multiplicities: [4, 4], poles, closed: false,
    selfIntersect: false, form: 'unspecified' }]);
  const be = curveEvaluator(bez, 0)!;
  for (const t of [0, 0.1, 0.37, 0.5, 0.9, 1]) near(be.point(t), bernstein(poles, t));
  assert.deepEqual(be.range, [0, 1]);

  // A degree-2 curve with an interior knot, and the same with another knot inserted: equal everywhere.
  const P = [[0, 0, 0], [1, 3, 0], [2, -1, 1], [4, 2, 0], [5, 0, 3]];
  const knots = [0, 0.4, 1], mults = [3, 2, 3];
  const [U2, P2] = insert(fullKnots(knots, mults), P, 2, 0.7);
  const fold = (U: number[]) => {
    const k: number[] = [], m: number[] = [];
    for (const x of U) { if (k.at(-1) === x) m[m.length - 1]!++; else { k.push(x); m.push(1); } }
    return { knots: k, multiplicities: m };
  };
  const two = one([
    { kind: 'bspline', degree: 2, knots, multiplicities: mults, poles: P, closed: false, selfIntersect: false,
      form: 'unspecified' },
    { kind: 'bspline', degree: 2, ...fold(U2), poles: P2, closed: false, selfIntersect: false, form: 'unspecified' },
  ]);
  const [a, b] = [curveEvaluator(two, 0)!, curveEvaluator(two, 1)!];
  for (let k = 0; k <= 50; k++) {
    near(a.point(k / 50), b.point(k / 50), 1e-12, `at ${k / 50}`);
    near(a.d1(k / 50), b.d1(k / 50), 1e-9, `d1 at ${k / 50}`);
  }

  // A quarter circle as a rational quadratic: every point at radius 1, tangent perpendicular to the radius.
  const w = Math.SQRT1_2;
  const circ = one([{ kind: 'bspline', degree: 2, knots: [0, 1], multiplicities: [3, 3],
    poles: [[1, 0], [1, 1], [0, 1]], weights: [1, w, 1], closed: false, selfIntersect: false, form: 'circular_arc' }]);
  const q = curveEvaluator(circ, 0)!;
  for (let k = 0; k <= 20; k++) {
    const p = q.point(k / 20);
    assert.ok(Math.abs(Math.hypot(...p) - 1) < 1e-15, `radius at ${k / 20}`);
    assert.ok(Math.abs(p[0]! * q.d1(k / 20)[0]! + p[1]! * q.d1(k / 20)[1]!) < 1e-14);
  }
  // No closed form, so no parameter from the evaluator (cad-geom's Geometry inverts it).
  assert.equal(q.param(q.point(0.5)), undefined);

  // A rational patch: the quarter circle swept along z, every point at radius 2 from the z axis.
  const ring = [[2, 0], [2, 2], [0, 2]];
  const patch = one([], [{ kind: 'bspline', uDegree: 2, vDegree: 1, uKnots: [0, 1], vKnots: [0, 3],
    uMultiplicities: [3, 3], vMultiplicities: [2, 2], poles: ring.map((p) => [[...p, 0], [...p, 3]]),
    weights: [[1, 1], [w, w], [1, 1]], uClosed: false, vClosed: false, selfIntersect: false,
    form: 'cylindrical_surf' }]);
  const ps = surfaceEvaluator(patch, 0)!;
  assert.deepEqual([ps.u, ps.v], [[0, 1], [0, 3]]);
  for (let k = 0; k <= 10; k++) {
    const p = ps.point(k / 10, 0.3 * k);
    assert.ok(Math.abs(Math.hypot(p[0]!, p[1]!) - 2) < 1e-14 && Math.abs(p[2]! - 0.3 * k) < 1e-14);
  }
});

test('polylines, composites, trims, offsets, sweeps', () => {
  const P = { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
  const d = one([
    { kind: 'polyline', points: [[0, 0, 0], [1, 0, 0], [1, 2, 0]] },
    { kind: 'circle', position: P, radius: 1 },
    { kind: 'trimmed', basis: 1, trim1: { parameter: Math.PI / 2 }, trim2: { parameter: 0 }, sense: true,
      preference: 'parameter' },
    { kind: 'trimmed', basis: 1, trim1: { point: [0, 1, 0] }, trim2: { point: [1, 0, 0] }, sense: false,
      preference: 'cartesian' },
    { kind: 'composite', segments: [{ curve: 0, sameSense: true, transition: 'continuous' },
      { curve: 2, sameSense: false, transition: 'continuous' }], selfIntersect: false },
    { kind: 'offset', basis: 1, distance: 0.5, selfIntersect: false, refDirection: [0, 0, 1] },
    { kind: 'line', point: [3, 0, 0], direction: [0, 0, 1], magnitude: 1 },
  ], [
    { kind: 'extrusion', curve: 1, direction: [0, 0, 1], magnitude: 2 },
    { kind: 'revolution', curve: 6, axisOrigin: [0, 0, 0], axisDirection: [0, 0, 1] },
    { kind: 'cylinder', position: P, radius: 1 },
    { kind: 'offset', basis: 2, distance: 0.25, selfIntersect: false },
  ]);
  const c = (i: number) => curveEvaluator(d, i)!, s = (i: number) => surfaceEvaluator(d, i)!;
  near(c(0).point(1.5), [1, 1, 0]);
  assert.deepEqual(c(0).range, [0, 2]);
  // A trim with sense from pi/2 to 0 on a circle runs the long way round: pi/2 to 2 pi.
  assert.deepEqual(c(2).range, [Math.PI / 2, 2 * Math.PI]);
  // By points against the sense: from pi/2 down to 0.
  assert.deepEqual(c(3).range, [0, Math.PI / 2]);
  // The composite's second segment reversed: at t = 1 it starts where the trim ends (the circle at 2 pi).
  near(c(4).point(1), [1, 0, 0]);
  near(c(4).point(2), [0, 1, 0]);
  // The polyline's own range is [0, 2]: t = 0.25 is its parameter 0.5.
  near(c(4).point(0.25), [0.5, 0, 0]);
  assert.deepEqual(c(4).range, [0, 2]);
  // OCCT's offset: tangent x reference, on a counter-clockwise circle about z, points outward.
  near(c(5).point(0), [1.5, 0, 0]);
  near(s(0).point(Math.PI / 2, 1), [0, 1, 2]);
  near(s(1).point(Math.PI / 2, 4), [0, 3, 4]);
  // An offset surface along S_u x S_v (outward on a cylinder about z).
  near(s(3).point(0, 0), [1.25, 0, 0]);
});

test('a rectangular trim restricts its basis\'s ranges', () => {
  const d = one([], [{ kind: 'cylinder', position: P3, radius: 1 },
    { kind: 'rectangularTrimmed', basis: 0, u1: 2, u2: 1, v1: -3, v2: 4, uSense: true, vSense: true }]);
  const s = surfaceEvaluator(d, 1)!;
  assert.deepEqual([s.u, s.v], [[1, 2], [-3, 4]]);
});

test('a spindle torus\'s inverse takes the branch its point is on', () => {
  const d = one([], [{ kind: 'torus', position: P3, majorRadius: 1, minorRadius: 3 }]);
  const s = surfaceEvaluator(d, 0)!;
  for (const [u, v] of [[0.3, 2.5], [1, 3], [4, 0.2], [2, 4]]) {
    const p = s.point(u!, v!), [pu, pv] = s.params!(p)!;
    near(s.point(pu, pv), p, 1e-12, `${u}, ${v}`);
  }
});

test('past a cone\'s apex the inverse comes from across the axis', () => {
  const d = one([], [{ kind: 'cone', position: P3, radius: 1, semiAngle: Math.PI / 4 }]);
  const s = surfaceEvaluator(d, 0)!;
  for (const [u, v] of [[0.3, -3], [2, -1.5], [5, 2]]) {
    const p = s.point(u!, v!), [pu, pv] = s.params!(p)!;
    near([pu, pv], [u!, v!], 1e-12, `${u}, ${v}`);
  }
});

/**
 * A curve that passes (1, 0, 0) twice, by its construction: degree 1 through (0, 0), (2, 0), (1 + shift, 1),
 * (1 + shift, -1), its first segment there at t = 0.5, its third (t from 2 to 3) at 2.5, `shift` off it; closed back
 * to (0, 0) at t = 4 if `closed`.
 */
/** A diagnostic's data, its `params` (a search's, to its last bits) to 9 decimals. */
const rounded = (x: object) => ('params' in x && Array.isArray(x.params)
  ? { ...x, params: x.params.map((t: number) => Math.round(t * 1e9) / 1e9) } : x);

const twice = (shift: number, closed: boolean): Curve => ({ kind: 'bspline', degree: 1,
  knots: closed ? [0, 1, 2, 3, 4] : [0, 1, 2, 3], multiplicities: closed ? [2, 1, 1, 1, 2] : [2, 1, 1, 2],
  poles: [[0, 0, 0], [2, 0, 0], [1 + shift, 1, 0], [1 + shift, -1, 0], ...closed ? [[0, 0, 0]] : []],
  closed, selfIntersect: false, form: 'unspecified' });

test('the builder\'s parameters: a vertex its closed B-spline passes twice within tolerance left as it is, said; '
  + 'once, placed', () => {
  // The edge from (1, 0, 0) against the curve's sense to the point at t = 1.5: across the junction, so split there
  // where both vertices are placed.
  const run = (shift: number, uncertainty?: number) => {
    const b = new BrepBuilder(uncertainty === undefined ? {} : { uncertainty });
    const c = b.addCurve(twice(shift, true));
    const a = b.addVertex({ point: [1, 0, 0] }), m = b.addVertex({ point: [1.5 + shift / 2, 0.5, 0] });
    b.addEdge({ curve: c, start: a, end: m, sameSense: false, id: 7 });
    const d = b.finish();
    return { ranges: [...d.edge.range].map((x) => Math.round(x * 1e9) / 1e9),
      said: b.diagnostics.map((x) => [x.code, rounded(x.data)]) };
  };
  // On both passes: no parameter for it, the edge as given (no range, not split).
  assert.deepEqual(run(0), { ranges: [NaN, NaN], said: [['brep.edgeEndAmbiguous',
    { id: 7, point: [1, 0, 0], params: [0.5, 2.5] }]] });
  // The second pass 1e-3 off: one pass within tolerance, the vertex at 0.5, the edge split at the junction.
  assert.deepEqual(run(1e-3), { ranges: [0.5, 0, 4, 1.5], said: [['brep.edgeSplitAtJunction', { id: 7 }]] });
  // The same within an uncertainty of 2e-3: both passes again.
  assert.deepEqual(run(1e-3, 2e-3).said.map(([code]) => code), ['brep.edgeEndAmbiguous']);
  // An edge from (1, 0, 0) to itself runs a whole turn from it: on both passes left as it is, said; on one, split at
  // the junction.
  const turn = (shift: number) => {
    const b = new BrepBuilder();
    const c = b.addCurve(twice(shift, true)), a = b.addVertex({ point: [1, 0, 0] });
    b.addEdge({ curve: c, start: a, end: a, sameSense: true, id: 8 });
    const d = b.finish();
    return { edges: rowCount(d, 'edge'), said: b.diagnostics.map((x) => [x.code, rounded(x.data)]) };
  };
  assert.deepEqual(turn(0), { edges: 1, said: [['brep.edgeEndAmbiguous',
    { id: 8, point: [1, 0, 0], params: [0.5, 2.5] }]] });
  assert.deepEqual(turn(1e-3), { edges: 2, said: [['brep.edgeSplitAtJunction', { id: 8 }]] });
});

test('the builder\'s parameters: a trim at a point its basis passes twice read as the basis untrimmed, said; '
  + 'once, trimmed', () => {
  const run = (trim1: number[]) => {
    const b = new BrepBuilder();
    const basis = b.addCurve(twice(0, false));
    const c = b.addCurve({ kind: 'trimmed', basis, trim1: { point: trim1 }, trim2: { point: [1, -1, 0] },
      sense: true, preference: 'cartesian' });
    b.addItem({ kind: 'curve', ref: c });
    const d = b.finish(), k = [...d.curve.kind].lastIndexOf(d.curve.kind[d.curve.kind.length - 1]!);
    return { range: curveEvaluator(d, k)!.range, said: b.diagnostics.map((x) => [x.code, rounded(x.data)]) };
  };
  assert.deepEqual(run([1, 0, 0]), { range: [0, 3], said: [['brep.trimAmbiguous',
    { row: 1, id: 0, trim: 1, point: [1, 0, 0], params: [0.5, 2.5] }]] });
  assert.deepEqual(run([2, 0, 0]), { range: [1, 3], said: [] });
});
