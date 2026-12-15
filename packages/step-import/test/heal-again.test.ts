// Healing twice by the same options gives the healed model back, on the corpus parts whose rounding no synthetic
// model reaches (corpus_checks/heal_again.ts checks every part). Reads test_corpus/third_party (pull.sh); skipped
// without it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { init } from '@ncotb/cad-geom';
import { healPart, type HealOptions } from '../../cad-heal/src/index.ts';
import { freshIdsApart } from '../../cad-heal/test/util.ts';
import { importStep } from '../src/index.ts';

const dir = path.resolve(import.meta.dirname, '../../../test_corpus/third_party/gkv311-opencascade-dataset/step');
const module = await init();
const tolerancesOff: HealOptions = { fixes: { edgeTolerance: false, vertexTolerance: false, pcurveEnds: false } };
const allOn: HealOptions = { fixes: { pcurveMissingOnPlane: true, pcurveMissingOnElementary: true,
  pcurveMissingOnFreeForm: true } };

/** The part of `file` whose source's id is `id`, healed by `opts`, then its healed model healed again by them. */
function healedTwice(file: string, id: number, opts: HealOptions, what: string) {
  const at = path.join(dir, file);
  test(`healing ${file} #${id} twice${what}`, { skip: !fs.existsSync(at) && 'corpus not fetched' }, async () => {
    const { scene } = await importStep(new Uint8Array(fs.readFileSync(at)), { heal: { heal: false } });
    const part = scene.parts.find((p) => p.sources[0]!.id === id)!;
    const d = part.brep!.model;
    const once = await healPart(d, opts, module), again = await healPart(once.model, opts, module);
    assert.deepEqual(freshIdsApart({ model: again.model }, { model: once.model }, d.part.nextId[0]!).problems, []);
  });
}

healedTwice('trj8_k1-db-214.stp', 5, tolerancesOff, ', edgeTolerance off: a p-curve written outside its edge\'s '
  + 'tolerance doesn\'t bound its range; a replacement itself to rounding, or fitted again nearer by rounding, '
  + 'is kept');
healedTwice('r0901_ec.stp', 11, tolerancesOff, ', edgeTolerance off: a p-curve written outside its edge\'s tolerance '
  + 'doesn\'t bound its range');
healedTwice('Median_cx-fs01_bicycle.stp', 2775, allOn, ', every pcurveMissing fix on: the uses the topology fixes '
  + 'leave bare made in the edge\'s parameter');
healedTwice('bug31685_1.stp', 17, allOn, ', every pcurveMissing fix on: a written p-curve placed again on its '
  + 'surface\'s domain where the clamp moves its edge\'s range');
healedTwice('bug25287_bad_tess_face_plus.step', 2134, allOn, ', every pcurveMissing fix on: a use whose projection '
  + 'failed at the source\'s tolerance made at the grown one');
