// Healed models written and read back by step-import's reader equal to themselves: what healing adds to a model
// (p-curves made or put in their edge's parameter) is what the writer and the reader carry exactly.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { init } from '@ncotb/cad-geom';
import { healPart } from '../../cad-heal/src/index.ts';
import { planeHalves } from '../../cad-heal/test/models.ts';
import { importStep } from '../../step-import/src/index.ts';
import { exportStep, stepPartBytes } from '../src/index.ts';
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

const TU203 = path.join(import.meta.dirname, '../../../test_corpus/third_party/gkv311-opencascade-dataset/step',
  'trj12_b3-tu-203.stp');

// (The corpus file's test needs the corpus: test_corpus/third_party/pull.sh.)
test('trj12_b3-tu-203 imported healed and written: the split edges\' fresh ids above the file\'s, so part #27970 '
  + 'keeps its id in the file written and is read back by it', {
  skip: fs.existsSync(TU203) ? false : 'corpus not fetched' }, async () => {
  const bytes = new Uint8Array(fs.readFileSync(TU203));
  let top = 0;
  for (const m of new TextDecoder().decode(bytes).matchAll(/^#(\d+)\s*=/gm)) top = Math.max(top, Number(m[1]));
  const { scene } = await importStep(bytes);
  assert.equal(scene.firstFreshId, top + 1);
  // (The healed coedge that took #27970 is part #27964's.)
  const fresh = scene.parts.flatMap((p) => (p.brep ? [...p.brep.model.copy.id] : []));
  assert.ok(fresh.length > 0 && fresh.every((x) => x > top), `${fresh} over ${top}`);
  const chunks = [...exportStep(scene, { schema: 'ap242' }).chunks];
  const written = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  chunks.reduce((n, c) => (written.set(c, n), n + c.length), 0);
  assert.match(new TextDecoder().decode(written), /^#27970=GEOMETRICALLY_BOUNDED_WIREFRAME_SHAPE_REPRESENTATION\(/m);
  const { scene: back } = await importStep(written, { heal: { heal: false } });
  assert.ok(back.parts.some((p) => p.sources[0]?.id === 27970), 'read back by its id');
});
