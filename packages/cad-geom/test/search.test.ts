// Geometry's one-point searches (nearestParam, nearestParams) against closed forms and dense searches: cad-brep's
// evaluators give the points, never cad-geom.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { BrepBuilder, type Curve, type Surface } from '@ncotb/cad-brep';
import { surfaceEvaluator } from '../../cad-brep/src/geometry.ts';
import { keepCurves } from '../../cad-brep/test/models.ts';
import { Geometry, init } from '../src/index.ts';

const dist = path.join(import.meta.dirname, '../dist');
const built = fs.existsSync(path.join(dist, 'cad_geom.wasm')) && fs.existsSync(path.join(dist, 'cad_geom.mjs'));
const skip = built ? false : 'cad-geom\'s module not built (run packages/cad-geom/build.sh module)';

type Vec = number[];
const far = (a: Vec, b: Vec) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, (a[2] ?? 0) - (b[2] ?? 0));
let seed = 7;
const rand = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32);

/** A wavy bicubic B-spline surface of `n` x `m` knot spans (uniform knots, clamped), u over [0, n], v over [0, m/2]. */
function wavy(n: number, m: number): Surface {
  const poles = Array.from({ length: n + 3 }, (_, i) => Array.from({ length: m + 3 },
    (_, j): Vec => [i, j, Math.sin(i * 1.3) * Math.cos(j * 0.7) + 0.3 * Math.sin(i * j)]));
  return { kind: 'bspline', uDegree: 3, vDegree: 3, uKnots: Array.from({ length: n + 1 }, (_, k) => k),
    vKnots: Array.from({ length: m + 1 }, (_, k) => k / 2), uMultiplicities: [4, ...new Array(n - 1).fill(1), 4],
    vMultiplicities: [4, ...new Array(m - 1).fill(1), 4], poles, uClosed: false, vClosed: false,
    selfIntersect: false, form: 'unspecified' } as Surface;
}

/**
 * The distance from `p` to the surface `point` over [0, U] x [0, V] by a dense search: a 600 x 250 grid, then 8 rounds
 * of a 21 x 21 grid shrinking fivefold around each of the 5 best grid points.
 */
function denseNearest(point: (u: number, v: number) => Vec, p: Vec, U: number, V: number): number {
  const at = (u: number, v: number) => far(point(u, v), p);
  const cells: [number, number, number][] = [];
  for (let i = 0; i <= 600; i++) {
    for (let j = 0; j <= 250; j++) cells.push([at(U * i / 600, V * j / 250), U * i / 600, V * j / 250]);
  }
  cells.sort((a, b) => a[0] - b[0]);
  let best = cells[0]![0];
  for (const [d0, u0, v0] of cells.slice(0, 5)) {
    let d = d0, u = u0, v = v0, hu = U / 600, hv = V / 250;
    for (let round = 0; round < 8; round++, hu /= 5, hv /= 5) {
      const [cu, cv] = [u, v];
      for (let i = -10; i <= 10; i++) {
        for (let j = -10; j <= 10; j++) {
          const uu = Math.min(U, Math.max(0, cu + hu * i / 10)), vv = Math.min(V, Math.max(0, cv + hv * j / 10));
          const x = at(uu, vv);
          if (x < d) d = x, u = uu, v = vv;
        }
      }
    }
    best = Math.min(best, d);
  }
  return best;
}

