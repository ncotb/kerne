import assert from 'node:assert/strict';
import test from 'node:test';
import { analysisFor, CURVE_KIND, PROVENANCE } from '@ncotb/cad-brep';
import { init } from '@ncotb/cad-geom';
import { healPart } from '../src/index.ts';
import { cylinderSide, line2, planeArc, planeDisk, rationalArc, sphereOverPole, UP } from './models.ts';
import { dataOf, rounded, sameParameterGap, uvAt } from './util.ts';
import { hasCode, healFix } from '@ncotb/cad-scene';

const module = await init();
const TWO_PI = 2 * Math.PI;

test('pcurveReplace: a circle\'s p-curve off by half a unit in v, replaced by the projection', async () => {
  const d = cylinderSide({ bottom: { pcurve: line2([0, 0.5], [1, 0]), range: [0, TWO_PI] } }).finish();
  assert.ok(sameParameterGap(module, d, 0, [0, TWO_PI]) > 0.4);
  const r = await healPart(d, {}, module);
  const c = r.model.coedge.pcurve[0]!;
  assert.notEqual(c, d.coedge.pcurve[0]);
  assert.equal(r.model.curve.kind[c], CURVE_KIND.line, 'a coaxial circle\'s is a line');
  assert.ok(sameParameterGap(module, r.model, 0, [0, TWO_PI]) < 1e-9);
  assert.deepEqual([...r.model.coedge.range.subarray(0, 2)], [0, TWO_PI]);
  const replace = r.diagnostics.filter((x) => healFix(x) === 'pcurveReplace');
  assert.equal(replace.length, 1);
  const x = rounded(dataOf(replace[0], 'heal.pcurvesReplaced'));
  assert.deepEqual([x.replaced, x.dropped, x.worstGiven], [1, 0, 0.5]);
  const a = await analysisFor(r.model, r.analysis!);
  assert.equal(a.coedge.pcurveFrom[0], PROVENANCE.healed);
  assert.ok(a.coedge.deviation[0]! < 1e-9, 'the projection\'s error recorded');
});

test('pcurveReplace: on a face given a period up in u, the replacement on the copy its given p-curve is on',
  async () => {
  // (A projection lands on the surface's own copy, u from 0 to 2 pi: its loop's neighbours a period away.)
  const d = cylinderSide({ ...UP, bottom: { pcurve: line2([TWO_PI, 0.5], [1, 0]), range: [0, TWO_PI] } }).finish();
  const r = await healPart(d, {}, module);
  assert.notEqual(r.model.coedge.pcurve[0], d.coedge.pcurve[0], 'replaced');
  assert.ok(sameParameterGap(module, r.model, 0, [0, TWO_PI]) < 1e-9);
  for (const t of [0, 1, TWO_PI]) {
    const [u, v] = uvAt(module, r.model, 0, t);
    assert.ok(Math.abs(u - (TWO_PI + t)) < 1e-9 && Math.abs(v) < 1e-9, `at ${t}: (${u}, ${v})`);
  }
  // And the given p-curve running against its edge, from 4 pi down to 2 pi: its copy by its ends' midpoint, 3 pi.
  const back = cylinderSide({ ...UP, bottom: { pcurve: line2([2 * TWO_PI, 0.5], [-1, 0]), range: [0, TWO_PI] } });
  const rb = await healPart(back.finish(), {}, module);
  assert.ok(Math.abs(uvAt(module, rb.model, 0, 1)[0] - (TWO_PI + 1)) < 1e-9);
});

test('pcurveReplace: a seam\'s two uses off in u, each replaced by its own side of the seam', async () => {
  const d = cylinderSide({ seamUp: { pcurve: line2([TWO_PI - 0.1, 0], [0, 1]), range: [0, 5] },
    seamDown: { pcurve: line2([0.1, 0], [0, 1]), range: [0, 5] } }).finish();
  const r = await healPart(d, {}, module);
  assert.ok(sameParameterGap(module, r.model, 1, [0, 5]) < 1e-9 && sameParameterGap(module, r.model, 3, [0, 5]) < 1e-9);
  assert.ok(Math.abs(uvAt(module, r.model, 1, 2.5)[0] - TWO_PI) < 1e-9, 'the use up at u = 2 pi');
  assert.ok(Math.abs(uvAt(module, r.model, 3, 2.5)[0]) < 1e-9, 'the use down at u = 0');
});

test('pcurveReplace: on a plane an off p-curve is dropped, its range with it', async () => {
  const d = planeArc(rationalArc([[0, 0], [1, 1.2], [2, 0]], [1, 0.5, 2]), [0, 1]).finish();
  const r = await healPart(d, {}, module);
  assert.equal(r.model.coedge.pcurve[0], -1);
  assert.ok(Number.isNaN(r.model.coedge.range[0]!) && Number.isNaN(r.model.coedge.range[1]!));
  const x = dataOf(r.diagnostics.find((y) => healFix(y) === 'pcurveReplace'), 'heal.pcurvesReplaced');
  assert.deepEqual([x.replaced, x.dropped], [0, 1]);
  const a = await analysisFor(r.model, r.analysis!);
  assert.equal(a.coedge.pcurveFrom[0], PROVENANCE.none);
});

