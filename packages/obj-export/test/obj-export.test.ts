import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportView, identity, type Mat4, type Mesh, NotRigidError, type Scene } from '@ncotb/cad-scene';
import { importObj } from '@ncotb/obj-import';
import { DEFAULT_UNIT, obj, OBJ_HEADER, objAsync } from '../src/index.ts';

const translation = (x: number, y: number, z: number): Mat4 => {
  const m = identity();
  m[12] = x; m[13] = y; m[14] = z;
  return m;
};
/** 90 deg about z, then a translation: (x, y, z) -> (-y + tx, x, z). */
const turn = (tx: number): Mat4 => Float64Array.of(0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, tx, 0, 0, 1);

/**
 * Two faces of a unit square in the z = 0 plane (face 7 the lower right triangle, face 8 the upper left), its origin
 * (2, 0, 0): its positions are relative; normals +z. With `lines`, an edge (shared, 3 points), a seam edge and a
 * curve (2 points), and a point.
 */
const square = (lines = false): Mesh => ({ origin: [2, 0, 0],
  positions: Float32Array.of(-2, 0, 0, -1, 0, 0, -1, 1, 0, -2, 1, 0),
  normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1),
  indices: Uint32Array.of(0, 1, 2, 0, 2, 3),
  faces: [{ source: 7, start: 0, count: 3 }, { source: 8, start: 3, count: 3 }],
  ...lines ? {
    edgePositions: Float32Array.of(-2, 0, 0, -1.5, 0, 0, -1, 0, 0, -2, 0, 0, -2, 1, 0),
    edges: [{ source: 11, start: 0, count: 3, kind: 'shared' as const }, { source: 12, start: 3, count: 2,
      kind: 'seam' as const }],
    curvePositions: Float32Array.of(-2, 0, 1, -1, 0, 1), curves: [{ source: 21, start: 0, count: 2 }],
    points: Float32Array.of(-2, 0, 2), pointSources: [31],
  } : {},
});

/**
 * Part 0 the square, a root part named 'root' at (0, 0, 5); a component placing it as 'left' at (10, 0, 0), turned
 * at (20, 0, 0) (its name the part's, 'sq'), and hidden at (30, 0, 0). Face 8 red (material 0, "Red paint"),
 * face 7 the part's default, which the root placement makes blue and half transparent (material 1, no name).
 */
function scene(lines = false): Scene {
  return {
    unit: 'millimetre',
    components: [{ name: 'asm', sources: [], properties: {}, children: [], parts: [
      { part: 0, transform: translation(10, 0, 0), name: 'left' }, { part: 0, transform: turn(20) },
      { part: 0, transform: translation(30, 0, 0), visible: false }] }],
    roots: [{ component: 0, transform: identity(), sources: [], properties: {} }],
    rootParts: [{ part: 0, transform: translation(0, 0, 5), name: 'root', material: 1 }],
    parts: [{ name: 'sq', sources: [], properties: {}, origin: [2, 0, 0], meshForExport: square(lines),
      faceMaterials: [{ face: 8, material: 0 }] }],
    materials: [{ name: 'Red paint', color: [1, 0, 0], opacity: 1, sources: [] },
      { color: [0, 0, 0.5], opacity: 0.5, sources: [] }],
    layers: [], overrides: [], properties: {}, diagnostics: [],
  };
}

const text = (chunks: Uint8Array[]) => chunks.map((c) => new TextDecoder().decode(c)).join('');
const lines = (s: string) => s.split('\n').filter((l) => l);

test('an object per placement by its own name, a group per face, usemtl by material, world coordinates; the MTL',
  () => {
  const s = scene();
  const r = obj(s, exportView(s), { unit: 1, up: 'z', mtl: 'm.mtl' });
  assert.deepEqual(r.diagnostics.map((d) => [d.code, d.data]), [['export.hiddenLeftOut', { count: 1, format: 'OBJ' }]]);
  assert.equal(OBJ_HEADER, '# kerne obj-export');
  // The square's corners: (0, 0), (1, 0), (1, 1), (0, 1); its triangles 1 2 3 and 1 3 4 of each object's vertices.
  const v = (pts: number[][]) => pts.map((p) => `v ${p.join(' ')}`);
  const vn = Array(4).fill('vn 0 0 1');
  const f = (b: number) => [`f ${b + 1}//${b + 1} ${b + 2}//${b + 2} ${b + 3}//${b + 3}`,
    `f ${b + 1}//${b + 1} ${b + 3}//${b + 3} ${b + 4}//${b + 4}`];
  assert.deepEqual(lines(text(r.chunks)), ['# kerne obj-export', 'mtllib m.mtl',
    'o root', ...v([[0, 0, 5], [1, 0, 5], [1, 1, 5], [0, 1, 5]]), ...vn,
    'g face_7', 'usemtl material_1', f(0)[0], 'g face_8', 'usemtl Red_paint_0', f(0)[1],
    'o left', ...v([[10, 0, 0], [11, 0, 0], [11, 1, 0], [10, 1, 0]]), ...vn,
    'g face_7', 'usemtl default', f(4)[0], 'g face_8', 'usemtl Red_paint_0', f(4)[1],
    'o sq', ...v([[20, 0, 0], [20, 1, 0], [19, 1, 0], [19, 0, 0]]), ...vn,
    'g face_7', 'usemtl default', f(8)[0], 'g face_8', 'usemtl Red_paint_0', f(8)[1]]);
  assert.deepEqual(lines(new TextDecoder().decode(r.mtl)), ['# kerne obj-export',
    'newmtl material_1', 'Kd 0 0 0.5', 'd 0.5', 'newmtl Red_paint_0', 'Kd 1 0 0', 'd 1',
    'newmtl default', 'Kd 0.8 0.8 0.8', 'd 1']);
});