test('nearestParams: a wavy B-spline surface, points on it found again, points off it as near as a dense search',
  { skip }, async () => {
  const b = new BrepBuilder();
  b.addSurface(wavy(12, 10));
  const d = b.finish(), s = surfaceEvaluator(d, 0)!;
  using g = new Geometry(await init(), new Uint8Array(d.buffer));
  for (let k = 0; k < 10; k++) {
    const p = s.point(rand() * 12, rand() * 5);
    const uv = g.nearestParams(0, p, 1e-9)!;
    assert.ok(far(s.point(uv[0], uv[1]), p) < 1e-9, `${p}`);
  }
  // Off it, among them the points cad-brep's sampled search left farther than the dense search finds (by up to 3.7e-3:
  // Gauss-Newton from its samples stopped at a local minimum), the first by 3.7e-3.
  seed = 7;
  for (let k = 0; k < 12; k++) {
    const p = [rand() * 14 - 1, rand() * 12 - 1, rand() * 4 - 2];
    const uv = g.nearestParams(0, p, 1e-9)!;
    const dense = denseNearest(s.point, p, 12, 5), found = far(s.point(uv[0], uv[1]), p);
    assert.ok(Math.abs(found - dense) < 1e-9, `${p}: ${found} against ${dense}`);
  }
});

test('nearestParams: unbounded domains and rows that aren\'t surfaces give none', { skip }, async () => {
  const b = new BrepBuilder();
  b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  b.addSurface({ kind: 'sphere', position: { origin: [1, 2, 3], axis: [0, 0, 1], xDir: [1, 0, 0] }, radius: 2 });
  const d = b.finish();
  using g = new Geometry(await init(), new Uint8Array(d.buffer));
  assert.equal(g.nearestParams(0, [1, 2, 3], 1e-9), undefined);
  // A sphere's point off its poles: its (u, v) in closed form.
  const u = 1.1, v = 0.4;
  const p = [1 + 2 * Math.cos(v) * Math.cos(u), 2 + 2 * Math.cos(v) * Math.sin(u), 3 + 2 * Math.sin(v)];
  const uv = g.nearestParams(1, p.map((x, i) => x + 0.5 * (x - [1, 2, 3][i]!) / 2), 1e-9)!;
  assert.ok(Math.abs(uv[0] - u) < 1e-9 && Math.abs(uv[1] - v) < 1e-9, `${uv}`);
  // Below the equator (v < 0: the search's box is the domain, v over [-pi/2, pi/2]).
  const w = -0.7, q = [1 + 2 * Math.cos(w) * Math.cos(u), 2 + 2 * Math.cos(w) * Math.sin(u), 3 + 2 * Math.sin(w)];
  const uw = g.nearestParams(1, q, 1e-9)!;
  assert.ok(Math.abs(uw[0] - u) < 1e-9 && Math.abs(uw[1] - w) < 1e-9, `${uw}`);
  assert.equal(g.nearestParams(7, p, 1e-9), undefined);
  // A point not finite, or without its z: none.
  assert.equal(g.nearestParams(1, [NaN, 2, 3], 1e-9), undefined);
  assert.equal(g.nearestParams(1, [1, 2], 1e-9), undefined);
});

