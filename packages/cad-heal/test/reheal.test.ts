import assert from 'node:assert/strict';
import test from 'node:test';
import { analysisFor, analysisRowCount, type BrepAnalysis, type BrepData, BrepFormatError, CURVE_KIND, ID_TABLES,
  openAnalysis, openBrep, rowCount, writeBrep } from '@ncotb/cad-brep';
import { init } from '@ncotb/cad-geom';
import { coded, type Diagnostic, hasCode, healFix, type Scene } from '@ncotb/cad-scene';
import { ModelEdit } from '../src/edit.ts';
import { compactCurves, fixesMask, HEAL_FIXES, HEAL_VERSION, healPart, healScene, type HealOptions } from
  '../src/index.ts';
import { bsplineCylinder, cylinderSide, line2, strayPole } from './models.ts';
import { freshIdsApart } from './util.ts';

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
/** What healing said, by its data: each diagnostic's severity, code, data and source. */
const said = (r: { diagnostics: Diagnostic[] }, keep: (d: Diagnostic) => boolean = () => true) => r.diagnostics
  .filter(keep).map((d) => JSON.stringify([d.severity, d.code, d.data, d.source]));
const stray = (d: Diagnostic) => healFix(d) === 'strayPole';

/** The curve rows from `from` on that no coedge references (healing's rows nothing uses). */
function unreferenced(m: BrepData, from: number): number[] {
  const used = new Set(m.coedge.pcurve);
  return Array.from({ length: rowCount(m, 'curve') - from }, (_, i) => from + i).filter((k) => !used.has(k));
}

/** healPart on a healed result, with its analysis. */
const again = (h: { model: BrepData; analysis?: BrepAnalysis }, o: HealOptions) =>
  healPart(h.model, o, module, undefined, h.analysis);

for (const [name, make] of Object.entries(MODELS)) {
  test(`${name}: healing a healed model with other options gives what healing the source with them does, byte for `
    + 'byte, model and analysis, and says the same; with the same options, nothing changed or said', async () => {
    const m = make(), once: Record<string, Awaited<ReturnType<typeof healPart>>> = {};
    for (const [k, o] of Object.entries(SETS)) once[k] = await healPart(m, o, module);
    // The fixture acts: some sets change it, and not all alike.
    assert.ok(Object.values(once).some((h) => h.changed), 'some set changes it');
    assert.ok(new Set(Object.values(once).map((h) => bytes(h.model).join())).size > 1, 'the sets heal it differently');
    for (const [A, a] of Object.entries(once)) {
      for (const [B, b] of Object.entries(once)) {
        const twice = await again(a, SETS[B]!), what = `h(h(m, ${A}), ${B})`;
        if (A === B) {
          assert.equal(twice.model, a.model, `${what}: the model given back`);
          assert.equal(twice.analysis, a.analysis, `${what}: its analysis given back`);
          assert.equal(twice.changed, false, what);
          assert.deepEqual(twice.diagnostics, [], `${what}: nothing said`);
          continue;
        }
        assert.deepEqual(freshIdsApart(twice, b, m.part.nextId[0]!).problems, [],
          `${what}: the model and analysis are h(m, ${B})'s but for fresh ids`);
        assert.deepEqual(said(twice), said(b), `${what}: says what h(m, ${B}) does`);
        assert.equal(twice.changed, bytes(twice.model).join() !== bytes(a.model).join(), `${what}: changed`);
        assert.deepEqual(unreferenced(twice.model, rowCount(m, 'curve')), [], `${what}: no unreferenced rows`);
      }
    }
  });
}

