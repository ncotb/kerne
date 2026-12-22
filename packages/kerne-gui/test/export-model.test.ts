import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Scene } from '@ncotb/cad-scene';
import { DEFAULT_EXPORT, type ExportRequest } from '../src/export-formats.ts';
import { exportModel, withExportMeshes } from '../src/export-model.ts';
import { shownEdits } from '../src/export-shown.ts';
import { NodeModel } from '../src/model.ts';
import { SceneGraph } from '../src/scene-graph.ts';
import { plate, scene, wire } from './fixtures.ts';

/** The fixture with its meshes as the parts' export meshes, as the model worker sets them to export. */
function meshed(): Scene {
  const s = scene();
  s.parts[0]!.meshForExport = plate();
  s.parts[1]!.meshForExport = wire();
  return s;
}
const ask = (o: Partial<ExportRequest>): ExportRequest => ({ ...DEFAULT_EXPORT, name: 'model', ...o });
const bytes = (chunks: (string | Uint8Array)[]) => Buffer.concat(chunks.map((c) => typeof c === 'string'
  ? Buffer.from(c) : Buffer.from(c)));

test('exportModel: each format, as kerne-cli convert writes it', async () => {
  const glb = await exportModel(meshed(), ask({ format: 'glb', compression: 'none' }));
  assert.equal(bytes(glb.chunks).subarray(0, 4).toString(), 'glTF');
  const embedded = await exportModel(meshed(), ask({ format: 'gltf', compression: 'none' }));
  const json = JSON.parse(bytes(embedded.chunks).toString());
  assert.ok(json.buffers[0].uri.startsWith('data:application/octet-stream;base64,') && !embedded.bin);
  const beside = await exportModel(meshed(), ask({ format: 'gltf', compression: 'none', embed: false,
    bin: 'model.bin' }));
  assert.equal(JSON.parse(bytes(beside.chunks).toString()).buffers[0].uri, 'model.bin');
  assert.ok(beside.bin && beside.bin.length > 0);
  const mf = await exportModel(meshed(), ask({ format: '3mf' }));
  assert.equal(bytes(mf.chunks).subarray(0, 2).toString(), 'PK');
  // Edges and curves only when asked: the glTF file's line primitives (mode 1).
  const lines = (r: { meshes: { primitives: { mode?: number }[] }[] }) => r.meshes.flatMap((m) => m.primitives)
    .filter((p) => p.mode === 1).length;
  const withLines = JSON.parse(bytes((await exportModel(meshed(), ask({ format: 'gltf', compression: 'none',
    edges: true, curves: true }))).chunks).toString());
  assert.ok(lines(withLines) > lines(json) && lines(json) === 0);
});

test('exportModel: STL (binary or ASCII, millimetres) and OBJ (its MTL beside it, named as asked; Y up and metres by '
  + 'default), as kerne-cli convert writes them', async () => {
  const text = (c: (string | Uint8Array)[]) => bytes(c).toString('latin1');
  const binary = await exportModel(meshed(), ask({ format: 'stl' }));
  const b = bytes(binary.chunks);
  // (Binary: an 80-byte header, the count, 50 bytes a facet.)
  assert.equal(b.subarray(0, 16).toString(), 'kerne stl-export');
  assert.equal(b.length, 84 + 50 * b.readUInt32LE(80));
  assert.ok(b.readUInt32LE(80) > 0 && !binary.bin);
  const ascii = text((await exportModel(meshed(), ask({ format: 'stl', stlEncoding: 'ascii' }))).chunks);
  assert.match(ascii, /^solid model\n/);
  assert.equal((ascii.match(/\bfacet normal\b/g) ?? []).length, b.readUInt32LE(80));
  const o = await exportModel(meshed(), ask({ format: 'obj', mtl: 'parts.mtl' }));
  const objText = text(o.chunks);
  assert.match(objText, /^mtllib parts\.mtl$/m);
  assert.ok(o.bin && /^newmtl /m.test(Buffer.from(o.bin).toString()));
  // (Y up: the scene's z the file's y; metres: a thousandth of the millimetres.)
  const zUp = text((await exportModel(meshed(), ask({ format: 'obj', objUp: 'z', unit: 'mm' }))).chunks);
  const vs = (t: string) => [...t.matchAll(/^v (\S+) (\S+) (\S+)/gm)].map((m) => m.slice(1, 4).map(Number));
  const [y, z] = [vs(objText), vs(zUp)];
  assert.ok(y.length === z.length && y.length > 0);
  y.forEach((p, i) => {
    const q = z[i]!;
    assert.ok(Math.abs(p[0]! * 1000 - q[0]!) < 1e-3 && Math.abs(p[1]! * 1000 - q[2]!) < 1e-3 &&
      Math.abs(-p[2]! * 1000 - q[1]!) < 1e-3, `${p} against ${q}`);
  });
});