test('nearestParam: a circle in closed form, a B-spline curve as near as a dense search, ranges and their limits',
  { skip }, async () => {
  const circle: Curve = { kind: 'circle', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] },
    radius: 3 };
  const poles: Vec[] = Array.from({ length: 9 }, (_, i) => [i, Math.sin(i * 1.7) * 2, Math.cos(i * 0.9)]);
  const spline = { kind: 'bspline', degree: 3, knots: [0, 1, 2, 3, 4, 5, 6], multiplicities: [4, 1, 1, 1, 1, 1, 4],
    poles, closed: false, selfIntersect: false, form: 'unspecified' } as Curve;
  const line: Curve = { kind: 'line', point: [0, 0, 0], direction: [1, 0, 0], magnitude: 1 };
  const b = new BrepBuilder();
  for (const c of [circle, spline, line]) b.addCurve(c);
  keepCurves(b, [{ row: 0, dim: 3 }, { row: 1, dim: 3 }, { row: 2, dim: 3 }]);
  const d = b.finish();
  using g = new Geometry(await init(), new Uint8Array(d.buffer));
  // The circle: atan2 of the point's projection, off the plane and outside the radius alike.
  for (const t of [0.3, 2.9, 5.5]) {
    const p = [5 * Math.cos(t), 5 * Math.sin(t), 1.5];
    assert.ok(Math.abs(g.nearestParam(0, p, 1e-9)! - t) < 1e-9, `${t}`);
  }
  // Within a range: the nearer end where the foot is outside it.
  assert.ok(Math.abs(g.nearestParam(0, [5 * Math.cos(2.9), 5 * Math.sin(2.9), 0], 1e-9, [0, 1])! - 1) < 1e-9);
  // The B-spline: as near as dense samples refined (its points from its own evaluator).
  const { curveEvaluator } = await import('../../cad-brep/src/geometry.ts');
  const c = curveEvaluator(d, 1)!;
  for (let k = 0; k < 8; k++) {
    const p = [rand() * 9 - 0.5, rand() * 6 - 3, rand() * 3 - 1.5];
    const t = g.nearestParam(1, p, 1e-9)!;
    let best = Infinity, at = 0;
    for (let i = 0; i <= 60000; i++) {
      const x = far(c.point(6 * i / 60000), p);
      if (x < best) best = x, at = 6 * i / 60000;
    }
    for (let h = 6 / 60000; h > 1e-14; h /= 10) {
      for (let i = -10; i <= 10; i++) {
        const tt = Math.min(6, Math.max(0, at + h * i / 10)), x = far(c.point(tt), p);
        if (x < best) best = x, at = tt;
      }
    }
    assert.ok(Math.abs(far(c.point(t), p) - best) < 1e-9, `${p}: ${far(c.point(t), p)} against ${best}`);
  }
  // A range given backwards (the search's status outOfDomain), a point not finite: none.
  assert.equal(g.nearestParam(0, [3, 0, 0], 1e-9, [3, 1]), undefined);
  assert.equal(g.nearestParam(0, [NaN, 0, 0], 1e-9), undefined);
  assert.equal(g.nearestParam(0, [0, Infinity, 0], 1e-9), undefined);
  // An unbounded line without a range, and a row that isn't a curve: none.
  assert.equal(g.nearestParam(2, [1, 1, 1], 1e-9), undefined);
  assert.ok(Math.abs(g.nearestParam(2, [1, 1, 1], 1e-9, [-10, 10])! - 1) < 1e-12);
  assert.equal(g.nearestParam(9, [1, 1, 1], 1e-9), undefined);
});

test('nearestParam: many near approaches (the nearest one minimum among many), and a rational circle', { skip },
  async () => {
  // A zigzag polyline of 12 crests 10 high, a point just above the 9th (at t = 17): every crest is a local minimum of
  // the distance, the troughs far below. A rational quarter circle (weights 1, sqrt(2)/2, 1): its own points found
  // again.
  const w = Math.SQRT1_2;
  const b = new BrepBuilder();
  b.addCurve({ kind: 'polyline', points: Array.from({ length: 25 }, (_, k) => [k, k % 2 ? 10 : 0, 0]) });
  b.addCurve({ kind: 'bspline', degree: 2, knots: [0, 1], multiplicities: [3, 3], poles: [[1, 0, 0], [1, 1, 0],
    [0, 1, 0]], weights: [1, w, 1], closed: false, selfIntersect: false, form: 'circular_arc' } as Curve);
  keepCurves(b, [{ row: 0, dim: 3 }, { row: 1, dim: 3 }]);
  const d = b.finish();
  using g = new Geometry(await init(), new Uint8Array(d.buffer));
  assert.ok(Math.abs(g.nearestParam(0, [17, 11, 0], 1e-9)! - 17) < 1e-9);
  const { curveEvaluator } = await import('../../cad-brep/src/geometry.ts');
  const q = curveEvaluator(d, 1)!;
  for (const t of [0.13, 0.5, 0.81]) assert.ok(Math.abs(g.nearestParam(1, q.point(t), 1e-12)! - t) < 1e-10, `${t}`);
});