test('freshIdsApart: a re-healed model is the direct one but for fresh ids; any other difference is said', async () => {
  // traced healed with the defaults, then all on: its two fresh ids above the direct healing's.
  const m = MODELS.traced!(), base = m.part.nextId[0]!;
  const direct = await healPart(m, SETS.allOn!, module);
  const twice = await again(await healPart(m, {}, module), SETS.allOn!);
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

test('a model healed again and again with options in turn is no larger than healing its source with the last',
  async () => {
  for (const [name, make] of Object.entries(MODELS)) {
    const m = make(), order = Object.keys(SETS);
    let h = await healPart(m, SETS[order[0]!]!, module);
    for (let i = 1; i < 3 * order.length; i++) {
      h = await again(h, SETS[order[i % order.length]!]!);
      assert.deepEqual(unreferenced(h.model, rowCount(m, 'curve')), [], `${name}, heal ${i}`);
    }
    const last = await healPart(m, SETS[order[(3 * order.length - 1) % order.length]!]!, module);
    assert.equal(h.model.buffer.byteLength, last.model.buffer.byteLength, name);
    assert.deepEqual(freshIdsApart(h, last, m.part.nextId[0]!).problems, [], name);
  }
});

test('the source\'s p-curve a fix replaced stays in the healed model, the analysis\'s givenPcurve, so live',
  async () => {
  const m = MODELS.replaced!(), r = await healPart(m, {}, module);
  const a = await analysisFor(r.model, r.analysis!);
  assert.notEqual(r.model.coedge.pcurve[0], m.coedge.pcurve[0], 'replaced');
  assert.equal(a.coedge.givenPcurve[0], m.coedge.pcurve[0]);
  assert.deepEqual([...a.coedge.givenPcurve], [...m.coedge.pcurve]);
  assert.deepEqual([...a.coedge.givenRange], [...m.coedge.range]);
  assert.deepEqual([...a.edge.givenRange], [...m.edge.range]);
  assert.equal(rowCount(r.model, 'curve'), rowCount(m, 'curve') + 1, 'the source\'s rows and the replacement');
  assert.deepEqual([a.healing.fixes[0], a.healing.version[0], a.healing.sourceCurves[0]],
    [fixesMask(HEAL_FIXES.filter((f) => !f.startsWith('pcurveMissing') && f !== 'shortEdgeCollapse')), HEAL_VERSION,
      rowCount(m, 'curve')]);
});

test('strayPole\'s moved poles stay moved when healed again, with it off or on, said as kept; all else as healing '
  + 'the source', async () => {
  const m = strayPole().finish(), off = { fixes: { strayPole: false } }, other = { fixes: { pcurveReplace: false } };
  const a = await healPart(m, {}, module), b = await healPart(m, off, module), twice = await again(a, off);
  const n = (await analysisFor(a.model, a.analysis!)).healing.strayPoles[0]!;
  assert.ok(n > 0 && a.diagnostics.some((x) => hasCode(x, 'heal.strayPoles') && x.data.moves.length === n),
    'moved, counted');
  assert.notDeepEqual([...twice.model.pool.curveReal], [...b.model.pool.curveReal], 'the poles as a left them');
  assert.deepEqual([...twice.model.pool.curveReal], [...a.model.pool.curveReal]);
  assert.deepEqual([...twice.model.coedge.pcurve], [...b.model.coedge.pcurve]);
  const t = await analysisFor(twice.model, twice.analysis!);
  assert.deepEqual([...t.edge.givenTolerance], [...m.edge.tolerance], 'grown from the source\'s tolerances');
  assert.equal(t.healing.strayPoles[0], n, 'still counted');
  const keptSaid = said({ diagnostics: [coded('warning', 'heal.strayPoleKept', { count: n })] });
  assert.deepEqual(said(twice, stray), keptSaid, 'said as kept, off');
  // strayPole on again (another fix off): the model and analysis as healing the source, the poles said as kept.
  const on = await again(a, other), direct = await healPart(m, other, module);
  assert.deepEqual(bytes(on.model), bytes(direct.model));
  assert.deepEqual(bytes(on.analysis!), bytes(direct.analysis!));
  assert.deepEqual(said(on, stray), keptSaid, 'said as kept, on');
  assert.deepEqual(said(on, (d) => !stray(d)), said(direct, (d) => !stray(d)), 'the rest said as healing the source');
  // The same options again: given back, nothing said.
  assert.deepEqual(said(await again(twice, off)), []);
});

test('strayPole\'s moved poles where a fix changed the rows (the analysis holding the source model): healed again '
  + 'from the source, moved again and said so, not kept', async () => {
  // strayPole's arc, and at x = 100 a face of one vertex for two corners 1 apart (vertexSplit splits it: rows change).
  const b = strayPole();
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const vx = (x: number, y: number) => b.addVertex({ point: [100 + x, y, 0] });
  const V = vx(0, 0), B = vx(10, 0), C = vx(10, 1);
  const edge = (from: number, to: number, p: [number, number], q: [number, number], id: number) => {
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
    return { edge: b.addEdge({ curve: b.addCurve({ kind: 'line', point: [100 + p[0], p[1], 0], direction: [(q[0] - p[0])
      / l, (q[1] - p[1]) / l, 0], magnitude: 1 }), range: [0, l], start: from, end: to, sameSense: true, id }),
    orientation: 'forward' as const };
  };
  const face = b.addFace({ surface: plane, sameSense: true, id: 1, loops: [{ kind: 'edge', bound: 'outer', coedges: [
    edge(V, B, [0, 0], [10, 0], 11), edge(B, C, [10, 0], [10, 1], 12), edge(C, V, [10, 1], [0, 1], 13),
    edge(V, V, [0, 1], [0, 0], 14)] }] });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open', faces: [
    { face, sense: true }] }), sense: true }] }) });
  const m = b.finish(), a = await healPart(m, {}, module);
  type Code = 'heal.strayPoles' | 'heal.strayPoleKept' | 'heal.vertexSplit';
  const has = (r: { diagnostics: Diagnostic[] }, code: Code) => r.diagnostics.some((d) => hasCode(d, code));
  assert.ok(has(a, 'heal.strayPoles') && has(a, 'heal.vertexSplit'), 'poles moved, a vertex split');
  assert.ok(a.analysis && analysisRowCount(a.analysis, 'source') > 0, 'the source model kept');
  const other = { fixes: { pcurveReplace: false } };
  const again = await healPart(a.model, other, module, undefined, a.analysis);
  const direct = await healPart(m, other, module);
  assert.deepEqual(bytes(again.model), bytes(direct.model));
  assert.deepEqual(bytes(again.analysis!), bytes(direct.analysis!));
  assert.deepEqual(said(again), said(direct));
  assert.deepEqual([has(again, 'heal.strayPoles'), has(again, 'heal.strayPoleKept')], [true, false]);
  // freshIdsApart compares the kept source model as a model: its counter raised is no difference, a point moved one.
  const kept = (f: (d: BrepData) => void) => {
    const x = openAnalysis(again.analysis!.buffer.slice(0)), d = openBrep(x.source.model.slice());
    f(d);
    x.source.model.set(new Uint8Array(d.buffer));
    return freshIdsApart({ model: again.model, analysis: x }, direct, m.part.nextId[0]!).problems;
  };
  assert.deepEqual(kept(() => {}), [], 'the control');
  assert.deepEqual(kept((d) => { d.part.nextId[0]! += 5; }), [], 'the kept model\'s counter raised');
  assert.deepEqual(kept((d) => { d.vertex.point[0]! += 1e-9; }),
    [{ what: 'analysis', table: 'source', column: 'model' }], 'a point of the kept model moved');
});

