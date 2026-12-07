// fix/domain.ts: healed p-curves' poles clamped onto their surface's domain, but for directions consumers read as
// periodic (the surface closing in fact among them); measure.ts's spaced.
import assert from 'node:assert/strict';
import test from 'node:test';
import { BrepBuilder, CURVE_KIND } from '@ncotb/cad-brep';
import { Geometry, init } from '@ncotb/cad-geom';
import type { Curve2 } from '../src/edit.ts';
import { closesInFact, evalCurve2, intoDomain, overshoot, placeOn } from '../src/fix/domain.ts';
import { spaced } from '../src/measure.ts';

const module = await init();

/** A cubic Bezier p-curve (one span over [0, 1]) through the four poles, rational where weights are given. */
function bezier(poles: [number, number][], weights?: number[]): Curve2 {
  return { kind: CURVE_KIND.bspline, reals: [0, 1, ...poles.flat(), ...weights ?? []],
    ints: [3, 4, 2, weights ? 1 : 0, 0, 0, 0, 4, 4] };
}
const polesOf = (c: Curve2) => Array.from({ length: c.ints[1]! }, (_, j) => [c.reals[c.ints[2]! + 2 * j]!,
  c.reals[c.ints[2]! + 2 * j + 1]!]);

test('poles past a side are clamped onto it, in the directions asked, and the moves reported', () => {
  // Ending a hair past v = 1 (a fit's overshoot along the iso-line), its first pole a hair below u = 0.
  const c = bezier([[-2e-6, 0.2], [0.3, 0.6], [0.6, 0.9], [0.9, 1 + 3e-5]], [1, 0.8, 0.8, 1]);
  const [ou, ov] = overshoot(c, [0, 1], [0, 1]);
  assert.ok(Math.abs(ou - 2e-6) < 1e-18 && Math.abs(ov - 3e-5) < 1e-15, `${ou} ${ov}`);
  const p = intoDomain(c, [0, 1], [0, 1], true, true);
  assert.deepEqual(polesOf(p.curve), [[0, 0.2], [0.3, 0.6], [0.6, 0.9], [0.9, 1]]);
  assert.ok(Math.abs(p.du - 2e-6) < 1e-18 && Math.abs(p.dv - 3e-5) < 1e-15);
  // Knots, weights and ints untouched; the input not changed.
  assert.deepEqual(Array.from(p.curve.reals).slice(0, 2), [0, 1]);
  assert.deepEqual(Array.from(p.curve.reals).slice(-4), [1, 0.8, 0.8, 1]);
  assert.deepEqual(p.curve.ints, c.ints);
  assert.equal(polesOf(c)[3]![1], 1 + 3e-5);
  // Only v asked (u periodic on the face, say): u left as it is.
  const q = intoDomain(c, [0, 1], [0, 1], false, true);
  assert.deepEqual(polesOf(q.curve)[0], [-2e-6, 0.2]);
  assert.equal(q.du, 0);
});

test('a side whose bound is infinite stays open; other kinds and curves inside are left', () => {
  const c = bezier([[0.1, -5], [0.2, 0], [0.3, 0.5], [0.4, 7]]);
  assert.deepEqual(overshoot(c, [0, 1], [-Infinity, Infinity]), [0, 0]);
  const p = intoDomain(c, [0, 1], [-Infinity, Infinity], true, true);
  assert.deepEqual(polesOf(p.curve), polesOf(c));
  assert.equal(p.du + p.dv, 0);
  const line: Curve2 = { kind: CURVE_KIND.line, reals: [0, 1.5, 1, 0, 1], ints: [] };
  assert.deepEqual(overshoot(line, [0, 1], [0, 1]), [0, 0]);
  assert.equal(intoDomain(line, [0, 1], [0, 1], true, true).curve, line);
  const inside = bezier([[0.1, 0.1], [0.2, 0.2], [0.3, 0.3], [0.4, 0.4]]);
  assert.deepEqual(overshoot(inside, [0, 1], [0, 1]), [0, 0]);
});

test('evalCurve2: a rational cubic Bezier against its closed form, a line by its parameter', () => {
  const P: [number, number][] = [[0, 0], [1, 2], [3, 2], [4, 0]], w = [1, 0.5, 2, 1];
  const c = bezier(P, w);
  for (const t of [0, 0.25, 0.5, 0.9, 1]) {
    const B = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
    const W = B.reduce((s, b, i) => s + b * w[i]!, 0);
    const x = B.reduce((s, b, i) => s + b * w[i]! * P[i]![0], 0) / W, y = B.reduce((s, b, i) => s + b * w[i]! *
      P[i]![1], 0) / W;
    const q = evalCurve2(c, t)!;
    assert.ok(Math.abs(q[0] - x) < 1e-14 && Math.abs(q[1] - y) < 1e-14, `${t}: ${q} vs ${x}, ${y}`);
  }
  const line: Curve2 = { kind: CURVE_KIND.line, reals: [1, 2, 0.6, 0.8, 5], ints: [] };
  assert.deepEqual(evalCurve2(line, 2), [1 + 2 * 5 * 0.6, 2 + 2 * 5 * 0.8]);
});

