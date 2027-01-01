// corpus_checks/kerne_failures.ts: a listed face judged against ours's result now (meshed, the same cause, another,
// gone), the faces not listed that fail now as regressions, the goal faces; and a run over cad-heal's test scene, as
// imported and healed, with every plant seen.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { healTestScene, stepOf } from '../packages/cad-heal/test/scene.ts';
import { importStep } from '../packages/step-import/src/index.ts';
import { decode } from '../packages/cad-brep/src/index.ts';
import { MESH_PROFILES, partRequest, PoolError, TessellationError, TARGETS, type TessellationResult }
  from '../packages/cad-scene/src/index.ts';
import { failuresText, type FailureRow } from '../corpus_checks/failure_rows.ts';
import { byFilePart, isGoal, judgePart, partNow, plantSeen, PLANTS, requestOf }
  from '../corpus_checks/kerne_failures.ts';

const SCRIPT = new URL('../corpus_checks/kerne_failures.ts', import.meta.url).pathname;
const THIRD_PARTY = new URL('../test_corpus/third_party/', import.meta.url).pathname;
const MODULES = ['tess-kerne/dist/tess_kerne.wasm']
  .filter((m) => !fs.existsSync(new URL(`../packages/${m}`, import.meta.url)));

const row = (face: number, o: Partial<FailureRow> = {}): FailureRow => ({ file: 'a.stp', part: 7, face,
  surface: 'plane', source: 'face', status: 'invalidModel', kind: 'boundaryCrossing', occt: true, smlib: false,
  cls: 'failure', profile: 'medium', ...o });

test('kerne_failures: a listed face meshed, failing with its cause or another, or gone; faces not listed failing '
  + 'are regressions', () => {
  const rows = [row(1), row(2), row(3), row(4, { source: 'none', status: '', kind: '' }), row(5)];
  // Face 1 meshed now; 2 its own cause as listed; 3 another kind; 4 listed with none, now its own; 5 gone (healing
  // gave it another id, 9); 6 not listed and meshed; 9 not listed and failing with its own cause; 8 failing, none.
  const j = judgePart(rows, { ids: [1, 2, 3, 4, 6, 8, 9], meshed: new Set([1, 6]), causes: new Map([
    [2, { status: 'invalidModel', kind: 'boundaryCrossing' }], [3, { status: 'invalidModel', kind: 'loopsAtPole' }],
    [4, { status: 'tooFew' }], [9, { status: 'invalidModel', kind: 'boundaryCrossing' }]]) });
  assert.deepEqual(j.faces.map((f) => [f.row.face, f.now, f.key]), [[1, 'meshed', ''],
    [2, 'same', 'invalidModel: boundaryCrossing'], [3, 'other', 'invalidModel: loopsAtPole'],
    [4, 'other', 'tooFew: (no kind)'], [5, 'gone', '']]);
  assert.deepEqual(j.regressions, [{ face: 8, key: 'not in our diagnostics' },
    { face: 9, key: 'invalidModel: boundaryCrossing' }]);
  // A part failed whole: each face its own cause where it has one, else the part's status; listed by the part's
  // status, the same.
  const whole = judgePart([row(1, { source: 'part', status: 'over 120 s CPU', kind: '' }), row(2)], { ids: [1, 2, 3],
    meshed: new Set(), causes: new Map([[2, { status: 'invalidModel', kind: 'boundaryCrossing' }]]),
    partStatus: 'over 120 s CPU' });
  assert.deepEqual(whole.faces.map((f) => [f.now, f.key]), [['same', 'part over 120 s CPU'],
    ['same', 'invalidModel: boundaryCrossing']]);
  assert.deepEqual(whole.regressions, [{ face: 3, key: 'part over 120 s CPU' }]);
  // Nothing listed fails and nothing else does: no regression.
  assert.deepEqual(judgePart([row(1)], { ids: [1, 2], meshed: new Set([1, 2]), causes: new Map() }).regressions, []);
});

