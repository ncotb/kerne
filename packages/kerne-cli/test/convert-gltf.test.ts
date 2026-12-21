// Needs the built backends (packages/kerne-occt/build.sh) and the corpus
// (test_corpus/third_party/pull.sh); skipped without them.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { exportView, meshDeflections, tessellateScene } from '@ncotb/cad-scene';
import { glb, gltfJson } from '@ncotb/gltf-export';
import { StepTessellator } from '@ncotb/step-export';
import { importStep } from '@ncotb/step-import';
import { OcctTessellator } from '@ncotb/kerne-occt';
import { assembly, cube, hidden, refusal, refusedWith, root, run, saidWith, skip, tmp } from './convert-helpers.ts';
import { oracleHere } from '@ncotb/kerne-workers';

// (cad-oracle as this thread's mesh judge, as each worker has it: results are recorded or tidied here too.)
await oracleHere();

test('convert: GLB and .gltf with --gltf-separate-bin\'s .bin, the same as the library; standard output', { skip },
  async () => {
  const tess = new OcctTessellator();
  await tess.init();
  const { scene } = await importStep(fs.readFileSync(assembly));
  await tessellateScene(scene, new StepTessellator(tess), { target: 'rendering', edges: true, forExport: true });
  tess.dispose();
  const view = exportView(scene, { ...meshDeflections({}), edges: true });
  const out = path.join(tmp, 'as1.glb');
  const r = await run([assembly, '-b', 'occt', '-o', out, '--with-edges', '-j', '2']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(new Uint8Array(fs.readFileSync(out)), (await glb(scene, view, { name: 'as1-oc-214-mat' })).bytes);
  // .gltf with --gltf-separate-bin: the JSON names a .bin beside it, named after the output.
  const json = path.join(tmp, 'model.gltf');
  assert.equal((await run([assembly, '-b', 'occt', '-o', json, '--with-edges', '-j', '2', '--gltf-separate-bin']))
    .code, 0);
  const expected = await gltfJson(scene, view, 'model.bin', { name: 'as1-oc-214-mat' });
  assert.equal(fs.readFileSync(json, 'utf8'), expected.json);
  assert.deepEqual(new Uint8Array(fs.readFileSync(path.join(tmp, 'model.bin'))), expected.bin);
  assert.match(expected.json, /"uri":"model.bin"/);
  // GLB to standard output; a .gltf with its .bin can't go there.
  const stdout = spawnSync(process.execPath,
    [path.join(import.meta.dirname, '../bin/kerne-cli.ts'), 'convert', cube, '-o', '-', '-f', 'glb', '-j', '0', '-q']);
  assert.equal(stdout.status, 0);
  assert.equal(stdout.stdout.subarray(0, 4).toString('latin1'), 'glTF');
  // (In the temporary directory, so that a broken check writes its '-.bin' there.)
  const usage = spawnSync(process.execPath,
    [path.join(import.meta.dirname, '../bin/kerne-cli.ts'), 'convert', cube, '-o', '-', '-f', 'gltf',
      '--gltf-separate-bin'], { cwd: tmp, encoding: 'utf8' });
  const inProcess = await run([cube, '-o', '-', '-f', 'gltf', '--gltf-separate-bin']);
  assert.deepEqual([usage.status, usage.stderr], [1, inProcess.stderr]);
  assert.deepEqual(refusal(inProcess), [1, 'sidecarToStdout', { format: 'gltf', sidecar: '.bin' }]);
  // If the .bin can't be written, neither file is left.
  const blocked = path.join(tmp, 'blocked.gltf');
  fs.mkdirSync(path.join(tmp, 'blocked.bin'));
  const failed = await run([cube, '-o', blocked, '-j', '0', '--gltf-separate-bin']);
  const write = refusedWith(failed, 'write');
  assert.deepEqual([failed.code, write?.output, write?.nodeCode], [2, blocked, 'EISDIR']);
  assert.ok(!fs.existsSync(blocked) && fs.statSync(path.join(tmp, 'blocked.bin')).isDirectory());
});

// A solid with a curve set and points beside it: edges, curves and points.
const mixed = path.join(root, 'test_corpus/third_party/gkv311-opencascade-dataset/step/trj6_as1-td-214.stp');

test('convert: glTF with --with-edges, --with-curves, --unlit-lines; .gltf embedded by default',
  { skip: skip || (!fs.existsSync(mixed) && 'corpus not fetched') }, async () => {
  const out = path.join(tmp, 'flags.gltf');
  // Each run embedded (the default), so the .gltf alone has everything.
  const kinds = async (file: string, args: string[]) => {
    const r = await run([file, '-o', out, '-j', '2', ...args]);
    assert.equal(r.code, 0, r.stderr);
    const json = JSON.parse(fs.readFileSync(out, 'utf8'));
    return { names: [...new Set<string>(
      json.nodes.map((n: { name?: string }) => n.name).filter(
      (n: string) => ['edges', 'curves', 'points'].includes(n)))].sort(), json };
  };
  const all = ['--with-edges', '--with-curves'];
  assert.deepEqual((await kinds(mixed, all)).names, ['curves', 'edges', 'points']);
  assert.deepEqual((await kinds(mixed, ['--with-edges'])).names, ['edges']);
  assert.deepEqual((await kinds(mixed, ['--with-curves'])).names, ['curves', 'points']);
  assert.deepEqual((await kinds(mixed, [])).names, []);
  // Embedded: no .bin beside it, the buffer a data URI.
  const { json } = await kinds(assembly, all);
  assert.ok(!fs.existsSync(path.join(tmp, 'flags.bin')));
  assert.match(json.buffers[0].uri, /^data:application\/octet-stream;base64,/);
  assert.deepEqual(json.extensionsUsed, ['KHR_draco_mesh_compression']);
  // Unlit lines: the extension on the edges' material only.
  const unlit = (await kinds(assembly, [...all, '--unlit-lines'])).json;
  assert.deepEqual(unlit.extensionsUsed, ['KHR_draco_mesh_compression', 'KHR_materials_unlit']);
  const edgeMesh = unlit.nodes.find((n: { name?: string }) => n.name === 'edges').mesh;
  const unlitMaterials = unlit.materials.map((m: { extensions?: object }, i: number) => (m.extensions ? i : -1)).filter(
    (i: number) => i >= 0);
  assert.deepEqual(unlitMaterials, [unlit.meshes[edgeMesh].primitives[0].material]);
  // Embedded .gltf to standard output.
  const stdout = spawnSync(process.execPath,
    [path.join(import.meta.dirname, '../bin/kerne-cli.ts'), 'convert', cube, '-o', '-', '-f', 'gltf',
      '-j', '0', '-q'], { cwd: tmp, encoding: 'utf8' });
  assert.equal(stdout.status, 0);
  assert.equal(JSON.parse(stdout.stdout).asset.version, '2.0');
  // --gltf-separate-bin with other formats.
  assert.deepEqual(refusal(await run([cube, '-o', path.join(tmp, 'usage.3mf'), '--gltf-separate-bin'])),
    [1, 'onlyFor', { option: 'gltf-separate-bin', format: 'gltf' }]);
  assert.deepEqual(refusal(await run([cube, '-o', path.join(tmp, 'usage.glb'), '--gltf-separate-bin'])),
    [1, 'onlyFor', { option: 'gltf-separate-bin', format: 'gltfFile' }]);
});

test('convert: glTF leaves hidden instances out, with a warning, unless --keep-hidden',
  { skip: skip || (!fs.existsSync(hidden) && 'corpus not fetched') }, async () => {
  const out = path.join(tmp, 'hidden.gltf');
  const used = () => JSON.parse(fs.readFileSync(out, 'utf8')).extensionsUsed.filter(
    (e: string) => e !== 'KHR_draco_mesh_compression');
  const lax = await run([hidden, '-o', out, '-j', '2']);
  assert.equal(lax.code, 0);
  assert.deepEqual(saidWith(lax, 'export.hiddenLeftOut').map((d) => [d.severity, d.data]),
    [['warning', { count: 1, format: 'glTF' }]]);
  assert.deepEqual(used(), []);
  const kept = await run([hidden, '-o', out, '-j', '2', '--keep-hidden']);
  assert.deepEqual(saidWith(kept, 'export.hiddenLeftOut'), []);
  assert.deepEqual(used(), ['KHR_node_visibility']);
});

test('convert: --gltf-instancing; --keep-empty', { skip }, async () => {
  const out = path.join(tmp, 'instancing.gltf');
  const gltf = async (args: string[]) => {
    const r = await run([assembly, '-o', out, '-j', '2', '-q', ...args]);
    assert.equal(r.code, 0, r.stderr);
    return JSON.parse(fs.readFileSync(out, 'utf8'));
  };
  type N = { mesh?: number; children?: number[]; extensions?: { EXT_mesh_gpu_instancing?: { attributes:
    { TRANSLATION: number } } } };
  const plain = await gltf([]);
  const placed = plain.nodes.filter((n: N) => n.mesh !== undefined).length;
  const j = await gltf(['--gltf-instancing']);
  assert.deepEqual(j.extensionsRequired.sort(), ['EXT_mesh_gpu_instancing', 'KHR_draco_mesh_compression']);
  // 18 placed parts: three looks instanced (16 placements), two left as they were.
  const inst = j.nodes.filter((n: N) => n.extensions?.EXT_mesh_gpu_instancing);
  const count = inst.map((n: N) => j.accessors[n.extensions!.EXT_mesh_gpu_instancing!.attributes.TRANSLATION].count);
  assert.deepEqual([placed, inst.length, count.reduce((a: number, b: number) => a + b, 0)], [18, 3, 16]);
  assert.equal(j.nodes.filter((n: N) => n.mesh !== undefined && !n.extensions?.EXT_mesh_gpu_instancing).length, 2);
  // Every node but the root has something to draw beneath it, unless --keep-empty.
  const drawn = (doc: { nodes: N[] }, i: number): boolean => doc.nodes[i]!.mesh !== undefined
    || (doc.nodes[i]!.children ?? []).some((c) => drawn(doc, c));
  assert.ok(j.nodes.every((_: N, i: number) => i === j.scenes[0].nodes[0] || drawn(j, i)));
  const kept = await gltf(['--gltf-instancing', '--keep-empty']);
  assert.ok(kept.nodes.length > j.nodes.length);
  assert.ok(kept.nodes.some((_: N, i: number) => !drawn(kept, i)));
  // Usage errors: instancing is glTF's; 3MF never writes empty nodes.
  assert.deepEqual(refusal(await run([cube, '-j', '0', '-o', path.join(tmp, 'i.3mf'), '--gltf-instancing'])),
    [1, 'onlyFor', { option: 'gltf-instancing', format: 'gltf' }]);
  assert.deepEqual(refusal(await run([cube, '-j', '0', '-o', path.join(tmp, 'i.3mf'), '--keep-empty'])),
    [1, 'notFor', { option: 'keep-empty', format: '3mf' }]);
});

// --subtree: as1's rod assembly (two nuts and the rod) alone, in its own frame, the same as the library's pipeline on
// cad-scene's subScene; a path naming nothing (or below a part) refused before meshing.
test('convert: --subtree, one node of the tree in its own frame', { skip }, async () => {
  const { subScene, TreePaths } = await import('@ncotb/cad-scene');
  const tess = new OcctTessellator();
  await tess.init();
  const { scene: whole } = await importStep(fs.readFileSync(assembly));
  const node = new TreePaths(whole).find('as1/rod-assembly_1')!;
  const scene = subScene(whole, node)!;
  await tessellateScene(scene, new StepTessellator(tess), { target: 'rendering', forExport: true });
  tess.dispose();
  const out = path.join(tmp, 'rod.glb');
  const r = await run([assembly, '-b', 'occt', '--no-heal', '-o', out, '--subtree', 'as1/rod-assembly_1', '-j', '0',
    '--gltf-compression', 'none']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.summary!.parts.placed, 3);
  assert.deepEqual(new Uint8Array(fs.readFileSync(out)), (await glb(scene, exportView(scene),
    { name: 'as1-oc-214-mat', compression: 'none' })).bytes);
  for (const given of ['as1/rod-assembly_9', 'as1/rod-assembly_1/nut_1/faces', 'nope']) {
    assert.deepEqual(refusal(await run([assembly, '-o', out, '--subtree', given, '-j', '0'])), [1, 'subtree',
      { given }], given);
  }
});

test('convert: --gltf-manifold, EXT_mesh_manifold on the part meshes closed by topology; refused with Draco and for ' +
  'other formats', { skip }, async () => {
  const out = path.join(tmp, 'manifold.gltf');
  const gltf = async (args: string[]) => {
    const r = await run([cube, '-o', out, '-j', '0', '-q', ...args]);
    assert.equal(r.code, 0, r.stderr);
    return JSON.parse(fs.readFileSync(out, 'utf8'));
  };
  type M = { extensions?: { EXT_mesh_manifold?: { manifoldPrimitive: { mode: number } } } };
  const j = await gltf(['--gltf-manifold', '--gltf-compression', 'none']);
  assert.ok(j.extensionsUsed.includes('EXT_mesh_manifold'));
  assert.deepEqual(j.meshes.filter((m: M) => m.extensions?.EXT_mesh_manifold).map((m: M) =>
    m.extensions!.EXT_mesh_manifold!.manifoldPrimitive.mode), [4]);
  assert.ok(!(await gltf(['--gltf-compression', 'none'])).extensionsUsed?.includes('EXT_mesh_manifold'));
  assert.deepEqual(refusal(await run([cube, '-o', out, '--gltf-manifold'])), [1, 'needs',
    { option: 'gltf-manifold', needs: 'notDraco' }]);
  assert.deepEqual(refusal(await run([cube, '-o', path.join(tmp, 'usage.3mf'), '--gltf-manifold'])), [1, 'onlyFor',
    { option: 'gltf-manifold', format: 'gltf' }]);
});
