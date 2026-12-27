// surfaceFace (fix/surface.ts): bare B-spline surfaces made faces over their natural bounds where edgeSew sews them,
// in healPart with edgeSew after it. Expectations by hand from the fixtures' poles.
import assert from 'node:assert/strict';
import test from 'node:test';
import { BODY_KIND, BOUND, type BrepData, brepFromJson, brepToJson, curveEvaluator, ITEM_KIND, normalAt, rowCount,
  SHELL_KIND, surfaceEvaluator } from '@ncotb/cad-brep';
import { init } from '@ncotb/cad-geom';
import { healPart } from '../src/index.ts';
import { surfaceFaces, surfaceWork } from '../src/fix/surface.ts';
import { dataOf, fixErrors } from './util.ts';
import { bareSurfaces, spindle } from './fixtures.ts';
import { planeHalves } from './models.ts';

const module = await init();

type P = [number, number, number];

const bare = (surfaces: P[][][]) => bareSurfaces(surfaces);

/** The farthest a use's p-curve, on its face's surface, lies from its edge's curve, at the edge's range's ends and
 * middle (each use's p-curve in the edge's parameter). */
function pcurveGap(m: BrepData): number {
  let worst = 0;
  for (let f = 0; f < rowCount(m, 'face'); f++) for (let l = m.face.firstLoop[f]!; l < m.face.firstLoop[f]!
    + m.face.loopCount[f]!; l++) for (let c = m.loop.first[l]!; c < m.loop.first[l]! + m.loop.count[l]!; c++) {
    const e = m.coedge.edge[c]!;
    const s = surfaceEvaluator(m, m.face.surface[f]!)!, pc = curveEvaluator(m, m.coedge.pcurve[c]!)!;
    const ec = curveEvaluator(m, m.edge.curve[e]!)!, [t0, t1] = [m.edge.range[2 * e]!, m.edge.range[2 * e + 1]!];
    for (const t of [t0, (t0 + t1) / 2, t1]) {
      const uv = pc.point(t), p = s.point(uv[0]!, uv[1]!), q = ec.point(t);
      worst = Math.max(worst, Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!));
    }
  }
  return worst;
}

/** Each face's outward-ness: its normal (its surface's, turned where its sense is false) at the patch's middle,
 * against the direction from the z axis. */
function outward(m: BrepData): boolean[] {
  const out: boolean[] = [];
  for (let f = 0; f < rowCount(m, 'face'); f++) {
    const s = surfaceEvaluator(m, m.face.surface[f]!)!, n = normalAt(s, 0.5, 0.5)!, p = s.point(0.5, 0.5);
    const sign = m.face.sameSense[f] ? 1 : -1;
    out.push(sign * (n[0]! * p[0]! + n[1]! * p[1]!) > 0);
  }
  return out;
}

test('surfaceFace: two patches sharing a boundary made faces, sewn into one sheet; their ids fresh, copies of the '
  + 'surfaces\'', async () => {
  // (Two bilinear patches, z = 0: x 0 to 1 and 1 to 2, y 0 to 1; the shared boundary x = 1.)
  const d = bare([[[[0, 0, 0], [0, 1, 0]], [[1, 0, 0], [1, 1, 0]]], [[[1, 0, 0], [1, 1, 0]], [[2, 0, 0], [2, 1, 0]]]]);
  const r = surfaceFaces(module, d)!;
  assert.deepEqual(r.surfaces, [10, 20]);
  assert.equal(r.faces.length, 2);
  assert.ok(r.faces.every((x) => x > 20));
  // Rows appended, the given ones (none of these kinds) kept.
  assert.equal(rowCount(r.model, 'face'), 2);
  assert.deepEqual([...r.faceFrom], [-1, -1]);
  // Every use's p-curve on its edge; each face's one loop its outer bound.
  assert.ok(pcurveGap(r.model) < 1e-12, `${pcurveGap(r.model)}`);
  assert.deepEqual([...r.model.loop.bound], [BOUND.outer, BOUND.outer]);
  // Each face a copy of its surface (the copy table names the source's id).
  for (let k = 0; k < 2; k++) {
    const c = [...r.model.copy.id].indexOf(r.faces[k]!);
    assert.equal(r.model.copy.source[c], r.surfaces[k]);
  }
  const h = await healPart(d, {}, module);
  const m = h.model;
  assert.deepEqual(fixErrors(m), []);
  assert.deepEqual(dataOf(h.diagnostics.find((x) => x.code === 'heal.surfaceFace'), 'heal.surfaceFace').surfaces,
    [10, 20]);
  assert.ok(h.diagnostics.some((x) => x.code === 'heal.edgeSew'));
  // One sheet body of one open shell of both faces; the items one body item.
  assert.equal(rowCount(m, 'body'), 1);
  assert.equal(m.body.kind[0], BODY_KIND.sheet);
  assert.equal(m.shell.count[0], 2);
  assert.equal(m.shell.kind[0], SHELL_KIND.open);
  assert.deepEqual([...m.item.kind], [ITEM_KIND.body]);
  // Seven edges: the shared one used twice, the six rim edges once.
  const uses = new Map<number, number>();
  for (let c = 0; c < rowCount(m, 'coedge'); c++) uses.set(m.coedge.edge[c]!, (uses.get(m.coedge.edge[c]!) ?? 0) + 1);
  assert.equal(rowCount(m, 'edge'), 7);
  assert.deepEqual([...uses.values()].sort(), [1, 1, 1, 1, 1, 1, 2]);
  assert.equal(rowCount(m, 'vertex'), 6);
});

