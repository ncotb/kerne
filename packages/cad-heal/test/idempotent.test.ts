import assert from 'node:assert/strict';
import test from 'node:test';
import { BrepBuilder, type BrepData, writeBrep } from '@ncotb/cad-brep';
import { init } from '@ncotb/cad-geom';
import { healPart, type HealOptions } from '../src/index.ts';
import { settleEnds } from '../src/fix/settle.ts';
import { collapsed, COLLAPSED_SHARE, loopsArea } from '../src/fix/tight.ts';
import { bsplineCylinder, cylinderSide, line2, planeArc, planeHalves, rationalArc } from './models.ts';
import { dataOf, freshIdsApart, pcurveOf } from './util.ts';

const module = await init();
const TWO_PI = 2 * Math.PI;

/** A model healed by `opts`, then its healed model healed again by them afresh (no analysis): the same model but for
 * fresh ids, else the differences. */
async function twice(d: BrepData, opts: HealOptions) {
  const once = await healPart(d, opts, module);
  const again = await healPart(once.model, opts, module);
  return { once, again, apart: freshIdsApart({ model: again.model }, { model: once.model }, d.part.nextId[0]!)
    .problems };
}

test('a written p-curve\'s domain bounds its edge\'s range as a kept one\'s does: the range clamped once', async () => {
  // The two squares' shared edge, its range [0, 1]: its left use kept (the same parameter, its domain 1e-10 past the
  // range's end), its right use rewritten by pcurveReparam onto [0, 1] exactly. The range stays on the end both
  // domains share, 1: healing again, which keeps both, has nothing to clamp.
  const d = planeHalves([0, 1 + 1e-10], [3, 5]).finish();
  const { once, apart } = await twice(d, {});
  const e = [...once.model.edge.id].indexOf(30);
  assert.deepEqual([...once.model.edge.range.subarray(2 * e, 2 * e + 2)], [0, 1]);
  assert.deepEqual(apart, []);
});

test('a written circle\'s domain is one turn from 0: an edge\'s range a rounding past its start clamped once',
  async () => {
    // A half disk on z = 0: the half circle's edge given the range [1e-12, pi], no p-curves. pcurveMissingOnPlane
    // writes the circle's image, its domain [0, 2 pi]; the range's start is taken onto 0 then, not by healing again.
    const b = new BrepBuilder({ uncertainty: 1e-6 });
    const position = { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
    const plane = b.addSurface({ kind: 'plane', position });
    const v0 = b.addVertex({ point: [1, 0, 0] }), v1 = b.addVertex({ point: [-1, 0, 0] });
    const arc = b.addEdge({ curve: b.addCurve({ kind: 'circle', position, radius: 1 }), start: v0, end: v1,
      sameSense: true, range: [1e-12, Math.PI], id: 51 });
    const back = b.addEdge({ curve: b.addCurve({ kind: 'line', point: [-1, 0, 0], direction: [1, 0, 0],
      magnitude: 1 }), start: v1, end: v0, sameSense: true, range: [0, 2], id: 52 });
    const face = b.addFace({ surface: plane, sameSense: true, id: 7, loops: [{ kind: 'edge', bound: 'outer',
      coedges: [{ edge: arc, orientation: 'forward' }, { edge: back, orientation: 'forward' }] }] });
    const shell = b.addShell({ kind: 'open', faces: [{ face, sense: true }] });
    b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: shell, sense: true }] }) });
    const { once, apart } = await twice(b.finish(), { fixes: { pcurveMissingOnPlane: true } });
    assert.equal(pcurveOf(once.model, 0)!.kind, 2, 'a circle');
    assert.deepEqual([...once.model.edge.range.subarray(0, 2)], [0, Math.PI]);
    assert.deepEqual(apart, []);
  });