test('kerne_failures: goal faces are failures a reference meshes; rows grouped by file and part in order', () => {
  assert.deepEqual([row(1), row(1, { occt: false, smlib: true }), row(1, { occt: false }),
    row(1, { cls: 'beyond repair' })].map(isGoal), [true, true, false, false]);
  const g = byFilePart([row(3), row(1, { file: 'b.stp' }), row(2, { part: 9 }), row(1)]);
  assert.deepEqual([...g].map(([f, parts]) => [f, [...parts].map(([p, rs]) => [p, rs.map((r) => r.face)])]),
    [['a.stp', [[7, [3, 1]], [9, [2]]]], ['b.stp', [[7, [1]]]]]);
});

test('kerne_failures: a part failed whole by a thrown error\'s class or by no face\'s triangles', () => {
  assert.equal(partNow([1], new TessellationError('x', 'cpuTimeout', { timeoutMs: 120_000 })).partStatus,
    'over 120 s CPU');
  assert.equal(partNow([1], new PoolError('x', 'workerLost')).partStatus, 'crash');
  assert.equal(partNow([1], new TessellationError('x', 'timeout')).partStatus, 'timeout');
  const result = (faces: TessellationResult['faces'], indices: number[]) => ({ faces, diagnostics: [],
    indices: new Uint32Array(indices) }) as unknown as TessellationResult;
  // Triangles that name no face of the model, or none at all: no triangles; one face's: meshed, the rest not.
  assert.equal(partNow([1, 2], result([{ entityId: null, start: 0, count: 3 }], [0, 1, 2])).partStatus,
    'no triangles');
  assert.equal(partNow([1, 2], result([], [])).partStatus, 'no triangles');
  const one = partNow([1, 2], result([{ entityId: 1, start: 0, count: 3 }, { entityId: 2, start: 3, count: 0 }],
    [0, 1, 2]));
  assert.deepEqual([one.partStatus, [...one.meshed]], [undefined, [1]]);
});

test('kerne_failures: a planted case seen only where judged as it must be', () => {
  const j = judgePart([row(1), row(2), row(3)], { ids: [1, 2, 3, 4, 5], meshed: new Set([1, 5]), causes: new Map([
    [2, { status: 'planted', kind: 'boundaryCrossing' }],
    [3, { status: 'invalidModel', kind: 'boundaryCrossing' }]]) });
  // Face 1 meshed, 2 another cause (planted), 3 the same, 4 a regression, 5 meshed and not listed.
  assert.deepEqual([[1, 'stays'], [2, 'stays'], [3, 'stays'], [9, 'stays']].map(([face, expect]) =>
    plantSeen({ face: face as number, expect: expect as string }, j)), [false, true, true, false]);
  assert.deepEqual([1, 2].map((face) => plantSeen({ face, expect: 'meshed' }, j)), [true, false]);
  assert.deepEqual([4, 5, 1].map((face) => plantSeen({ face, expect: 'regress' }, j)), [true, false, false]);
  assert.deepEqual([[2, 'planted: boundaryCrossing'], [3, 'planted: boundaryCrossing'], [2, 'planted: (no kind)']]
    .map(([face, expect]) => plantSeen({ face: face as number, expect: expect as string }, j)), [true, false, false]);
});

