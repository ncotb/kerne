import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Document, WebIO } from '@gltf-transform/core';
import { checkSplitOf, chooseFileMeshes, exportView, identity, multiply, partInstances, placedName, pruneView,
  rigidPlacements, sceneNodes, tessellateScene, validate, viewDifferences, type ExportView, type Mat4, type Mesh,
  type Occurrence,
  type PartRef, type Scene, CHECK, hasCode, RECORDS_VERSION } from '@ncotb/cad-scene';
import { emptyRecords } from '../../cad-scene/src/records.ts';
import { glb, gltfJson, type GltfOptions } from '@ncotb/gltf-export';
import { StepTessellator } from '@ncotb/step-export';
import { importStep } from '@ncotb/step-import';
import { OcctTessellator } from '@ncotb/kerne-occt';
import { importGltf as importAsRead, srgbFactorsFrom } from '../src/index.ts';
import { scene } from './fixture.ts';
import { idsOf, numbered } from '../../cad-scene/test/node-ids.ts';
import { init as initOracle, meshJudge as oracleJudge } from '@ncotb/cad-oracle';
import { fatMesh, setMeshJudge } from '@ncotb/cad-scene';
import '../../cad-scene/test/host-modules.ts';

// (cad-oracle as this thread's mesh judge, as each worker has it: results are recorded or tidied here too.)
setMeshJudge(oracleJudge(await initOracle()));

/**
 * A glTF read with each part's file mesh kept for export, as kerne-cli convert keeps a part's without a B-rep
 * (chooseFileMeshes): so it's drawn and written again. (importAsRead: as the importer gives it.)
 */
const importGltf: typeof importAsRead = async (...args) => {
  const r = await importAsRead(...args);
  for (const p of r.scene.parts) if (p.meshesFromFile?.[0]) p.meshForExport ??= p.meshesFromFile[0];
  return r;
};

const lines = { edges: true, curves: true };
/** What a glTF export holds of a view: hidden placements only with KHR_node_visibility. */
const written = (view: ExportView, o: GltfOptions) => pruneView(view, o.hidden === 'extension' ? undefined
  : (p) => p.visible);
/** A scene written as GLB with our extras, read back, and the differences from what was written. */
async function roundTrip(s: Scene, o: GltfOptions, tolerance?: number) {
  const view = exportView(s, lines);
  const { bytes } = await glb(s, view, { extras: true, ...o });
  const back = await importGltf(bytes);
  const differences = viewDifferences({ scene: s, view: written(view, o) },
    { scene: back.scene, view: exportView(back.scene, lines) }, { tolerance, skipHidden: o.hidden !== 'extension' });
  return { back, differences };
}

test('our GLB with extras, uncompressed, hidden placements written: the scene it was written from', async () => {
  const { back, differences } = await roundTrip(scene(), { compression: 'none', hidden: 'extension' });
  assert.deepEqual(back.diagnostics, []);
  // (Numbered: validate checks every node's id against the counter.)
  assert.ok(back.scene.nextId !== undefined);
  assert.deepEqual(validate(back.scene), []);
  assert.deepEqual(differences, []);
  const s = scene();
  const placed = (sc: Scene) => [...partInstances(sc)].map((p) => [sc.parts[p.part]!.name, p.visible]);
  assert.deepEqual(placed(back.scene), placed(s));
  assert.deepEqual(back.scene.parts.map((p) => [p.name, p.closed,
    p.meshesFromFile![0]!.faces.map((f) => f.source).sort()]),
    [['plate', true, [7, 8, 9]], ['wire', undefined, []]]);
  assert.deepEqual(back.scene.components.map((c) => c.name), ['asm', 'sub']);
});

test('our GLB with extras and a root part: read back as a root part, its name and level', async () => {
  // (A part of its own, placed only there: its level comes from that placement alone.)
  const s = scene();
  s.parts.push({ ...s.parts[0]!, name: 'lone' });
  s.rootParts = [{ part: 2, transform: s.components[1]!.parts[0]!.transform, name: 'loose',
    sources: [{ format: 'step', id: 3 }] }];
  const { back, differences } = await roundTrip(s, { compression: 'none', hidden: 'extension' });
  assert.deepEqual(differences, []);
  assert.deepEqual(validate(back.scene), []);
  assert.deepEqual(back.scene.rootParts!.map((r) => [r.name, r.sources, back.scene.parts[r.part]!.name]),
    [['loose', [{ format: 'step', id: 3 }], 'lone']]);
});

test('our GLB, hidden placements left out (the default): read back, those restored hidden', async () => {
  const { back, differences } = await roundTrip(scene(), { compression: 'none' });
  assert.deepEqual(differences, []);
  assert.deepEqual(validate(back.scene), []);
});

test('our GLB with Draco (faces by _FACE) and with meshopt: the same within their quantization', async () => {
  // (14 and 16 bits over the plate's 51 mm: steps of 0.003 and 0.0008 mm.)
  for (const compression of ['draco', 'meshopt'] as const) {
    const { back, differences } = await roundTrip(scene(), { compression, hidden: 'extension' }, 0.01);
    assert.deepEqual(differences, [], compression);
    assert.deepEqual(back.scene.parts[0]!.meshesFromFile![0]!.faces.map((f) => f.source).sort(), [7, 8, 9],
      compression);
  }
});

test('our GLB with GPU instancing: each instance back where it was, with its lines', async () => {
  for (const hidden of ['omit', 'extension'] as const) {
    const s = scene();
    // Every instance visible, so the plate is instanced (three placements of one look).
    s.overrides = [];
    const { back, differences } = await roundTrip(s, { compression: 'none', instancing: true, hidden });
    assert.deepEqual(differences, [], hidden);
    assert.deepEqual(validate(back.scene), [], hidden);
  }
});

test('our .gltf, with its .bin and embedded', async () => {
  const s = scene();
  const view = exportView(s, lines);
  const sidecar = await gltfJson(s, view, 'model.bin', { extras: true, compression: 'none' });
  const a = await importGltf({ json: sidecar.json, resources: { 'model.bin': sidecar.bin! } });
  const embedded = await gltfJson(s, view, undefined, { extras: true, compression: 'none' });
  const b = await importGltf({ json: embedded.json });
  for (const back of [a, b]) {
    assert.deepEqual(viewDifferences({ scene: s, view: written(view, {}) },
      { scene: back.scene, view: exportView(back.scene, lines) }, { skipHidden: true }), []);
  }
});

