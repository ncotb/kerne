// Needs the built backends (packages/kerne-occt/build.sh) and the corpus
// (test_corpus/third_party/pull.sh); skipped without them.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { exportView, meshDeflections, tessellateScene } from '@ncotb/cad-scene';
import { threemf } from '@ncotb/3mf-export';
import { StepTessellator } from '@ncotb/step-export';
import { importStep } from '@ncotb/step-import';
import { OcctTessellator } from '@ncotb/kerne-occt';
import { OBJECT_TYPE, read3mf } from '../../3mf-export/test/read3mf.ts';
import { assembly, cube, hidden, refusal, root, run, saidWith, skip, tmp } from './convert-helpers.ts';

test('convert: --extras in every format, --mesh-records with them; --gltf-compression, --gltf-draco-bits', { skip },
  async () => {
  const out = (ext: string) => path.join(tmp, `extras${ext}`);
  const ok = async (args: string[]) => { const r = await run([assembly, '-j', '2', '-q', ...args]);
    assert.equal(r.code, 0, r.stderr); };
  // 3MF: our metadata only with --extras.
  const model = () => strFromU8(unzipSync(new Uint8Array(fs.readFileSync(out('.3mf'))))['3D/3dmodel.model']!);
  await ok(['-o', out('.3mf')]);
  assert.doesNotMatch(model(), /kerne:/);
  await ok(['-o', out('.3mf'), '--extras']);
  assert.match(model(), /<metadata name="kerne:path">/);
  // Each mesh's records in the tree only with --mesh-records.
  assert.doesNotMatch(model(), /recordsVersion/);
  await ok(['-o', out('.3mf'), '--extras', '--mesh-records']);
  assert.match(model(), /recordsVersion/);
  // glTF: Draco by default, no extras; with --extras, faces by _FACE.
  const gltf = async (args: string[]) => {
    await ok(['-o', out('.gltf'), '--gltf-embed', ...args]);
    return JSON.parse(fs.readFileSync(out('.gltf'), 'utf8'));
  };
  const d = await gltf([]);
  assert.deepEqual(d.extensionsRequired, ['KHR_draco_mesh_compression']);
  assert.doesNotMatch(JSON.stringify(d), /"extras"/);
  const de = await gltf(['--extras']);
  const prim = de.meshes[0].primitives[0];
  assert.ok('_FACE' in prim.extensions.KHR_draco_mesh_compression.attributes);
  assert.ok(prim.extras.faces.every((f: object) => Object.keys(f).join() === 'source'));
  // Records on the parts' nodes only with --mesh-records.
  const records = (g: { nodes: { extras?: { mesh?: { recordsVersion?: number } } }[] }) =>
    g.nodes.filter((n) => n.extras?.mesh?.recordsVersion !== undefined).length;
  assert.equal(records(de), 0);
  assert.ok(records(await gltf(['--extras', '--mesh-records'])) > 0);
  // meshopt: face ranges; none: neither extension.
  const m = await gltf(['--gltf-compression', 'meshopt', '--extras']);
  assert.deepEqual(m.extensionsRequired.sort(), ['EXT_meshopt_compression', 'KHR_mesh_quantization']);
  assert.deepEqual(Object.keys(m.meshes[0].primitives[0].extras.faces[0]), ['source', 'start', 'count']);
  assert.equal((await gltf(['--gltf-compression', 'none'])).extensionsUsed, undefined);
  // Fewer Draco bits, a smaller file.
  const size = async (args: string[]) => {
    await ok(['-o', out('.glb'), ...args]);
    return fs.statSync(out('.glb')).size;
  };
  assert.ok(await size(['--gltf-draco-bits', '8']) < await size([]));
  // Usage errors.
  const bad = async (args: string[]) => refusal(await run([cube, '-j', '0', ...args]));
  assert.deepEqual(await bad(['-o', out('.glb'), '--gltf-compression', 'zip']), [1, 'notAllowed',
    { option: 'gltf-compression', given: 'zip', allowed: ['draco', 'meshopt', 'none'] }]);
  assert.deepEqual(await bad(['-o', out('.3mf'), '--gltf-compression', 'none']), [1, 'onlyFor',
    { option: 'gltf-compression', format: 'gltf' }]);
  assert.deepEqual(await bad(['-o', out('.3mf'), '--gltf-draco-bits', '12']), [1, 'onlyFor',
    { option: 'gltf-draco-bits', format: 'gltf' }]);
  assert.deepEqual(await bad(['-o', out('.glb'), '--gltf-compression', 'meshopt', '--gltf-draco-bits', '12']),
    [1, 'needs', { option: 'gltf-draco-bits', needs: 'draco' }]);
  for (const bits of ['0', '31', '1.5', 'x']) {
    assert.deepEqual(await bad(['-o', out('.glb'), '--gltf-draco-bits', bits]), [1, 'badNumber',
      { option: 'gltf-draco-bits', rule: 'range', min: 1, max: 30 }], bits);
  }
});

