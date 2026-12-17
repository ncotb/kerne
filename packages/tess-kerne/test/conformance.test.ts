// tess-kerne against cad-scene's Tessellator conformance check for a mesh's classes (cad-scene's
// test/conformance.ts), and the check itself proven: results tampered with each fail it as they should. Needs the
// module (build.sh module); skipped without it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { MESH_PROFILES, TARGETS, type TessellationRequest, type TessellationResult, type Tessellator }
  from '@ncotb/cad-scene';
import { MODELS } from '../../cad-brep/test/models.ts';
import { conformance, touchingConformance } from '../../cad-scene/test/conformance.ts';
import { KerneTessellator } from '../src/index.ts';

const dist = path.join(import.meta.dirname, '..', 'dist', 'tess_kerne.wasm');
const skip = fs.existsSync(dist) ? false : 'tess-kerne\'s module not built (run packages/tess-kerne/build.sh module)';

/** The tessellator with each result changed by `change`. */
const tampered = (t: Tessellator, change: (r: TessellationResult) => TessellationResult): Tessellator => ({
  info: t.info, init: () => t.init(), dispose: () => t.dispose(),
  tessellate: async (req: TessellationRequest) => change(await t.tessellate(req)),
});
/** Each model's failure kinds, in order. */
const kinds = (fs: { model: string; kind: string }[]) => fs.map((f) => `${f.model}:${f.kind}`);

test('tess-kerne conforms; results without classes, with invalid ones or with too few fail the check', { skip },
  async () => {
    const t = new KerneTessellator();
    await t.init();
    try {
      assert.deepEqual(await conformance(t), []);
      const all = ['cube', 'withVoid', 'hexPyramid', 'seamCylinder', 'spheres'];
      // No splitOfBy: each model.
      assert.deepEqual(kinds(await conformance(tampered(t, (r) => {
        const { splitOfBy: _, ...rest } = r;
        return rest as TessellationResult;
      }))), all.map((m) => `${m}:noSplitOfBy`));
      // The array dropped, coincident vertices left unpaired.
      assert.deepEqual(kinds(await conformance(tampered(t, (r) => {
        const { splitOf: _, ...rest } = r;
        return rest;
      }))), all.map((m) => `${m}:unpairedCoincident`));
      // A representative out of range.
      assert.deepEqual(kinds(await conformance(tampered(t, (r) => ({ ...r,
        splitOf: Uint32Array.from(r.splitOf!, (s, v) => (v === 1 ? 1e9 : s)) })))), all.map((m) => `${m}:invalid`));
      // Every vertex its own, stored (valid, but nothing paired): the solids open, the sheets along their seams.
      assert.deepEqual(kinds(await conformance(tampered(t, (r) => ({ ...r, splitOfBy: 'topology',
        splitOf: Uint32Array.from({ length: r.positions.length / 3 }, (_, v) => v) })))),
      ['cube:notClosed', 'withVoid:notClosed', 'hexPyramid:notClosed', 'seamCylinder:openElsewhere',
        'spheres:openElsewhere']);
      // A triangle left out: a hole in each.
      assert.deepEqual(kinds(await conformance(tampered(t, (r) => ({ ...r, indices: r.indices.slice(3) })))),
        ['cube:notClosed', 'withVoid:notClosed', 'hexPyramid:notClosed', 'seamCylinder:openElsewhere',
        'spheres:openElsewhere']);
      // Nothing meshed.
      assert.deepEqual(kinds(await conformance(tampered(t, (r) => ({ ...r, indices: new Uint32Array() })))),
        all.map((m) => `${m}:nothingMeshed`));
    } finally { t.dispose(); }
  });

test('tess-kerne\'s native binding conforms (build.sh native; skipped without it)', async (t) => {
  const binding = path.join(import.meta.dirname, '..', 'dist', `tess_kerne-${process.platform}-${process.arch}.node`);
  if (!fs.existsSync(binding)) return t.skip('tess-kerne\'s native binding not built (run build.sh native)');
  const k = new KerneTessellator();
  await k.init({ runAs: 'native' });
  const r = await k.tessellate({ ...MESH_PROFILES.coarse, target: TARGETS.rendering, format: 'cad-brep',
    data: new Uint8Array(MODELS.cube().finish().buffer) });
  assert.equal(r.ranAs, 'native');
  assert.deepEqual(await conformance(k), []);
});

// (Its classes join the fans at a pinched shell's point today: its split per fan turns this on.)
test('tess-kerne keeps touching shells\' fans apart', { skip, todo: 'tess-kerne\'s split per fan' }, async () => {
  const k = new KerneTessellator();
  await k.init();
  try {
    assert.deepEqual(await touchingConformance(k), []);
  } finally { k.dispose(); }
});