test('by default metres and Y up, as obj-import reads it back: the same corners, names and colours', () => {
  const s = scene();
  const r = obj(s, exportView(s), { hidden: 'keep' });
  assert.equal(DEFAULT_UNIT, 1000);
  const body = lines(text(r.chunks));
  // (x, y, z) mm -> (x, z, -y) m.
  assert.deepEqual(body.slice(3, 7), ['v 0 0.005 0', 'v 0.001 0.005 0', 'v 0.001 0.005 -0.001', 'v 0 0.005 -0.001']);
  assert.deepEqual(body.slice(7, 8), ['vn 0 1 0']);
  assert.equal(body[1], 'mtllib model.mtl');
  const back = importObj(r.chunks.length === 1 ? r.chunks[0]! : new TextEncoder().encode(text(r.chunks)),
    { resources: { 'model.mtl': r.mtl! } });
  assert.deepEqual(back.diagnostics, []);
  const sc = back.scene;
  assert.deepEqual(sc.parts.map((p) => p.name), ['root', 'left', 'sq', 'sq']);
  // Each part's corners in the scene again (millimetres, Z up), placed by the root's turn.
  const corners = sc.parts.map((p) => {
    const m = p.meshesFromFile![0]!, out: number[][] = [];
    const t = sc.roots[0]!.transform;
    for (let k = 0; k < m.positions!.length; k += 3) {
      const x = m.positions![k]! + p.origin[0], y = m.positions![k + 1]! + p.origin[1];
      const z = m.positions![k + 2]! + p.origin[2];
      out.push([0, 1, 2].map((j) => Math.round(1e3 * (t[j]! * x + t[4 + j]! * y + t[8 + j]! * z + t[12 + j]!)) / 1e3));
    }
    return out.map((c) => c.join(',')).sort().join(' ');
  });
  assert.deepEqual(corners, ['0,0,5 0,1,5 1,0,5 1,1,5', '10,0,0 10,1,0 11,0,0 11,1,0',
    '19,0,0 19,1,0 20,0,0 20,1,0', '30,0,0 30,1,0 31,0,0 31,1,0']);
  // Two faces a part, by group and material; the colours read back.
  assert.deepEqual(sc.parts.map((p) => p.meshesFromFile![0]!.faces.length), [2, 2, 2, 2]);
  assert.deepEqual(sc.materials.map((m) => [m.color, m.opacity]).sort(), [[[0, 0, 0.5], 0.5], [[0.8, 0.8, 0.8], 1],
    [[1, 0, 0], 1]].sort());
});

test('edges of the kinds asked, curves and points, as l and p under their groups, only where the view keeps them',
  () => {
  const s = scene(true);
  s.rootParts = [];
  s.components[0]!.parts = [{ part: 0, transform: translation(10, 0, 0) }];
  const plain = lines(text(obj(s, exportView(s), { unit: 1, up: 'z' }).chunks));
  assert.ok(!plain.some((l) => /^[lp] |^g (edges|curves|points)$/.test(l)));
  const all = lines(text(obj(s, exportView(s, { edges: true, curves: true }), { unit: 1, up: 'z' }).chunks));
  const tail = all.slice(all.indexOf('g edges'));
  // The square's 4 vertices first; then the edges' 5 (the seam's among them, unused), the curve's 2, the point.
  assert.deepEqual(tail, ['g edges', 'v 10 0 0', 'v 10.5 0 0', 'v 11 0 0', 'v 10 0 0', 'v 10 1 0', 'l 5 6 7',
    'g curves', 'v 10 0 1', 'v 11 0 1', 'l 10 11', 'g points', 'v 10 0 2', 'p 12']);
  const seams = lines(text(obj(s, exportView(s, { edges: true }), { unit: 1, up: 'z', edgeKinds: ['seam'] }).chunks));
  assert.deepEqual(seams.slice(seams.indexOf('g edges')).filter((l) => l.startsWith('l')), ['l 8 9']);
  // Back: the edges and the curve as curves, the point a point.
  const back = importObj(new TextEncoder().encode(all.join('\n')), { unit: 1, up: 'z' }).scene.parts[0]!;
  const m = back.meshesFromFile![0]!;
  assert.deepEqual([m.curves?.length, m.points?.length], [2, 3]);
});