test('pcurveReplace on a plane drops an off p-curve; pcurveMissingOnPlane on makes it in the same healing',
  async () => {
    const d = planeArc(rationalArc([[0, 0], [1, 1.2], [2, 0]], [1, 0.5, 2]), [0, 1]).finish();
    const { once, apart } = await twice(d, { fixes: { pcurveMissingOnPlane: true } });
    assert.ok(once.model.coedge.pcurve[0]! >= 0, 'made, not left bare');
    assert.deepEqual(pcurveOf(once.model, 0)!.kind, 6, 'the arc\'s image, a B-spline');
    assert.deepEqual(apart, []);
  });

test('pcurveReplace: a replacement the given p-curve itself to rounding is kept, not written again', async () => {
  // The bottom circle 0.005 off the cylinder, its p-curve half a unit off in v; its vertex 0.02 off the circle. The
  // first healing replaces the p-curve with the projection; with edgeTolerance off nothing grows to cover the vertex's
  // gap, so healing again measures the projection off by it, more than the projection's own error.
  const src = cylinderSide({ bottom: { pcurve: line2([0, 0.5], [1, 0]), range: [0, TWO_PI] } }, 1e-6, 0, undefined,
    2.005).finish();
  const point = src.vertex.point.slice();
  point[0] = 2.02;
  const d = writeBrep((c) => c.table === 'vertex' && c.column === 'point' ? point
    : (src as unknown as Record<string, Record<string, ArrayLike<number>>>)[c.table]![c.column]!);
  const opts = { fixes: { edgeTolerance: false, vertexTolerance: false, pcurveEnds: false } };
  const { once, again, apart } = await twice(d, opts);
  assert.ok(once.diagnostics.some((x) => x.code === 'heal.pcurvesReplaced'), 'the first healing replaces it');
  assert.ok(!again.diagnostics.some((x) => x.code === 'heal.pcurvesReplaced'), 'healing again keeps it');
  const kept = again.diagnostics.find((x) => x.code === 'heal.pcurvesKept');
  assert.equal(dataOf(kept, 'heal.pcurvesKept').why, 'notNearer');
  assert.deepEqual(apart, []);
});

test('settleEnds measures a p-curve whose ends lie past a periodic side, as the curves\' fixes do', () => {
  // A B-spline cylinder (closed in fact in u, period 1 to the face API; not evaluated past u = 1): the seam's up use
  // a period up (u = 2) and 0.01 high in v at its start, so its bottom end lies 0.01 off its vertex.
  const d = bsplineCylinder(line2([2, 0.01], [0, 1]), [0, 4.99]).finish();
  const s = settleEnds(module, d, new Set(['pcurveEnds']));
  assert.ok(s, 'grown');
  assert.ok(s.model.vertex.tolerance[0]! >= 0.01, `the bottom vertex: ${s.model.vertex.tolerance[0]}`);
});

test('pcurveTight\'s verdict: exact feet bounding nothing past rounding collapse nothing; a thin region does',
  () => {
    // A band's two loops, circles that are lines in (u, v) on a surface that doesn't close: u fixed, v along, the
    // exact feet's u wandering by rounding.
    const band = (u: number, wander: number) => Array.from({ length: 17 }, (_, i) =>
      [u + wander * Math.sin(i), 8.796 * i / 16]).flat();
    const loose = loopsArea([band(-26.464, 0), band(-24.321, 0)], 0, 0);
    const exact = loopsArea([band(-26.464, 1e-13), band(-24.321, -1e-13)], 0, 0);
    assert.equal(loose.area, 0);
    assert.ok(exact.area > 0 && exact.area <= exact.noise, `rounding: ${exact.area} within ${exact.noise}`);
    assert.ok(loose.area < COLLAPSED_SHARE * exact.area, 'the share alone would call it collapsed');
    assert.equal(collapsed(loose.area, exact), false);
    // A strip 1e-4 wide whose loose image is a line: collapsed.
    const strip = loopsArea([[0, 0, 10, 0, 10, 1e-4, 0, 1e-4]], 0, 0);
    assert.ok(strip.area > strip.noise);
    assert.equal(collapsed(0, strip), true);
    assert.equal(collapsed(0.5 * strip.area, strip), false, 'half its area kept: not collapsed');
  });
