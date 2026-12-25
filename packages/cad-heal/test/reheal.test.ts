// Healing a healed model: healing works on the model it's given. Healed models are canonical (a JSON round trip gives
// their bytes), healing is idempotent (a healed model healed again with the same options, for real, is the same
// model), and a healed model healed with other options is valid and canonical, the model it would be healed to without
// its analysis (the analysis carries forward only facts of its own: carry.test.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { analysisFor, type BrepAnalysis, type BrepData, brepFromJson, BrepFormatError, brepToJson, CURVE_KIND,
  ID_TABLES, openAnalysis, openBrep, rowCount, writeBrep } from '@ncotb/cad-brep';
import { init } from '@ncotb/cad-geom';
import { type Diagnostic, healFix, type Scene } from '@ncotb/cad-scene';
import { MODELS as BREP_MODELS } from '../../cad-brep/test/models.ts';
import { ModelEdit } from '../src/edit.ts';
import { compactCurves, fixesMask, HEAL_FIXES, HEAL_VERSION, healPart, healScene, type HealOptions } from
  '../src/index.ts';
import { assertRebuilt, bsplineCylinder, cylinderSide, line2, strayPole, withoutUnreferenced } from './models.ts';
import { fixErrors, freshIdsApart, healedAgain } from './util.ts';

const module = await init();
const TWO_PI = 2 * Math.PI;

// Models on which each fix acts (and some on which several do), and option sets that heal them differently.
const MODELS: Record<string, () => BrepData> = {
  // pcurveReplace: the bottom circle's p-curve off by half a unit in v.
  replaced: () => cylinderSide({ bottom: { pcurve: line2([0, 0.5], [1, 0]), range: [0, TWO_PI] } }).finish(),
  // pcurveReparam: the bottom's p-curve by a fraction of the turn.
  reparam: () => cylinderSide({ bottom: { pcurve: line2([0, 0], [1, 0], TWO_PI), range: [0, 1] } }).finish(),
  // pcurveMissingOnFreeForm: a B-spline cylinder's circles bare.
  bare: () => bsplineCylinder(line2([1, 0], [0, 1])).finish(),
  // edgeTolerance's trace: the bottom circle 0.05 off its B-spline, bare.
  traced: () => bsplineCylinder(line2([1, 0], [0, 1]), undefined, 2.05).finish(),
  // pcurveMissingOnPlane, pcurveEnds and vertexTolerance: a disk under a side whose bottom circle and vertex are off
  // it, its seam's p-curves at x = 2.
  disk: () => cylinderSide({}, 1e-6, 0, undefined, 2.05, undefined, true).finish(),
};
const SETS: Record<string, Omit<HealOptions, 'progress'>> = {
  defaults: {},
  allOn: { fixes: { pcurveMissingOnPlane: true, pcurveMissingOnElementary: true, pcurveMissingOnFreeForm: true } },
  freeForm: { fixes: { pcurveMissingOnFreeForm: true } },
  elementary: { fixes: { pcurveMissingOnElementary: true } },
  onPlane: { fixes: { pcurveMissingOnPlane: true } },
  coarse: { fixes: { pcurveMissingOnFreeForm: true }, pcurveFitTolerance: 0.01 },
  fine: { fixes: { pcurveMissingOnFreeForm: true }, pcurveFitTolerance: 1e-5 },
  fewer: { fixes: { pcurveReplace: false, pcurveReparam: false, vertexTolerance: false } },
  tolerancesOff: { fixes: { edgeTolerance: false, vertexTolerance: false, pcurveEnds: false } },
};

const bytes = (x: { buffer: ArrayBuffer }) => new Uint8Array(x.buffer);
const same = (x: { buffer: ArrayBuffer }, y: { buffer: ArrayBuffer }) => Buffer.from(x.buffer)
  .equals(Buffer.from(y.buffer));