test('a foreign glTF: its tree, a part per mesh (its primitives faces), shared, strips, linear colours, textures',
  async () => {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const acc = (type: 'VEC3' | 'SCALAR', a: Float32Array | Uint16Array) => doc.createAccessor().setType(type)
    .setArray(a as never).setBuffer(buffer);
  const pos = acc('VEC3', Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0));
  // (Linear 0.21586 is sRGB 128/255.)
  const orange = doc.createMaterial('orange').setBaseColorFactor([1, 0.21586, 0, 0.5]).setAlphaMode('BLEND');
  const grey = doc.createMaterial('grey').setBaseColorFactor([0.21586, 0.21586, 0.21586, 1])
    .setBaseColorTexture(doc.createTexture('t').setImage(new Uint8Array(4)).setMimeType('image/png'));
  const mesh = doc.createMesh('two').addPrimitive(doc.createPrimitive().setAttribute('POSITION', pos)
    .setIndices(acc('SCALAR', Uint16Array.of(0, 1, 2))).setMaterial(orange))
    .addPrimitive(doc.createPrimitive().setAttribute('POSITION', pos).setIndices(acc('SCALAR', Uint16Array.of(1, 3,
      2))).setMaterial(grey));
  const strip = doc.createMesh('strip').addPrimitive(doc.createPrimitive().setMode(3).setAttribute('POSITION', pos));
  const a = doc.createNode('a').setMesh(mesh).setTranslation([1, 0, 0]);
  const b = doc.createNode('b').setMesh(mesh).addChild(doc.createNode('line').setMesh(strip));
  doc.createScene('world').addChild(a).addChild(b);
  const { scene: s, diagnostics } = await importGltf(await new WebIO().writeBinary(doc));
  assert.deepEqual(validate(s), []);
  assert.deepEqual(diagnostics.map((d) => [d.code, d.data]), [['import.texturesIgnored', {}]]);
  // The scene's nodes the roots: a, with only its mesh, a placed part; b a component of its mesh, its child a placed
  // part of lines; a part for the mesh, shared by a and b, its two primitives faces 0 and 1 (the second grey); the
  // strip as three segments.
  assert.deepEqual(s.components.map((c) => [c.name, c.parts.length, c.children.length]), [['b', 2, 0]]);
  assert.deepEqual(s.rootParts!.map((r) => [r.name, r.part]), [['a', 0]]);
  assert.deepEqual(s.components[0]!.parts.map((r) => [r.name, r.part]), [[undefined, 0], ['line', 1]]);
  assert.equal(s.parts.length, 2);
  // (Each part's mesh a file mesh, without records.)
  for (const p of s.parts) assert.deepEqual([p.meshesFromFile?.length, p.meshesFromFile?.[0]!.provenance], [1, 'file']);
  const two = s.parts[0]!;
  assert.deepEqual(two.meshesFromFile![0]!.faces, [{ source: 1, start: 0, count: 3 },
    { source: 2, start: 3, count: 3 }]);
  assert.deepEqual(Array.from(two.meshesFromFile![0]!.indices), [0, 1, 2, 5, 7, 6]);
  assert.deepEqual([two.material, two.faceMaterials], [0, [{ face: 2, material: 1 }]]);
  // (The strip's three segments one primitive: one id, its part's first.)
  assert.deepEqual(s.parts[1]!.meshesFromFile![0]!.curves!.map((c) => c.source), [1, 1, 1]);
  // Linear colours to sRGB; the root turned from Y up, its metres made millimetres in the meshes (a placement holds no
  // scale: cad-scene's rigid.ts), its translation in millimetres.
  assert.deepEqual(s.materials.map((m) => [m.name, m.color.map((c) => Math.round(c * 255)), m.opacity]),
    [['orange', [255, 128, 0], 0.5], ['grey', [128, 128, 128], 1]]);
  assert.deepEqual(Array.from(s.roots[0]!.transform).map((x) => Math.round(x) + 0),
    [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual(Array.from(s.rootParts![0]!.transform).map((x) => Math.round(x) + 0),
    [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 1000, 0, 0, 1]);
  // Onshape's factors are sRGB already.
  assert.ok(srgbFactorsFrom('Onshape Inc.') && !srgbFactorsFrom('elsewhere'));
  // (glTF-Transform's writer names itself the generator: set in the written JSON.)
  const written = await new WebIO().writeJSON(doc);
  written.json.asset.generator = 'ONSHAPE BY PTC INC, 1.197';
  const onshape = await importGltf({ json: written.json, resources: written.resources });
  assert.deepEqual(onshape.scene.materials[0]!.color.map((c) => Math.round(c * 1000) / 1000), [1, 0.216, 0]);
  assert.deepEqual(onshape.diagnostics.filter((d) => d.code === 'import.srgbColours').map((d) => [d.severity, d.data]),
    [['info', { generator: 'ONSHAPE BY PTC INC, 1.197' }]]);
  // Not glTF: an error (the reader's words its data, for people), an empty scene.
  const not = await importGltf(Uint8Array.of(1, 2, 3));
  assert.deepEqual(not.diagnostics.map((d) => [d.severity, d.code, typeof (d.data as { error: unknown }).error]),
    [['error', 'import.notGltf', 'string']]);
  assert.equal(not.scene.parts.length, 0);
});

test('a foreign glTF exported again: its top nodes\' frames as they were (metres, Y up) but for the meshes, now in '
  + 'millimetres, with extras or without', async () => {
    // (an export's root frame the input's, its turn by 1/1000 for the meshes in millimetres, and below, translations in
    // millimetres; no turn or node of ours left in it.)
    const doc = new Document();
    const buffer = doc.createBuffer();
    const pos = doc.createAccessor().setType('VEC3').setArray(Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0))
      .setBuffer(buffer);
    const mesh = doc.createMesh('m').addPrimitive(doc.createPrimitive().setAttribute('POSITION', pos));
    const a = doc.createNode('a').setMesh(mesh).setTranslation([0.1, 0.2, 0.3]).setRotation([0, 0.6, 0, 0.8]);
    const b = doc.createNode('b').setTranslation([-1, 0, 0]).addChild(doc.createNode('c').setMesh(mesh))
      .addChild(doc.createNode('d').setMesh(mesh).setTranslation([0, 0.5, 0]));
    doc.createScene('s').addChild(a).addChild(b);
    const { scene: s } = await importGltf(await new WebIO().writeBinary(doc));
    assert.equal(s.sourceUnit, 1000);
    // The file's axes, Y up, in the scene's Z up.
    const yUp = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1];
    assert.deepEqual(Array.from(s.fileAxes ?? []), yUp);
    for (const extras of [false, true]) {
      const bytes = (await glb(s, exportView(s), { extras, compression: 'none' })).bytes;
      // (Ours too: the file's axes, not carried in our extras.)
      assert.deepEqual(Array.from((await importGltf(bytes)).scene.fileAxes ?? []), yUp, `extras ${extras}`);
      const back = await new WebIO().readBinary(bytes);
      const tops = back.getRoot().listScenes()[0]!.listChildren();
      assert.deepEqual(tops.map((n) => n.getName()), ['a', 'b'], `extras ${extras}`);
      const near = (x: number[], y: number[]) => x.every((v, i) => Math.abs(v - y[i]!) < 1e-12);
      const top = (m: number[]) => m.map((v, i) => i < 12 && i % 4 < 3 ? v / 1000 : v);
      const below = (m: number[]) => m.map((v, i) => i >= 12 && i < 15 ? v * 1000 : v);
      assert.ok(near(tops[0]!.getMatrix(), top(a.getMatrix())), `a's frame, extras ${extras}: ${tops[0]!.getMatrix()}`);
      assert.ok(near(tops[1]!.getMatrix(), top(b.getMatrix())), `b's frame, extras ${extras}: ${tops[1]!.getMatrix()}`);
      assert.ok(near(tops[1]!.listChildren()[1]!.getMatrix(), below(b.listChildren()[1]!.getMatrix())), `d, ${extras}`);
    }
  });

const assembly = path.resolve(import.meta.dirname,
  '../../../test_corpus/third_party/gkv311-opencascade-dataset/step/as1-oc-214-mat.stp');

