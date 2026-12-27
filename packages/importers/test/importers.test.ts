import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportView, fatMesh, floatNormals, floatPositions, type Scene, thinMesh } from '@ncotb/cad-scene';
import { threemf } from '@ncotb/3mf-export';
import { glb, gltfJson } from '@ncotb/gltf-export';
import { obj } from '@ncotb/obj-export';
import { exportStep } from '@ncotb/step-export';
import { stl } from '@ncotb/stl-export';
import { DEFAULT_IMPORT_CHOICES, formatOf, importModel, INPUT_FORMAT_NAMES, INPUT_FORMATS, type InputFormat,
  resourcesNamed, withImportChoices } from '../src/index.ts';
import { placedTriangles, scene } from './placed.ts';

const text = (s: string) => new TextEncoder().encode(s);
const join = (chunks: Iterable<Uint8Array>) => {
  const list = [...chunks], out = new Uint8Array(list.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of list) { out.set(c, at); at += c.length; }
  return out;
};

test('formatOf: each format by its extensions, in any case; none for others, a dot in a directory, or none', () => {
  const want: [string, InputFormat | undefined][] = [['a.stp', 'step'], ['A.STEP', 'step'], ['x.p21', 'step'],
    ['m.stpZ', 'step'],
    ['m.glb', 'glb'], ['dir/m.gltf', 'gltf'], ['m.3mf', '3mf'], ['m.Stl', 'stl'], ['m.OBJ', 'obj'],
    ['m.json', undefined], ['m', undefined], ['dir.stl/m', undefined], ['dir.obj\\m', undefined], ['.', undefined]];
  assert.deepEqual(want.map(([n]) => [n, formatOf(n)]), want);
  assert.deepEqual(INPUT_FORMAT_NAMES, ['step', 'glb', 'gltf', '3mf', 'stl', 'obj']);
  // Every extension one format's; B-reps STEP's only; files beside it .gltf's and OBJ's.
  const all = INPUT_FORMAT_NAMES.flatMap((f) => INPUT_FORMATS[f].extensions);
  assert.equal(new Set(all).size, all.length);
  assert.deepEqual(INPUT_FORMAT_NAMES.filter((f) => INPUT_FORMATS[f].brep), ['step']);
  assert.deepEqual(INPUT_FORMAT_NAMES.filter((f) => INPUT_FORMATS[f].resources), ['gltf', 'obj']);
  assert.deepEqual(INPUT_FORMAT_NAMES.filter((f) => INPUT_FORMATS[f].creases), ['3mf', 'stl', 'obj']);
});

test('resourcesNamed: a .gltf\'s buffers by URI (not data URIs), each once; an OBJ\'s MTL files; none otherwise',
  () => {
  const gltf = JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri: 'a.bin', byteLength: 1 },
    { uri: 'data:application/octet-stream;base64,AA==', byteLength: 1 }, { byteLength: 1 }, { uri: 'a.bin' },
    { uri: 'sub/b%20c.bin' }], images: [{ uri: 'tex.png' }] });
  assert.deepEqual(resourcesNamed('gltf', text(gltf)), ['a.bin', 'sub/b%20c.bin']);
  for (const bad of ['not json', 'null', '{"buffers":3}', '{"buffers":[null,{"uri":4}]}']) {
    assert.deepEqual(resourcesNamed('gltf', text(bad)), [], bad);
  }
  assert.deepEqual(resourcesNamed('obj', text('mtllib a.mtl\nv 0 0 0\nmtllib a.mtl b.mtl\n')), ['a.mtl', 'b.mtl']);
  for (const f of ['step', 'glb', '3mf', 'stl'] as const) {
    assert.deepEqual(resourcesNamed(f, text('mtllib a.mtl')), []);
  }
});

