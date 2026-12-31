// convert's summary of definitions placed nowhere (dropped before healing: cad-scene's dropUnplaced, its own tests):
// the count in the data where there were some, absent where there were none, and its line in the text.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportView, type Scene } from '@ncotb/cad-scene';
import { summaryOf, summaryText } from '../src/convert.ts';
import { placedScene } from '../../cad-scene/test/unplaced.ts';

const summary = (scene: Scene, unplaced?: { components: number; parts: number }) => summaryOf(scene, { exit: 0,
  meshed: undefined, meshes: new Map(), view: exportView(scene), written: 10, times: { import: 1, export: 1 },
  healed: false, cached: new Map(), deflections: { linearDeflection: 0.1, angularDeflection: 0.5 }, diagnostics: [],
  failing: [], withheldParts: [], notManifold: [], keptFailing: false, ...(unplaced ? { unplaced } : {}) });

test('the summary counts what was placed nowhere, in its data and its text', () => {
  const s = placedScene();
  const d = summary(s, { components: 2, parts: 3 });
  assert.deepEqual(d.unplaced, { components: 2, parts: 3 });
  assert.equal(d.parts.total, 2);
  assert.match(summaryText(d, [], false), /placed nowhere, skipped: 2 components, 3 parts\n/);
  const none = summary(s);
  assert.equal('unplaced' in none, false);
  assert.doesNotMatch(summaryText(none, [], false), /placed nowhere/);
});