/** What healing said, by its data: each diagnostic's severity, code, data and source. */
const said = (r: { diagnostics: Diagnostic[] }, keep: (d: Diagnostic) => boolean = () => true) => r.diagnostics
  .filter(keep).map((d) => JSON.stringify([d.severity, d.code, d.data, d.source]));
const codes = (r: { diagnostics: Diagnostic[] }) => new Set(r.diagnostics.map((d) => d.code));
const errorCodes = (d: BrepData) => new Set(fixErrors(d).map((x) => x.code));

/** healPart on a healed result, with its analysis. */
const again = (h: { model: BrepData; analysis?: BrepAnalysis }, o: HealOptions) =>
  healPart(h.model, o, module, undefined, h.analysis);

for (const [name, make] of Object.entries(MODELS)) {
  test(`${name}: each healing canonical; healed again with the same options, for real, the same model, nothing new `
    + 'said; with other options, valid, canonical and as healing the model afresh; given its analysis and the same '
    + 'options, given back', async () => {
    const m = make(), once: Record<string, Awaited<ReturnType<typeof healPart>>> = {};
    for (const [k, o] of Object.entries(SETS)) once[k] = await healPart(m, o, module);
    // The fixture acts: some sets change it, and not all alike.
    assert.ok(Object.values(once).some((h) => h.changed), 'some set changes it');
    assert.ok(new Set(Object.values(once).map((h) => bytes(h.model).join())).size > 1, 'the sets heal it differently');
    for (const [A, a] of Object.entries(once)) {
      assertRebuilt(a.model, `h(m, ${A})`);
      // (The analysis pairs with the rebuilt model: the same bytes.)
      await analysisFor(brepFromJson(brepToJson(a.model)), a.analysis!);
      // Idempotence, through healing for real (no analysis, so no shortcut): the model a fixed point.
      const idem = await healPart(a.model, SETS[A]!, module), what = `h(h(m, ${A}), ${A}) afresh`;
      assert.ok(same(idem.model, a.model), `${what}: the same model`);
      assert.equal(idem.changed, false, what);
      for (const c of codes(idem)) assert.ok(codes(a).has(c), `${what}: ${c} said, which h(m, ${A}) didn't`);
      for (const [B, b] of Object.entries(once)) {
        const twice = await again(a, SETS[B]!), w = `h(h(m, ${A}), ${B})`;
        if (A === B) {
          assert.equal(twice.model, a.model, `${w}: the model given back`);
          assert.equal(twice.analysis, a.analysis, `${w}: its analysis given back`);
          assert.deepEqual([twice.changed, twice.state], [false, 'kept'], w);
          assert.deepEqual(twice.diagnostics, [], `${w}: nothing said`);
          continue;
        }
        // Composition: valid (no error h(m, B) lacks), canonical, the model healed afresh, its counter never lowered.
        for (const c of errorCodes(twice.model)) assert.ok(errorCodes(b.model).has(c), `${w}: ${c}`);
        assertRebuilt(twice.model, w);
        assert.ok(same((await healPart(a.model, SETS[B]!, module)).model, twice.model), `${w}: as healed afresh`);
        assert.ok(twice.model.part.nextId[0]! >= a.model.part.nextId[0]!, `${w}: the counter`);
        assert.equal(twice.changed, !same(twice.model, a.model), `${w}: changed`);
        assert.equal(twice.state, 'healed', w);
      }
    }
  });
}

test('a model healed again and again with options in turn stays canonical, and a round of every set on a model '
  + 'they have all healed changes nothing', async () => {
  for (const [name, make] of Object.entries(MODELS)) {
    const order = Object.keys(SETS);
    let h = await healPart(make(), SETS[order[0]!]!, module);
    const rounds: BrepData[] = [];
    for (let i = 1; i <= 3 * order.length; i++) {
      h = await again(h, SETS[order[i % order.length]!]!);
      assertRebuilt(h.model, `${name}, heal ${i}`);
      if (i % order.length === 0) rounds.push(h.model);
    }
    assert.ok(same(rounds[2]!, rounds[1]!), `${name}: the third round as the second`);
  }
});

