// Geometry.edgeParams on edges whose parameters come from their vertices: periods by sense, whole turns, and curves
// that close without a period (closed B-splines, nearly closed within a tolerance), each expectation from the curve's
// construction (a circle's angles, a B-spline's knots), never from cad-geom.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { BrepBuilder, type BrepData, curveEvaluator } from '@ncotb/cad-brep';
import { Geometry, init } from '../src/index.ts';

const dist = path.join(import.meta.dirname, '../dist');
const built = fs.existsSync(path.join(dist, 'cad_geom.wasm')) && fs.existsSync(path.join(dist, 'cad_geom.mjs'));
const skip = built ? false : 'cad-geom\'s module not built (run packages/cad-geom/build.sh module)';

/** Each edge's parameters by cad-geom, rounded to `digits` decimals. */
async function params(d: BrepData, edges: number[], digits = 9): Promise<number[][]> {
  using g = new Geometry(await init(), d.buffer);
  const f = 10 ** digits;
  return edges.map((e) => {
    const r = g.edgeParams(e);
    assert.equal(r.status, 'ok', `edge ${e}: status ${r.status}`);
    return [Math.round(r.t0 * f) / f, Math.round(r.t1 * f) / f];
  });
}

/** A square ring of six poles, closed or `gap` open at its junction near (1, 0, 0). */
const ring = (gap = 0) => [[1, 0, 0], [1, 1, 0], [-1, 1, 0], [-1, -1, 0], [1, -1, 0], [1, gap, 0]];

test('edgeParams: periods by sense, whole turns, a stored range, a closed B-spline once round', { skip }, async () => {
  const b = new BrepBuilder();
  const circle = b.addCurve({ kind: 'circle', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] },
    radius: 1 });
  const at = (a: number) => b.addVertex({ point: [Math.cos(a), Math.sin(a), 0] });
  const v3 = at(3), v1 = at(1);
  const spline = b.addCurve({ kind: 'bspline', degree: 2, knots: [0, 1, 2, 3, 4], multiplicities: [3, 1, 1, 1, 3],
    poles: ring(), closed: true, selfIntersect: false, form: 'unspecified' });
  const vs = b.addVertex({ point: [1, 0, 0] });
  const e = [
    b.addEdge({ curve: circle, start: v3, end: v1, sameSense: true }),
    b.addEdge({ curve: circle, start: v1, end: v3, sameSense: false }),
    b.addEdge({ curve: circle, start: v1, end: v1, sameSense: true }),
    b.addEdge({ curve: circle, start: v1, end: v1, sameSense: false }),
    b.addEdge({ curve: circle, start: v1, end: v3, sameSense: true, range: [7, 9] }),
    b.addEdge({ curve: spline, start: vs, end: vs, sameSense: true }),
    b.addEdge({ curve: spline, start: vs, end: vs, sameSense: false }),
  ];
  const r9 = (x: number) => Math.round(x * 1e9) / 1e9;
  // From 3 with the sense to 1: past 2 pi, to 1 + 2 pi; from 1 against it to 3: down past 0, to 3 - 2 pi.
  assert.deepEqual(await params(b.finish(), e), [[3, r9(1 + 2 * Math.PI)], [1, r9(3 - 2 * Math.PI)],
    [1, r9(1 + 2 * Math.PI)], [1, r9(1 - 2 * Math.PI)], [7, 9], [0, 4], [4, 0]]);
});

test('edgeParams: a vertex at a closed B-spline\'s junction takes the end the edge\'s sense needs', { skip },
  async () => {
  const b = new BrepBuilder();
  const c = b.addCurve({ kind: 'bspline', degree: 2, knots: [0, 1, 2, 3, 4], multiplicities: [3, 1, 1, 1, 3],
    poles: ring(), closed: true, selfIntersect: false, form: 'unspecified' });
  b.addItem({ kind: 'curve', ref: c });
  const mid = b.addVertex({ point: curveEvaluator(b.finish(), 0)!.point(2.5) });
  const junction = b.addVertex({ point: [1, 0, 0] });
  const e = [
    b.addEdge({ curve: c, start: mid, end: junction, sameSense: true }),
    b.addEdge({ curve: c, start: junction, end: mid, sameSense: true }),
    b.addEdge({ curve: c, start: mid, end: junction, sameSense: false }),
    b.addEdge({ curve: c, start: junction, end: mid, sameSense: false }),
  ];
  assert.deepEqual(await params(b.finish(), e, 6), [[2.5, 4], [0, 2.5], [2.5, 0], [4, 2.5]]);
});

