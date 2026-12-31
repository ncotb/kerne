import assert from 'node:assert/strict';
import test from 'node:test';
import { init } from '@ncotb/cad-geom';
import { healPart } from '../src/index.ts';
import { coversGap, ERROR_RATIO, GAP_FLOOR, Growth, isError, SIZE_SHARE, SMALL_FLOOR, startFrom }
  from '../src/fix/growth.ts';
import { GROWTH } from '../src/fix/tolerance.ts';
import { settleEnds } from '../src/fix/settle.ts';
import type { Diagnostic, HealGrowth } from '@ncotb/cad-scene';
import { cylinderSide, planeArc, rationalArc } from './models.ts';
import { hasCode } from '@ncotb/cad-scene';

const module = await init();
// cylinderSide's part: radius 2 and height 3 (its vertices' box diagonal 5 mm, so SIZE_SHARE of it 0.05 mm), its
// bottom circle's radius `r`, so its vertex and the seam's ends `r - 2` apart.
const SIZE = 5;
const part = (r: number, uncertainty = 1e-6) => cylinderSide({}, uncertainty, 0, undefined, r).finish();
const grown = async (d: ReturnType<typeof part>) => {
  const r = await healPart(d, {}, module);
  const t = r.diagnostics.filter((x) => (hasCode(x, 'heal.tolerancesGrown') && !x.data.afterTopology));
  assert.equal(t.length, 1, 'one diagnostic for the part');
  return t[0]!;
};
/** Of the growths (the errors where there are any), the largest to its start: the one a diagnostic names first. */
const worst = (gs: HealGrowth[]) => (gs.some((g) => g.error) ? gs.filter((g) => g.error) : gs)
  .reduce((a, b) => (b.grown / b.start > a.grown / a.start ? b : a));
/** The growth by the most millimetres. */
const most = (gs: HealGrowth[]) => gs.reduce((a, b) => (b.grown - b.start > a.grown - a.start ? b : a));
const near = (x: number, y: number, rel = 5e-3) => Math.abs(x - y) <= rel * Math.abs(y);
/** A tolerancesGrown diagnostic's data, its code checked. */
const data = (x: Diagnostic) => {
  assert.ok(hasCode(x, 'heal.tolerancesGrown'), x.code);
  return x.data;
};

test('the rule: an error only past ERROR_RATIO x the start and past SIZE_SHARE x the size, both strictly', () => {
  assert.equal(ERROR_RATIO, 5);
  assert.equal(SIZE_SHARE, 0.01);
  assert.equal(isError(1e-3, 5e-3, 0.1), false, 'at 5 x');
  assert.equal(isError(1e-3, 5.0001e-3, 0.1), true);
  assert.equal(isError(1e-5, 1, 100), false, 'at 0.01 x the size');
  assert.equal(isError(1e-5, 1.0001, 100), true);
  assert.equal(isError(1, 4.9, 1), false, 'past the size, within the ratio');
  assert.equal(isError(1e-6, 1e-3, 1), false, 'past the ratio, within the size');
});

test('a gap past 5 x but within 0.01 x the part\'s size: a warning', async () => {
  const x = await grown(part(2.01));
  assert.equal(x.severity, 'warning');
  const w = worst(data(x).growths);
  assert.ok(w.start === 1e-6 && near(w.grown, 0.011) && (w.kind === 'edge' || w.id === 0), JSON.stringify(w));
  assert.ok(data(x).growths.every((g) => !g.error));
});

test('a gap past 5 x and past 0.01 x the part\'s size: an error, counted and the part\'s size said', async () => {
  const x = await grown(part(2.05));
  assert.equal(x.severity, 'error');
  // 2 edges and 1 vertex, each grown to GROWTH x what's measured, all errors by the rule (the part's size SIZE), the
  // worst from 1e-6 to 0.055 mm, the most grown by 0.055 mm.
  const g = data(x);
  assert.deepEqual([g.growths.map((y) => [y.kind, y.error]).sort(), g.factor, g.errorRatio, g.sizeShare],
    [[['edge', true], ['edge', true], ['vertex', true]], GROWTH, 5, 0.01]);
  assert.ok(near(g.size, SIZE, 1e-3), `${g.size}`);
  const w = worst(g.growths), m = most(g.growths);
  assert.ok(w.start === 1e-6 && near(w.grown, 0.055) && near(m.grown - m.start, 0.055), JSON.stringify(g));
});