test('a line past a side at its range\'s end is passed through its ends clamped, in the same parameter', () => {
  // Along v = 1 (an iso-line), its end at t = 5 a hair past; its parameter running over [2, 5].
  const line: Curve2 = { kind: CURVE_KIND.line, reals: [0.1, 1 - 4e-9, 0.6, 0.8 * 1e-8 / 0.6, 0.1], ints: [] };
  const range: [number, number] = [2, 5];
  const [, ov] = overshoot(line, [0, 1], [0, 1], range);
  assert.ok(ov > 0, `${ov}`);
  const p = intoDomain(line, [0, 1], [0, 1], false, true, range);
  const a = evalCurve2(p.curve, 2)!, b = evalCurve2(p.curve, 5)!, a0 = evalCurve2(line, 2)!, b0 = evalCurve2(line, 5)!;
  assert.ok(Math.abs(a[0] - a0[0]) < 1e-15 && Math.abs(a[1] - a0[1]) < 1e-15, `start kept: ${a} vs ${a0}`);
  assert.ok(Math.abs(b[0] - b0[0]) < 1e-15 && b[1] === 1, `end on the side: ${b}`);
  assert.ok(Math.abs(p.dv - ov) < 1e-15);
});

test('spaced: n points from t0 to t1, the ends themselves, where interpolating the last rounds past it', () => {
  const r0 = 0.9999999995032126;
  assert.ok(r0 + (0 - r0) * 10 / 10 < 0);
  const ts = spaced(r0, 0, 11);
  assert.equal(ts.length, 11);
  assert.equal(ts[0], r0);
  assert.equal(ts[10], 0);
  ts.slice(1, -1).forEach((t, i) => assert.equal(t, r0 + (0 - r0) * (i + 1) / 10));
  assert.deepEqual(spaced(2, 3, 2), [2, 3]);
  assert.deepEqual(spaced(0, 1, 5), [0, 0.25, 0.5, 0.75, 1]);
});

/**
 * A B-spline surface, linear in both directions, round a square of side `side` in u (its corners at u = 0, 1/4, 1/2,
 * 3/4 and 1, the last pole row `gap` along x from the first) and up z in v from 0 to its heights per row (10 by
 * default), not marked periodic or closed; uncertainty `tol` (0.01); `thin`: a rectangle `thin` by `side` instead.
 * Also a cylinder (periodic in u), a plane, and the ring extruded along z.
 */