test('edgeParams: an edge from a vertex to itself without a range is the whole curve by its sense, whether or not '
  + 'its ends meet', { skip }, async () => {
  // bug25166_piston.stp's case: a cubic B-spline whose ends are 6.6e-4 apart, uncertainty 1e-3, its edge's one
  // vertex between them; with no uncertainty but the vertex's own tolerance; and where the ends miss: 1.01e-3 apart
  // within 1e-3, and 6.6e-4 apart with no tolerance at all.
  const make = async (gap: number, uncertainty?: number, tolerance?: number) => {
    const b = new BrepBuilder(uncertainty === undefined ? {} : { uncertainty });
    const c = b.addCurve({ kind: 'bspline', degree: 3, knots: [0, 1, 2, 6], multiplicities: [4, 1, 1, 4],
      poles: ring(gap), closed: false, selfIntersect: false, form: 'unspecified' });
    const v = b.addVertex({ point: [1, gap / 2, 0], ...(tolerance === undefined ? {} : { tolerance }) });
    const e = [b.addEdge({ curve: c, start: v, end: v, sameSense: true }),
      b.addEdge({ curve: c, start: v, end: v, sameSense: false })];
    return params(b.finish(), e);
  };
  assert.deepEqual(await make(6.6e-4, 1e-3), [[0, 6], [6, 0]]);
  assert.deepEqual(await make(9.9e-4, 1e-3), [[0, 6], [6, 0]]);
  assert.deepEqual(await make(6.6e-4, undefined, 1e-3), [[0, 6], [6, 0]]);
  assert.deepEqual(await make(1.01e-3, 1e-3), [[0, 6], [6, 0]]);
  assert.deepEqual(await make(6.6e-4), [[0, 6], [6, 0]]);
});

test('edgeParams: a vertex within the uncertainty of a nearly closed B-spline\'s junction, or near one end only',
  { skip }, async () => {
  {
    const gap = 5e-4, b = new BrepBuilder({ uncertainty: 1e-3 });
    const c = b.addCurve({ kind: 'bspline', degree: 2, knots: [0, 1, 2, 3, 4], multiplicities: [3, 1, 1, 1, 3],
      poles: ring(gap), closed: false, selfIntersect: false, form: 'unspecified' });
    b.addItem({ kind: 'curve', ref: c });
    const mid = b.addVertex({ point: curveEvaluator(b.finish(), 0)!.point(2.5) });
    const junction = b.addVertex({ point: [1, gap / 2, 0] });
    const e = [b.addEdge({ curve: c, start: mid, end: junction, sameSense: true }),
      b.addEdge({ curve: c, start: junction, end: mid, sameSense: true })];
    const [r, q] = await params(b.finish(), e);
    // The junction vertex is nearer one end than the other; the edge's sense decides which it takes.
    assert.ok(Math.abs(r![1]! - 4) < 1e-3 && Math.abs(r![0]! - 2.5) < 1e-6, `${r}`);
    assert.ok(Math.abs(q![0]!) < 1e-3 && Math.abs(q![1]! - 2.5) < 1e-6, `${q}`);
  }
  {
    // Ends 9e-4 apart along x within 1e-3 (the last end at (1 - 9e-4, 0)); a vertex 9e-4 beyond it, 1.8e-3 from the
    // first end: at the junction by that end alone, so the edge from it round to the middle starts at the first end.
    // And one 9e-4 before the first end: the edge from the middle round to it ends at the last.
    const b = new BrepBuilder({ uncertainty: 1e-3 });
    const poles = [[1, 0, 0], [1, 1, 0], [-1, 1, 0], [-1, -1, 0], [1 - 9e-4, -1, 0], [1 - 9e-4, 0, 0]];
    const c = b.addCurve({ kind: 'bspline', degree: 2, knots: [0, 1, 2, 3, 4], multiplicities: [3, 1, 1, 1, 3],
      poles, closed: false, selfIntersect: false, form: 'unspecified' });
    b.addItem({ kind: 'curve', ref: c });
    const mid = b.addVertex({ point: curveEvaluator(b.finish(), 0)!.point(2.5) });
    const junction = b.addVertex({ point: [1 - 1.8e-3, 0, 0] }), before = b.addVertex({ point: [1 + 9e-4, 0, 0] });
    const e = [b.addEdge({ curve: c, start: junction, end: mid, sameSense: true }),
      b.addEdge({ curve: c, start: mid, end: before, sameSense: true })];
    const [r, q] = await params(b.finish(), e, 12);
    assert.ok(Math.abs(r![0]!) < 1e-12 && Math.abs(r![1]! - 2.5) < 1e-6, `${r}`);
    assert.ok(Math.abs(q![0]! - 2.5) < 1e-6 && Math.abs(q![1]! - 4) < 1e-12, `${q}`);
  }
  {
    // No tolerance anywhere: ends 1e-12 apart (of a size about 2) still close it.
    const b = new BrepBuilder();
    const c = b.addCurve({ kind: 'bspline', degree: 2, knots: [0, 1, 2, 3, 4], multiplicities: [3, 1, 1, 1, 3],
      poles: ring(1e-12), closed: false, selfIntersect: false, form: 'unspecified' });
    const v = b.addVertex({ point: [1, 0, 0] });
    const e = b.addEdge({ curve: c, start: v, end: v, sameSense: true });
    assert.deepEqual(await params(b.finish(), [e]), [[0, 4]]);
  }
});
