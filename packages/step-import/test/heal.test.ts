import assert from 'node:assert/strict';
import { test } from 'node:test';
import { healFix } from '@ncotb/cad-scene';
import { HEAL_BY_DEFAULT, type HealSceneProgress, healSceneProgressWords } from '../../cad-heal/src/index.ts';
import { healTestScene, stepOf } from '../../cad-heal/test/scene.ts';
import { importStep, type ImportOptions, type ImportProgress } from '../src/index.ts';

const file = stepOf(healTestScene());
/** The import's parts by name, its healing diagnostics, its healing progress. */
async function imported(opts: ImportOptions = {}) {
  const progress: ImportProgress[] = [];
  const { scene } = await importStep(file, { ...opts, onProgress: (p) => progress.push(p) });
  const parts = new Map(scene.parts.map((p) => [p.name, p]));
  return { scene, parts, healing: progress.filter((p) => p.phase === 'healing'),
    said: scene.diagnostics.map((d) => (d.code === 'heal.tolerancesGrown' ? 'tolerances grown'
      : d.code === 'heal.tolerancesGrownSmall' ? 'tolerances grown within' : healFix(d) ?? ''))
      .filter((x) => /^(strayPole|edgeTolerance|pcurve|vertexTolerance|tolerances grown)/.test(x)) };
}
const asImported = await imported({ heal: { heal: false } });

test('heal: false imports the models as they are: no analysis, no healing diagnostics, no healing phase', () => {
  assert.equal(asImported.parts.size, 4);
  for (const p of asImported.parts.values()) assert.equal(p.brep!.analysis, undefined);
  assert.deepEqual(asImported.said, []);
  assert.deepEqual(asImported.healing, []);
});

test('heal: true heals every part, an analysis on each, its diagnostics the scene\'s, its progress the import\'s '
  + 'healing phase', async () => {
  const h = await imported({ heal: { heal: true } });
  for (const p of h.parts.values()) assert.ok(p.brep!.analysis, p.name);
  assert.notEqual(h.parts.get('stray')!.brep!.model, asImported.parts.get('stray')!.brep!.model);
  assert.ok(h.said.includes('strayPole') && h.said.includes('tolerances grown'), h.said.join());
  // Each part done, and between them where healing is within a part (`healing`, healScene's progress; `detail` its
  // words).
  const counts = h.healing.filter((p) => p.healing === undefined), details = h.healing.filter((p) => p.healing);
  assert.deepEqual(counts.map((p) => p.done), [0, 1, 2, 3, 4]);
  assert.ok(h.healing.every((p) => p.total === 4));
  assert.ok(details.length >= 4 * 6, `${details.length}`);
  for (const { healing: x } of details) {
    assert.ok(Number.isInteger(x!.part) && x!.part >= 0 && x!.part < x!.parts && x!.parts === h.scene.parts.length,
      JSON.stringify(x));
  }
  assert.ok(details.some((p) => p.healing?.at?.fix === 'orientShells' && p.healing.at.stage === 'faces'));
  // A detail's done is the parts done when it was said: never past the next count.
  let k = 0;
  for (const p of h.healing) {
    if (p.healing === undefined) k = p.done!;
    else assert.equal(p.done, k);
  }
});

test('heal.progress is still told healing\'s own progress beside the import\'s, its words the detail', async () => {
  const told: HealSceneProgress[] = [];
  const h = await imported({ heal: { heal: true, progress: (p) => told.push(p) } });
  assert.ok(told.length);
  assert.deepEqual(told, h.healing.filter((p) => p.healing).map((p) => p.healing));
  assert.deepEqual(told.map(healSceneProgressWords), h.healing.filter((p) => p.detail).map((p) => p.detail));
});

test('the default is HEAL_BY_DEFAULT\'s', async () => {
  const d = await imported();
  assert.equal(d.said.length > 0, HEAL_BY_DEFAULT);
  assert.equal([...d.parts.values()].every((p) => p.brep!.analysis), HEAL_BY_DEFAULT);
});

test('per fix: one off leaves what it would do undone, the others done; one off by default turned on', async () => {
  const off = await imported({ heal: { heal: true, fixes: { strayPole: false } } });
  assert.ok(!off.said.includes('strayPole') && off.said.includes('tolerances grown'), off.said.join());
  const on = await imported({ heal: { heal: true, fixes: { pcurveMissingOnElementary: true } } });
  assert.ok(on.said.includes('pcurveMissingOnElementary'), on.said.join());
  assert.ok(!(await imported({ heal: { heal: true } })).said.includes('pcurveMissingOnElementary'));
});

test('heal.parts: only the parts named heal, the progress counting those', async () => {
  const h = await imported({ heal: { heal: true, parts: [2, 0] } });
  assert.deepEqual(h.scene.parts.map((p) => !!p.brep!.analysis), [true, false, true, false]);
  const counts = h.healing.filter((p) => p.healing === undefined);
  assert.deepEqual(counts.map((p) => p.done), [0, 1, 2]);
  assert.ok(h.healing.every((p) => p.total === 2));
});