test('freshIdsApart: a model is another but for fresh ids; any other difference is said', async () => {
  // traced healed with all on twice, its fresh ids from two counters: paired, the counter higher.
  const m = MODELS.traced!(), base = m.part.nextId[0]!;
  const direct = await healPart(m, SETS.allOn!, module);
  const twice = await healPart(m, { ...SETS.allOn!, firstFreshId: base + 100 }, module);
  const control = freshIdsApart(twice, direct, base);
  assert.deepEqual(control.problems, [], 'the control');
  assert.ok([...control.fresh].some(([x, y]) => x !== y), 'fresh ids that differ, paired');
  const plant = (f: (d: BrepData, a: BrepAnalysis) => void) => {
    const d = openBrep(twice.model.buffer.slice(0)), a = openAnalysis(twice.analysis!.buffer.slice(0));
    f(d, a);
    return freshIdsApart({ model: d, analysis: a }, direct, base).problems.length;
  };
  // The rows with fresh ids, by table: two to plant with.
  const freshOf = (d: BrepData) => ID_TABLES.flatMap((t) => [...d[t].id].flatMap((x, k) => x >= base ? [{ t, k, x }]
    : []));
  const fresh = freshOf(twice.model);
  assert.ok(fresh.length >= 2, 'two fresh ids');
  const [f0, f1] = [fresh[0]!, fresh[1]!];
  const planted: [string, (d: BrepData, a: BrepAnalysis) => void][] = [
    ['a point moved', (d) => { d.vertex.point[0]! += 1e-9; }],
    ['a reference changed', (d) => { d.coedge.edge[0] = d.coedge.edge[1]!; }],
    ['an id below the base changed', (d) => { d.face.id[0] = d.face.id[0] === base - 1 ? base - 2 : base - 1; }],
    ['a fresh id made a below-base one', (d) => { d[f0.t].id[f0.k] = d.face.id[0]!; }],
    ['two rows one fresh id', (d) => { d[f1.t].id[f1.k] = f0.x; }],
    ['the counter lowered', (d) => { d.part.nextId[0] = direct.model.part.nextId[0]! - 1; }],
    ['an analysis value changed', (_, a) => { a.edge.measured[0] = 1 + (a.edge.measured[0] || 0); }],
  ];
  for (const [what, f] of planted) assert.ok(plant(f) > 0, what);
  // Planted on the expected side: two of actual's fresh ids paired with one of expected's; a column longer.
  const expected = (f: (d: BrepData) => BrepData) => freshIdsApart(twice,
    { model: f(openBrep(direct.model.buffer.slice(0))), analysis: direct.analysis }, base).problems.length;
  const [g0, g1] = freshOf(direct.model);
  assert.ok(expected((d) => (d[g1!.t].id[g1!.k] = g0!.x, d)) > 0, 'two fresh ids paired with one');
  const columns = (d: BrepData) => d as unknown as Record<string, Record<string, ArrayLike<number>>>;
  assert.ok(expected((d) => writeBrep((c) => c.table === 'pool' && c.column === 'curveReal'
    ? [...d.pool.curveReal, 0] : columns(d)[c.table]![c.column]!)) > 0, 'a column longer');
  assert.ok(freshIdsApart(twice, { model: direct.model }, base).problems.length > 0, 'an analysis on one side only');
});

test('the given p-curve a fix replaced is dropped with the rest of what nothing references; the healing row says how '
  + 'it was healed', async () => {
  const m = MODELS.replaced!(), r = await healPart(m, {}, module);
  const a = await analysisFor(r.model, r.analysis!);
  assert.notDeepEqual(r.model.coedge.pcurve[0], -1);
  assert.equal(rowCount(r.model, 'curve'), rowCount(m, 'curve'), 'the given row dropped, the replacement added');
  assert.deepEqual([a.healing.fixes[0], a.healing.version[0], a.healing.strayPoles[0]],
    [fixesMask(HEAL_FIXES.filter((f) => !f.startsWith('pcurveMissing') && f !== 'shortEdgeCollapse'
      && f !== 'cornerSplit')), HEAL_VERSION, 0]);
  assertRebuilt(r.model);
});