test('importModel: each format\'s file, written by its exporter, read back by its importer: the same placed '
  + 'triangles in millimetres, Z up', async () => {
  const s = scene(), view = exportView(s);
  const want = placedTriangles(s);
  assert.equal(want.length, 4);
  const files: Record<InputFormat, { bytes: Uint8Array; resources?: Record<string, Uint8Array> }> = {
    step: { bytes: join(exportStep(s, { meshes: true }).chunks) },
    glb: { bytes: (await glb(s, view, { compression: 'none' })).bytes },
    gltf: await (async () => {
      const r = await gltfJson(s, view, 'm.bin', { compression: 'none' });
      return { bytes: text(r.json), resources: { 'm.bin': r.bin! } };
    })(),
    '3mf': { bytes: join(threemf(s, view).chunks) },
    stl: { bytes: join(stl(s, view).chunks) },
    obj: (() => {
      const r = obj(s, view, { mtl: 'm.mtl' });
      return { bytes: join(r.chunks), resources: { 'm.mtl': r.mtl! } };
    })(),
  };
  for (const format of INPUT_FORMAT_NAMES) {
    const f = files[format];
    // (What the host reads beside the file: what resourcesNamed says.)
    assert.deepEqual(resourcesNamed(format, f.bytes).sort(), Object.keys(f.resources ?? {}).sort(), format);
    const back = await importModel({ format, ...f, name: 'model' });
    assert.deepEqual(back.diagnostics.filter((d) => d.severity === 'error').map((d) => d.code), [], format);
    assert.deepEqual(placedTriangles(back), want, format);
  }
});

test('importModel: a thin part (positions on the grid, oct16 normals, 16-bit indices) written by each exporter, '
  + 'read back: its plain equivalent\'s placed triangles; glTF\'s primitives share one position and normal accessor, '
  + 'its indices 16 bits', async () => {
  const s = scene(), plain = s.parts[0]!.meshForExport!;
  // (Two faces of two materials, each vertex a unit normal away from the centroid.)
  const normals = new Float32Array(12);
  for (let v = 0; v < 4; v++) {
    const d = [0, 1, 2].map((i) => plain.positions![3 * v + i]! - 0.25), l = Math.hypot(d[0]!, d[1]!, d[2]!);
    for (let i = 0; i < 3; i++) normals[3 * v + i] = d[i]! / l;
  }
  const thin = thinMesh({ ...plain, normals, faces: [{ source: 5, start: 0, count: 6 }, { source: 6, start: 6,
    count: 6 }] }, { quantizeWithin: 1 });
  assert.ok(thin.quantizedPositions && !thin.positions && thin.octNormals && !thin.normals);
  assert.ok(thin.indices instanceof Uint16Array);
  const withMesh = (m: typeof thin): Scene => ({ ...s, parts: [{ ...s.parts[0]!, meshForExport: m,
    faceMaterials: [{ face: 6, material: 1 }] }],
  materials: [...s.materials, { name: 'blue', color: [0, 0, 1], opacity: 1, sources: [] }] });
  const t = withMesh(thin), view = exportView(t);
  const want = placedTriangles(withMesh(fatMesh(thin)));
  assert.equal(want.length, 4);
  const gltf = await gltfJson(t, view, 'm.bin', { compression: 'none' });
  const files: Record<InputFormat, { bytes: Uint8Array; resources?: Record<string, Uint8Array> }> = {
    step: { bytes: join(exportStep(t, { meshes: true }).chunks) },
    glb: { bytes: (await glb(t, view, { compression: 'none' })).bytes },
    gltf: { bytes: text(gltf.json), resources: { 'm.bin': gltf.bin! } },
    '3mf': { bytes: join(threemf(t, view).chunks) },
    stl: { bytes: join(stl(t, view).chunks) },
    obj: (() => {
      const r = obj(t, view, { mtl: 'm.mtl' });
      return { bytes: join(r.chunks), resources: { 'm.mtl': r.mtl! } };
    })(),
  };
  for (const format of INPUT_FORMAT_NAMES) {
    const back = await importModel({ format, ...files[format], name: 'model' });
    assert.deepEqual(back.diagnostics.filter((d) => d.severity === 'error').map((d) => d.code), [], format);
    assert.deepEqual(placedTriangles(back), want, format);
  }
  const json = JSON.parse(gltf.json) as { meshes: { primitives: { attributes: Record<string, number>;
    indices: number }[] }[]; accessors: { componentType: number }[] };
  const prims = json.meshes.flatMap((m) => m.primitives);
  assert.equal(prims.length, 2);
  assert.equal(new Set(prims.map((p) => p.attributes.POSITION)).size, 1);
  assert.equal(new Set(prims.map((p) => p.attributes.NORMAL)).size, 1);
  // (5123: UNSIGNED_SHORT.)
  assert.deepEqual(prims.map((p) => json.accessors[p.indices]!.componentType), [5123, 5123]);
});

