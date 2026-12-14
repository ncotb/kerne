import assert from 'node:assert/strict';
import test from 'node:test';
import { analysisFor, type BrepData, brepFromJson, BrepFormatError, brepToJson, CURVE_KIND, rowCount, transformBrep }
  from '@ncotb/cad-brep';
import { init } from '@ncotb/cad-geom';
import { compactCurves, healPart, trimsAsBases } from '../src/index.ts';
import { ModelEdit } from '../src/edit.ts';
import { assertRebuilt, cylinderSide, line2, unreferencedCurves, withoutUnreferenced } from './models.ts';

const module = await init();
const TWO_PI = 2 * Math.PI;

// The cylinder's side whose seam-up use's p-curve is a trimmed line: the seam's edge has no range (its vertices give
// [0, 5]) and no use range, the trim over [0, end] on the line u = 2 pi. A trim's end short of 5 by rounding has
// healing write the edge's range onto it (the p-curve's domain): the trims are then the edge's range, and rule 4 takes
// the basis. One farther off is kept, as the builder keeps it.
const seamTrimmed = (end: number, start = 0) => cylinderSide({ seamUp: {
  pcurve: { kind: 'trimmed', basis: 0, trim1: { parameter: start }, trim2: { parameter: end }, sense: true,
    preference: 'unspecified' }, basis: line2([TWO_PI, 0], [0, 1]) } }).finish();
const seamUp = (d: BrepData) => {
  for (let c = 0; c < rowCount(d, 'coedge'); c++) if (d.coedge.id[c] === 22) return c;
  throw new Error('no seam-up use');
};
const rebuilt = (d: BrepData) => new Uint8Array(brepFromJson(brepToJson(d)).buffer);

test('healed models are fixed points of the builder\'s rules: a JSON round trip gives the same bytes, a use whose '
  + 'trims healing made its edge\'s range on their basis (rule 4), the trim dropped',
async () => {
  const end = 5 * (1 - 1e-11);
  const given = seamTrimmed(end), c0 = seamUp(given);
  assert.equal(given.curve.kind[given.coedge.pcurve[c0]!], CURVE_KIND.trimmed, 'the source keeps the trim (no range)');
  const healed = await healPart(given, {}, module), h = healed.model, c = seamUp(h), e = h.coedge.edge[c]!;
  assert.deepEqual([h.edge.range[2 * e], h.edge.range[2 * e + 1]], [0, end], 'the edge\'s range the trim\'s');
  const pc = h.coedge.pcurve[c]!;
  assert.equal(h.curve.kind[pc], CURVE_KIND.line, 'the use on the basis');
  assert.deepEqual(Array.from(h.pool.curveReal.subarray(h.curve.real[pc]!, h.curve.real[pc]! + 2)), [TWO_PI, 0]);
  assert.deepEqual([h.coedge.range[2 * c], h.coedge.range[2 * c + 1]], [0, end], 'the trim\'s parameters its range');
  // The given trimmed p-curve, which the use no longer takes, dropped (rule 13): the rebuilt model the same bytes,
  // and the healed model's analysis its too.
  assert.equal(rowCount(h, 'curve'), rowCount(given, 'curve') - 1);
  assertRebuilt(h, 'healed');
  await analysisFor(brepFromJson(brepToJson(h)), healed.analysis!);
  // (The check refuses a row nothing references, and other bytes.)
  const extra = new ModelEdit(h);
  extra.addCurve2({ kind: CURVE_KIND.polyline, reals: [0, 9, 1, 9], ints: [2] });
  assert.throws(() => assertRebuilt(extra.finish(), 'extra'), assert.AssertionError);
  await assert.rejects(analysisFor(extra.finish(), healed.analysis!),
    (x) => x instanceof BrepFormatError && x.code === 'otherModel');
  // Healed again: the same model.
  assert.deepEqual(new Uint8Array((await healPart(h, {}, module)).model.buffer), new Uint8Array(h.buffer));
  // A trim past the edge's range by more than rounding: kept, trimmed, and the round trip the same.
  const farHealed = await healPart(seamTrimmed(5.5), {}, module), far = farHealed.model;
  assert.equal(far.curve.kind[far.coedge.pcurve[seamUp(far)]!], CURVE_KIND.trimmed);
  assertRebuilt(far, 'far');
});