test('strayPole\'s moved poles stay moved when healed again, the fix off or on, nothing said of them; the healing '
  + 'row counts this healing\'s', async () => {
  const m = strayPole().finish(), off = { fixes: { strayPole: false } }, other = { fixes: { pcurveReplace: false } };
  const a = await healPart(m, {}, module);
  const n = (await analysisFor(a.model, a.analysis!)).healing.strayPoles[0]!;
  assert.ok(n > 0 && a.diagnostics.some((x) => x.code === 'heal.strayPoles'), 'moved, counted');
  for (const [what, o] of [['off', off], ['on', other]] as const) {
    const twice = await healedAgain(module, a, o, what);
    assert.deepEqual([...twice.model.pool.curveReal], [...a.model.pool.curveReal], `${what}: the poles as a left them`);
    assert.deepEqual(said(twice, (d) => healFix(d) === 'strayPole'), [], `${what}: nothing said`);
    const t = await analysisFor(twice.model, twice.analysis!);
    assert.equal(t.healing.strayPoles[0], 0, `${what}: none moved by this healing`);
    assert.deepEqual([...t.edge.givenTolerance], [...a.model.edge.tolerance], `${what}: the tolerances it was given`);
  }
  // Healed first with it off, then on (given the analysis): the poles moved now, said, counted.
  const first = await healPart(m, off, module), then = await healedAgain(module, first, {});
  assert.deepEqual([...then.model.pool.curveReal], [...a.model.pool.curveReal], 'moved as healing with it on moves');
  assert.ok(then.diagnostics.some((x) => x.code === 'heal.strayPoles'));
  assert.equal((await analysisFor(then.model, then.analysis!)).healing.strayPoles[0], n);
});

test('a healed model with an analysis of another HEAL_VERSION, or not saying it was healed: healed for real, the '
  + 'model a fixed point', async () => {
  const m = MODELS.traced!(), h = await healPart(m, {}, module);
  const a = openAnalysis(h.analysis!.buffer.slice(0));
  a.healing.version[0] = HEAL_VERSION + 1;
  const r = await healPart(h.model, {}, module, undefined, a);
  assert.equal(r.state, 'healed');
  assert.ok(same(r.model, h.model), 'the same model');
  assert.equal(r.changed, false);
  const plain = await healPart(h.model, {}, module);
  assert.deepEqual([plain.state, plain.changed], ['healed', false]);
});

test('an analysis of another model is the caller\'s bug: a throw', async () => {
  const h = await healPart(MODELS.traced!(), {}, module);
  await assert.rejects(healPart(MODELS.bare!(), {}, module, undefined, h.analysis),
    (e) => e instanceof BrepFormatError && e.code === 'otherModel');
});

test('healScene heals a healed scene as it stands: the p-curves the first healing made kept', async () => {
  const m = MODELS.bare!(), scene = { parts: [{ brep: { model: m }, sources: [] }], diagnostics: [] } as unknown as
    Scene;
  await healScene(scene, SETS.freeForm!, module);
  const first = { ...scene.parts[0]!.brep! };
  assert.ok(first.model !== m && first.model.coedge.pcurve.every((k) => k >= 0), 'p-curves made');
  await healScene(scene, SETS.defaults!, module);
  const now = scene.parts[0]!.brep!.model;
  assert.ok(now.coedge.pcurve.every((k) => k >= 0), 'still there');
  assert.ok(same(now, (await healPart(first.model, SETS.defaults!, module)).model), 'as healing the model afresh');
});

