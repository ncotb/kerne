// Healed models written and read back by step-import's reader equal to themselves: what healing adds to a model
// (p-curves made or put in their edge's parameter) is what the writer and the reader carry exactly.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { init } from '@ncotb/cad-geom';
import { healPart } from '../../cad-heal/src/index.ts';
import { planeHalves } from '../../cad-heal/test/models.ts';
import { stepPartBytes } from '../src/index.ts';
import { differences, modelSize, walk } from './compare.ts';
import { readBack } from './readback.ts';

const module = await init();

test('an edge\'s two p-curves on one surface, made equal by healing, read back as healed', async () => {
  const given = planeHalves().finish();
  const { model, changed } = await healPart(given, {}, module);
  assert.ok(changed, 'healing put the shared edge\'s p-curves in its parameter');
  assert.equal(model.coedge.pcurve[1], model.coedge.pcurve[7], 'one row for the two');
  const w = stepPartBytes(model, {});
  const back = await readBack(w.data, w.rootId);
  assert.deepEqual(back.warnings, []);
  assert.deepEqual(differences(walk(model), walk(back.brep), '', [], modelSize(model)).filter((x) => !x.bits), []);
});