function tube({ side = 10, gap = 0, tol = 0.01, heights = [10, 10, 10, 10, 10], thin = 0 } = {}) {
  const b = new BrepBuilder({ uncertainty: tol }), s = side;
  const ring = thin ? [[0, 0], [thin, 0], [thin, s], [0, s], [gap, 0]] : [[0, 0], [s, 0], [s, s], [0, s], [gap, 0]];
  const surface = b.addSurface({ kind: 'bspline', uDegree: 1, vDegree: 1, uKnots: [0, 0.25, 0.5, 0.75, 1],
    vKnots: [0, 1], uMultiplicities: [2, 1, 1, 1, 2], vMultiplicities: [2, 2],
    poles: ring.map(([x, y], k) => [[x!, y!, 0], [x!, y!, heights[k]!]]), uClosed: false, vClosed: false,
    selfIntersect: false, form: 'unspecified' });
  const cylinder = b.addSurface({ kind: 'cylinder', radius: 2,
    position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  // The same ring as a closed linear B-spline curve extruded along z: v (the extrusion's) infinite.
  const profile = b.addCurve({ kind: 'bspline', degree: 1, knots: [0, 0.25, 0.5, 0.75, 1],
    multiplicities: [2, 1, 1, 1, 2], poles: ring.map(([x, y]) => [x!, y!, 0]), closed: false, selfIntersect: false,
    form: 'unspecified' });
  const extrusion = b.addSurface({ kind: 'extrusion', curve: profile, direction: [0, 0, 1], magnitude: 1 });
  const g = new Geometry(module, new Uint8Array(b.finish().buffer));
  return { g, surface, cylinder, plane, extrusion, tol };
}
const closes = (t: ReturnType<typeof tube>, row = t.surface) => closesInFact(t.g, row, t.g.surfaceInfo(row), t.tol);

test('closesInFact: a direction whose ends are one curve within the tolerance, on a surface wide across it, closes; '
  + 'its range its period', () => {
  assert.deepEqual(closes(tube()), [1, 0]);
  assert.deepEqual(closes(tube({ gap: 0.009 })), [1, 0]);
  // The ends apart by more than the tolerance; the surface too narrow across it (4 x 0.002 < 10 x 0.01).
  assert.deepEqual(closes(tube({ gap: 0.011 })), [0, 0]);
  assert.deepEqual(closes(tube({ side: 0.002 })), [0, 0]);
  assert.deepEqual(closes(tube({ side: 0.03 })), [1, 0]);
  // Wide by its whole length round, not its first step's: a rectangle 0.001 by 10.
  assert.deepEqual(closes(tube({ thin: 0.001 })), [1, 0]);
  // A periodic direction its own period; an infinite range open.
  const t = tube();
  const [pu, pv] = closes(t, t.cylinder);
  assert.ok(Math.abs(pu - 2 * Math.PI) < 1e-12 && pv === 0, `${pu} ${pv}`);
  assert.deepEqual(closes(t, t.plane), [0, 0]);
  // Across an infinite range, its ends compared over [-1, 1] of it: the extrusion of a closed ring closes in u.
  assert.deepEqual(closes(t, t.extrusion), [1, 0]);
  const open = tube({ gap: 0.011 });
  assert.deepEqual(closes(open, open.extrusion), [0, 0]);
  // Not evaluated: not told.
  const refused = { evalSurface: () => ({ status: 'ok', statuses: [0, 3], values: new Float64Array(6) }) };
  const info = t.g.surfaceInfo(t.surface);
  assert.deepEqual(closesInFact(refused as unknown as Geometry, t.surface, info, 0.01), [NaN, NaN]);
});

test('placeOn: a curve past a side a consumer reads as periodic is left there; one past a side not periodic is '
  + 'clamped, the move measured where consumers read the curve; not told, undecided', () => {
  // On a tube whose rows rise 10, 20, 10, 20 and 10 (closed in u): a line in (u, v) from (0.9, 0.5) to (1.3, 0.5 +
  // 0.4 dv), along u = 1 - ... wrapped to [0.9, 1] and [0, 0.3]; past v = 1 too where dv is large.
  const t = tube({ heights: [10, 20, 10, 20, 10] }), si = t.g.surfaceInfo(t.surface), range: [number, number] = [0, 1];
  const line = (v0: number, v1: number): Curve2 => {
    const dx = 0.4, dy = v1 - v0, m = Math.hypot(dx, dy);
    return { kind: CURVE_KIND.line, reals: [0.9, v0, dx / m, dy / m, m], ints: [] };
  };
  const read = () => closes(t);
  // Past u = 1 alone: nothing moves (it's periodic).
  assert.equal(placeOn(t.g, t.surface, si, line(0.5, 0.5), range, read, 65), undefined);
  // Read as not periodic: u clamped to 1.
  const clamped = placeOn(t.g, t.surface, si, line(0.5, 0.5), range, () => [0, 0], 65);
  assert.ok(clamped && clamped !== 'undecided' && Math.abs(clamped.placed.du - 0.3) < 1e-12, JSON.stringify(clamped));
  // Past v = 1 by 1e-3 at its end too: v clamped, u left; the move where the curve is read (u = 0.25 on the wrap,
  // a row 20 high) not at u = 1 (10 high).
  const both = placeOn(t.g, t.surface, si, line(0.5, 1.001), range, read, 65);
  assert.ok(both && both !== 'undecided', JSON.stringify(both));
  assert.equal(both.placed.du, 0);
  assert.ok(Math.abs(both.placed.dv - 0.001) < 1e-12, `${both.placed.dv}`);
  assert.ok(both.moved > 0.015 && both.moved < 0.021, `${both.moved}`);
  // The period not told: nothing placed.
  assert.equal(placeOn(t.g, t.surface, si, line(0.5, 0.5), range, () => [NaN, 0], 65), 'undecided');
  assert.equal(placeOn(t.g, t.surface, si, line(0.5, 0.5), range, () => [1, NaN], 65), 'undecided');
  // Inside: nothing asked.
  const inside: Curve2 = { kind: CURVE_KIND.line, reals: [0.1, 0.1, 1, 0, 0.4], ints: [] };
  assert.equal(placeOn(t.g, t.surface, si, inside, range, () => { throw new Error('asked'); }, 65),
    undefined);
});