test('healing off on a healed model: the model and analysis as they are, nothing said; never healed, as it is',
  async () => {
  for (const [name, make] of Object.entries(MODELS)) {
    const m = make(), a = await healPart(m, {}, module), off = await again(a, { heal: false });
    assert.deepEqual([off.model, off.analysis, off.changed, off.state], [a.model, a.analysis, false, 'kept'], name);
    assert.deepEqual(said(off), [], `${name}: nothing said`);
    const none = await healPart(m, { heal: false }, module);
    assert.deepEqual([none.model, none.analysis, none.state], [m, undefined, 'none'], name);
  }
});

test('healScene with healing off does nothing: a part healed before stays healed, the others as they are',
  async () => {
  const healed = MODELS.bare!(), plain = MODELS.replaced!();
  const scene = { parts: [{ brep: { model: healed }, sources: [] }, { brep: { model: plain }, sources: [] }],
    diagnostics: [] } as unknown as Scene;
  await healScene({ ...scene, parts: [scene.parts[0]!] }, SETS.allOn!, module);
  const was = { ...scene.parts[0]!.brep! };
  assert.notEqual(was.model, healed);
  await healScene(scene, { heal: false }, module);
  assert.deepEqual([scene.parts[0]!.brep!.model, scene.parts[0]!.brep!.analysis], [was.model, was.analysis]);
  assert.equal(scene.parts[1]!.brep!.model, plain, 'the other as it was');
  assert.equal(scene.parts[1]!.brep!.analysis, undefined);
});

test('compactCurves: every curve row nothing references dropped, a trimmed curve\'s basis kept and renumbered, a '
  + 'given row a use no longer takes dropped; surfaces\' and items\' curves kept', () => {
  const m = cylinderSide().finish(), n = rowCount(m, 'curve'), e = new ModelEdit(m);
  e.addCurve2({ kind: CURVE_KIND.polyline, reals: [9, 9, 8, 8], ints: [2] });
  const basis = e.addCurve2({ kind: CURVE_KIND.polyline, reals: [0, 0.25, 1, 0.25], ints: [2] });
  const trimmed = e.addCurve2({ kind: CURVE_KIND.trimmed, reals: [0, TWO_PI, NaN, NaN, NaN, NaN],
    ints: [basis, 1, 1] });
  e.set('coedge', 'pcurve', 0, trimmed);
  const edited = e.finish(), x = compactCurves(edited);
  // (The given p-curve of use 0 referenced by nothing else: dropped too.)
  assert.equal(rowCount(x, 'curve'), n - 1 + 2);
  assert.deepEqual(brepToJson(x), withoutUnreferenced(edited), 'as the test\'s walk leaves it');
  const k = x.coedge.pcurve[0]!;
  assert.equal(x.curve.kind[k], CURVE_KIND.trimmed);
  assert.deepEqual([...x.pool.curveReal.subarray(x.curve.real[x.pool.curveInt[x.curve.int[k]!]!]!,
    x.curve.real[x.pool.curveInt[x.curve.int[k]!]!]! + 4)], [0, 0.25, 1, 0.25], 'its basis\'s reals');
  assert.equal(compactCurves(x), x, 'nothing more to drop: the model itself');
  assert.equal(compactCurves(m), m, 'nothing to drop');
  // Every kind of reference (swept surfaces' curves, curve items, composites' segments): a built model kept as it is;
  // with a row nothing references added, that row alone dropped.
  const every = BREP_MODELS.everyKind().finish();
  assert.equal(compactCurves(every), every);
  const more = new ModelEdit(every);
  more.addCurve2({ kind: CURVE_KIND.polyline, reals: [9, 9, 8, 8], ints: [2] });
  const extra = more.finish();
  assert.ok(same(compactCurves(extra), every), 'the added row dropped, the rest as built');
  // A curve only a surface (no face of it) references: kept, as the builder keeps it.
  const b = cylinderSide(), swept = b.addCurve({ kind: 'line', point: [9, 0, 0], direction: [1, 0, 0], magnitude: 1 });
  b.addSurface({ kind: 'extrusion', curve: swept, direction: [0, 0, 1], magnitude: 2 });
  const lone = b.finish();
  assert.equal(compactCurves(lone), lone);
});