test('surfaceFace: a spindle with poles at both ends, its patches facing in, healed into a solid facing out',
  async () => {
  for (const inward of [true, false]) {
    const d = bare(spindle(inward));
    const h = await healPart(d, {}, module);
    const m = h.model;
    assert.deepEqual(fixErrors(m), [], `inward ${inward}`);
    assert.equal(rowCount(m, 'face'), 4);
    // Each face two edges, its meridians from N to T (its pole sides left out): four meridians, each used twice; the
    // two poles the only vertices.
    assert.equal(rowCount(m, 'edge'), 4, `inward ${inward}`);
    assert.equal(rowCount(m, 'coedge'), 8);
    assert.equal(rowCount(m, 'vertex'), 2);
    assert.equal(rowCount(m, 'body'), 1);
    assert.equal(m.body.kind[0], BODY_KIND.solid, `inward ${inward}`);
    assert.equal(m.shell.kind[0], SHELL_KIND.closed);
    assert.deepEqual(outward(m), [true, true, true, true], `inward ${inward}`);
    assert.ok(pcurveGap(surfaceFaces(module, d)!.model) < 1e-12);
    // (Canonical: a JSON round trip gives it back.)
    assert.ok(Buffer.from(brepFromJson(brepToJson(m)).buffer).equals(Buffer.from(m.buffer)));
  }
  // Each nose's two poles apart by less than the part's tolerance: still a pole, its corners one vertex.
  const m = (await healPart(bare(spindle(false, 1e-5)), {}, module)).model;
  assert.deepEqual([rowCount(m, 'edge'), rowCount(m, 'vertex'), m.body.kind[0]], [4, 2, BODY_KIND.solid]);
});

test('surfaceFace: a tube closed round (a seam) and two caps on its rims, closed into a solid', async () => {
  // The tube: u round the square (+/-1, +/-1) (its first and last u poles one point: closed), v from z 0 to 1. Each
  // cap: the same square at its rim (v 0), its centre a pole (v 1).
  const sq: P[] = [[1, 1, 0], [-1, 1, 0], [-1, -1, 0], [1, -1, 0], [1, 1, 0]];
  const at = (z: number) => sq.map((p) => [p[0], p[1], z] as P);
  const round = { knots: [0, 1, 2, 3, 4], mults: [2, 1, 1, 1, 2] };
  const tube = at(0).map((p, i) => [p, at(1)[i]!]);
  // (The bottom cap's rim runs the square the other way round, so its normal faces down; the top's faces up.)
  const top = at(1).map((p) => [p, [0, 0, 1] as P]);
  const bottom = at(0).reverse().map((p) => [p, [0, 0, 0] as P]);
  // The same with u and v swapped (the tube closed in v, the caps' rims in v): the seams the other way.
  const swap = (s: P[][]) => s[0]!.map((_, j) => s.map((row) => row[j]!));
  for (const d of [bareSurfaces([tube, top, bottom], round),
    bareSurfaces([tube, top, bottom].map(swap), round, true)]) {
    const h = await healPart(d, {}, module);
    const m = h.model;
    assert.deepEqual(fixErrors(m), []);
    assert.equal(rowCount(m, 'body'), 1);
    assert.equal(m.body.kind[0], BODY_KIND.solid);
    // Each face's seam used twice in it (the caps' from the rim to the centre); the tube's rims each sewn to a cap's.
    assert.equal(rowCount(m, 'edge'), 5);
    assert.equal(rowCount(m, 'coedge'), 10);
    assert.equal(m.shell.kind[0], SHELL_KIND.closed);
  }
});

test('surfaceFace: a surface that sews to none stays a surface item; fewer than two candidates, nothing', async () => {
  const patch = (x: number): P[][] => [[[x, 0, 0], [x, 1, 0]], [[x + 1, 0, 0], [x + 1, 1, 0]]];
  // (Two touching patches and one far off: the far one left as given.)
  const r = surfaceFaces(module, bare([patch(0), patch(1), patch(10)]))!;
  assert.deepEqual(r.surfaces, [10, 20]);
  assert.deepEqual([...r.model.item.kind], [ITEM_KIND.face, ITEM_KIND.face, ITEM_KIND.surface]);
  assert.equal(r.model.item.ref[2], 2);
  // A part of faces (healed, so no surface items) or of one bare surface: no trial sew, only the scan of its items.
  const trials = surfaceWork.trials;
  assert.equal(surfaceFaces(module, r.model), undefined);
  assert.equal(surfaceFaces(module, bare([patch(0)])), undefined);
  assert.equal(surfaceWork.trials, trials);
  // A bare surface sewn to one of the part's faces is kept though no other surface sews: planeHalves' squares, x 0 to
  // 2, and a patch on x 2 to 3 beside them, another far off.
  const b = planeHalves();
  const q = surfaceFaces(module, bareSurfaces([patch(2), patch(10)], undefined, false, b))!;
  assert.deepEqual(q.surfaces, [10]);
  // Only far-apart patches, or one alone: nothing to sew.
  assert.equal(surfaceFaces(module, bare([patch(0), patch(10)])), undefined);
  assert.equal(surfaceFaces(module, bare([patch(0)])), undefined);
});

test('surfaceFace: off by its fix name, the surfaces stay items and nothing is sewn', async () => {
  const h = await healPart(bare(spindle(false)), { fixes: { surfaceFace: false } }, module);
  assert.deepEqual([...h.model.item.kind], [ITEM_KIND.surface, ITEM_KIND.surface, ITEM_KIND.surface,
    ITEM_KIND.surface]);
  assert.equal(rowCount(h.model, 'face'), 0);
  assert.ok(!h.diagnostics.some((x) => x.code === 'heal.surfaceFace'));
});