/** A scene's tree: each node's kind and name, a placed part named as its placement (as the viewer shows it). */
const tree = (s: Scene): string => {
  const part = (r: PartRef) => `P ${JSON.stringify(placedName(s, r))}`;
  const occ = (o: Occurrence): string => {
    const c = s.components[o.component]!;
    return `A ${JSON.stringify(o.name ?? c.name)}(${[...c.parts.map(part), ...c.children.map(occ)].join(', ')})`;
  };
  return [...(s.rootParts ?? []).map(part), ...s.roots.map(occ)].join(', ');
};
test('round trips keep the tree: a placed product one node, the same through GLB again and again',
  { skip: fs.existsSync(assembly) ? false : 'corpus not fetched' }, async () => {
    // (as1's leaf products part references: a nut placed as `nut_3` is one node, not `nut_3` holding `nut`; each
    // part a stand-in triangle, as the tree is what's compared.)
    const { scene: a } = await importStep(fs.readFileSync(assembly));
    const tri = { origin: [0, 0, 0] as [number, number, number], positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0),
      indices: Uint32Array.of(0, 1, 2), faces: [] };
    for (const p of a.parts) p.meshForExport = tri;
    const sameName = (s: Scene) => s.components.filter((c) => !c.children.length && c.parts.length === 1 &&
      placedName(s, c.parts[0]!) === c.name).length;
    assert.equal(sameName(a), 0);
    assert.ok(a.components.length >= 4 && a.components.every((c) => c.children.length + c.parts.length > 1));
    // (GPU instances with our extras: put back in the tree, each named as its placement.)
    for (const o of [{ extras: true }, { extras: true, instancing: true }, { extras: false }] as GltfOptions[]) {
      const trip = async (s: Scene) => (await importGltf((await glb(s, exportView(s), { ...o,
        compression: 'none' })).bytes)).scene;
      const b = await trip(a), c = await trip(b), d = await trip(c);
      const j = JSON.stringify(o);
      assert.equal(tree(b), tree(a), `${j}: the first trip`);
      assert.equal(tree(c), tree(b), `${j}: the second`);
      assert.equal(tree(d), tree(c), `${j}: the third`);
    }
  });
test('a STEP assembly through GLB and back, each compression, instanced or not: the same drawing',
  { skip: fs.existsSync(assembly) ? false : 'corpus not fetched' }, async () => {
    const { scene: s } = await importStep(fs.readFileSync(assembly));
    const occt = new OcctTessellator();
    await occt.init();
    await tessellateScene(s, new StepTessellator(occt), { target: 'rendering', edges: true,
      forExport: true });
    occt.dispose();
    for (const o of [{ compression: 'none' }, { compression: 'draco' }, { compression: 'meshopt' },
      { compression: 'none', instancing: true }] as GltfOptions[]) {
      const { back, differences } = await roundTrip(s, o, o.compression === 'none' ? undefined : 0.05);
      assert.deepEqual(differences, [], JSON.stringify(o));
      assert.deepEqual(back.diagnostics, [], JSON.stringify(o));
    }
  });

test('two placements alike in one component stay two; a tree all instanced, made again; a model in feet', async () => {
  // The plate placed twice at the same transform; the wire left out, so every placement is instanced and the
  // export keeps no tree node (the assembly's instances alike in name and place); every transform scaled to feet.
  const s = scene();
  s.overrides = [];
  const sub = s.components[1]!;
  sub.parts = [sub.parts[0]!, { ...sub.parts[0]! }];
  for (const c of s.components[0]!.children) c.name = 'same';
  for (const r of sub.parts) r.transform = Float64Array.from(r.transform, (x, i) => (i < 12 ? x * 12 : x));
  s.roots[0]!.transform = Float64Array.of(304.8, 0, 0, 0, 0, 0, 304.8, 0, 0, -304.8, 0, 0, 1000, 2000, 3000, 1);
  // And another part at the same place, without lines, placed first: the plate's lines stay the plate's.
  const other = { ...s.parts[0]!, name: 'other', meshForExport: { ...s.parts[0]!.meshForExport!, edges: [] } };
  s.parts.push(other);
  sub.parts.unshift({ ...sub.parts[0]!, part: 2 });
  // (Rigid, as an importer gives every scene: the feet made millimetres in the meshes.)
  rigidPlacements(s);
  for (const o of [{ compression: 'none', instancing: true }, { compression: 'none' }] as GltfOptions[]) {
    const view = exportView(s, lines);
    const back = await importGltf((await glb(s, view, { extras: true, ...o })).bytes);
    const reach = 1e5;
    assert.deepEqual(viewDifferences({ scene: s, view: pruneView(view) }, { scene: back.scene,
      view: exportView(back.scene, lines) }, { tolerance: 8 * reach * 2 ** -24 }), [], JSON.stringify(o));
    assert.equal([...partInstances(back.scene)].length, [...partInstances(s)].length, JSON.stringify(o));
    // (Instanced, its top node made again, which the export pruned, so with no transform of its own: the identity,
    // the file's frame turned back, not turned twice; else the root's own.)
    const near = (a: ArrayLike<number>, b: ArrayLike<number>) => Array.from(a).every((x, i) => Math.abs(x - b[i]!) <
      1e-6 * Math.max(1, ...Array.from(b, Math.abs)));
    assert.ok(near(back.scene.roots[0]!.transform, o.instancing ? identity() : s.roots[0]!.transform),
      JSON.stringify(o));
  }
});

test('nodes made again under a component placed twice: one component each, shared by both instances', async () => {
  // The subassembly holds only the plate, twice, instanced, so its nodes are pruned and made again; the assembly
  // keeps the wire (never instanced) and is placed twice. (Twice: a component of one part is a leaf, a placed part.)
  const s = scene();
  s.overrides = [];
  const moved = Float64Array.from(s.components[1]!.parts[0]!.transform);
  moved[14] = moved[14]! + 50;
  s.components[1]!.parts = [s.components[1]!.parts[0]!, { ...s.components[1]!.parts[0]!, transform: moved }];
  s.components[0]!.parts.push({ part: 1, transform: identity() });
  const shifted = identity();
  shifted[13] = 1000;
  s.components.push({ name: 'top', sources: [], properties: {}, parts: [], children: [
    { component: 0, transform: identity(), sources: [], properties: {} },
    { component: 0, transform: shifted, sources: [], properties: {} }] });
  s.roots[0]!.component = 2;
  numbered(s);
  const view = exportView(s, lines);
  const back = (await importGltf((await glb(s, view, { extras: true, compression: 'none', instancing: true }))
    .bytes)).scene;
  assert.deepEqual(viewDifferences({ scene: s, view: pruneView(view) }, { scene: back,
    view: exportView(back, lines) }), []);
  // The ids written for the subassembly's plates, held by each copy made again: the first copy's kept, the second's
  // given fresh ones above the counter (validate: no id held twice).
  assert.deepEqual(validate(back), []);
  const written = new Set([...sceneNodes(s)].map((n) => n.node.id));
  const ids = [...sceneNodes(back)].map((n) => n.node.id!);
  assert.deepEqual(ids.filter((x) => !written.has(x)).every((x) => x >= 5000), true);
  assert.ok(ids.some((x) => x >= 5000));
  // Every component placed somewhere: the asm's three children, made again, three components.
  const placed = new Set(back.roots.map((r) => r.component));
  for (const c of back.components) for (const ch of c.children) placed.add(ch.component);
  assert.deepEqual(back.components.map((_, i) => placed.has(i)), back.components.map(() => true));
  assert.equal(back.components.length, 5);
});