test("exportModel: the viewer's hiding applied when asked, else the scene's", async () => {
  const s = meshed();
  const graph = new SceneGraph(s, 'model');
  graph.addMesh(0, plate());
  const model = new NodeModel(graph.root, graph);
  model.setHidden([model.nodes.find((n) => n.kind === 'part' && n.name === 'plate')!.id], true);
  // (glTF with Keep hidden instances writes them hidden, KHR_node_visibility; else they're left out.)
  const hidden = async (o: Partial<ExportRequest>) => (bytes((await exportModel(s, ask({ format: 'gltf',
    compression: 'none', keepHidden: true, ...o }))).chunks).toString().match(/"visible":false/g) ?? []).length;
  const plain = await hidden({});
  assert.equal(await hidden({ shown: shownEdits(s, model, graph) }), plain + 1);
  const size = async (o: Partial<ExportRequest>) => bytes((await exportModel(s, ask({ format: 'glb',
    compression: 'none', ...o }))).chunks).length;
  assert.ok(await size({ shown: shownEdits(s, model, graph) }) < await size({}));
});

test('exportModel: paused as it goes (the model worker\'s heartbeat), the same files', async () => {
  for (const format of ['glb', 'gltf', '3mf', 'step'] as const) {
    const plain = await exportModel(meshed(), ask({ format, compression: 'none' }));
    const paused = await exportModel(meshed(), ask({ format, compression: 'none' }), {}, async () => {});
    assert.deepEqual(bytes(paused.chunks), bytes(plain.chunks), format);
  }
});

