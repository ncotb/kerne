// Healing in convert: --heal, --no-heal, --heal-on and --heal-off, in workers and on the main thread. The meshed
// output needs the built OCCT backend (packages/kerne-occt/build.sh); skipped without it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { HEAL_BY_DEFAULT } from '@ncotb/cad-heal';
import { healFix } from '@ncotb/cad-scene';
import { importStep } from '@ncotb/step-import';
import { bsplineCylinder, line2 } from '../../cad-heal/test/models.ts';
import { healTestScene, stepOf } from '../../cad-heal/test/scene.ts';
import { occtBuilt, refusal, run, saidWith, tmp } from './convert-helpers.ts';

const input = path.join(tmp, 'heal.stp');
fs.writeFileSync(input, stepOf(healTestScene()));
const out = path.join(tmp, 'healed.stp');
/** The stray part's farthest pole in the STEP written, as imported again without healing. */
async function farthest(file: string) {
  const { scene } = await importStep(fs.readFileSync(file), { heal: { heal: false } });
  const m = scene.parts.find((p) => p.name === 'stray')!.brep!.model;
  return Math.max(...m.pool.curveReal.map(Math.abs));
}
type Run = Awaited<ReturnType<typeof run>>;
/** The healing fixes a run's diagnostics are said by. */
const said = (r: Run) => (r.summary?.diagnostics.list ?? []).map(healFix).filter((f) => f !== undefined);
/** Whether a run's summary says tolerances were grown. */
const grown = (r: Run) => saidWith(r, 'heal.tolerancesGrown').length
  + saidWith(r, 'heal.tolerancesGrownSmall').length > 0;

