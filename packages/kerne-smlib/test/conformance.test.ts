// SMLib, alone and as tess-kerne's fallback (FallbackTessellator, the whole-part and per-face routes), against
// cad-scene's Tessellator conformance check for a mesh's classes (cad-scene's test/conformance.ts). Needs the built
// modules; skipped without them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { FallbackTessellator } from '@ncotb/cad-scene';
import { conformance } from '../../cad-scene/test/conformance.ts';
import { KerneTessellator } from '../../tess-kerne/src/index.ts';
import { SmlibTessellator } from '../src/index.ts';
import '../../cad-scene/test/host-modules.ts';

const built = fs.existsSync(path.join(import.meta.dirname, '../dist/kerne_smlib.wasm'))
  && fs.existsSync(path.join(import.meta.dirname, '../../tess-kerne/dist/tess_kerne.wasm'));
const skip = built ? false : 'kerne-smlib or tess-kerne not built';

test('SMLib conforms, alone and as the fallback', { skip }, async () => {
  const s = new SmlibTessellator(), k = new KerneTessellator();
  await s.init();
  await k.init();
  try {
    assert.deepEqual(await conformance(s), []);
    assert.deepEqual(await conformance(new FallbackTessellator(k, s)), []);
  } finally { s.dispose(); k.dispose(); }
});