test('importModel: every importer\'s file meshes thin as read: 16-bit indices, oct16 normals unless the octNormals '
  + 'choice is false (within 0.65 degrees of the floats), positions and triangles as read either way', async () => {
  const s = scene(), plain = s.parts[0]!.meshForExport!;
  // (Each vertex a unit normal away from the centroid, so the formats that carry normals have them to write.)
  const normals = new Float32Array(12);
  for (let v = 0; v < 4; v++) {
    const d = [0, 1, 2].map((i) => plain.positions![3 * v + i]! - 0.25), l = Math.hypot(d[0]!, d[1]!, d[2]!);
    for (let i = 0; i < 3; i++) normals[3 * v + i] = d[i]! / l;
  }
  const n = { ...s, parts: [{ ...s.parts[0]!, meshForExport: { ...plain, normals } }] }, view = exportView(n);
  const gltf = await gltfJson(n, view, 'm.bin', { compression: 'none' });
  const files: Record<InputFormat, { bytes: Uint8Array; resources?: Record<string, Uint8Array> }> = {
    step: { bytes: join(exportStep(n, { meshes: true }).chunks) },
    glb: { bytes: (await glb(n, view, { compression: 'none' })).bytes },
    gltf: { bytes: text(gltf.json), resources: { 'm.bin': gltf.bin! } },
    '3mf': { bytes: join(threemf(n, view).chunks) },
    stl: { bytes: join(stl(n, view).chunks) },
    obj: (() => {
      const r = obj(n, view, { mtl: 'm.mtl' });
      return { bytes: join(r.chunks), resources: { 'm.mtl': r.mtl! } };
    })(),
  };
  const meshes = (sc: Scene) => sc.parts.flatMap((p) => p.meshesFromFile ?? []);
  for (const format of INPUT_FORMAT_NAMES) {
    const input = { format, ...files[format], name: 'model' };
    // The default (no options), and the choice made false.
    const thin = meshes(await importModel(input)), fat = meshes(await importModel(input,
      withImportChoices({ octNormals: false })));
    assert.ok(thin.length > 0 && thin.length === fat.length, format);
    for (let k = 0; k < thin.length; k++) {
      const a = thin[k]!, b = fat[k]!;
      assert.ok(a.indices instanceof Uint16Array && b.indices instanceof Uint16Array, format);
      assert.deepEqual(a.indices, b.indices, format);
      assert.deepEqual(floatPositions(a), floatPositions(b), format);
      assert.ok(a.octNormals && !a.normals, format);
      assert.ok(b.normals instanceof Float32Array && !b.octNormals, format);
      const na = floatNormals(a)!, nb = b.normals;
      assert.equal(na.length, nb.length, format);
      for (let i = 0; i < nb.length; i += 3) {
        const dot = na[i]! * nb[i]! + na[i + 1]! * nb[i + 1]! + na[i + 2]! * nb[i + 2]!;
        const la = Math.hypot(na[i]!, na[i + 1]!, na[i + 2]!), lb = Math.hypot(nb[i]!, nb[i + 1]!, nb[i + 2]!);
        assert.ok(Math.acos(Math.min(1, dot / (la * lb))) <= 0.65 * Math.PI / 180, format);
      }
    }
  }
});

