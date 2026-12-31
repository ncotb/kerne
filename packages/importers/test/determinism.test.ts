// Importing the same bytes twice gives the same scene, ids included, in every format: what an operation tree's import
// relies on when it runs again (its stable names number the fragment's nodes in the scene's order). Each file written
// by its exporter from a placed assembly (materials, a layer, an override, an instanced part), STEP also from a part
// with a B-rep model.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { openBrep } from '@ncotb/cad-brep';
import { exportView, type Scene } from '@ncotb/cad-scene';
import { threemf } from '@ncotb/3mf-export';
import { glb, gltfJson } from '@ncotb/gltf-export';
import { obj } from '@ncotb/obj-export';
import { exportStep } from '@ncotb/step-export';
import { stl } from '@ncotb/stl-export';
import { importModel, INPUT_FORMAT_NAMES, type InputFormat, type ModelInput } from '../src/index.ts';
import { placedScene } from '../../cad-scene/test/unplaced.ts';
import { scene } from './placed.ts';

// The scene less its wall times (Part.work, Brep.healMs): in memory only, host-dependent, never saved and maybe
// absent, so all two imports may differ by.
const timeless = (s: Scene): Scene => ({ ...s, parts: s.parts.map((p) => {
  const { work: _, ...rest } = p;
  if (!rest.brep) return rest;
  const { healMs: __, ...brep } = rest.brep;
  return { ...rest, brep };
}) });
// placedScene with each part a closed tetrahedron (placed.ts's): a 3MF exporter leaves an open mesh out.
const closedAssembly = (): Scene => {
  const s = placedScene(), tet = scene().parts[0]!.meshForExport!;
  for (const p of s.parts) p.meshForExport = structuredClone(tet);
  return s;
};

const join = (chunks: Iterable<Uint8Array>) => {
  const list = [...chunks], out = new Uint8Array(list.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of list) { out.set(c, at); at += c.length; }
  return out;
};

async function files(s: Scene): Promise<Record<InputFormat, Omit<ModelInput, 'format'>>> {
  const view = exportView(s);
  const gltf = await gltfJson(s, view, 'm.bin', { compression: 'none', extras: true });
  const o = obj(s, view, { mtl: 'm.mtl' });
  return {
    step: { bytes: join(exportStep(s, { meshes: true }).chunks) },
    glb: { bytes: (await glb(s, view, { extras: true })).bytes },
    gltf: { bytes: new TextEncoder().encode(gltf.json), resources: { 'm.bin': gltf.bin! } },
    '3mf': { bytes: join(threemf(s, view, { extras: true }).chunks) },
    stl: { bytes: join(stl(s, view).chunks) },
    obj: { bytes: join(o.chunks), resources: { 'm.mtl': o.mtl! } },
  };
}

for (const [name, make] of [['an assembly', closedAssembly], ['a part placed once', scene]] as const) {
  test(`the same bytes imported twice: the same scene, ids included (${name}, every format)`, async () => {
    const written = await files(make());
    for (const format of INPUT_FORMAT_NAMES) {
      const input = { format, ...written[format], name: 'model' };
      const a = await importModel(input), b = await importModel(input);
      assert.ok(a.nextId !== undefined && a.parts.length > 0, format);
      assert.deepEqual(timeless(b), timeless(a), format);
    }
  });
}

test('the same STEP bytes with a B-rep model imported twice: the same scene, its model\'s bytes included', async () => {
  const model = openBrep(new Uint8Array(fs.readFileSync(path.join(import.meta.dirname,
    '../../cad-scene/test/data/zip-lmp1-172427.cbr'))));
  const s = scene();
  s.parts[0]!.brep = { model };
  const bytes = join(exportStep(s).chunks);
  const a = await importModel({ format: 'step', bytes }), b = await importModel({ format: 'step', bytes });
  assert.ok(a.parts.some((p) => p.brep), 'a B-rep read back');
  assert.deepEqual(timeless(b), timeless(a));
});