test('a gap past 0.01 x the size within 5 x the part\'s stated tolerance: a warning', async () => {
  const x = await grown(part(2.05, 0.04));
  assert.equal(x.severity, 'warning');
  const w = worst(data(x).growths);
  assert.ok(w.start === 0.04 && near(w.grown, 0.055), JSON.stringify(w));
});

test('a part stating no tolerance starts from 1e-5 mm', async () => {
  const x = await grown(part(2.01, NaN));
  assert.equal(x.severity, 'warning');
  const w = worst(data(x).growths);
  assert.ok(w.start === 1e-5 && near(w.grown, 0.011) && (w.kind === 'edge' || w.id === 0), JSON.stringify(w));
});

test('nothing grown: no diagnostic', async () => {
  const r = await healPart(part(2), {}, module);
  assert.deepEqual(r.diagnostics, []);
});

test('the worst named is the error with the largest ratio, not a warning\'s larger one; the largest growth apart',
  () => {
  const g = new Growth(900, 1e-5);
  g.add('edge', 1, 1e-9, 1.0001e-3, ['edgeTolerance'], 'own');
  g.add('edge', 2, 20, 200, ['edgeTolerance'], 'own');
  g.add('vertex', 3, 1, 30, ['vertexTolerance', 'pcurveEnds'], 'own');
  g.add('edge', 4, 100, 300, ['pcurveEnds'], 'own');
  g.add('edge', 5, 290, 310, ['edgeTolerance'], 'own');
  const [x, ...more] = g.diagnostics();
  assert.equal(more.length, 0);
  assert.equal(x!.severity, 'error');
  // The errors by the rule: edge 2 (10 x, 180 mm) and vertex 3 (30 x); edge 4 grows most, 200 mm, within 5 x.
  // (Which the message names: heal-codes.test.ts.)
  const said = data(x!);
  assert.deepEqual(said.growths.map((y) => [y.kind, y.id, y.error]), [['edge', 1, false], ['edge', 2, true],
    ['vertex', 3, true], ['edge', 4, false], ['edge', 5, false]]);
  assert.deepEqual([worst(said.growths).id, most(said.growths).id, said.size], [3, 4, 900]);
  assert.deepEqual(new Growth(1, 1e-5).diagnostics(), []);
});

test('warnings alone: the worst is the largest ratio', () => {
  const g = new Growth(1e6, 1e-5);
  g.add('edge', 7, 1, 3, ['edgeTolerance'], 'own');
  g.add('edge', 8, 1e-3, 1, ['edgeTolerance'], 'own');
  const [x] = g.diagnostics() as [Diagnostic];
  assert.equal(x.severity, 'warning');
  const gs = data(x).growths;
  assert.deepEqual([worst(gs).id, most(gs).id, gs.every((y) => !y.error)], [8, 7, true]);
});

test('the ratio is to the row\'s own starting tolerance where the source gives one larger than the part\'s',
  async () => {
  // Both vertices and both edges given 0.01 (the part 1e-6); the end vertex 0.02 off both edges' ends.
  const r = await healPart(planeArc(undefined, undefined, 0, 0.02, 0.01).finish(), {}, module);
  const x = r.diagnostics.find((y) => (hasCode(y, 'heal.tolerancesGrown') && !y.data.afterTopology))!;
  assert.equal(x.severity, 'warning');
  const w = worst(data(x).growths);
  assert.ok(w.start === 0.01 && near(w.grown, 0.022), JSON.stringify(w));
});

