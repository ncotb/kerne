import assert from 'node:assert/strict';
import test from 'node:test';
import { healingOf } from '../../cad-brep/src/index.ts';
import { fixesOn, HEAL_FIXES, HEAL_VERSION, healPart } from '../src/index.ts';
import { cylinderSide } from './models.ts';

test('healingOf on what healPart gives: healed, the fixes that ran and HEAL_VERSION; healing off on it, put back as '
  + 'its source (no fixes); never healed, none', async () => {
  const geom = await (await import('@ncotb/cad-geom')).init();
  const source = cylinderSide().finish();
  assert.equal(await healingOf(source, undefined), undefined);
  const healed = await healPart(source, {}, geom);
  const h = await healingOf(healed.model, healed.analysis);
  const bits = fixesOn().reduce((m, f) => m | 1 << HEAL_FIXES.indexOf(f), 0);
  assert.deepEqual([h?.fixes, h?.version], [bits, HEAL_VERSION]);
  const back = await healPart(healed.model, { heal: false }, geom, undefined, healed.analysis);
  assert.equal((await healingOf(back.model, back.analysis))?.fixes, 0);
  // (Healing off on a model never healed: no analysis, so not healed.)
  assert.equal((await healPart(source, { heal: false })).analysis, undefined);
});