test('pcurveReplace: a curve off its plane, its p-curve right: the projection isn\'t nearer, the p-curve kept',
  async () => {
  const d = planeArc(undefined, undefined, 0.1).finish();
  const r = await healPart(d, {}, module);
  assert.equal(r.model.coedge.pcurve[0], d.coedge.pcurve[0]);
  const x = r.diagnostics.find((y) => healFix(y) === 'pcurveReplace')!;
  assert.equal(x.severity, 'warning');
  const kept = dataOf(x, 'heal.pcurvesKept');
  assert.deepEqual([kept.count, kept.why], [1, 'notNearer']);
});

test('pcurveReplace: a p-curve kept off its edge\'s curve by at most max(1e-3 mm, the part\'s tolerance): an info, '
  + 'not a warning', async () => {
  // The arc lifted off its plane by 2e-3 (about 5.7e-4 measured; the part's tolerance 1e-6) and 0.01.
  for (const [off, severity] of [[2e-3, 'info'], [0.01, 'warning']] as const) {
    const r = await healPart(planeArc(undefined, undefined, off).finish(), {}, module);
    const x = r.diagnostics.filter((y) => healFix(y) === 'pcurveReplace');
    assert.deepEqual(x.map((y) => y.severity), [severity], `${off}: ${JSON.stringify(r.diagnostics)}`);
    if (severity === 'info') {
      const kept = dataOf(x[0], 'heal.pcurvesKeptSmall');
      assert.deepEqual([kept.count, kept.small, kept.why], [1, 1e-3, 'notNearer']);
    } else assert.deepEqual([dataOf(x[0], 'heal.pcurvesKept').count], [1]);
  }
});

test('pcurveReplace: a circle\'s p-curve half a turn round (affine, not a kind reparam rewrites) is replaced',
  async () => {
  const d = planeDisk({ kind: 'circle', position: { origin: [0, 0], xDir: [-1, 0] }, radius: 1 }).finish();
  const r = await healPart(d, {}, module);
  assert.equal(r.model.coedge.pcurve[0], -1, 'on a plane: dropped');
  assert.ok(r.diagnostics.some((x) => (hasCode(x, 'heal.pcurvesReparamKind') && x.data.count === 1)));
});

test('pcurveReplace off keeps an off p-curve', async () => {
  const d = cylinderSide({ bottom: { pcurve: line2([0, 0.5], [1, 0]), range: [0, TWO_PI] } }).finish();
  const r = await healPart(d, { fixes: { pcurveReplace: false } }, module);
  assert.equal(r.model.coedge.pcurve[0], d.coedge.pcurve[0]);
});

test('pcurveReplace: a use whose range was in the old parameter gets the edge\'s', async () => {
  const d = cylinderSide({ bottom: { pcurve: line2([0, 0.5], [1, 0], TWO_PI), range: [0, 1] } }).finish();
  const r = await healPart(d, {}, module);
  assert.notEqual(r.model.coedge.pcurve[0], d.coedge.pcurve[0]);
  assert.deepEqual([...r.model.coedge.range.subarray(0, 2)], [0, TWO_PI]);
  assert.ok(sameParameterGap(module, r.model, 0, [0, TWO_PI]) < 1e-9);
});

test('pcurveReplace: on a plane the curve off it by a little, its p-curve far off: dropped, the projection\'s error '
  + 'said', async () => {
  const d = planeArc(rationalArc([[0, 0], [1, 1.5], [2, 0]], [1, 0.5, 2]), [0, 1], 0.1).finish();
  const r = await healPart(d, {}, module);
  assert.equal(r.model.coedge.pcurve[0], -1);
  const x = dataOf(r.diagnostics.find((y) => healFix(y) === 'pcurveReplace'), 'heal.pcurvesReplaced');
  assert.ok(x.worstNew > 0.02 && x.worstNew < 0.1, `${x.worstNew}`);
});

test('pcurveReplace: a projection over a pole is three pieces, not one p-curve: the off p-curve kept, said',
  async () => {
  // u = 0.3, v = t / 2: in the sphere's domain, off the meridian (u = 0 then pi).
  const d = sphereOverPole(line2([0.3, 0], [0, 1], 0.5), [0, Math.PI]).finish();
  const r = await healPart(d, {}, module);
  assert.equal(r.model.coedge.pcurve[0], d.coedge.pcurve[0]);
  const kept = dataOf(r.diagnostics.find((x) => healFix(x) === 'pcurveReplace'), 'heal.pcurvesKept');
  assert.deepEqual([kept.count, kept.why], [1, 'severalPieces']);
});