test('each growth says where its start came from: the row\'s own, the part\'s over a smaller own, or none stated',
  async () => {
  // The bottom vertex given 5e-6 (past the part's 1e-6), the bottom edge 1e-7 (below it), the seam none: all three
  // grown by the bottom circle's 0.05 mm gap (the bottom vertex's id the builder's, 33).
  const x = await grown(cylinderSide({}, 1e-6, 0, 5e-6, 2.05, 1e-7).finish());
  const gs = data(x).growths.map((y) => [y.kind, y.id, y.start, y.startFrom]).sort();
  assert.deepEqual(gs, [['edge', 11, 1e-6, 'part'], ['edge', 13, 1e-6, 'none'], ['vertex', 33, 5e-6, 'own']]);
  // The vertex stating none: the part's, said so.
  const y = await grown(cylinderSide({}, 1e-6, 0, undefined, 2.05).finish());
  assert.ok(data(y).growths.some((g) => g.kind === 'vertex' && g.id === 33 && g.startFrom === 'none'));
});

test('settleEnds\' growths say where their starts came from too', () => {
  // The same part measured by settleEnds directly: the seam's end 0.05 mm off the bottom vertex.
  const s = settleEnds(module, cylinderSide({}, 1e-6, 0, 5e-6, 2.05, 1e-7).finish(),
    new Set(['vertexTolerance', 'pcurveEnds']));
  const [x] = s!.growth.diagnostics(true);
  const want: Record<string, string> = { 'edge 11': 'part', 'edge 13': 'none', 'vertex 33': 'own' };
  const gs = data(x!).growths.map((y) => [`${y.kind} ${y.id}`, y.startFrom]);
  assert.ok(gs.some(([k]) => k === 'vertex 33') && gs.some(([k]) => k === 'edge 13'), JSON.stringify(gs));
  assert.deepEqual(gs, gs.map(([k]) => [k, want[k!]]));
  // The vertex stating none.
  const t = settleEnds(module, cylinderSide({}, 1e-6, 0, undefined, 2.05).finish(),
    new Set(['vertexTolerance', 'pcurveEnds']));
  assert.ok(data(t!.growth.diagnostics(true)[0]!).growths.some((g) => g.kind === 'vertex' && g.id === 33
    && g.startFrom === 'none'));
});

test('startFrom: none for NaN or infinite, own only strictly past the part\'s', () => {
  assert.deepEqual([NaN, Infinity, 1e-5, 1.0001e-5, 0].map((t) => startFrom(t, 1e-5)),
    ['none', 'none', 'part', 'own', 'part']);
});

test('an edge grown by one fix takes only that fix\'s need, not a larger one of a fix turned off', async () => {
  // The arc off its plane by about 0.05 (edgeTolerance's, off) and its end 0.005 off its vertex (vertexTolerance's).
  const r = await healPart(planeArc(undefined, undefined, 0.1, 0.005).finish(), { fixes: { edgeTolerance: false } },
    module);
  const t = r.model.edge.tolerance[0]!;
  assert.ok(Math.abs(t - GROWTH * 0.005) < 1e-9, `${t}`);
});

test('a vertex grown by one fix takes only that fix\'s need, not a larger one of a fix turned off', async () => {
  // The arc's p-curve ending at (2.03, 0) (pcurveEnds' need about 0.03, off), its vertex 0.005 off the arc's end.
  const pc = rationalArc([[0, 0], [1, 1], [2.03, 0]], [1, 0.5, 2]);
  const r = await healPart(planeArc(pc, undefined, 0, 0.005).finish(),
    { fixes: { pcurveEnds: false, pcurveReplace: false } }, module);
  const t = r.model.vertex.tolerance[1]!;
  assert.ok(Math.abs(t - GROWTH * 0.005) < 1e-9, `${t}`);
});

/** The analysis's toleranceError flags: [edges flagged, vertices flagged] and each flagged row's tolerance grown. */
async function flags(d: ReturnType<typeof part>) {
  const r = await healPart(d, {}, module), a = r.analysis!;
  const rows = (t: 'edge' | 'vertex') => [...a[t].toleranceError].flatMap((x, i) => x ? [i] : []);
  for (const t of ['edge', 'vertex'] as const) {
    for (const i of rows(t)) assert.ok(r.model[t].tolerance[i]! > 5 * 1e-6, `${t} ${i} flagged and grown`);
    assert.equal(a[t].toleranceError.length, r.model[t].tolerance.length, `${t}: a flag per row`);
  }
  return { edges: rows('edge'), vertices: rows('vertex'), error: r.diagnostics.some((x) => x.severity === 'error') };
}