test('exportModel: STEP, its B-rep models (empty here), the meshes beside them by option, the viewer\'s hiding',
  async () => {
    const step = async (o: Partial<ExportRequest>) => bytes((await exportModel(meshed(), ask({ format: 'step',
      ...o }))).chunks).toString();
    const plain = await step({});
    assert.match(plain, /^ISO-10303-21;/);
    assert.match(plain, /FILE_SCHEMA\(\('AP242_/);
    assert.match(plain, /FILE_NAME\('model'/);
    assert.doesNotMatch(plain, /TRIANGULATED_FACE/);
    assert.match(await step({ stepMeshes: true }), /TRIANGULATED_FACE/);
    // AP214: no meshes even if asked.
    const ap214 = await step({ stepSchema: 'ap214', stepMeshes: true });
    assert.match(ap214, /FILE_SCHEMA\(\('AUTOMOTIVE_DESIGN/);
    assert.doesNotMatch(ap214, /TRIANGULATED_FACE/);
    // The viewer's hiding: the plate hidden (an INVISIBILITY).
    const s = meshed();
    const graph = new SceneGraph(s, 'model');
    graph.addMesh(0, plate());
    const model = new NodeModel(graph.root, graph);
    model.setHidden([model.nodes.find((n) => n.kind === 'part' && n.name === 'plate')!.id], true);
    const shown = bytes((await exportModel(s, ask({ format: 'step', shown: shownEdits(s, model, graph) })))
      .chunks).toString();
    // (The fixture hides something already: more is hidden.)
    const hidden = (t: string) => (/INVISIBILITY\(\(([^)]*)\)\)/.exec(t)?.[1]?.split(',').length ?? 0);
    assert.ok(hidden(shown) > hidden(plain), `${hidden(shown)} against ${hidden(plain)}`);
  });

// (A mesh's records written are its own: the plate's, made all by the fallback.)
test('exportModel: mesh records only when asked, and in glTF and 3MF only with our extras, in STEP only with its '
  + 'meshes (AP242)', async () => {
  const s = meshed();
  s.parts[0]!.meshForExport = { ...plate(), facesFromFallback: 'all' };
  const { unzipSync, strFromU8 } = await import('fflate');
  const text = async (o: Partial<ExportRequest>) => {
    // (3MF: the plate, an open mesh, written as a surface.)
    const c = (await exportModel(s, ask({ compression: 'none', surfaces: true, ...o }))).chunks;
    if (o.format !== '3mf') return bytes(c).toString('latin1');
    return Object.values(unzipSync(new Uint8Array(bytes(c)))).map((f) => strFromU8(f)).join('');
  };
  // (glTF and 3MF: our extras' `mesh`, its recordsVersion; STEP: the attribute's name.)
  const has = (t: string) => /recordsVersion|kerne mesh records/.test(t);
  for (const format of ['gltf', '3mf'] as const) {
    assert.ok(has(await text({ format, extras: true, meshRecords: true })), format);
    assert.ok(!has(await text({ format, extras: true })), `${format}: not asked`);
    assert.ok(!has(await text({ format, meshRecords: true })), `${format}: without extras`);
  }
  assert.ok(has(await text({ format: 'step', stepMeshes: true, meshRecords: true })));
  assert.ok(!has(await text({ format: 'step', stepMeshes: true })), 'STEP: not asked');
  assert.ok(!has(await text({ format: 'step', meshRecords: true })), 'STEP: without meshes');
  assert.ok(!has(await text({ format: 'step', stepSchema: 'ap214', stepMeshes: true, meshRecords: true })), 'AP214');
  // (The export's target with STEP's meshes, where a meshing is given: one not a target refused.)
  await assert.rejects(exportModel(s, ask({ format: 'step', stepMeshes: true, meshing: { target: 'nowhere' } as
    unknown as ExportRequest['meshing'] })), TypeError);
});

test('exportModel: the unit asked for reaches every exporter, the format\'s default without it', async () => {
  const s = meshed();
  s.sourceUnit = 25.4;
  const text = async (o: Partial<ExportRequest>) => bytes((await exportModel(s, ask(o))).chunks).toString('latin1');
  // STEP: the source's by default (inches), else the one asked for.
  assert.match(await text({ format: 'step' }), /CONVERSION_BASED_UNIT\('INCH'/);
  assert.match(await text({ format: 'step', unit: 'ft' }), /CONVERSION_BASED_UNIT\('FOOT'/);
  assert.match(await text({ format: 'step', unit: 'mm' }), /SI_UNIT\(\.MILLI\.,\.METRE\.\)/);
  // 3MF: the model's unit attribute; glTF: the top node's scale.
  const { unzipSync, strFromU8 } = await import('fflate');
  const model = async (o: Partial<ExportRequest>) => strFromU8(unzipSync((await exportModel(s,
    ask({ format: '3mf', ...o }))).chunks.reduce((a: Buffer, c) => Buffer.concat([a, Buffer.from(c)]),
    Buffer.alloc(0)))['3D/3dmodel.model']!);
  assert.match(await model({}), /<model unit="inch"/);
  assert.match(await model({ unit: 'm' }), /<model unit="meter"/);
  // (glTF: metres by default, its top node scaling by 1 / unit.)
  const scale = async (o: Partial<ExportRequest>) => {
    const g = bytes((await exportModel(s, ask({ format: 'glb', compression: 'none', ...o }))).chunks);
    const json = JSON.parse(g.subarray(20, 20 + g.readUInt32LE(12)).toString()) as
      { nodes: { matrix?: number[]; scale?: number[] }[]; scenes: { nodes: number[] }[] };
    const top = json.nodes[json.scenes[0]!.nodes[0]!]!;
    return top.matrix ? Math.hypot(top.matrix[0]!, top.matrix[1]!, top.matrix[2]!) : top.scale?.[0] ?? 1;
  };
  assert.ok(Math.abs(await scale({ unit: 'cm' }) - 0.1) < 1e-7);
  assert.ok(Math.abs(await scale({}) - 1e-3) < 1e-10);
});

// A node exported alone (a node's Export..., the dialog's Sub-tree): only it and what's beneath it, in its own frame,
// with the look it has in the whole model (asm/sub's override: the red at half opacity); a path naming nothing fails.
test('exportModel: a sub-tree alone, in its own frame, its look kept', async () => {
  const gltf = async (o: Partial<ExportRequest>) => JSON.parse(bytes((await exportModel(meshed(), ask({
    format: 'gltf', compression: 'none', ...o }))).chunks).toString()) as { nodes: { name?: string;
      matrix?: number[]; translation?: number[]; children?: number[]; mesh?: number }[];
    scenes: { nodes: number[] }[]; materials: { pbrMetallicRoughness: { baseColorFactor: number[] } }[] };
  const whole = await gltf({}), sub = await gltf({ subtree: 'asm/sub' });
  // (glTF's top nodes carry the frame, millimetres, Z up, to metres, Y up: the sub-tree's root one, its translation
  // none, where the whole model's asm is moved 5 mm up, 0.005 m along y.)
  const tops = (g: typeof sub) => g.scenes[0]!.nodes.map((k) => g.nodes[k]!);
  const moved = (n: { matrix?: number[]; translation?: number[] }) => n.matrix?.slice(12, 15) ?? n.translation
    ?? [0, 0, 0];
  assert.deepEqual(tops(sub).map((n) => [n.name, moved(n)]), [['sub', [0, 0, 0]]]);
  assert.deepEqual(tops(whole).map((n) => [n.name, moved(n).map((x) => Math.round(x * 1e6) / 1e6)]),
    [['asm', [0, 0.005, 0]]]);
  assert.ok(sub.nodes.length < whole.nodes.length);
  assert.ok(sub.nodes.every((n) => n.name !== 'left' && n.name !== 'hidden'));
  assert.deepEqual(sub.materials.map((m) => m.pbrMetallicRoughness.baseColorFactor[3]), [0.5]);
  await assert.rejects(exportModel(meshed(), ask({ format: 'glb', subtree: 'asm/nowhere' })), Error);
});

test('withExportMeshes: each part\'s export mesh the one given it (none given: none) while writing, every '
  + 'one cleared after, a failed write too', async () => {
  const s = scene(), given = plate();
  // (One left from before: not the export's.)
  s.parts[1]!.meshForExport = plate();
  const seen = await withExportMeshes(s, new Map([[0, given]]), async () => s.parts.map((p) => p.meshForExport));
  assert.equal(seen[0], given);
  assert.equal(seen[1], undefined);
  assert.ok(s.parts.every((p) => !('meshForExport' in p)));
  await assert.rejects(withExportMeshes(s, new Map(), async () => { throw new RangeError('x'); }), RangeError);
  assert.ok(s.parts.every((p) => !('meshForExport' in p)));
});

test('exportMeshingOf: the viewer\'s meshing, the format\'s target (as kerne-cli convert\'s: glTF rendering, 3MF and '
  + 'STEP manufacturing); writesMeshes: all but STEP without meshes', async () => {
  const { exportMeshingOf, writesMeshes, EXPORT_MESHING } = await import('../src/export-formats.ts');
  const { defaultSettings } = await import('../src/tessellation.ts');
  const s = { ...defaultSettings('fine'), target: 'analysis' as const, minAngle: 12 };
  const glb = exportMeshingOf(s, 'glb');
  assert.deepEqual(Object.keys(glb).sort(), [...EXPORT_MESHING].sort());
  assert.deepEqual({ ...glb, target: s.target }, Object.fromEntries(EXPORT_MESHING.map((k) => [k, s[k]])));
  assert.deepEqual(['glb', 'gltf', '3mf', 'step'].map((f) => exportMeshingOf(s, f as 'glb').target),
    ['rendering', 'rendering', 'manufacturing', 'manufacturing']);
  assert.ok(writesMeshes({ format: 'glb', stepMeshes: false, stepSchema: 'ap242' }));
  assert.ok(writesMeshes({ format: '3mf', stepMeshes: false, stepSchema: 'ap214' }));
  assert.ok(writesMeshes({ format: 'step', stepMeshes: true, stepSchema: 'ap242' }));
  assert.ok(!writesMeshes({ format: 'step', stepMeshes: false, stepSchema: 'ap242' }));
  assert.ok(!writesMeshes({ format: 'step', stepMeshes: true, stepSchema: 'ap214' }));
});