test('a foreign glTF with GPU instances: a placement per instance, at its transform after the node\'s', async () => {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const acc = (type: 'VEC3' | 'VEC4', a: Float32Array) => doc.createAccessor().setType(type).setArray(a as never)
    .setBuffer(buffer);
  const tri = doc.createMesh('tri').addPrimitive(doc.createPrimitive().setAttribute('POSITION',
    acc('VEC3', Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0))));
  const { EXTMeshGPUInstancing } = await import('@gltf-transform/extensions');
  const ext = doc.createExtension(EXTMeshGPUInstancing).setRequired(true);
  // Three instances, along x, under a node moved 5 along y (in metres, Y up, as glTF is).
  const node = doc.createNode('many').setMesh(tri).setTranslation([0, 5, 0]).setExtension('EXT_mesh_gpu_instancing',
    ext.createInstancedMesh().setAttribute('TRANSLATION', acc('VEC3', Float32Array.of(0, 0, 0, 10, 0, 0, 20, 0, 0)))
      .setAttribute('ROTATION', acc('VEC4', Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1))));
  doc.createScene('world').addChild(node);
  const { scene: s, diagnostics } = await importGltf(await new WebIO().registerExtensions([EXTMeshGPUInstancing])
    .writeBinary(doc));
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(validate(s), []);
  // Each instance's first corner in the world, millimetres and Z up: (10k, 0, 5) m -> (10000k, 0, 5000) mm.
  const view = exportView(s);
  const corners: number[][] = [];
  const walk = (n: ExportView['roots'][number], t: Float64Array) => {
    const w = Float64Array.from(multiply(t, n.transform));
    for (const p of n.parts) {
      const m = multiply(w, p.transform), pos = view.looks[p.look]!.mesh.positions!;
      corners.push([0, 1, 2].map((k) => Math.round(m[k]! * pos[0]! + m[4 + k]! * pos[1]! + m[8 + k]! * pos[2]! +
        m[12 + k]!)));
    }
    n.children.forEach((c) => walk(c, w));
  };
  view.roots.forEach((r) => walk(r, identity()));
  assert.deepEqual(corners, [[0, 0, 5000], [10000, 0, 5000], [20000, 0, 5000]]);
  assert.equal(s.parts.length, 1);
});

test('a .gltf without the .bin it names: an error, an empty scene', async () => {
  const s = scene();
  const sidecar = await gltfJson(s, exportView(s, lines), 'model.bin', { extras: true, compression: 'none' });
  const { scene: back, diagnostics } = await importGltf({ json: sidecar.json });
  assert.deepEqual(diagnostics.map((d) => [d.severity, d.code, d.data]),
    [['error', 'import.filesMissing', { files: ['model.bin'] }]]);
  assert.equal(back.parts.length, 0);
  assert.deepEqual(back.diagnostics, diagnostics);
});

test('without extras, `edges`, `curves` and `points` nodes are a part\'s lines only where our generator wrote the file',
  async () => {
    const s = scene();
    const { json, bin } = await gltfJson(s, exportView(s, lines), 'model.bin', { compression: 'none' });
    const parsed = JSON.parse(json) as { asset: { generator: string } };
    // (Whether the plate's faces have its edges, and which lines nodes became parts of their own.)
    const read = async (generator: string) => {
      const back = (await importGltf({ json: JSON.stringify({ ...parsed, asset: { ...parsed.asset, generator } }),
        resources: { 'model.bin': bin } })).scene;
      const refs = [...partInstances(back)].map((p) => placedName(back, p.ref));
      return { lines: back.parts.some((p) => p.meshesFromFile![0]!.indices.length > 0
        && !!p.meshesFromFile![0]!.edgePositions),
        named: ['edges', 'curves', 'points'].filter((n) => refs.includes(n)) };
    };
    assert.equal(parsed.asset.generator, 'kerne gltf-export');
    assert.deepEqual(await read('kerne gltf-export'), { lines: true, named: [] });
    assert.equal((await read('another writer')).lines, false);
    assert.notDeepEqual((await read('another writer')).named, []);
  });

test('our GLB without extras: each part node\'s `edges` child its mesh\'s edges, where they were', async () => {
  const s = scene();
  const view = exportView(s, lines);
  const back = (await importGltf((await glb(s, view, { compression: 'none' })).bytes)).scene;
  assert.deepEqual(validate(back), []);
  assert.ok(!back.components.some((c) => c.name === 'edges'));
  // The plate's one shared edge (its seam not written), a segment, in each of its two visible placements: the same
  // world corners as the file's own.
  const corners = (v: ExportView) => {
    const out: string[] = [];
    const walk = (n: ExportView['roots'][number], t: Float64Array) => {
      const w = Float64Array.from(multiply(t, n.transform));
      for (const p of n.parts) {
        if (!p.visible) continue;
        const m = multiply(w, p.transform), look = v.looks[p.look]!, pos = look.mesh.edgePositions;
        const written = (look.mesh.edges ?? []).filter((e) => e.kind === 'shared' || e.kind === 'free');
        for (const e of written) for (let k = e.start; k < e.start + e.count; k++) out.push([0, 1, 2]
          .map((r) => (m[r]! * pos![3 * k]! + m[4 + r]! * pos![3 * k + 1]! + m[8 + r]! * pos![3 * k + 2]! +
            m[12 + r]! + 0).toFixed(3).replace(/^-(0\.0+)$/, '$1')).join(','));
      }
      n.children.forEach((c) => walk(c, w));
    };
    v.roots.forEach((r) => walk(r, identity()));
    return out.sort();
  };
  const backView = exportView(back, lines);
  assert.equal(corners(backView).length, 4);
  assert.deepEqual(corners(backView), corners(pruneView(view, (p) => p.visible)));
});

/** A square (face 5) and a triangle (face 6) whose third corner is where its second is (another vertex). */
const degenerate = (): Scene => {
  const s: Scene = { unit: 'millimetre', materials: [], layers: [], overrides: [], properties: {}, diagnostics: [],
    components: [{ name: 'c', sources: [], properties: {}, parts: [{ part: 0, transform: identity() }],
      children: [] }],
    roots: [{ component: 0, transform: identity(), sources: [], properties: {} }],
    parts: [{ name: 'p', sources: [], properties: {}, origin: [0, 0, 0] }] };
  s.parts[0]!.meshForExport = { origin: [0, 0, 0],
    positions: Float32Array.of(0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 1, 0),
    indices: Uint32Array.of(0, 1, 2, 0, 2, 3, 0, 2, 4),
    faces: [{ source: 5, start: 0, count: 6 }, { source: 6, start: 6, count: 3 }] };
  return s;
};
const DROPPED = ['mesh.degenerate', { count: 1 }];
/** The triangles of each part's file mesh, and the info diagnostics' codes and data. */
const outcome = (s: Scene) => ({ triangles: s.parts.map((p) => p.meshesFromFile![0]!.indices.length / 3),
  info: s.diagnostics.filter((d) => d.severity === 'info').map((d) => [d.code, d.data]) });

test('triangles with two corners at one position dropped from the file\'s meshes, said; kept on request',
  async () => {
  const s = degenerate();
  for (const extras of [true, false]) {
    const { bytes } = await glb(s, exportView(s), { extras, compression: 'none' });
    assert.deepEqual(outcome((await importGltf(bytes)).scene), { triangles: [2], info: [DROPPED] });
    assert.deepEqual(outcome((await importGltf(bytes, { dropDegenerate: false })).scene),
      { triangles: [3], info: [] });
  }
});

