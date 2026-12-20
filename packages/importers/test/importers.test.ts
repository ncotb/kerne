import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportView, identity, type Mat4, type Mesh, type Scene } from '@ncotb/cad-scene';
import { threemf } from '@ncotb/3mf-export';
import { glb, gltfJson } from '@ncotb/gltf-export';
import { obj } from '@ncotb/obj-export';
import { exportStep } from '@ncotb/step-export';
import { stl } from '@ncotb/stl-export';
import { formatOf, importModel, INPUT_FORMAT_NAMES, INPUT_FORMATS, type InputFormat, resourcesNamed }
  from '../src/index.ts';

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

const translation = (x: number, y: number, z: number): Mat4 => {
  const m = identity();
  m[12] = x; m[13] = y; m[14] = z;
  return m;
};

/**
 * A closed tetrahedron (one face of four triangles, the part's corners (0..1) along each axis), red, placed at
 * (10, 0, 0) in an assembly 'asm'.
 */
function scene(): Scene {
  const mesh: Mesh = { origin: [0, 0, 0], positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1),
    indices: Uint32Array.of(0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3), faces: [{ source: 5, start: 0, count: 12 }] };
  return {
    unit: 'millimetre',
    components: [{ name: 'asm', sources: [], properties: {}, children: [], parts: [
      { part: 0, transform: translation(10, 0, 0) }] }],
    roots: [{ component: 0, transform: identity(), sources: [], properties: {} }],
    parts: [{ name: 'tet', sources: [], properties: {}, origin: [0, 0, 0], meshForExport: mesh, material: 0 }],
    materials: [{ name: 'red', color: [1, 0, 0], opacity: 1, sources: [] }],
    layers: [], overrides: [], properties: {}, diagnostics: [],
  };
}

/** The scene's placed triangles: their world corners, rounded to 1e-4 and sorted, so formats compare alike. */
function placedTriangles(s: Scene): string[] {
  const out: string[] = [];
  const walk = (parts: { part: number; transform: Mat4 }[], t: Mat4) => {
    for (const r of parts) {
      const p = s.parts[r.part]!, m = p.meshForExport ?? p.meshesFromFile?.[0];
      if (!m) continue;
      const w = mul(t, r.transform);
      for (let k = 0; k < m.indices.length; k += 3) {
        const c = [0, 1, 2].map((j) => {
          const v = 3 * m.indices[k + j]!;
          const x = m.positions[v]! + m.origin[0], y = m.positions[v + 1]! + m.origin[1];
          const z = m.positions[v + 2]! + m.origin[2];
          return [0, 1, 2].map((i) => (Math.round(1e4 * (w[i]! * x + w[4 + i]! * y + w[8 + i]! * z + w[12 + i]!))
            / 1e4) + 0).join(',');
        }).sort();
        out.push(c.join(' '));
      }
    }
  };
  const node = (c: number, t: Mat4) => {
    const comp = s.components[c]!;
    walk(comp.parts, t);
    for (const ch of comp.children) node(ch.component, mul(t, ch.transform));
  };
  walk(s.rootParts ?? [], identity());
  for (const r of s.roots) node(r.component, r.transform);
  return out.sort();
}
function mul(a: Mat4, b: Mat4): Mat4 {
  const o = new Float64Array(16);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
    let x = 0;
    for (let k = 0; k < 4; k++) x += a[4 * k + i]! * b[4 * j + k]!;
    o[4 * j + i] = x;
  }
  return o;
}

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
