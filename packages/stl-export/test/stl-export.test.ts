import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportView, identity, type Mat4, type Mesh, NotRigidError, type Scene } from '@ncotb/cad-scene';
import { importStl } from '@ncotb/stl-import';
import { STL_HEADER, stl, stlAsync } from '../src/index.ts';

const translation = (x: number, y: number, z: number): Mat4 => {
  const m = identity();
  m[12] = x; m[13] = y; m[14] = z;
  return m;
};
/** 90 deg about z, then a translation: (x, y, z) -> (-y + tx, x, z). */
const turn = (tx: number): Mat4 => Float64Array.of(0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, tx, 0, 0, 1);

/** A right triangle in the z = 0 plane, legs 1 along x and y, its origin (2, 0, 0): its positions are relative. */
const tri = (): Mesh => ({ origin: [2, 0, 0], positions: Float32Array.of(-2, 0, 0, -1, 0, 0, -2, 1, 0),
  indices: Uint32Array.of(0, 1, 2), faces: [{ source: 1, start: 0, count: 3 }] });

/**
 * Part 0 the triangle, a root part at (0, 0, 5); a component placing it at (10, 0, 0), turned at (20, 0, 0), and
 * hidden at (30, 0, 0).
 */
function scene(): Scene {
  const part = (name: string) => ({ name, sources: [], properties: {}, origin: [2, 0, 0] as [number, number, number],
    meshForExport: tri() });
  return {
    unit: 'millimetre',
    components: [{ name: 'asm', sources: [], properties: {}, children: [], parts: [
      { part: 0, transform: translation(10, 0, 0) }, { part: 0, transform: turn(20) },
      { part: 0, transform: translation(30, 0, 0), visible: false }] }],
    roots: [{ component: 0, transform: identity(), sources: [], properties: {} }],
    rootParts: [{ part: 0, transform: translation(0, 0, 5) }],
    parts: [part('t')], materials: [], layers: [], overrides: [], properties: {}, diagnostics: [],
  };
}

// The triangle's corners in the part's coordinates: (0, 0, 0), (1, 0, 0), (0, 1, 0); placed:
const ROOT = [[0, 0, 5], [1, 0, 5], [0, 1, 5]];
const LEFT = [[10, 0, 0], [11, 0, 0], [10, 1, 0]];
const TURNED = [[20, 0, 0], [20, 1, 0], [19, 0, 0]];
const HIDDEN = [[30, 0, 0], [31, 0, 0], [30, 1, 0]];

const bytes = (chunks: Uint8Array[]) => {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
};

/** A binary STL's header text, count, and each facet's normal and corners. */
function readBinary(b: Uint8Array) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const count = v.getUint32(80, true);
  const facets = [];
  for (let f = 0; f < count; f++) {
    const at = 84 + 50 * f, g = (k: number) => v.getFloat32(at + 4 * k, true);
    facets.push({ normal: [g(0), g(1), g(2)], corners: [[g(3), g(4), g(5)], [g(6), g(7), g(8)], [g(9), g(10), g(11)]],
      attribute: v.getUint16(at + 48, true) });
  }
  return { header: b.subarray(0, 80), count, facets, size: b.length };
}

test('binary: every visible placement in world coordinates, a facet normal each, the header and count', () => {
  const s = scene();
  const r = stl(s, exportView(s));
  assert.deepEqual(r.diagnostics.map((d) => [d.code, d.data]), [['export.hiddenLeftOut', { count: 1, format: 'STL' }]]);
  const b = readBinary(bytes(r.chunks));
  assert.equal(b.size, 84 + 50 * 3);
  const header = new Uint8Array(80);
  header.set(new TextEncoder().encode('kerne stl-export'));
  assert.deepEqual(b.header, header);
  assert.equal(STL_HEADER, 'kerne stl-export');
  assert.deepEqual(b.facets.map((f) => f.corners), [ROOT, LEFT, TURNED]);
  assert.deepEqual(b.facets.map((f) => f.normal), [[0, 0, 1], [0, 0, 1], [0, 0, 1]]);
  assert.deepEqual(b.facets.map((f) => f.attribute), [0, 0, 0]);
});

test('hidden kept; unit divides; a facet without area has a zero normal', () => {
  const s = scene();
  s.parts[0]!.meshForExport!.indices = Uint32Array.of(0, 1, 2, 0, 1, 1);
  const r = stl(s, exportView(s), { hidden: 'keep', unit: 10 });
  assert.deepEqual(r.diagnostics, []);
  const b = readBinary(bytes(r.chunks));
  const tenth = (t: number[][]) => t.map((p) => p.map((x) => Math.fround(x / 10)));
  const degenerate = (t: number[][]) => tenth([t[0]!, t[1]!, t[1]!]);
  assert.deepEqual(b.facets.map((f) => f.corners), [tenth(ROOT), degenerate(ROOT), tenth(LEFT), degenerate(LEFT),
    tenth(TURNED), degenerate(TURNED), tenth(HIDDEN), degenerate(HIDDEN)]);
  assert.deepEqual(b.facets.map((f) => f.normal.join()), ['0,0,1', '0,0,0', '0,0,1', '0,0,0', '0,0,1', '0,0,0',
    '0,0,1', '0,0,0']);
  assert.throws(() => stl(s, exportView(s), { unit: 0 }), RangeError);
  assert.throws(() => stl(s, exportView(s), { unit: NaN }), RangeError);
});