test('toleranceError: every edge and vertex the error counts flagged in the analysis, the rest not', async () => {
  const x = await flags(part(2.05));
  assert.equal(x.error, true);
  assert.equal(x.edges.length, 2, 'the diagnostic\'s 2 edges');
  assert.deepEqual(x.vertices, [0], 'and its vertex');
});

test('toleranceError: growth within the rule flagged nowhere (a warning by the size, by the ratio, by the row\'s own '
  + 'start; nothing grown)', async () => {
  for (const [what, d] of [['within the size', part(2.01)], ['within the ratio', part(2.05, 0.04)],
    ['the row\'s own start', planeArc(undefined, undefined, 0, 0.02, 0.01).finish()], ['nothing grown', part(2)]] as
    const) {
    const x = await flags(d);
    assert.equal(x.error, false, what);
    assert.deepEqual([x.edges, x.vertices], [[], []], what);
  }
});

test('growths to at most max(SMALL_FLOOR, the part\'s tolerance): an info of their own, counted apart from the rest',
  () => {
  assert.equal(SMALL_FLOOR, 1e-3);
  const g = new Growth(100, 1e-5);
  g.add('edge', 1, 1e-6, 1e-3, ['edgeTolerance'], 'own');
  g.add('vertex', 2, 1e-6, 4e-4, ['vertexTolerance'], 'own');
  g.add('edge', 3, 1e-6, 1.0001e-3, ['pcurveEnds'], 'own');
  const ds = g.diagnostics();
  assert.deepEqual(ds.map((d) => [d.severity, d.code]), [['info', 'heal.tolerancesGrownSmall'],
    ['warning', 'heal.tolerancesGrown']]);
  const small = ds[0]!;
  assert.ok(hasCode(small, 'heal.tolerancesGrownSmall'));
  assert.deepEqual([small.data.within, small.data.growths.map((y) => [y.kind, y.id])], [1e-3, [['edge', 1],
    ['vertex', 2]]]);
  assert.deepEqual(data(ds[1]!).growths.map((y) => [y.kind, y.id, y.fixes]), [['edge', 3, ['pcurveEnds']]]);
  // Small only: the info alone.
  const h = new Growth(100, 1e-5);
  h.add('vertex', 4, 1e-5, 2e-4, ['vertexTolerance'], 'own');
  assert.deepEqual(h.diagnostics().map((d) => d.severity), ['info']);
});

test('the info\'s limit is the part\'s tolerance where larger than SMALL_FLOOR; an error is never an info', () => {
  const g = new Growth(100, 0.04);
  g.add('edge', 1, 0.04, 0.04, ['edgeTolerance'], 'own');
  g.add('edge', 2, 0.04, 0.0401, ['edgeTolerance'], 'own');
  const [a, b] = g.diagnostics();
  assert.ok(a && hasCode(a, 'heal.tolerancesGrownSmall') && a.severity === 'info' && a.data.within === 0.04);
  assert.deepEqual([b!.severity, data(b!).growths.map((y) => y.id)], ['warning', [2]]);
  // A part 0.05 mm across: 8e-4 is past 5 x 1e-5 and past 0.01 x its size, so an error, though within 1e-3.
  const t = new Growth(0.05, 1e-5);
  t.add('edge', 3, 1e-5, 8e-4, ['edgeTolerance'], 'own');
  assert.deepEqual(t.diagnostics().map((d) => d.severity), ['error']);
});

test('a healed part with only small growths says them as an info alone', async () => {
  // cylinderSide's bottom circle 2e-4 off its vertex: grown to about 2.2e-4, within 1e-3.
  const r = await healPart(part(2.0002), {}, module);
  const t = r.diagnostics.filter((x) => (hasCode(x, 'heal.tolerancesGrown')
    || hasCode(x, 'heal.tolerancesGrownSmall')) && !x.data.afterTopology);
  assert.deepEqual(t.map((x) => [x.severity, x.code]), [['info', 'heal.tolerancesGrownSmall']],
    JSON.stringify(r.diagnostics));
  assert.ok(hasCode(t[0]!, 'heal.tolerancesGrownSmall') && t[0]!.data.within === 1e-3);
});

