import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { healFix, type Scene } from '@ncotb/cad-scene';
import { type HealedPart, type HealProgress, healScene, type HealSceneOptions, type HealSceneProgress, poolHealer }
  from '../../cad-heal/src/index.ts';
import { healTestScene } from '../../cad-heal/test/scene.ts';
import { WorkerTessellator } from '../src/node.ts';

const job = { module: new URL('../../cad-heal/src/index.ts', import.meta.url).href, export: 'healJob' };
const digest = (b: ArrayBuffer | undefined) => b && createHash('sha256').update(new Uint8Array(b)).digest('hex');
/** Each part's model and analysis by digest, and the scene's diagnostics. */
const healed = (s: Scene) => ({ parts: s.parts.map((p) => ({ model: digest(p.brep!.model.buffer),
  analysis: digest(p.brep!.analysis?.buffer) })), diagnostics: s.diagnostics });

for (const [what, opts] of [['the default fixes', {}], ['pcurveMissingOnElementary on, edgeTolerance off',
  { fixes: { pcurveMissingOnElementary: true, edgeTolerance: false } }]] as [string, HealSceneOptions][]) {
  test(`healScene in a pool's workers, 3 at once, gives what it gives serially, byte for byte (${what})`, async () => {
    const serial = healTestScene(), parallel = healTestScene(), before = healed(healTestScene());
    await healScene(serial, opts);
    const pool = new WorkerTessellator({ workers: 3 });
    await pool.init();
    const said: HealSceneProgress[] = [], done: number[] = [];
    try {
      await healScene(parallel, { ...opts, concurrency: 3, progress: (p) => said.push(p),
        onPart: (n, total) => { assert.equal(total, 4); done.push(n); },
        healer: poolHealer(pool, job.module) });
    } finally {
      pool.dispose();
    }
    assert.deepEqual(healed(parallel), healed(serial));
    assert.deepEqual(done, [1, 2, 3, 4]);
    // Healing did something (not a comparison of models as imported): the stray pole moved, the box left alone.
    const s = healed(serial);
    assert.notEqual(s.parts[0]!.model, before.parts[0]!.model);
    assert.equal(s.parts[3]!.model, before.parts[3]!.model);
    assert.ok(s.diagnostics.some((d) => healFix(d) === 'strayPole'));
    // Progress from inside the workers, as data, after the part's.
    assert.ok(said.some((p) => p.part === 0 && p.parts === 4 && p.at?.fix === 'strayPole' && !p.at.stage));
    assert.ok(said.some((p) => p.part === 0 && p.at?.stage === 'finishing'));
  });
}

test('healScene: a healer elsewhere that fails leaves that part as imported with a warning, the others healed',
  async () => {
  const scene = healTestScene(), before = healed(healTestScene()), reference = healTestScene();
  await healScene(reference);
  const pool = new WorkerTessellator({ workers: 2 });
  await pool.init();
  try {
    await healScene(scene, { concurrency: 2, healer: (req, progress) => req.source?.id === 100
      ? pool.run({ ...job, export: 'noSuchJob' }, req)
      : pool.run<HealedPart>(job, req, { onProgress: (_, d) => progress(d as HealProgress) }) });
  } finally {
    pool.dispose();
  }
  const h = healed(scene), r = healed(reference);
  assert.equal(h.parts[0]!.model, before.parts[0]!.model);
  assert.equal(h.parts[0]!.analysis, undefined);
  assert.deepEqual(h.parts.slice(1), r.parts.slice(1));
  const failed = h.diagnostics[0]!;
  assert.deepEqual([failed.code, (failed.data as { pool?: string; job?: string }).pool,
    (failed.data as { job?: string }).job], ['heal.failed', 'jobFailed', 'noSuchJob']);
  assert.deepEqual(h.diagnostics[0]!.source, { format: 'step', id: 100 });
  assert.deepEqual(h.diagnostics.slice(1), r.diagnostics.filter((d) => d.source?.id !== 100));
});

test('healScene: a part past its time in a worker stays as imported, its warning naming where healing was',
  async () => {
  const scene = healTestScene(), before = healed(healTestScene());
  const pool = new WorkerTessellator({ workers: 2 });
  await pool.init();
  const hang = { module: new URL('./fake-backend.ts', import.meta.url).href, export: 'fakeJob' };
  try {
    await healScene(scene, { concurrency: 2, healer: (req, progress) => req.source?.id === 101
      ? pool.run(hang, { mode: 'hang', progress: 2 }, { timeoutMs: 300 })
      : poolHealer(pool, job.module)(req, progress) });
  } finally {
    pool.dispose();
  }
  const h = healed(scene);
  assert.equal(h.parts[1]!.model, before.parts[1]!.model);
  const w = h.diagnostics.find((d) => d.source?.id === 101)!;
  assert.equal(w.severity, 'warning');
  assert.deepEqual([w.code, w.data], ['heal.failed', { timeoutMs: 300, cpu: false, last: 'step 2' }]);
  assert.notEqual(h.parts[0]!.model, before.parts[0]!.model);
});