test('kerne_failures: cad-heal\'s scene\'s faces as imported and healed; every plant seen', { timeout: 300_000,
  skip: MODULES.length ? `modules not built: ${MODULES.join(', ')}` : false }, async () => {
  // Its part "stray" has one face, a plane, which ours fails as imported (invalidModel, boundaryThroughPoint) and
  // meshes healed; "box" has six faces ours meshes. Listed: stray's face with no cause (a reference meshing it, so a
  // goal face) and five of box's six, as if its part had crashed.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerne-failures-'));
  try {
    const step = path.join(dir, 'heal.step');
    fs.writeFileSync(step, stepOf(healTestScene()));
    const { scene } = await importStep(new Uint8Array(fs.readFileSync(step)), { heal: { heal: false } });
    const part = (name: string) => scene.parts.find((p) => p.name === name && p.brep)!;
    const stray = part('stray'), box = part('box');
    assert.ok(stray && box);
    const ids = (p: typeof stray) => Array.from(p.brep!.model.face.id);
    assert.equal(ids(stray).length, 1);
    assert.equal((decode.surface(stray.brep!.model, stray.brep!.model.face.surface[0]!) as { kind: string }).kind,
      'plane');
    assert.equal(ids(box).length, 6);
    const file = path.relative(THIRD_PARTY, step);
    const strayFace = ids(stray)[0]!, kept = ids(box)[5]!;
    const rows: FailureRow[] = [{ file, part: stray.sources[0]!.id, face: strayFace, surface: 'plane',
      source: 'none', status: '', kind: '', occt: true, smlib: false, cls: 'failure', profile: 'medium' },
    ...ids(box).slice(0, 5).map((face): FailureRow => ({ file, part: box.sources[0]!.id, face, surface: 'plane',
      source: 'part', status: 'crash', kind: '', occt: true, smlib: true, cls: 'failure', profile: 'medium' }))];
    const list = path.join(dir, 'rows.tsv');
    fs.writeFileSync(list, failuresText(rows));
    const run = (env: Record<string, string>) => {
      const r = spawnSync(process.execPath, [SCRIPT, list], { encoding: 'utf8',
        env: { ...process.env, WORKERS: '2', ...env } });
      return { ...r, said: `stdout:\n${r.stdout}\nstderr:\n${r.stderr}` };
    };
    const off = run({ HEAL: '0' });
    assert.equal(off.status, 0, off.said);
    assert.ok(off.stdout.includes(`  face #${strayFace} (plane): not in our diagnostics -> invalidModel: `
      + 'boundaryThroughPoint [goal]\n'), off.said);
    assert.match(off.stdout, new RegExp('^listed faces 6: meshed now 5, failing with the same cause 0, with another '
      + 'cause 1, not in the model 0$', 'm'), off.said);
    assert.match(off.stdout, /^goal faces \(.*\): 6; goal faces left: 1$/m, off.said);
    assert.match(off.stdout, /^regressions \(.*\): 0$/m, off.said);
    assert.match(off.stdout, /^listed parts their file doesn't have: 0$/m, off.said);
    assert.ok(off.stdout.includes(`heal.step #${stray.sources[0]!.id} face #${strayFace} (plane): not in our `
      + 'diagnostics -> invalidModel: boundaryThroughPoint\n'), off.said);
    const on = run({});
    assert.equal(on.status, 0, on.said);
    assert.ok(on.stdout.includes(`  face #${strayFace} (plane): not in our diagnostics -> meshed [goal]\n`), on.said);
    assert.match(on.stdout, /^goal faces \(.*\): 6; goal faces left: 0$/m, on.said);
    // Each plant: stays on box (a listed face meshed, emptied), fixed and cause on stray (failing, as imported),
    // regress on box (the face not listed), missing a part of no file: each seen, the planted run passing.
    for (const plant of PLANTS) {
      const p = run({ HEAL: '0', PLANT: plant });
      assert.equal(p.status, 0, `${plant}: ${p.said}`);
      assert.match(p.stdout, new RegExp(`^planted ${plant}: 1 of 1 seen$`, 'm'), `${plant}: ${p.said}`);
      if (plant === 'missing') {
        assert.ok(p.stdout.includes(`listed parts their file doesn't have: 1\n  ${file} #${2 ** 31 - 1}\n`), p.said);
      }
    }
    // And what each plant shows, in the report itself.
    const regress = run({ HEAL: '0', PLANT: 'regress' });
    assert.ok(regress.stdout.includes(`heal.step #${box.sources[0]!.id} face #${kept} (plane): not in our `
      + 'diagnostics\n'), regress.said);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('kerne_failures: a listed part meshed at its rows\' profile, as the coverage meshed it: coarse rows by coarse\'s '
  + 'request, not medium\'s (a face that fails only at coarse must stay open here)', async () => {
  const { scene } = await importStep(stepOf(healTestScene()), { heal: { heal: false } });
  const box = scene.parts.find((p) => p.name === 'box' && p.brep)!;
  for (const profile of ['coarse', 'medium', 'fine'] as const) {
    const r = requestOf(box, profile);
    assert.deepEqual(r, partRequest({ origin: box.origin, brep: box.brep! }, { target: TARGETS.rendering, profile }));
    assert.equal(r.angularDeflection, MESH_PROFILES[profile].angularDeflection, profile);
  }
  assert.notEqual(requestOf(box, 'coarse').linearDeflection, requestOf(box, 'medium').linearDeflection);
});