test('a healed model healed again by another HEAL_VERSION, or with an analysis not saying it was healed: healed again '
  + 'from the source\'s values, or as a source', async () => {
  const m = MODELS.traced!(), h = await healPart(m, {}, module);
  // Another version's healing row: not taken as healed by these options.
  const old = new Uint8Array(h.analysis!.buffer.slice(0));
  const { openAnalysis } = await import('@ncotb/cad-brep');
  const a = openAnalysis(old);
  a.healing.version[0] = HEAL_VERSION + 1;
  const r = await healPart(h.model, {}, module, undefined, a);
  assert.deepEqual(freshIdsApart({ model: r.model }, { model: h.model }, m.part.nextId[0]!).problems, [],
    'the same model but for fresh ids');
  assert.deepEqual(said(r), said(h), 'healed again, so said again');
});

test('an analysis of another model is the caller\'s bug: a throw', async () => {
  const h = await healPart(MODELS.traced!(), {}, module);
  await assert.rejects(healPart(MODELS.bare!(), {}, module, undefined, h.analysis),
    (e) => e instanceof BrepFormatError && e.code === 'otherModel');
});

test('healScene heals a healed scene again from its parts\' analyses: as healing the source with the options',
  async () => {
  const m = MODELS.bare!(), scene = { parts: [{ brep: { model: m }, sources: [] }], diagnostics: [] };
  await healScene(scene as unknown as Scene, SETS.freeForm!, module);
  assert.notEqual(scene.parts[0]!.brep.model, m, 'p-curves made');
  await healScene(scene as unknown as Scene, SETS.defaults!, module);
  assert.deepEqual(freshIdsApart({ model: scene.parts[0]!.brep.model }, { model: m }, m.part.nextId[0]!).problems, [],
    'bare again: the source, its counter kept');
});