test('a trim a hair past its edge\'s range or a hair short of it, at 1 and 10 times the size: healing puts the '
  + 'range on the trim either way, and rule 4 takes the basis', async () => {
  // As a file read in two units, rounding putting the vertices' range's end on either side of the trim's. (The
  // scale is the lines' magnitudes: their parameters, and so the trims and ranges, stay as they are.)
  for (const k of [1, 10]) {
    for (const end of [5 * (1 - 1e-11), 5 * (1 + 1e-11)]) {
      const src = seamTrimmed(end), d = k === 1 ? src : transformBrep(src, [k, 0, 0, 0, k, 0, 0, 0, k, 0, 0, 0]).data;
      const r = await healPart(d, {}, module), h = r.model, c = seamUp(h), e = h.coedge.edge[c]!;
      const where = `x ${k}, end ${end}`;
      assert.equal(h.curve.kind[h.coedge.pcurve[c]!], CURVE_KIND.line, `${where}: the use on the basis`);
      assert.deepEqual([h.edge.range[2 * e], h.edge.range[2 * e + 1]], [0, end], `${where}: the trim's range`);
      assert.deepEqual([h.coedge.range[2 * c], h.coedge.range[2 * c + 1]], [0, end], where);
      assert.equal(r.diagnostics.filter((x) => x.code === 'heal.pcurvesToRange').length, 1, where);
      // (The trim, which the use no longer references, dropped: rule 13.)
      assertRebuilt(h, where);
      assert.equal(rowCount(h, 'curve'), rowCount(d, 'curve') - 1, where);
    }
    // Apart by more than rounding (1e-8 of the span), either way: no range put on the trim (short, the p-curve
    // can't reach the range's end and is replaced; past, it's kept, trimmed, the edge without a range).
    for (const end of [5 * (1 - 1e-8), 5 * (1 + 1e-8)]) {
      const src = seamTrimmed(end), d = k === 1 ? src : transformBrep(src, [k, 0, 0, 0, k, 0, 0, 0, k, 0, 0, 0]).data;
      const r = await healPart(d, {}, module), h = r.model, c = seamUp(h), e = h.coedge.edge[c]!;
      assert.ok(!r.diagnostics.some((x) => x.code === 'heal.pcurvesToRange'), `x ${k}, end ${end}`);
      assert.notEqual(h.edge.range[2 * e + 1], end, `x ${k}, end ${end}`);
      if (end > 5) assert.equal(h.curve.kind[h.coedge.pcurve[c]!], CURVE_KIND.trimmed, `x ${k}, end ${end}`);
    }
    // The start a hair before 0, the end 1e-8 past: the start taken onto the trim's, the end kept; still trimmed.
    const src = seamTrimmed(5 * (1 + 1e-8), -5e-11);
    const h = (await healPart(k === 1 ? src : transformBrep(src, [k, 0, 0, 0, k, 0, 0, 0, k, 0, 0, 0]).data, {},
      module)).model, c = seamUp(h), e = h.coedge.edge[c]!;
    assert.deepEqual([h.edge.range[2 * e], h.edge.range[2 * e + 1], h.curve.kind[h.coedge.pcurve[c]!]],
      [-5e-11, 5, CURVE_KIND.trimmed], `x ${k}: one end`);
  }
});

test('trimsAsBases: a model edited in place as the builder gives it rebuilt (rule 4), a use\'s own range kept, a '
  + 'trim against its basis or past the range kept; a model with nothing to do given back', () => {
  const end = 5 * (1 - 1e-11);
  // (The seam's edge given a range in place, as a fix writes one, and the use a range of its own; the builder's
  // rebuild of each, from JSON, the expectation.)
  const cases: { name: string; trim: [number, number]; sense: boolean; own?: [number, number]; based: number }[] = [
    { name: 'the trims the range', trim: [0, end], sense: true, based: 1 },
    { name: 'the use\'s own range', trim: [0, end], sense: true, own: [0.25, 4.75], based: 1 },
    { name: 'a trim against its basis', trim: [end, 0], sense: false, based: 0 },
    { name: 'a trim past the range', trim: [0, 5.5], sense: true, based: 0 },
  ];
  for (const k of cases) {
    const d = cylinderSide({ seamUp: { pcurve: { kind: 'trimmed', basis: 0, trim1: { parameter: k.trim[0] },
      trim2: { parameter: k.trim[1] }, sense: k.sense, preference: 'unspecified' },
    basis: line2([TWO_PI, 0], [0, 1]) } }).finish();
    const edit = new ModelEdit(d), c = seamUp(d), e = d.coedge.edge[c]!;
    edit.set('edge', 'range', 2 * e, 0), edit.set('edge', 'range', 2 * e + 1, end);
    if (k.own) edit.set('coedge', 'range', 2 * c, k.own[0]), edit.set('coedge', 'range', 2 * c + 1, k.own[1]);
    const m = edit.finish(), r = trimsAsBases(m);
    assert.equal(r.based, k.based, k.name);
    assert.deepEqual(rebuilt(r.model), rebuilt(m), k.name);
    // Where the use took the basis, the trimmed row left unreferenced (compactCurves' to drop), and dropped, the model
    // as the builder gives it.
    assert.deepEqual(unreferencedCurves(r.model), k.based ? [m.coedge.pcurve[c]!] : [], k.name);
    assert.deepEqual(brepToJson(compactCurves(r.model)), withoutUnreferenced(r.model), k.name);
    assertRebuilt(compactCurves(r.model), k.name);
    if (!k.based) assert.equal(r.model, m, k.name);
  }
});

test('healPart: a model whose only change is rule 4 (a use of an edge with its trims\' range, edited in place) healed '
  + 'and said changed', async () => {
  const end = 5 * (1 - 1e-11);
  const d = seamTrimmed(end), edit = new ModelEdit(d), e = d.coedge.edge[seamUp(d)]!;
  edit.set('edge', 'range', 2 * e, 0), edit.set('edge', 'range', 2 * e + 1, end);
  const m = edit.finish(), h = await healPart(m, {}, module);
  assert.equal(h.changed, true);
  assert.equal(h.model.curve.kind[h.model.coedge.pcurve[seamUp(h.model)]!], CURVE_KIND.line);
  assertRebuilt(h.model);
});