/** The degenerate-triangle scene's part measured, as a backend leaves it. */
const measured = (): Scene => {
  const s = degenerate();
  s.parts[0]!.measures = { by: 'OCCT test', faces: new Map([[5, { area: 1, perimeter: 4, valid: true }],
    [6, { area: 0.25, perimeter: 2.5, valid: false, uses: 2 }]]) };
  return s;
};
const measuresOf = (s: Scene) => ({ measures: s.parts[0]!.measures });
const WRITTEN = { measures: { by: 'OCCT test', faces: new Map([[5, { area: 1, perimeter: 4, valid: true }],
  [6, { area: 0.25, perimeter: 2.5, valid: false, uses: 2 }]]) } };

test('our extras carry a part\'s measures back; without extras, none', async () => {
  const s = measured();
  for (const compression of ['none', 'draco', 'meshopt'] as const) for (const instancing of [false, true]) {
    const { bytes } = await glb(s, exportView(s), { extras: true, compression, instancing });
    assert.deepEqual(measuresOf((await importGltf(bytes)).scene), WRITTEN, `${compression} ${instancing}`);
  }
  const plain = (await importGltf((await glb(s, exportView(s), { compression: 'none' })).bytes)).scene.parts[0]!;
  assert.equal(plain.measures, undefined);
  // A part placed several times, written as one GPU-instanced node: its measures with it. (Every instance visible,
  // so the plate is instanced: three placements of one look.)
  const t = scene();
  t.overrides = [];
  t.parts[0]!.measures = WRITTEN.measures;
  const { bytes } = await glb(t, exportView(t), { extras: true, compression: 'none', instancing: true });
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer,
    bytes.byteOffset).getUint32(12, true)))) as { extensionsUsed?: string[] };
  assert.ok(json.extensionsUsed?.includes('EXT_mesh_gpu_instancing'));
  assert.deepEqual((await importGltf(bytes)).scene.parts.find((p) => p.name === 'plate')!.measures, WRITTEN.measures);
});

test('the model\'s sphere in the root\'s extras, read back as the file\'s; without extras from the meshes',
  async () => {
  const s = scene();
  s.bounds = { center: [1, 2, 3], radius: 9, from: 'meshes' };
  for (const compression of ['none', 'draco'] as const) {
    const { bytes } = await glb(s, exportView(s, lines), { extras: true, compression });
    assert.deepEqual((await importGltf(bytes)).scene.bounds, { center: [1, 2, 3], radius: 9, from: 'source' });
  }
  const plain = (await importGltf((await glb(s, exportView(s, lines), { compression: 'none' })).bytes)).scene;
  assert.equal(plain.bounds?.from, 'meshes');
  assert.ok(plain.parts.every((p) => p.meshesFromFile!.every((m) => m.box)));
});

test('file metadata: a foreign file\'s asset; ours, the source\'s with ours as container; the copyright always',
  async () => {
    const doc = new Document();
    doc.getRoot().getAsset().copyright = '(c) Them';
    doc.getRoot().getAsset().extras = { by: 'x' };
    doc.createScene('s');
    const io = new WebIO();
    const foreign = await importGltf(await io.writeBinary(doc));
    // (glTF-Transform writes its own generator.)
    assert.deepEqual(foreign.scene.properties, { format: 'glb', asset: { ...foreign.scene.properties.asset as object,
      copyright: '(c) Them', extras: { by: 'x' } } });
    assert.match(String((foreign.scene.properties.asset as Record<string, unknown>).generator), /glTF-Transform/);
    const embedded = await importGltf({ json: JSON.stringify({ asset: { version: '2.0', generator: 'g' } }) });
    assert.deepEqual(embedded.scene.properties, { format: 'gltf', asset: { version: '2.0', generator: 'g' } });

    const s = scene();
    s.properties = { format: 'step', author: 'Ann', authors: ['Ann'], container: { format: 'old' } };
    const view = exportView(s, lines);
    const ours = { format: 'glb', asset: { generator: 'kerne gltf-export', version: '2.0' } };
    const back = (await importGltf((await glb(s, view, { extras: true })).bytes)).scene;
    assert.deepEqual(back.properties, { format: 'step', author: 'Ann', authors: ['Ann'], container: ours });
    // Again: the source's still, its container this file.
    const again = (await importGltf((await glb(back, exportView(back, lines), { extras: true })).bytes)).scene;
    assert.deepEqual(again.properties, back.properties);
    // Without extras: the file's own, the standard field only (a source's copyright).
    assert.deepEqual((await importGltf((await glb(s, view, {})).bytes)).scene.properties, ours);
    const copied = (await importGltf((await glb(foreign.scene, exportView(foreign.scene), {})).bytes)).scene;
    assert.deepEqual(copied.properties.asset, { ...ours.asset, copyright: '(c) Them' });
  });

test('transforms: a mirror and an uneven scale made rigid (baked into copies), through glTF as they are; a shear in '
  + 'a scene not made rigid refused by the exporter', async () => {
  const diag = (x: number, y: number, z: number) => Float64Array.of(x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1);
  // (The shear tilts y towards x, keeping its length.)
  const shear = Float64Array.of(1, 0, 0, 0, 0.6, 0.8, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
  const variant = (left: Mat4) => {
    const s = scene();
    const occ = s.components[0]!.children[0]!;
    occ.transform = multiply(occ.transform, left);
    return s;
  };
  const cases = [['mirror', diag(-1, 1, 1)], ['uneven', diag(1, 3, 0.5)], ['both', diag(2, -1, 1)]] as const;
  for (const [what, m] of cases) {
    // (Rigid, as an importer gives every scene: the stretches in copies of the parts.)
    const s = variant(m);
    rigidPlacements(s);
    const { back, differences } = await roundTrip(s, { compression: 'none' });
    assert.deepEqual(back.diagnostics, [], what);
    assert.deepEqual(differences, [], what);
    const det = (t: Mat4) => t[0]! * (t[5]! * t[10]! - t[6]! * t[9]!) - t[4]! * (t[1]! * t[10]! - t[2]! * t[9]!)
      + t[8]! * (t[1]! * t[6]! - t[2]! * t[5]!);
    assert.ok([...partInstances(back.scene)].every((p) => Math.abs(det(p.transform) - 1) < 1e-9), what);
  }
  // A shear (or anything else not rigid) not made rigid: refused.
  assert.throws(() => exportView(variant(shear), lines),
    { name: 'NotRigidError', where: 'component 0 (asm), child 0' });
});

test('a glTF node matrix with a shear (glTF doesn\'t allow one): said, read without it', async () => {
  const node = (name: string | undefined, matrix: number[]) => ({ ...(name ? { name } : {}), matrix });
  const json = JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1, 2] }], nodes: [
    node('sheared', [1, 0, 0, 0, 0.6, 0.8, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), node(undefined, [1, 0, 0, 0, 0.6, 0.8, 0,
      0, 0, 0, 1, 0, 0, 0, 0, 1]), node('mirrored', [-1, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1])] });
  // As a .gltf, and as a GLB (its JSON chunk padded with spaces).
  const text = new TextEncoder().encode(json + ' '.repeat((4 - json.length % 4) % 4));
  const binary = new Uint8Array(20 + text.length);
  const v = new DataView(binary.buffer);
  v.setUint32(0, 0x46546c67, true);
  v.setUint32(4, 2, true);
  v.setUint32(8, binary.length, true);
  v.setUint32(12, text.length, true);
  v.setUint32(16, 0x4e4f534a, true);
  binary.set(text, 20);
  const glbRead = await importGltf(binary);
  const r = await importGltf({ json });
  const said = (x: typeof r) => x.diagnostics.map((d) => [d.severity, d.code, d.data]);
  assert.deepEqual(said(glbRead), said(r));
  assert.deepEqual(said(r).filter(([severity]) => severity !== 'info'), [
    ['warning', 'import.shearDropped', { node: 0, name: 'sheared' }], ['warning', 'import.shearDropped', { node: 1 }]]);
});

