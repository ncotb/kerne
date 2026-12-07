// Samples over a range taken to its end exactly (measure.ts's spaced) at each site that samples one: a B-spline whose
// last knot is 0.3, over [R, 0.3], where R + (0.3 - R) x 32 / 32 rounds past 0.3 and evaluation there is refused.
import assert from 'node:assert/strict';
import test from 'node:test';
import { BrepBuilder } from '@ncotb/cad-brep';
import { Geometry, init } from '@ncotb/cad-geom';
import { measure } from '../src/fix/coincident.ts';
import { curveOffSurface } from '../src/fix/tolerance.ts';
import { measureGiven, tolerances } from '../src/measure.ts';

const module = await init();
const R = 0.0014199774006779797;

/**
 * On the plane z = 0, uncertainty 0.01: B a linear B-spline over [0, 0.3] from (0, 0, 0) to (10, 0, 0), its edge from
 * V (at R) to W (10, 0, 0), its use given the p-curve (u, v) = (t x 10 / 0.3, 0); A a line from V to Y (10, 0.001, 0),
 * within the tolerance of B all along; a third edge W to Y. One face, its loop A reversed, B, WY.
 */
function pair() {
  const b = new BrepBuilder({ uncertainty: 0.01 });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const curveB = b.addCurve({ kind: 'bspline', degree: 1, knots: [0, 0.3], multiplicities: [2, 2],
    poles: [[0, 0, 0], [10, 0, 0]], closed: false, selfIntersect: false, form: 'unspecified' });
  const x = R * 10 / 0.3, V = b.addVertex({ point: [x, 0, 0] }), W = b.addVertex({ point: [10, 0, 0] });
  const Y = b.addVertex({ point: [10, 0.001, 0] });
  const line = (p: number[], q: number[]) => {
    const dir = q.map((c, i) => c - p[i]!), l = Math.hypot(...dir);
    return b.addCurve({ kind: 'line', point: p, direction: dir.map((c) => c / l), magnitude: 1 });
  };
  const eA = b.addEdge({ curve: line([x, 0, 0], [10, 0.001, 0]), start: V, end: Y, sameSense: true, id: 1 });
  const eB = b.addEdge({ curve: curveB, start: V, end: W, sameSense: true, range: [R, 0.3], id: 2 });
  const eC = b.addEdge({ curve: line([10, 0, 0], [10, 0.001, 0]), start: W, end: Y, sameSense: true, id: 3 });
  const pB = b.addCurve({ kind: 'line', point: [0, 0], direction: [1, 0], magnitude: 10 / 0.3 });
  const face = b.addFace({ surface: plane, sameSense: true, id: 4, loops: [{ kind: 'edge', bound: 'outer',
    coedges: [{ edge: eA, orientation: 'reversed' }, { edge: eB, orientation: 'forward', pcurve: pB },
      { edge: eC, orientation: 'forward' }] }] });
  b.addItem({ kind: 'face', ref: face });
  const d = b.finish();
  return { d, g: new Geometry(module, new Uint8Array(d.buffer)), plane, curveB, eB, V };
}

test('the rounding: R + (0.3 - R) x 32 / 32 is past 0.3', () => {
  assert.ok(R + (0.3 - R) * 32 / 32 > 0.3);
});

test('curveOffSurface: a curve over a range whose last sample interpolated rounds past it, measured', () => {
  const { g, plane, curveB } = pair();
  const x = curveOffSurface(g, curveB, [R, 0.3], plane, 0.01);
  assert.ok(x >= 0 && x < 1e-9, `${x}`);
});

test('measureGiven: a given p-curve over a range whose last sample interpolated rounds past it, measured', () => {
  const { d, g, plane } = pair();
  const m = measureGiven(g, d, 1, plane, [R, 0.3], () => [[R, 0.3]], 0.01);
  assert.notEqual(m.kind, 'unmeasured', JSON.stringify(m));
});

test('coincidentEdges\' measure: a pair whose edge\'s range\'s last sample interpolated rounds past it, measured',
  () => {
  const { d, g, eB, V } = pair();
  const params = (e: number) => {
    if (e === eB) return [R, 0.3] as [number, number];
    const r = g.edgeParams(e);
    return r.status === 'ok' ? [r.t0, r.t1] as [number, number] : undefined;
  };
  const s = measure(g, params, d, { f: 0, l: 0, a: 0, b: 1, v: V }, tolerances(d).edge);
  assert.ok(s, 'measured');
});
