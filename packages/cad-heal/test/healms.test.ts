// A part's healing time (cad-scene's Brep.healMs) is present exactly where cad-brep's healingOf says its model is a
// healed one (a healing row whose fixes aren't 0), its value the time of the healing that made it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { healingOf } from '../../cad-brep/src/index.ts';
import type { Scene } from '@ncotb/cad-scene';
import { healPart, healScene } from '../src/index.ts';
import { cylinderSide } from './models.ts';

const sceneOf = () => ({ parts: [{ brep: { model: cylinderSide().finish() }, sources: [{ id: 5 }] }],
  diagnostics: [] }) as unknown as Scene;

/** The part's healing row's fixes (undefined: none) and its healing time. */
async function state(scene: Scene) {
  const b = scene.parts[0]!.brep!, h = await healingOf(b.model, b.analysis);
  return { fixes: h?.fixes, healMs: b.healMs };
}

const consistent = (s: { fixes?: number; healMs?: number }) => (s.healMs !== undefined) === !!s.fixes;

test('healPart\'s state: healed by this call, kept as it was, or not a healed model', async () => {
  const geom = await (await import('@ncotb/cad-geom')).init();
  const model = cylinderSide().finish();
  assert.equal((await healPart(model, { heal: false }, geom)).state, 'none');
  const r = await healPart(model, {}, geom);
  assert.equal(r.state, 'healed');
  assert.equal((await healPart(r.model, {}, geom, undefined, r.analysis)).state, 'kept');
  const off = await healPart(r.model, { heal: false }, geom, undefined, r.analysis);
  assert.equal(off.state, 'none');
  assert.equal((await healingOf(off.model, off.analysis))!.fixes, 0);
  // (Off again on the model put back: still none.)
  assert.equal((await healPart(off.model, { heal: false }, geom, undefined, off.analysis)).state, 'none');
  // (Other options on a healed model: healed again.)
  const other = { fixes: { coincidentEdges: false } };
  assert.equal((await healPart(r.model, other, geom, undefined, r.analysis)).state, 'healed');
});

test('healScene: healMs present exactly where the model is a healed one: healed, healed again as it was (its time '
  + 'the first healing\'s), put back as its source (none), healed once more', async () => {
  const geom = await (await import('@ncotb/cad-geom')).init();
  const scene = sceneOf();
  assert.deepEqual(await state(scene), { fixes: undefined, healMs: undefined });
  await healScene(scene, {}, geom);
  const first = await state(scene);
  assert.ok(first.fixes && first.healMs! > 0);
  // Healed again by the same options: given back as it was, its time the healing's that made it.
  await healScene(scene, {}, geom);
  assert.deepEqual(await state(scene), first);
  // Healing off: put back as its source (a healing row without fixes), so no healing time.
  await healScene(scene, { heal: false }, geom);
  const off = await state(scene);
  assert.deepEqual(off, { fixes: 0, healMs: undefined });
  assert.ok(!('healMs' in scene.parts[0]!.brep!));
  await healScene(scene, {}, geom);
  const again = await state(scene);
  assert.ok(again.fixes && again.healMs! > 0);
  for (const s of [first, off, again]) assert.ok(consistent(s));
});

test('healScene: a healed part whose healing again fails elsewhere keeps its model, analysis and healMs', async () => {
  const geom = await (await import('@ncotb/cad-geom')).init();
  const scene = sceneOf();
  await healScene(scene, {}, geom);
  const b = scene.parts[0]!.brep!, { model, analysis } = b, before = await state(scene);
  await healScene(scene, { fixes: { coincidentEdges: false },
    healer: async () => { throw new Error('worker lost'); } });
  assert.equal(b.model, model);
  assert.equal(b.analysis, analysis);
  assert.deepEqual(await state(scene), before);
  assert.ok(consistent(before) && before.healMs !== undefined);
  assert.ok(scene.diagnostics.some((d) => d.code === 'heal.failed'));
});