test('ASCII: one solid named by the option, numbers as their shortest float32 text', () => {
  const s = scene();
  s.rootParts![0]!.transform = translation(0.1, 0, 0);
  const r = stl(s, exportView(s), { encoding: 'ascii', name: 'two\nlines' });
  const text = new TextDecoder().decode(bytes(r.chunks));
  const facet = (t: number[][]) => 'facet normal 0 0 1\nouter loop\n'
    + t.map((p) => `vertex ${p.join(' ')}\n`).join('') + 'endloop\nendfacet\n';
  assert.equal(text, 'solid two lines\n' + facet([[0.1, 0, 0], [1.1, 0, 0], [0.1, 1, 0]]) + facet(LEFT)
    + facet(TURNED) + 'endsolid two lines\n');
});

test('read back by stl-import: the same triangles, binary and ASCII', () => {
  const s = scene();
  for (const encoding of ['binary', 'ascii'] as const) {
    const back = importStl(bytes(stl(s, exportView(s), { encoding }).chunks)).scene;
    const m = back.parts[0]!.meshesFromFile![0]!;
    const got: number[][][] = [];
    for (let t = 0; t < m.indices.length; t += 3) {
      got.push([0, 1, 2].map((k) => [0, 1, 2].map((j) => m.positions![3 * m.indices[t + k]! + j]! + m.origin[j]!)));
    }
    assert.deepEqual(got, [ROOT, LEFT, TURNED], encoding);
  }
});

test('pieces: many facets split into pieces, the same bytes as one; async the same', async () => {
  const s = scene();
  const n = (1 << 15) + 5;
  const positions = new Float32Array(9 * n), indices = new Uint32Array(3 * n);
  for (let t = 0; t < n; t++) {
    positions.set([t, 0, 0, t + 1, 0, 0, t, 1, 0], 9 * t);
    indices.set([3 * t, 3 * t + 1, 3 * t + 2], 3 * t);
  }
  s.parts[0]!.meshForExport = { origin: [0, 0, 0], positions, indices, faces: [{ source: 1, start: 0, count: 3 * n }] };
  s.components = [];
  s.roots = [];
  for (const encoding of ['binary', 'ascii'] as const) {
    const r = stl(s, exportView(s), { encoding });
    // Header or solid line, two pieces of facets, and (ASCII) the end.
    assert.equal(r.chunks.length, encoding === 'binary' ? 3 : 4);
    const a = await stlAsync(s, exportView(s), async () => {}, { encoding });
    assert.deepEqual(bytes(a.chunks), bytes(r.chunks));
  }
  const b = readBinary(bytes(stl(s, exportView(s)).chunks));
  assert.equal(b.count, n);
  // (The root part's placement lifts it to z = 5.)
  assert.deepEqual(b.facets[n - 1]!.corners, [[n - 1, 0, 5], [n, 0, 5], [n - 1, 1, 5]]);
});

test('not rigid: refused', () => {
  const s = scene();
  s.rootParts![0]!.transform = Float64Array.of(2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
  assert.throws(() => stl(s, { looks: [], parts: [], roots: [] }), NotRigidError);
});

test('nested placements compose; a normal\'s -0 written as 0; an infinite unit refused', () => {
  const s = scene();
  s.rootParts = [];
  // asm at (0, 0, 100) holds sub turned at (1000, 0, 0), which places the triangle at (10, 0, 0) in its own frame.
  s.components = [
    { name: 'asm', sources: [], properties: {}, parts: [],
      children: [{ component: 1, transform: turn(1000), sources: [], properties: {} }] },
    { name: 'sub', sources: [], properties: {}, children: [], parts: [{ part: 0, transform: translation(10, 0, 0) }] },
  ];
  s.roots = [{ component: 0, transform: translation(0, 0, 100), sources: [], properties: {} }];
  const b = readBinary(bytes(stl(s, exportView(s)).chunks));
  // (x, y, z) -> turn: (-y + 1000, x, z), then z + 100; the triangle's corners first moved by (10, 0, 0).
  assert.deepEqual(b.facets.map((f) => f.corners), [[[1000, 10, 100], [1000, 11, 100], [999, 10, 100]]]);
  // A triangle whose normal's x is computed as -0: (0, 0, 0), (1, -1, 0), (1, 0, 0).
  s.parts[0]!.meshForExport = { origin: [0, 0, 0], positions: Float32Array.of(0, 0, 0, 1, -1, 0, 1, 0, 0),
    indices: Uint32Array.of(0, 1, 2), faces: [{ source: 1, start: 0, count: 3 }] };
  s.components[1]!.parts[0]!.transform = identity();
  s.components[0]!.children[0]!.transform = identity();
  s.roots[0]!.transform = identity();
  assert.deepEqual(readBinary(bytes(stl(s, exportView(s)).chunks)).facets.map((f) => f.normal), [[0, 0, 1]]);
  assert.throws(() => stl(s, exportView(s), { unit: Infinity }), RangeError);
});