/**
 * Where visibly placed mesh vertices are in the world, to 1e-6 mm, once each, sorted (`k`: a factor every coordinate
 * is taken by). (Once each: a reader may split vertices between primitives.)
 */
/**
 * Two lists of world points (worldPoints') the same to `tol` (mm): each of each within it of one of the other (float32
 * meshes scaled at import round in their last bits).
 */
function samePoints(got: string[], want: string[], tol: number, what: string) {
  const pts = (xs: string[]) => xs.map((x) => x.split(' ').map(Number));
  const g = pts(got), w = pts(want);
  const near = (p: number[], q: number[]) => Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!) <= tol;
  for (const p of g) assert.ok(w.some((q) => near(p, q)), `${what}: ${p} got, not wanted`);
  for (const q of w) assert.ok(g.some((p) => near(p, q)), `${what}: ${q} wanted, not got`);
}
const worldPoints = (sc: Scene, k = 1) => [...new Set([...partInstances(sc)].flatMap((pi) => {
  const part = sc.parts[pi.part]!, mesh = part.meshForExport ?? part.meshesFromFile?.[0];
  if (!mesh || !pi.visible) return [];
  const m = pi.transform, o = mesh.origin, p = mesh.positions!, out: string[] = [];
  for (let v = 0; v < p.length; v += 3) {
    const x = p[v]! + o[0], y = p[v + 1]! + o[1], z = p[v + 2]! + o[2];
    out.push([m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
      m[2]! * x + m[6]! * y + m[10]! * z + m[14]!].map((c) => (Math.round(c * k * 1e6) / 1e6 + 0).toFixed(6))
      .join(' '));
  }
  return out;
}))].sort();

test('a unit other than metres: the top nodes turned into it; ours read back as written, others take it for metres',
  async () => {
  const s = scene();
  const want = worldPoints(s);
  for (const unit of [1, 25.4]) {
    for (const compression of ['none', 'draco'] as const) {
      const { bytes } = await glb(s, exportView(s), { unit, extras: true, compression });
      const got = worldPoints((await importGltf(bytes)).scene);
      if (compression === 'none') samePoints(got, want, 1e-4, `${unit}`);
      else {
        // (Draco quantizes positions, 14 bits over the plate's 25.4 mm: each point within 0.01 mm of one wanted.)
        const pts = (xs: string[]) => xs.map((x) => x.split(' ').map(Number));
        const w = pts(want);
        for (const p of pts(got)) {
          assert.ok(w.some((q) => Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!) < 0.01), `${unit}: ${p}`);
        }
        assert.ok(got.length >= w.length, `${unit} draco`);
      }
    }
    // Without our extras, read as any glTF is: in metres, so the model 1000 / unit times its size.
    const { bytes } = await glb(s, exportView(s), { unit, compression: 'none' });
    const plain = (await importGltf(bytes)).scene;
    samePoints(worldPoints(plain), worldPoints(s, 1000 / unit), 1e-4 * 1000 / unit, `${unit}`);
    const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer,
      bytes.byteOffset).getUint32(12, true)))) as { nodes: { matrix?: number[]; scale?: number[] }[];
      scenes: { nodes: number[] }[] };
    // The top node's scale: 1 / unit (a matrix's first column's length, else its TRS scale).
    const top = json.nodes[json.scenes[0]!.nodes[0]!]!;
    const scale = top.matrix ? Math.hypot(top.matrix[0]!, top.matrix[1]!, top.matrix[2]!) : top.scale?.[0] ?? 1;
    assert.ok(Math.abs(scale - 1 / unit) < 1e-7 / unit, `${unit}: ${JSON.stringify(top)}`);
  }
  // The default is metres: no fileUnit in our extras.
  const { bytes } = await glb(s, exportView(s), { extras: true, compression: 'none' });
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer,
    bytes.byteOffset).getUint32(12, true)))) as { scenes: { extras: Record<string, unknown> }[] };
  assert.equal(json.scenes[0]!.extras.fileUnit, undefined);
  await assert.rejects(glb(s, exportView(s), { unit: -1 }), RangeError);
});

/** The plate's export mesh with records: its mesh, as tessellateScene would have made it for manufacturing. */
function withRecords(s: Scene): Mesh {
  const r = emptyRecords([8, 7, 9], 25.4);
  r.triangles.set([1, 1, 1]), r.maxSurfaceDeflectionMillimeters.set([0.01, NaN, 0.02]);
  r.deflectionCheck.set([CHECK.measured, CHECK.unmeasured, CHECK.bounded]);
  const slot: Mesh = { ...s.parts[0]!.meshForExport!, provenance: 'tessellated', faceTriageRecords: r,
    facesFromFallback: [9], withheldFaces: [7], statedAccuracy: { chordal: 0.05 },
    tessParams: { primaryBackend: 'kerne', primaryBackendVersion: '1', target: 'manufacturing',
      deflectionLimitMillimeters: 0.1, surfaceAngleLimitDegrees: 20, edgeAngleLimitDegrees: 10,
      minTriCornerLimitDegrees: 0, keepFailingFaces: false } };
  s.parts[0]!.meshForExport = slot;
  return slot;
}

test('our glTF read back: each part\'s mesh a file mesh (no level, no slot), with the records its export mesh was '
  + 'written with', async () => {
  const s = scene();
  const slot = withRecords(s);
  const back = await importAsRead((await glb(s, exportView(s, lines), { extras: true, meshRecords: true,
    compression: 'none' })).bytes);
  assert.deepEqual(back.diagnostics, []);
  assert.deepEqual(validate(back.scene), []);
  const [plate, wire] = back.scene.parts;
  assert.deepEqual([plate!.meshesFromFile!.length, 'lods' in plate!, plate!.meshForExport], [1, false, undefined]);
  const m = plate!.meshesFromFile![0]!;
  // (Its records saying its normals are oct16: the import made them so.)
  assert.deepEqual([m.provenance, m.tessParams, m.faceTriageRecords, m.facesFromFallback, m.withheldFaces,
    m.statedAccuracy], ['file', { ...slot.tessParams, octNormals: true }, slot.faceTriageRecords, [9], [7],
  { chordal: 0.05 }]);
  // (The wire had no export mesh: a file mesh without records.)
  const w = wire!.meshesFromFile![0]!;
  assert.deepEqual(['lods' in wire!, w.provenance, w.tessParams, w.faceTriageRecords], [false, 'file', undefined,
    undefined]);
});

test('our glTF read back: records of another version, or not records, said and left out; the mesh kept', async () => {
  const s = scene();
  withRecords(s);
  const { json } = await gltfJson(s, exportView(s, lines), undefined, { extras: true, meshRecords: true,
    compression: 'none' });
  for (const [mesh, why] of [[(x: Record<string, unknown>) => ({ ...x, recordsVersion: RECORDS_VERSION - 1 }),
    'recordsVersion'], [() => 'records', 'format']] as const) {
    const j = JSON.parse(json) as { nodes: { extras?: Record<string, unknown> }[] };
    for (const n of j.nodes) if (n.extras?.mesh) n.extras.mesh = mesh(n.extras.mesh as Record<string, unknown>);
    const back = await importGltf({ json: JSON.stringify(j) });
    const said = back.diagnostics.filter((d) => hasCode(d, 'import.meshRecordsRefused'));
    assert.ok(said.length > 0, why);
    for (const d of said) assert.ok(hasCode(d, 'import.meshRecordsRefused') && d.data.why === why);
    const m = back.scene.parts[0]!.meshesFromFile![0]!;
    assert.deepEqual([m.provenance, m.tessParams, m.faceTriageRecords, m.indices.length], ['file', undefined,
      undefined, 9]);
  }
});

