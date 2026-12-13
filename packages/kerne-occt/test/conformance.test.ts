// OCCT against cad-scene's Tessellator conformance check for a mesh's classes (cad-scene's test/conformance.ts).
// Needs the built module (./build.sh); skipped without it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { conformance } from '../../cad-scene/test/conformance.ts';
import { OcctTessellator } from '../src/index.ts';

const skip = fs.existsSync(path.join(import.meta.dirname, '../dist/kerne_occt.wasm')) ? false
  : 'kerne-occt not built (./build.sh)';

test('OCCT conforms', { skip }, async () => {
  const t = new OcctTessellator();
  await t.init();
  try {
    assert.deepEqual(await conformance(t), []);
  } finally { t.dispose(); }
});