// Open shells only.
const shells = path.join(root, 'test_corpus/third_party/gkv311-opencascade-dataset/step/trj7_k1-sd-214.stp');

test('convert: 3MF, the same as the library; --3mf-colorgroup, --3mf-assembly, --3mf-surfaces, --keep-hidden',
  { skip: skip || ((!fs.existsSync(hidden) || !fs.existsSync(shells)) && 'corpus not fetched') }, async () => {
  const tess = new OcctTessellator();
  await tess.init();
  const { scene } = await importStep(fs.readFileSync(assembly));
  await tessellateScene(scene, new StepTessellator(tess), { target: 'manufacturing', forExport: true });
  tess.dispose();
  const out = path.join(tmp, 'as1.3mf');
  const r = await run([assembly, '-b', 'occt', '-o', out, '-j', '2']);
  assert.equal(r.code, 0, r.stderr);
  const bytes = new Uint8Array(fs.readFileSync(out));
  assert.deepEqual(bytes, Uint8Array.from(
    Buffer.concat(threemf(scene, exportView(scene), { name: 'as1-oc-214-mat' }).chunks)));
  const parts = await read3mf(bytes, { full: false });
  assert.deepEqual(parts.warnings, []);
  assert.ok(parts.items.length > 1 && parts.components.size === 0 && parts.colors.size === 1);
  const flags = async (file: string, args: string[]) => {
    const f = await run([file, '-o', out, '-j', '2', ...args]);
    assert.equal(f.code, 0, f.stderr);
    return { ...f, model: await read3mf(new Uint8Array(fs.readFileSync(out)), { full: false }) };
  };
  const assembled = (await flags(assembly, ['--3mf-assembly'])).model;
  assert.equal(assembled.items.length, 1);
  assert.ok(assembled.components.size > 1);
  const coloured = (await flags(assembly, ['--3mf-colorgroup'])).model;
  assert.deepEqual([...coloured.colors.keys()], [1]);
  assert.match(strFromU8(unzipSync(new Uint8Array(fs.readFileSync(out)))['3D/3dmodel.model']!),
    /<m:colorgroup id="1">/);
  // Open shells: left out with a warning each, or written as surfaces.
  const left = await flags(shells, []);
  // (Open shells in the file: said so too.)
  const notManifold = (r: typeof left) => saidWith(r, 'export.notManifold').map((d) => [d.severity, d.data.name,
    d.data.sourceClosed, d.data.surface, d.data.problems.map((p) => p.kind)]);
  // (Both its shells open: each said, an open shell in the source with boundary edges.)
  assert.deepEqual(notManifold(left), [['warning', 'big_shell', false, false, ['boundary']],
    ['warning', 'small_shell', false, false, ['boundary']]]);
  assert.ok(saidWith(left, 'export.notManifold')
    .every((d) => d.data.problems.every((p) => 'edges' in p && p.edges > 0)));
  assert.equal(left.model.items.length, 0);
  const surfaces = await flags(shells, ['--3mf-surfaces']);
  assert.deepEqual(notManifold(surfaces), [['warning', 'big_shell', false, true, ['boundary']],
    ['warning', 'small_shell', false, true, ['boundary']]]);
  assert.deepEqual([...surfaces.model.meshes.values()].map((m) => m.type), [OBJECT_TYPE.surface, OBJECT_TYPE.surface]);
  // Hidden instances (here an open shell, so written as surfaces to count).
  const lax = await flags(hidden, ['--3mf-surfaces']);
  assert.deepEqual(saidWith(lax, 'export.hiddenLeftOut').map((d) => [d.severity, d.data]),
    [['warning', { count: 1, format: '3MF' }]]);
  const kept = await flags(hidden, ['--3mf-surfaces', '--keep-hidden']);
  assert.deepEqual(saidWith(kept, 'export.hiddenLeftOut'), []);
  assert.equal(kept.model.items.length, lax.model.items.length + 1);
  // To standard output.
  const stdout = spawnSync(process.execPath,
    [path.join(import.meta.dirname, '../bin/kerne-cli.ts'), 'convert', cube, '-o', '-', '-f', '3mf', '-j', '0', '-q']);
  assert.equal(stdout.status, 0);
  assert.equal((await read3mf(new Uint8Array(stdout.stdout), { full: false })).items.length, 1);
  // 3MF flags with other formats; lines and double-sided faces with 3MF.
  for (const flag of ['--3mf-colorgroup', '--3mf-assembly', '--3mf-surfaces']) {
    const u = await run([cube, '-o', path.join(tmp, 'usage.glb'), flag]);
    assert.deepEqual(refusal(u), [1, 'onlyFor', { option: flag.slice(2), format: '3mf' }], flag);
  }
  for (const flag of ['--with-edges', '--with-curves', '--unlit-lines', '--double-sided']) {
    const u = await run([cube, '-o', path.join(tmp, 'usage.3mf'), flag]);
    assert.deepEqual(refusal(u), [1, 'notFor', { option: flag.slice(2), format: '3mf' }], flag);
  }
});