test('importModel: the name given names STL\'s part and OBJ\'s root; each importer\'s options reach it', async () => {
  const s = scene(), view = exportView(s);
  const st = join(stl(s, view).chunks), ob = join(obj(s, view).chunks);
  assert.equal((await importModel({ format: 'stl', bytes: st, name: 'model' })).parts[0]!.name, 'model');
  assert.equal((await importModel({ format: 'stl', bytes: st })).parts[0]!.name, 'stl');
  const o = await importModel({ format: 'obj', bytes: ob, name: 'model' });
  assert.equal(o.components[0]!.name, 'model');
  // STL's unit, OBJ's unit and axes: the same file read otherwise.
  const st2 = await importModel({ format: 'stl', bytes: st }, { stl: { unit: 2 } });
  assert.equal(st2.sourceUnit, 2);
  const o2 = await importModel({ format: 'obj', bytes: ob }, { obj: { unit: 1, up: 'z' } });
  assert.deepEqual([o2.sourceUnit, o2.fileAxes], [1, undefined]);
  // The OBJ's MTL missing: said, as obj-import says it; given, the colour read.
  assert.ok(o.diagnostics.some((d) => d.code === 'import.filesMissing'));
  const withMtl = await importModel({ format: 'obj', bytes: ob, resources: { 'model.mtl': obj(s, view).mtl! } });
  assert.deepEqual(withMtl.materials.map((m) => m.color), [[1, 0, 0]]);
  // A 3MF's crease angle, glTF's dropDegenerate: options that change nothing here, passed without error.
  await importModel({ format: '3mf', bytes: join(threemf(s, view).chunks) }, { '3mf': { creaseAngle: 0.1 } });
});

test('withImportChoices: each choice in the options of the formats it applies to, the rest kept; none given, none set',
  () => {
  const base = { step: { encoding: 'utf-8' as const }, stl: { unit: 2 } };
  assert.deepEqual(withImportChoices({ dropDegenerate: false, octNormals: false, repairNestedEdges: false,
    creaseAngle: 90 }, base), {
    step: { encoding: 'utf-8', dropDegenerate: false, octNormals: false, repairNestedEdges: false },
    gltf: { dropDegenerate: false, octNormals: false },
    '3mf': { dropDegenerate: false, octNormals: false, creaseAngle: Math.PI / 2 },
    stl: { unit: 2, dropDegenerate: false, octNormals: false, creaseAngle: Math.PI / 2 },
    obj: { dropDegenerate: false, octNormals: false, creaseAngle: Math.PI / 2 } });
  // One choice alone: in every format's options, nothing else set.
  assert.deepEqual(withImportChoices({ octNormals: true }), { step: { octNormals: true }, gltf: { octNormals: true },
    '3mf': { octNormals: true }, stl: { octNormals: true }, obj: { octNormals: true } });
  assert.deepEqual(withImportChoices({}, base), { ...base, gltf: {}, '3mf': {}, obj: {} });
  assert.deepEqual(DEFAULT_IMPORT_CHOICES, { dropDegenerate: true, octNormals: true, repairNestedEdges: true,
    creaseAngle: 30 });
  for (const a of [-1, 181, NaN]) assert.throws(() => withImportChoices({ creaseAngle: a }), RangeError);
  for (const a of [0, 180]) withImportChoices({ creaseAngle: a });
});

test('withImportChoices through importModel: an STL\'s degenerate facet kept or dropped, its fold sharp or smooth',
  async () => {
  // Two facets folded 90 degrees along x = 0..1 (shared corners (0,0,0) and (1,0,0)), and one with two corners at one
  // position.
  const facet = (a: number[], b: number[], c: number[]) => `facet normal 0 0 0\nouter loop\n${
    [a, b, c].map((p) => `vertex ${p.join(' ')}\n`).join('')}endloop\nendfacet\n`;
  const bytes = text(`solid s\n${facet([0, 0, 0], [1, 0, 0], [0, 1, 0])}${facet([1, 0, 0], [0, 0, 0], [0, 0, 1])}${
    facet([2, 0, 0], [2, 0, 0], [3, 1, 0])}endsolid s\n`);
  const read = async (c: Parameters<typeof withImportChoices>[0]) => {
    const p = (await importModel({ format: 'stl', bytes }, withImportChoices(c))).parts[0]!;
    const m = p.meshesFromFile![0]!;
    return [m.indices.length / 3, new Set(m.indices).size];
  };
  // Kept: 3 facets.
  const [kept] = await read({ dropDegenerate: false });
  assert.equal(kept, 3);
  // Dropped (the default), the fold sharp at 30 degrees: its two shared corners a vertex each side, 6 used.
  assert.deepEqual(await read({}), [2, 6]);
  assert.deepEqual(await read({ creaseAngle: 30 }), [2, 6]);
  // Smooth at 100 degrees: the shared corners one vertex each, 4 used.
  assert.deepEqual(await read({ creaseAngle: 100 }), [2, 4]);
});