test('a polyline past LINE_POINTS continues in another l from its last point; pieces; hidden kept; no faces, no MTL',
  async () => {
  const s = scene(true);
  s.rootParts = [];
  s.components[0]!.parts = [{ part: 0, transform: identity() }];
  const n = 40000, pos = new Float32Array(3 * n);
  for (let k = 0; k < n; k++) pos[3 * k] = k;
  const mesh = s.parts[0]!.meshForExport!;
  mesh.indices = new Uint32Array(0);
  mesh.faces = [];
  mesh.curvePositions = pos;
  mesh.curves = [{ source: 1, start: 0, count: n }, { source: 2, start: 0, count: 1 }];
  delete mesh.points;
  delete mesh.pointSources;
  const r = obj(s, exportView(s, { curves: true }), { unit: 1, up: 'z' });
  assert.equal(r.mtl, undefined);
  const all = lines(text(r.chunks));
  assert.ok(!all.includes('mtllib model.mtl'));
  const ls = all.filter((l) => l.startsWith('l '));
  // Lines of 4096 points, each from the last's last point, the rest in the last (9 x 4095 + 3145 = 40000); the
  // one-point curve no line.
  assert.deepEqual(ls.map((l) => l.split(' ').length - 1), [...Array(9).fill(4096), 3145]);
  for (let k = 1; k < ls.length; k++) assert.equal(ls[k]!.split(' ')[1], ls[k - 1]!.split(' ').at(-1));
  assert.equal(ls.at(-1)!.split(' ').at(-1), String(n));
  // (The header, then pieces of 32768 elements: 80000 here.)
  assert.ok(r.chunks.length >= 3, 'written in pieces');
  // The same bytes paced; the hidden placement kept.
  const v = exportView(s, { curves: true });
  const a = await objAsync(s, v, async () => {}, { unit: 1, up: 'z' });
  assert.deepEqual(text(a.chunks), text(r.chunks));
  const h = scene();
  assert.equal(lines(text(obj(h, exportView(h), { hidden: 'keep' }).chunks)).filter((l) => l.startsWith('o ')).length,
    4);
});

test('the unit must be a positive length; a scene that isn\'t rigid refused', () => {
  const s = scene();
  for (const unit of [0, -1, Infinity, NaN]) {
    assert.throws(() => obj(s, exportView(s), { unit }), RangeError);
  }
  const v = exportView(s);
  s.components[0]!.parts[0]!.transform = Float64Array.of(2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
  assert.throws(() => obj(s, v), NotRigidError);
});

test('usemtl only where the material changes, across objects too; normals turned with their placement', () => {
  const s = scene();
  delete s.parts[0]!.faceMaterials;
  s.rootParts = [];
  s.parts[0]!.meshForExport!.normals = Float32Array.of(1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0);
  const all = lines(text(obj(s, exportView(s), { unit: 1, up: 'z' }).chunks));
  assert.deepEqual(all.filter((l) => l.startsWith('usemtl')), ['usemtl default']);
  // 'left' unturned, 'sq' turned 90 deg about z: (1, 0, 0) -> (0, 1, 0).
  assert.deepEqual([...new Set(all.filter((l) => l.startsWith('vn')))], ['vn 1 0 0', 'vn 0 1 0']);
  // A curve set of one-point curves only: no group, no line.
  const c = scene(true);
  c.parts[0]!.meshForExport!.curves = [{ source: 1, start: 0, count: 1 }];
  const cl = lines(text(obj(c, exportView(c, { curves: true }), { unit: 1, up: 'z' }).chunks));
  assert.ok(!cl.includes('g curves'));
});

test('a mesh without face ranges (read from a file) written whole, under g face, by its material', () => {
  const mesh: Mesh = { origin: [0, 0, 0], positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0),
    indices: Uint32Array.of(0, 1, 2, 1, 3, 2), faces: [] };
  const one = (material?: number): Scene => ({ unit: 'millimetre', components: [], roots: [],
    rootParts: [{ part: 0, transform: identity() }],
    parts: [{ name: 'p', sources: [], properties: {}, origin: [0, 0, 0], meshForExport: mesh,
      ...(material !== undefined ? { material } : {}) }],
    materials: [{ name: 'r', color: [1, 0, 0], opacity: 1, sources: [] }], layers: [], overrides: [], properties: {},
    diagnostics: [] });
  const faces = (s: Scene) => lines(text(obj(s, exportView(s)).chunks)).filter((l) => /^(g|f|usemtl) /.test(l));
  assert.deepEqual(faces(one()), ['g face', 'usemtl default', 'f 1 2 3', 'f 2 4 3']);
  assert.deepEqual(faces(one(0)), ['g face', 'usemtl r_0', 'f 1 2 3', 'f 2 4 3']);
});