test('healing off on a healed model: the source as it was, but for moved poles (said kept), an analysis of the '
  + 'healing row alone; healing it again as healing the source', async () => {
  for (const [name, make] of Object.entries(MODELS)) {
    const m = make(), a = await healPart(m, {}, module), off = await again(a, { heal: false });
    assert.deepEqual(freshIdsApart({ model: off.model }, { model: m }, m.part.nextId[0]!).problems, [],
      `${name}: the source, its counter kept`);
    assert.equal(off.changed, a.changed, `${name}: changed where healing had changed it`);
    const t = await analysisFor(off.model, off.analysis!);
    assert.deepEqual([analysisRowCount(t, 'healing'), t.healing.fixes[0], analysisRowCount(t, 'coedge')], [1, 0, 0]);
    assert.deepEqual(said(off), [], `${name}: nothing said`);
    const back = await again(off, SETS.allOn!), direct = await healPart(m, SETS.allOn!, module);
    assert.deepEqual(freshIdsApart(back, direct, m.part.nextId[0]!).problems, [], `${name}: healed again`);
    assert.deepEqual(said(back), said(direct), name);
    const offAgain = await again(off, { heal: false });
    assert.equal(offAgain.model, off.model, `${name}: off again, given back`);
    assert.deepEqual(said(offAgain), []);
  }
  const m = strayPole().finish(), a = await healPart(m, {}, module), off = await again(a, { heal: false });
  assert.deepEqual([...off.model.pool.curveReal], [...a.model.pool.curveReal], 'the poles kept');
  const kept = (r: { diagnostics: Diagnostic[] }) => r.diagnostics.filter((d) => hasCode(d, 'heal.strayPoleKept'))
    .map((d) => d.severity);
  assert.deepEqual([kept(off), off.diagnostics.length], [['warning'], 1]);
  assert.deepEqual(kept(await again(off, {})), ['warning'], 'healed again: still said');
  // A model never healed, healing off, its analysis none: as it is.
  assert.equal((await healPart(m, { heal: false }, module)).model, m);
});

test('healScene with healing off puts back the parts healed before, the others as they are', async () => {
  const healed = MODELS.bare!(), plain = MODELS.replaced!();
  const scene = { parts: [{ brep: { model: healed }, sources: [] },
    { brep: { model: plain }, sources: [] }], diagnostics: [] };
  await healScene({ ...scene, parts: [scene.parts[0]!] } as unknown as Scene, SETS.allOn!, module);
  assert.notEqual(scene.parts[0]!.brep.model, healed);
  await healScene(scene as unknown as Scene, { heal: false }, module);
  const back = scene.parts[0]!.brep.model;
  assert.deepEqual(freshIdsApart({ model: back }, { model: healed }, healed.part.nextId[0]!).problems, [],
    'the healed part its source, its counter kept');
  assert.equal(scene.parts[1]!.brep.model, plain, 'the other as it was');
});

test('compactCurves: healing\'s rows nothing references dropped, the rest renumbered with their pool data, a '
  + 'trimmed curve\'s basis too; the source\'s rows kept whatever references them', () => {
  const m = cylinderSide().finish(), n = rowCount(m, 'curve'), e = new ModelEdit(m);
  const dead = e.addCurve2({ kind: CURVE_KIND.polyline, reals: [9, 9, 8, 8], ints: [2] });
  const basis = e.addCurve2({ kind: CURVE_KIND.polyline, reals: [0, 0.25, 1, 0.25], ints: [2] });
  const trimmed = e.addCurve2({ kind: CURVE_KIND.trimmed, reals: [0, TWO_PI, NaN, NaN, NaN, NaN],
    ints: [basis, 1, 1] });
  e.set('coedge', 'pcurve', 0, trimmed);
  // The source's first p-curve no longer referenced by a coedge: kept (its row is the source's).
  const was = m.coedge.pcurve[0]!, x = compactCurves(e.finish(), n);
  assert.equal(dead, n);
  assert.equal(rowCount(x, 'curve'), n + 2);
  assert.equal(x.coedge.pcurve[0], n + 1, 'the trimmed curve renumbered');
  assert.equal(x.pool.curveInt[x.curve.int[n + 1]!], n, 'its basis renumbered');
  assert.deepEqual([...x.pool.curveReal.subarray(x.curve.real[n]!, x.curve.real[n]! + 4)], [0, 0.25, 1, 0.25]);
  assert.equal(x.pool.curveInt[x.curve.int[n]!], 2, 'the basis\'s ints');
  assert.deepEqual([...x.pool.curveReal.subarray(x.curve.real[n + 1]!)], [0, TWO_PI, NaN, NaN, NaN, NaN],
    'the trimmed curve\'s reals, the dropped row\'s gone');
  assert.deepEqual([...x.pool.curveInt.subarray(x.curve.int[n + 1]!)], [n, 1, 1], 'its ints');
  assert.equal(x.pool.curveInt.length, m.pool.curveInt.length + 4);
  assert.equal(x.curve.kind[was], m.curve.kind[was], 'the source\'s row kept');
  assert.deepEqual([...x.pool.curveReal.subarray(0, m.pool.curveReal.length)], [...m.pool.curveReal]);
  assert.equal(compactCurves(x, n), x, 'nothing more to drop: the model itself');
  assert.equal(compactCurves(m, n), m, 'no rows of healing\'s');
});