test('our glTF read back: the choice takes each part\'s file mesh, judging it by the records it came with',
  async () => {
  const s = scene();
  withRecords(s);
  const back = (await importAsRead((await glb(s, exportView(s, lines), { extras: true, meshRecords: true,
    compression: 'none' })).bytes)).scene;
  // At 0.008 mm: face 8 (0.01 mm) a warning, face 9 (0.02 mm) an error under manufacturing (past 2 x).
  const r = await chooseFileMeshes(back, { target: 'manufacturing', linearDeflection: 0.008, angularDeflection: 0.3,
    forExport: true });
  assert.deepEqual(back.parts.map((p) => p.meshForExport === p.meshesFromFile![0]), [true, true]);
  const said = r.diagnostics.map((d) => (hasCode(d, 'target.summary') ? [d.data.kept, d.data.errors] : d.code));
  assert.deepEqual(said, [[[9], [{ criterion: 'crit-distance', faces: [9] }]]]);
});

test('our glTF with extras but no records: read as ours (names, sources, measures), each part\'s mesh a file mesh '
  + 'without records, nothing said', async () => {
  const s = scene();
  withRecords(s);
  const back = await importAsRead((await glb(s, exportView(s, lines), { extras: true, compression: 'none' })).bytes);
  assert.deepEqual(back.diagnostics, []);
  assert.deepEqual(validate(back.scene), []);
  assert.deepEqual(back.scene.parts.map((p) => [p.name, p.sources]), s.parts.map((p) => [p.name, p.sources]));
  for (const p of back.scene.parts) {
    const m = p.meshesFromFile![0]!;
    assert.deepEqual([p.meshesFromFile!.length, m.provenance, m.tessParams, m.faceTriageRecords, m.withheldFaces,
      m.facesFromFallback], [1, 'file', undefined, undefined, undefined, undefined]);
  }
  // Its faces' ids as written (our extras), so a judge finds them on the model.
  const ids = (m: Mesh) => m.faces.map((f) => f.source).sort();
  assert.deepEqual(ids(back.scene.parts[0]!.meshesFromFile![0]!), ids(s.parts[0]!.meshForExport!));
});

test('other glTF (no extras): each part\'s mesh a file mesh, without records', async () => {
  const s = scene();
  withRecords(s);
  const back = await importAsRead((await glb(s, exportView(s, lines), { compression: 'none' })).bytes);
  assert.deepEqual(validate(back.scene), []);
  assert.ok(back.scene.parts.length > 0);
  for (const p of back.scene.parts) {
    assert.equal(p.meshesFromFile?.length, 1);
    const m = p.meshesFromFile![0]!;
    assert.deepEqual(['lods' in p, p.meshForExport, m.provenance, m.tessParams, m.faceTriageRecords], [false, undefined,
      'file', undefined, undefined]);
  }
});

test('a foreign glTF: a node\'s own mesh beside its children a file mesh too', async () => {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const acc = (type: 'VEC3' | 'SCALAR', a: Float32Array | Uint16Array) => doc.createAccessor().setType(type)
    .setArray(a as never).setBuffer(buffer);
  const pos = acc('VEC3', Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0));
  const tri = (name: string) => doc.createMesh(name).addPrimitive(doc.createPrimitive().setAttribute('POSITION', pos)
    .setIndices(acc('SCALAR', Uint16Array.of(0, 1, 2))));
  doc.createScene('world').addChild(doc.createNode('c').setMesh(tri('own'))
    .addChild(doc.createNode('d').setMesh(tri('child'))));
  const { scene: s } = await importAsRead(await new WebIO().writeBinary(doc));
  assert.deepEqual(validate(s), []);
  assert.equal(s.parts.length, 2);
  for (const p of s.parts) {
    assert.deepEqual([p.meshesFromFile?.length, 'lods' in p, p.meshesFromFile?.[0]!.provenance], [1, false, 'file']);
  }
});

test('our extras carry the scene\'s node ids and counter back as written; without extras, numbered afresh',
  async () => {
  const s = numbered(scene());
  // (Written plain, as Draco (its own path for faces) and with every placement of the plate instanced.)
  const all = numbered({ ...scene(), overrides: [] });
  for (const [x, o] of [[s, { compression: 'none', hidden: 'extension' }],
    [s, { compression: 'draco', hidden: 'extension' }],
    [all, { compression: 'none', instancing: true, hidden: 'extension' }]] as [Scene, GltfOptions][]) {
    const { back, differences } = await roundTrip(x, o, 0.01);
    assert.deepEqual([back.diagnostics, differences, validate(back.scene)], [[], [], []]);
    assert.deepEqual(idsOf(back.scene), idsOf(x), JSON.stringify(o));
  }
  // Without extras: the importer's own, from 1, the counter above them.
  const plain = (await importGltf((await glb(s, exportView(s, lines), {})).bytes)).scene;
  const ids = [...sceneNodes(plain)].map((n) => n.node.id!).sort((a, b) => a - b);
  assert.deepEqual([ids[0], plain.nextId], [1, ids.at(-1)! + 1]);
});

test('mesh ids: our extras carry a part\'s counter, so what the file holds without an id is numbered above it; '
  + 'without extras, faces from 1 and lines after them', async () => {
  const s = scene();
  // The plate a mesh-only part with a counter above its ids (faces 8, 7, 9, an edge 4; a seam, not written).
  s.parts[0]!.nextId = 40;
  const ours = (await importGltf((await glb(s, exportView(s, lines), { extras: true })).bytes)).scene;
  assert.deepEqual(validate(ours), []);
  const plate = (x: Scene) => x.parts.find((p) => p.name === 'plate')!;
  const ids = (x: Scene) => { const m = plate(x).meshesFromFile![0]!;
    return [m.faces.map((f) => f.source), m.edges!.map((e) => e.source), plate(x).nextId]; };
  // (Its faces in the order written, by material.) The counter as written, not the largest id's next.
  assert.deepEqual(ids(ours), [[8, 9, 7], [4], 40]);
  // The wire, without a counter: above its ids (a curve 9, a point 11).
  const wire = ours.parts.find((p) => p.name === 'wire')!;
  assert.deepEqual([wire.meshesFromFile![0]!.curves!.map((c) => c.source), wire.meshesFromFile![0]!.pointSources,
    wire.nextId], [[9], [11], 12]);
  // Without extras: the plate's faces its primitives (one per material: two), 1 and 2; its edge, lines our layout
  // reads as edges, none (nothing names it).
  const plain = (await importGltf((await glb(s, exportView(s, lines), {})).bytes)).scene;
  assert.deepEqual(validate(plain), []);
  assert.deepEqual(ids(plain), [[1, 2], [null], 3]);
});