test('convert --heal heals before writing (STEP: the stray pole moved), in workers and on the main thread, the same '
  + 'bytes either way, with healing timed in the summary', async () => {
  const bytes: string[] = [];
  for (const workers of ['3', '0']) {
    const r = await run([input, '-o', out, '--heal', '-j', workers]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual([r.summary?.healed, Object.keys(r.summary!.times)], [true, ['import', 'heal', 'export']]);
    assert.ok(said(r).includes('strayPole'), r.stderr);
    assert.ok(await farthest(out) < 10);
    bytes.push(fs.readFileSync(out, 'latin1'));
  }
  assert.equal(bytes[0], bytes[1]);
});

test('convert --no-heal, and the default (HEAL_BY_DEFAULT): the models as imported, no healing in the summary',
  async () => {
  const r = await run([input, '-o', out, '--no-heal']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual([r.summary?.healed, Object.keys(r.summary!.times)], [false, ['import', 'export']]);
  assert.deepEqual(said(r), []);
  assert.ok(await farthest(out) > 1e6);
  const d = await run([input, '-o', out]);
  assert.deepEqual([d.summary?.healed, d.summary?.times.heal !== undefined], [HEAL_BY_DEFAULT, HEAL_BY_DEFAULT]);
  assert.equal(await farthest(out) < 10, HEAL_BY_DEFAULT);
});

test('convert --heal-off and --heal-on: those fixes off or on, healing on', async () => {
  const off = await run([input, '-o', out, '--heal-off', 'strayPole,pcurveReplace']);
  assert.equal(off.code, 0, off.stderr);
  assert.equal(off.summary?.healed, true);
  assert.ok(!said(off).includes('strayPole') && !said(off).includes('pcurveReplace') && grown(off), off.stderr);
  assert.ok(await farthest(out) > 1e6);
  // (pcurveMissing: an alias of elementary and free-form; the cylinder part's is elementary.)
  for (const name of ['pcurveMissingOnElementary', 'pcurveMissing']) {
    const on = await run([input, '-o', out, '--heal-on', name]);
    assert.ok(said(on).includes('pcurveMissingOnElementary') && said(on).includes('strayPole'), on.stderr);
  }
  assert.ok(!said(await run([input, '-o', out, '--heal'])).includes('pcurveMissingOnElementary'));
});

test('convert --heal-fit: healing on, its p-curves for bare uses fitted within it', async () => {
  // The cylinder part a B-spline one, whose bare circles' projections are fits (a cylinder's are exact), its
  // uncertainty 0.01 (STEP gives no edge tolerances):
  // pcurveMissingOnFreeForm's diagnostic says how far off its p-curves are, within the fit asked where the edges
  // allow.
  const scene = healTestScene(), fitIn = path.join(tmp, 'heal-fit.stp');
  const m = bsplineCylinder(line2([1, 0], [0, 1])).finish();
  m.part.uncertainty[0] = 0.01;
  scene.parts.find((p) => p.name === 'cylinder')!.brep!.model = m;
  fs.writeFileSync(fitIn, stepOf(scene));
  const worst = (r: Run) => {
    const made = saidWith(r, 'heal.pcurvesMade').filter((d) => d.data.fix === 'pcurveMissingOnFreeForm');
    assert.equal(made.length, 1, r.stderr);
    return made[0]!.data.worst;
  };
  const fine = await run([fitIn, '-o', out, '--heal-on', 'pcurveMissingOnFreeForm', '--heal-fit', '1e-6']);
  const coarse = await run([fitIn, '-o', out, '--heal-on', 'pcurveMissingOnFreeForm', '--heal-fit', '1']);
  assert.equal(fine.code, 0, fine.stderr);
  assert.ok(worst(fine) < worst(coarse), `${worst(fine)} < ${worst(coarse)}`);
  assert.equal((await run([input, '-o', out, '--heal-fit', '0.01'])).summary?.healed, true);
});

test('convert healing usage errors', async () => {
  const fixes = ['strayPole', 'pcurveMissingOnPlane', 'pcurveMissingOnElementary', 'pcurveMissingOnFreeForm',
    'pcurveReparam', 'pcurveReplace', 'pcurveEnds', 'edgeTolerance', 'vertexTolerance', 'orientShells', 'pcurveTight',
    'coincidentEdges', 'trimOvershoot', 'vertexOnEdge', 'vertexSplit', 'looseSide', 'poleClose', 'shortEdgeCollapse',
    'sliverCollapse', 'segmentJoin', 'loopSense', 'flatPieceDrop', 'finDrop', 'lineOnVertices', 'curveFromFaces',
    'edgeSew', 'cornerSplit', 'poleEdgeDrop', 'surfaceFace', 'loopsReversed'];
  for (const [args, code, data] of [
    [['--heal', '--no-heal'], 'together', { options: ['heal', 'no-heal'] }],
    [['--no-heal', '--heal-on', 'strayPole'], 'together', { options: ['no-heal', 'heal-on'] }],
    [['--no-heal', '--heal-off', 'strayPole'], 'together', { options: ['no-heal', 'heal-off'] }],
    [['--heal-off', 'strayPole,nope'], 'notAllowed', { option: 'heal-off', given: 'nope', allowed: fixes }],
    [['--heal-on', ','], 'notAllowed', { option: 'heal-on', given: ',', allowed: fixes }],
    [['--heal-on', 'strayPole', '--heal-off', 'strayPole'], 'fixTwice', { fix: 'strayPole' }],
    [['--no-heal', '--heal-fit', '0.01'], 'together', { options: ['no-heal', 'heal-fit'] }],
    [['--heal-fit', '0'], 'badNumber', { option: 'heal-fit', rule: 'positive' }],
    [['--heal-fit', 'x'], 'badNumber', { option: 'heal-fit', rule: 'positive' }],
  ] as [string[], string, unknown][]) {
    assert.deepEqual(refusal(await run([input, '-o', out, ...args])), [1, code, data], args.join(' '));
  }
});

test('convert --heal with meshing: healed in the backend\'s pool, meshed as each part is healed',
  { skip: !occtBuilt && 'kerne-occt not built' }, async () => {
  const glb = path.join(tmp, 'healed.glb');
  for (const workers of ['2', '0']) {
    const r = await run([input, '-o', glb, '--heal', '-j', workers]);
    assert.equal(r.code, 0, r.stderr);
    // (Healing and meshing overlap: their wall time together, then each one's time by part and its share.)
    const t = r.summary!.times, w = t.work!;
    assert.deepEqual(Object.keys(t), ['import', 'tessellate', 'export', 'work']);
    assert.ok(w.healMs > 0 && w.meshMs > 0 && Math.abs(w.healShare - w.healMs / (w.healMs + w.meshMs)) < 1e-12);
    assert.deepEqual([w.healed, w.meshed], [4, 4]);
    assert.deepEqual([r.summary!.parts.total, r.summary!.parts.brep, r.summary!.parts.tessellated], [4, 4, 4]);
    assert.ok(said(r).includes('strayPole'), r.stderr);
  }
});

test('convert --help names every fix, and the default as HEAL_BY_DEFAULT has it', async () => {
  const { HEAL_FIXES, FIXES_OFF_BY_DEFAULT } = await import('@ncotb/cad-heal');
  const help = (await run(['-h'])).stdout.replace(/\s+/g, ' ');
  for (const f of HEAL_FIXES) assert.ok(help.includes(f), f);
  assert.deepEqual(FIXES_OFF_BY_DEFAULT, ['pcurveMissingOnPlane', 'pcurveMissingOnElementary',
    'pcurveMissingOnFreeForm', 'shortEdgeCollapse', 'cornerSplit']);
  assert.ok(help.includes(`(default: ${HEAL_BY_DEFAULT ? 'healed' : 'as imported'})`));
});