test('a real gap: past GAP_FLOOR and past ERROR_RATIO x the start, both strictly, whatever the size', () => {
  assert.equal(GAP_FLOOR, 1);
  assert.equal(coversGap(0.1, 1), false, 'at 1 mm');
  assert.equal(coversGap(0.1, 1.0001), true);
  assert.equal(coversGap(0.25, 1.25), false, 'at 5 x');
  assert.equal(coversGap(0.25, 1.2501), true);
  assert.equal(coversGap(1, 4.9), false, 'past 1 mm, within the ratio');
  assert.equal(coversGap(1e-6, 0.9), false, 'past the ratio, within 1 mm');
});

test('growths covering a gap on a large part: an error, each said a gap, none an error by the size; else a warning',
  () => {
  // bm2's part 9: 2610 mm across (SIZE_SHARE of it 26.1 mm), its tolerance 0.015.
  const g = new Growth(2610, 0.015);
  g.add('edge', 1, 0.015, 0.9, ['edgeTolerance'], 'part');
  g.add('edge', 2, 0.015, 4.02, ['edgeTolerance'], 'part');
  g.add('vertex', 3, 1, 4.9, ['vertexTolerance'], 'own');
  const [x, ...more] = g.diagnostics();
  assert.equal(more.length, 0);
  assert.equal(x!.severity, 'error');
  const said = data(x!);
  assert.deepEqual(said.growths.map((y) => [y.kind, y.id, y.error, y.gap]), [['edge', 1, false, undefined],
    ['edge', 2, false, true], ['vertex', 3, false, undefined]]);
  assert.equal(said.gapFloor, 1);
  // Without the gap: a warning.
  const h = new Growth(2610, 0.015);
  h.add('edge', 1, 0.015, 0.9, ['edgeTolerance'], 'part');
  h.add('vertex', 3, 1, 4.9, ['vertexTolerance'], 'own');
  const [y] = h.diagnostics();
  assert.equal(y!.severity, 'warning');
  assert.ok(data(y!).growths.every((z) => !z.gap && !z.error));
  // A part whose tolerance (2 mm) is past GAP_FLOOR: a gap within it is never an info.
  const t = new Growth(2610, 2);
  t.add('edge', 4, 0.2, 1.5, ['edgeTolerance'], 'own');
  t.add('edge', 5, 0.2, 0.9, ['edgeTolerance'], 'own');
  const ds = t.diagnostics();
  assert.deepEqual(ds.map((d) => [d.severity, d.code]), [['info', 'heal.tolerancesGrownSmall'],
    ['error', 'heal.tolerancesGrown']]);
  assert.deepEqual(data(ds[1]!).growths.map((z) => [z.id, z.gap]), [[4, true]]);
});

test('toleranceError: a healed part\'s gap past 1 mm, within 0.01 x its size, an error flagged nowhere; past the size '
  + 'too, flagged', async () => {
  // cylinderSide's bottom circle 1.3 mm off its vertex, the part's tolerance 0.2 (so grown about 7 x), a lone vertex
  // 1000 mm away making the part about 1000 mm across.
  const far = (r: number) => {
    const b = cylinderSide({}, 0.2, 0, undefined, r);
    b.addVertex({ point: [1000, 0, 0] });
    return b.finish();
  };
  const x = await flags(far(3.3));
  assert.equal(x.error, true);
  assert.deepEqual([x.edges, x.vertices], [[], []]);
  const d = (await grown(far(3.3)));
  assert.equal(d.severity, 'error');
  const gs = data(d).growths;
  assert.ok(gs.some((g) => g.gap) && gs.every((g) => !g.error), JSON.stringify(gs));
  assert.ok(gs.every((g) => !!g.gap === (g.grown > 1 && g.grown > 5 * g.start)), JSON.stringify(gs));
  // Without the far vertex (about 5 mm across): an error by the size too, so flagged.
  const y = await flags(part(3.3, 0.2));
  assert.equal(y.error, true);
  assert.ok(y.edges.length + y.vertices.length > 0);
});