test('a foreign glTF: which vertices are one point, by position once at import, apart where only a corner touches',
  async () => {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const acc = (type: 'VEC3' | 'SCALAR', a: Float32Array | Uint16Array) => doc.createAccessor().setType(type)
    .setArray(a as never).setBuffer(buffer);
  // Two unit squares, each its own four vertices, beside each other along x = 1 (vertices 1, 2 and 4, 7 at its ends);
  // a triangle whose corner 8 is at the first square's corner 3 but which shares no edge with it.
  const pos = acc('VEC3', Float32Array.of(0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 2, 0, 0, 2, 1, 0, 1, 1, 0,
    0, 1, 0, -1, 2, 0, 0, 2, 0));
  const ix = acc('SCALAR', Uint16Array.of(0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 8, 10, 9));
  doc.createScene('world').addChild(doc.createNode('n').setMesh(doc.createMesh('m')
    .addPrimitive(doc.createPrimitive().setAttribute('POSITION', pos).setIndices(ix))));
  const { scene: s } = await importAsRead(await new WebIO().writeBinary(doc));
  const m = s.parts[0]!.meshesFromFile![0]!;
  assert.deepEqual([m.splitOfBy, m.positions!.length / 3], ['position', 11]);
  assert.deepEqual(Array.from(m.splitOf!), [0, 1, 2, 3, 1, 5, 6, 2, 8, 9, 10]);
});

/**
 * The unit cube, each face its own 4 vertices wound outward, faces 1 to 6, each quad's triangles from its last corner
 * (so vertices are first used out of their order, and meshopt renumbers them); its classes the corners, by topology.
 */
function cubeMesh(): Mesh {
  const C = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
  const F = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  const corner = F.flat();
  return { origin: [0, 0, 0], positions: Float32Array.from(corner.flatMap((c) => C[c]!)),
    indices: Uint32Array.from(F.flatMap((_, f) => [4 * f + 3, 4 * f, 4 * f + 1, 4 * f + 3, 4 * f + 1, 4 * f + 2])),
    faces: F.map((_, f) => ({ source: f + 1, start: 6 * f, count: 6 })),
    splitOf: Uint32Array.from(corner, (c) => corner.indexOf(c)), splitOfBy: 'topology' };
}

test('EXT_mesh_manifold read back: the cube\'s classes by topology across its two primitives, ours and as anyone ' +
  'else\'s, uncompressed and with meshopt; an entry breaking the extension set aside, welded, said', async () => {
  // The cube (faces 4 to 6 in another colour: two primitives) placed at the root.
  const s: Scene = { unit: 'millimetre', components: [], roots: [], rootParts: [{ part: 0, transform: identity() }],
    parts: [{ name: 'cube', sources: [], properties: {}, origin: [0, 0, 0], material: 0,
      faceMaterials: [4, 5, 6].map((face) => ({ face, material: 1 })), meshForExport: cubeMesh() }],
    materials: [{ color: [1, 0, 0], opacity: 1, sources: [] }, { color: [0, 0, 1], opacity: 1, sources: [] }],
    layers: [], overrides: [], properties: {}, diagnostics: [] };
  /** The read mesh's classes: how, how many, and whether closed by them alone. */
  const classes = (m: Mesh) => {
    const reps = new Set(Array.from({ length: m.positions!.length / 3 }, (_, v) => m.splitOf?.[v] ?? v));
    // (Closed by the classes: every directed edge's reverse once.)
    const directed = new Map<string, number>();
    for (let t = 0; t < m.indices.length; t += 3) {
      for (let c = 0; c < 3; c++) {
        const a = m.splitOf?.[m.indices[t + c]!] ?? m.indices[t + c]!;
        const b = m.splitOf?.[m.indices[t + (c + 1) % 3]!] ?? m.indices[t + (c + 1) % 3]!;
        directed.set(`${a},${b}`, (directed.get(`${a},${b}`) ?? 0) + 1);
      }
    }
    const closed = [...directed].every(([k, n]) => n === 1 && directed.get(k.split(',').reverse().join()) === 1);
    // (Each class's representative its least vertex, every one at its position.)
    assert.deepEqual(checkSplitOf(fatMesh(m)), []);
    for (let v = 0; v < m.positions!.length / 3; v++) {
      const r = m.splitOf?.[v] ?? v;
      assert.deepEqual(Array.from(m.positions!.subarray(3 * v, 3 * v + 3)), Array.from(m.positions!.subarray(3 * r,
        3 * r + 3)));
    }
    return [m.splitOfBy, reps.size, closed];
  };
  for (const extras of [true, false]) {
    for (const compression of ['none', 'meshopt'] as const) {
      const what = `extras ${extras}, ${compression}`;
      const { bytes } = await glb(s, exportView(s), { extras, compression, manifold: true });
      const back = await importAsRead(bytes);
      assert.deepEqual(back.diagnostics.filter((d) => d.severity !== 'info'), [], what);
      const m = back.scene.parts[0]!.meshesFromFile![0]!;
      // (Read as two meshes' vertices, each primitive's copy of the shared accessor, one by the shared source.)
      assert.deepEqual(classes(m), ['topology', 8, true], what);
      // Its faces sharing the corners' vertices (none a split of another, no merges): one by the shared accessor.
      const c = cubeMesh();
      const welded = { ...s, parts: [{ ...s.parts[0]!, meshForExport: { ...c, splitOf: undefined,
        indices: Uint32Array.from(c.indices, (v) => c.splitOf![v]!) } }] };
      const w = await importAsRead((await glb(welded, exportView(welded), { extras, compression, manifold: true }))
        .bytes);
      assert.deepEqual(classes(w.scene.parts[0]!.meshesFromFile![0]!).filter((x) => typeof x !== 'number'),
        ['topology', true], what);
      // Without the extension: by position.
      const plain = await importAsRead((await glb(s, exportView(s), { extras, compression })).bytes);
      assert.equal(plain.scene.parts[0]!.meshesFromFile![0]!.splitOfBy, 'position', what);
    }
  }
  // An entry broken: a merge to a vertex at another position, a merge to a vertex past the end, merge indices
  // without values. Set aside, the mesh welded by position, said.
  const out = await gltfJson(s, exportView(s), 'x.bin', { compression: 'none', manifold: true });
  type J = { meshes: { extensions: { EXT_mesh_manifold: { mergeIndices: number; mergeValues: number } } }[];
    accessors: { count: number; bufferView: number; byteOffset?: number }[]; bufferViews: { byteOffset?: number }[] };
  const breakIt = async (change: (j: J, bin: Uint8Array) => void) => {
    const j = JSON.parse(out.json) as J, bin = out.bin.slice();
    change(j, bin);
    const r = await importAsRead({ json: j, resources: { 'x.bin': bin } });
    return [r.diagnostics.filter((d) => hasCode(d, 'import.manifoldIgnored')).map((d) => d.data),
      r.scene.parts[0]!.meshesFromFile![0]!.splitOfBy];
  };
  const values = (j: J, bin: Uint8Array) => {
    const a = j.accessors[j.meshes[0]!.extensions.EXT_mesh_manifold.mergeValues]!;
    return new Uint32Array(bin.buffer, bin.byteOffset + (j.bufferViews[a.bufferView]!.byteOffset ?? 0)
      + (a.byteOffset ?? 0), a.count);
  };
  assert.deepEqual(await breakIt((j, bin) => { const v = values(j, bin); v[0] = v[0] === 0 ? 1 : 0; }),
    [[{ mesh: 0, why: 'positions' }], 'position']);
  assert.deepEqual(await breakIt((j, bin) => { values(j, bin)[0] = 1000; }), [[{ mesh: 0, why: 'range' }], 'position']);
  assert.deepEqual(await breakIt((j) => { delete (j.meshes[0]!.extensions.EXT_mesh_manifold as { mergeValues?: number })
    .mergeValues; }), [[{ mesh: 0, why: 'layout' }], 'position']);
});
