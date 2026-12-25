// A torus face whose fitted v span starts below -180 degrees: as1_motor.step's part #7316, one of whose faces is
// retried at a larger scale, where SMLib's tessellator would subdivide the whole torus, so its turns are fitted to the
// boundary (smlib_build.cpp's elementary). Given that span, SMLib's AdjustSTEPUVDomain wrote past its memory: the
// WebAssembly build trapped on it every time, the native one corrupted its heap and aborted (or not) later. The span
// is moved up a turn; the part meshes alike as WebAssembly and natively, every face of it.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { MESH_PROFILES, TARGETS, type Scene } from '@ncotb/cad-scene';
import { importStep } from '@ncotb/step-import';
import { SmlibTessellator } from '../src/index.ts';
import '../../cad-scene/test/host-modules.ts';

const root = path.join(import.meta.dirname, '../../..');
const file = path.join(root, 'test_corpus/third_party/gkv311-opencascade-dataset/step/as1_motor.step');
const binding = path.join(import.meta.dirname, `../dist/kerne_smlib-${process.platform}-${process.arch}.node`);
const skip = !fs.existsSync(file) ? 'corpus not fetched (test_corpus/third_party/pull.sh)' : false;

test('a torus face fitted from below -180 degrees in v meshes, every face of its part, as WebAssembly and natively',
  { skip }, async () => {
  const { scene } = await importStep(new Uint8Array(fs.readFileSync(file)), { heal: { heal: false } });
  const p = (scene as Scene).parts.find((x) => x.brep && x.sources[0]?.id === 7316)!;
  assert.ok(p?.brep, 'part #7316');
  const faces = p.brep.model.face.surface.length;
  const { linearDeflection, angularDeflection } = MESH_PROFILES.medium;
  const req = { target: TARGETS.rendering, format: 'cad-brep' as const, data: new Uint8Array(p.brep.model.buffer),
    origin: p.origin, linearDeflection, angularDeflection, edges: true };
  const counts: number[] = [];
  for (const runAs of fs.existsSync(binding) ? ['wasm', 'native'] as const : ['wasm'] as const) {
    const t = new SmlibTessellator();
    await t.init({ runAs });
    try {
      const r = await t.tessellate(req);
      assert.equal(r.ranAs, runAs);
      assert.deepEqual(r.diagnostics.map((d) => d.code), [], runAs);
      assert.equal(r.faces.filter((f) => f.count > 0).length, faces, runAs);
      counts.push(r.indices.length / 3);
    } finally {
      t.dispose();
    }
  }
  assert.ok(counts.every((n) => n === counts[0] && n > 0), counts.join(', '));
});
