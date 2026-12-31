import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Mesh, Scene } from '@ncotb/cad-scene';
import { DEFAULT_UNIT, importObj, objLibraries, type ObjImportOptions, triangulate } from '../src/index.ts';

const text = (s: string) => new TextEncoder().encode(s);
/** A file read as millimetres and Z up, its coordinates as they are (the defaults are its own test's). */
const read = (s: string, opts: ObjImportOptions = {}) => importObj(text(s), { unit: 1, up: 'z', ...opts });

/** A mesh's triangles as their corners' positions (positions plus origin), rounded to 1e-6. */
function corners(m: Mesh, face?: number): number[][][] {
  const out: number[][][] = [];
  const f = face === undefined ? { start: 0, count: m.indices.length } : m.faces[face]!;
  for (let t = f.start; t < f.start + f.count; t += 3) {
    out.push([0, 1, 2].map((k) => [0, 1, 2].map((j) =>
      Math.round((m.positions![3 * m.indices[t + k]! + j]! + m.origin[j]!) * 1e6) / 1e6)));
  }
  return out;
}
const meshOf = (s: Scene, p: number) => s.parts[p]!.meshesFromFile![0]!;
const codes = (r: { diagnostics: { code: string; data: unknown }[] }) => r.diagnostics.map((d) => [d.code, d.data]);

const CUBE_SIDE = `# two objects
mtllib mats.mtl
v 0 0 0
v 1 0 0
v 1 1 0
v 0 1 0
v 0 0 1
v 1 0 1
o base
g bottom
usemtl red
f 1 4 3 2
o wall
usemtl blue
f 1 2 6 5
g other
f -6 -5 -4
`;
const MTL = `newmtl red
Kd 1 0 0
newmtl blue
Kd 0 0 1
Tr 0.25
newmtl red
Kd 0 1 0
`;

test('objects as parts of a root assembly, each group and material a face, materials from the MTL file', () => {
  const r = read(CUBE_SIDE, { name: 'f.obj', resources: { 'mats.mtl': text(MTL) } });
  assert.deepEqual(codes(r), []);
  const s = r.scene;
  assert.equal(s.unit, 'millimetre');
  assert.deepEqual(s.components.map((c) => [c.name, c.parts.map((p) => p.part)]), [['f.obj', [0, 1]]]);
  assert.equal(s.roots.length, 1);
  assert.deepEqual(Array.from(s.roots[0]!.transform), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  assert.deepEqual(s.parts.map((p) => p.name), ['base', 'wall']);
  // Red's first definition kept; blue's opacity 1 - Tr.
  assert.deepEqual(s.materials.map((m) => [m.name, m.color, m.opacity]), [['red', [1, 0, 0], 1],
    ['blue', [0, 0, 1], 0.75]]);
  // base: the quad (convex) fanned from its first vertex.
  const base = meshOf(s, 0);
  assert.equal(base.provenance, 'file');
  assert.deepEqual(corners(base), [[[0, 0, 0], [0, 1, 0], [1, 1, 0]], [[0, 0, 0], [1, 1, 0], [1, 0, 0]]]);
  assert.deepEqual(s.parts[0]!.faceMaterials, [{ face: 1, material: 0 }]);
  // wall: its default group with blue, then group other with blue (the vertices -6.. counted back from the last).
  const wall = meshOf(s, 1);
  assert.deepEqual(wall.faces.map((f) => [f.source, f.count]), [[1, 6], [2, 3]]);
  assert.deepEqual(corners(wall, 0), [[[0, 0, 0], [1, 0, 0], [1, 0, 1]], [[0, 0, 0], [1, 0, 1], [0, 0, 1]]]);
  assert.deepEqual(corners(wall, 1), [[[0, 0, 0], [1, 0, 0], [1, 1, 0]]]);
  assert.deepEqual(s.parts[1]!.faceMaterials, [{ face: 1, material: 1 }, { face: 2, material: 1 }]);
  // Each part's vertices those its elements use: base 4, wall 5 (as distinct points: shading splits some).
  const points = (m: Mesh) => new Set(Array.from({ length: m.positions!.length / 3 },
    (_, k) => Array.from(m.positions!.subarray(3 * k, 3 * k + 3)).join())).size;
  assert.deepEqual([points(base), points(wall)], [4, 5]);
});

test('MTL: d before Tr wins, Tr after d ignored; missing MTL a warning; textures ignored', () => {
  const obj = 'mtllib a.mtl b.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nusemtl m\nf 1/1 2/1 3/1\n';
  const r = read(obj, { resources: { 'a.mtl': text('newmtl m\nKd 0.5 0.5 0.5\nd 0.5\nTr 0.9\n') } });
  assert.deepEqual(codes(r), [['import.filesMissing', { files: ['b.mtl'] }], ['import.texturesIgnored', {}]]);
  assert.deepEqual(r.scene.materials.map((m) => [m.color, m.opacity]), [[[0.5, 0.5, 0.5], 0.5]]);
  // A texture map in an MTL file is warned of too; v//vn names no texture.
  // A file named twice is missing once.
  assert.deepEqual(codes(read('mtllib b.mtl b.mtl\n')), [['import.filesMissing', { files: ['b.mtl'] }]]);
  const r2 = read('mtllib a.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1//1 2//1 3//1\n',
    { resources: { 'a.mtl': text('newmtl m\nmap_Kd x.png\n') } });
  assert.deepEqual(codes(r2), [['import.texturesIgnored', {}]]);
  const r3 = read('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1//1 2//1 3//1\n');
  assert.deepEqual(codes(r3), []);
});

test('problems counted by kind with the first one\'s line; what\'s left read', () => {
  const obj = [
    'v 0 0 0', 'v 1 0 0', 'v 0 1 0', 'v x 1 0', // 1-4: vertex 4 doesn't read (taking its index)
    'f 1 2 5', 'f 1 2 3', 'f 1 2', 'f 1 2 2', // 5-8: out of range; kept; too few; a repeat
    'usemtl nowhere', 'f 1 2 4', // 9-10: an undefined material; vertex 4 at the origin, as 1 is
    'curv 0 1 1 2', 'parm u 0 1', 'end', 'frob 1', 'f 0 1 2', 'f 1 2 -9', 'l 1', 'Kd 1', // 11-18
    's 1', 'vn 0 0 1', 'usemtl nowhere', 'f 1 2 3', // 19-22: ignored statements; nowhere again
  ].join('\n');
  const r = read(obj);
  assert.deepEqual(codes(r), [
    ['import.objText', { problem: 'number', count: 2, line: 4 }],
    ['import.objText', { problem: 'index', count: 2, line: 5 }],
    ['import.objText', { problem: 'face', count: 3, line: 7 }],
    ['import.objText', { problem: 'freeForm', count: 3, line: 11 }],
    ['import.objText', { problem: 'keyword', count: 2, line: 14 }],
    ['import.objText', { problem: 'material', count: 1, line: 9 }],
    ['mesh.degenerate', { count: 1 }],
  ]);
  // (f 1 2 4: two corners at one position, dropped.)
  const m = meshOf(r.scene, 0);
  assert.deepEqual(corners(m), [[[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 0, 0], [1, 0, 0], [0, 1, 0]]]);
  assert.deepEqual(r.scene.materials, []);
  assert.equal(r.scene.parts[0]!.faceMaterials, undefined);
  // Kept with dropDegenerate false.
  assert.equal(meshOf(read(obj, { dropDegenerate: false }).scene, 0).indices.length, 9);
});

test('an MTL file\'s problems name it', () => {
  const r = read('mtllib m.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nusemtl a\nf 1 2 3\n',
    { resources: { 'm.mtl': text('newmtl a\nKd 1 q 0\nd\nKd 0 1 0\n') } });
  assert.deepEqual(codes(r), [['import.objText', { file: 'm.mtl', problem: 'number', count: 2, line: 2 }]]);
  assert.deepEqual(r.scene.materials.map((m) => [m.color, m.opacity]), [[[0, 1, 0], 1]]);
});

test('lines and points: curves and points of their object; comments and continued lines', () => {
  const obj = 'v 0 0 0 # a comment\nv 2 0 0\nv 2 2 0\n# whole line\no wire\nl 1 2 \\\n 3\np 1 3\n\np 2\nl 3 1\n';
  const r = read(obj);
  assert.deepEqual(codes(r), []);
  const m = meshOf(r.scene, 0);
  assert.equal(r.scene.parts[0]!.name, 'wire');
  assert.deepEqual(m.origin, [1, 1, 0]);
  assert.equal(m.indices.length, 0);
  const world = (a: Float32Array) => Array.from({ length: a.length / 3 }, (_, k) => [0, 1, 2].map((j) =>
    a[3 * k + j]! + m.origin[j]!));
  assert.deepEqual(world(m.curvePositions!), [[0, 0, 0], [2, 0, 0], [2, 2, 0], [2, 2, 0], [0, 0, 0]]);
  // (No faces, one group and material: the lines one id, 1, the points one after them.)
  assert.deepEqual(m.curves, [{ source: 1, start: 0, count: 3 }, { source: 1, start: 3, count: 2 }]);
  assert.deepEqual(world(m.points!), [[0, 0, 0], [2, 2, 0], [2, 0, 0]]);
  assert.deepEqual(m.pointSources, [2, 2, 2]);
  assert.equal(r.scene.parts[0]!.nextId, 3);
});

test('lines and points: an id per group and material, as faces have, after the faces, lines before points', () => {
  // Faces in groups a and b; lines in a, b and a again under a material, points in b and a; a's plain lines split by
  // b's, its points after b's.
  const obj = 'mtllib m.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\ng a\nf 1 2 3\nl 1 2\ng b\nf 1 3 2\nl 2 3\np 1\n'
    + 'g a\nl 3 1\np 2 3\nusemtl red\nl 1 3\n';
  const r = read(obj, { resources: { 'm.mtl': text('newmtl red\n') } });
  assert.deepEqual(codes(r), []);
  const m = meshOf(r.scene, 0);
  assert.deepEqual(m.faces.map((f) => f.source), [1, 2]);
  assert.deepEqual(m.curves!.map((c) => c.source), [3, 4, 3, 5]);
  assert.deepEqual(m.pointSources, [6, 7, 7]);
  assert.equal(r.scene.parts[0]!.nextId, 8);
});

test('units and axes: metres and Y up by default, said as the source\'s; given, as given; no o: the object named by '
  + 'the option, else obj', () => {
  const obj = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
  const yUp = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1];
  const plain = importObj(text(obj)).scene;
  assert.equal(DEFAULT_UNIT, 1000);
  assert.equal(plain.parts[0]!.name, 'obj');
  assert.equal(plain.sourceUnit, 1000);
  assert.deepEqual(Array.from(plain.roots[0]!.transform), yUp);
  assert.deepEqual(Array.from(plain.fileAxes!), yUp);
  assert.deepEqual(corners(meshOf(plain, 0)), [[[0, 0, 0], [1000, 0, 0], [0, 1000, 0]]]);
  const r = importObj(text(obj), { unit: 25.4, up: 'z', name: 'n' });
  assert.equal(r.scene.parts[0]!.name, 'n');
  assert.equal(r.scene.components[0]!.name, 'n');
  assert.equal(r.scene.sourceUnit, 25.4);
  assert.deepEqual(Array.from(r.scene.roots[0]!.transform), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  assert.equal(r.scene.fileAxes, undefined);
  assert.deepEqual(corners(meshOf(r.scene, 0)), [[[0, 0, 0], [25.4, 0, 0], [0, 25.4, 0]]]);
  // Y up given, the unit by default.
  const y = importObj(text(obj), { up: 'y' }).scene;
  assert.deepEqual([y.sourceUnit, Array.from(y.fileAxes!)], [1000, yUp]);
  // An object with no elements is no part.
  assert.deepEqual(read('o empty\n' + obj.replace('f', 'o full\nf')).scene.parts.map((p) => p.name), ['full']);
});

/** Twice the signed area of triangle (a, b, c) of `xy`. */
function area2(xy: number[][], t: number[]): number {
  const [a, b, c] = [xy[t[0]!]!, xy[t[1]!]!, xy[t[2]!]!];
  return (b[0]! - a[0]!) * (c[1]! - a[1]!) - (b[1]! - a[1]!) * (c[0]! - a[0]!);
}

test('triangulate: convex fanned; concave ear-clipped, every triangle counter-clockwise, the area kept', () => {
  const at = (xy: number[][], z = 0) => (k: number) => Float64Array.of(xy[k]![0]!, xy[k]![1]!, z);
  const square = [[0, 0], [1, 0], [1, 1], [0, 1]];
  assert.deepEqual(triangulate([0, 1, 2, 3], at(square)), [[0, 1, 2], [0, 2, 3]]);
  // An L (area 3) whose first vertex is reflex: a fan from it would leave the polygon.
  const L = [[1, 1], [1, 2], [0, 2], [0, 0], [2, 0], [2, 1]];
  for (const turned of [false, true]) {
    const pts = turned ? L.slice().reverse() : L;
    const tris = triangulate([0, 1, 2, 3, 4, 5], at(pts));
    assert.equal(tris.length, 4);
    // Each triangle turns as the polygon does (counter-clockwise, or clockwise reversed), none flat.
    const sign = turned ? -1 : 1;
    for (const t of tris) assert.ok(sign * area2(pts, t) > 0, JSON.stringify(t));
    assert.equal(tris.reduce((s, t) => s + sign * area2(pts, t), 0), 6);
  }
  // In the x = 0 plane, seen from -x (its Newell normal along -x).
  const yz = [[1, 1], [1, 2], [0, 2], [0, 0], [2, 0], [2, 1]];
  const tris = triangulate([0, 1, 2, 3, 4, 5], (k) => Float64Array.of(0, yz[k]![0]!, yz[k]![1]!));
  assert.equal(tris.reduce((s, t) => s + area2(yz, t), 0), 6);
  for (const t of tris) assert.ok(area2(yz, t) > 0);
  // A ring that crosses itself (a bowtie): every vertex still in a triangle, as many as a fan.
  const bow = [[0, 0], [1, 1], [1, 0], [0, 1]];
  assert.equal(triangulate([0, 1, 2, 3], at(bow)).length, 2);
});

test('a concave face read from a file keeps its outline', () => {
  const obj = 'v 1 1 0\nv 1 2 0\nv 0 2 0\nv 0 0 0\nv 2 0 0\nv 2 1 0\nf 1 2 3 4 5 6\n';
  const m = meshOf(read(obj).scene, 0);
  const tris = corners(m).map((t) => t.map((p) => [p[0]!, p[1]!]));
  const total = tris.reduce((s, t) => s + area2(t, [0, 1, 2]), 0);
  assert.equal(total, 6);
  for (const t of tris) assert.ok(area2(t, [0, 1, 2]) > 0);
});

test('an object starts in the default group; an unnamed o takes the file\'s name; vertices shared in a part', () => {
  const obj = 'v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\ng x\nf 1 2 3\no\nf 1 2 3\ng x\nf 1 3 4\n';
  const s = read(obj, { name: 'n' }).scene;
  assert.deepEqual(s.parts.map((p) => p.name), ['n', 'n']);
  // The second object: a face of the default group, then one of x (coplanar: no crease, vertices 1 and 3 shared).
  const m = meshOf(s, 1);
  assert.deepEqual(m.faces.map((f) => [f.source, f.count]), [[1, 3], [2, 3]]);
  assert.equal(m.positions!.length / 3, 4);
});

test('triangulate: an ear candidate holding a reflex vertex is passed over', () => {
  // A dart: the corner at (0, 0), between (0, 4) and (4, 0), is convex but its triangle holds (2, 1).
  const dart = [[0, 0], [4, 0], [4, 4], [2, 1], [0, 4]];
  const tris = triangulate([0, 1, 2, 3, 4], (k) => Float64Array.of(dart[k]![0]!, dart[k]![1]!, 0));
  assert.equal(tris.length, 3);
  for (const t of tris) assert.ok(area2(dart, t) > 0, JSON.stringify(tris));
  assert.equal(tris.reduce((s, t) => s + area2(dart, t), 0), 2 * 10);
});

test('triangulate: stars and combs, every triangle counter-clockwise, the area kept', () => {
  const shoelace = (p: number[][]) => p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]!;
    return s + a[0]! * b[1]! - a[1]! * b[0]!; }, 0);
  const shapes: number[][][] = [];
  // Stars of 5 to 9 points, inner radius 0.3 to 0.6, each turned so its first vertex differs.
  for (let n = 5; n <= 9; n++) {
    for (const r of [0.3, 0.6]) {
      for (let turn = 0; turn < 2 * n; turn++) {
        shapes.push(Array.from({ length: 2 * n }, (_, k) => {
          const j = (k + turn) % (2 * n), a = Math.PI * j / n, len = j % 2 ? r : 1;
          return [len * Math.cos(a), len * Math.sin(a)];
        }));
      }
    }
  }
  // A comb: teeth up from a spine, from each of its vertices.
  const comb = [[0, 0], [7, 0], [7, 3], [6, 3], [6, 1], [5, 1], [5, 3], [4, 3], [4, 1], [3, 1], [3, 3], [2, 3], [2, 1],
    [1, 1], [1, 3], [0, 3]];
  // A notch whose reflex vertex lies on the diagonals across it: an ear cut along one would leave a flat triangle.
  const notch = [[0, 0], [4, 0], [4, 4], [2, 2], [0, 4]];
  // A vertex straight between its neighbours, on the diagonal across from it: cutting there leaves a flat triangle.
  const straight = [[0, 0], [4, 0], [2, 2], [0, 4]];
  for (const q of [comb, notch, straight]) {
    for (let k = 0; k < q.length; k++) shapes.push([...q.slice(k), ...q.slice(0, k)]);
  }
  for (const p of shapes) {
    const tris = triangulate(p.map((_, k) => k), (k) => Float64Array.of(p[k]![0]!, p[k]![1]!, 0));
    assert.equal(tris.length, p.length - 2);
    for (const t of tris) assert.ok(area2(p, t) > 0, JSON.stringify(p));
    const sum = tris.reduce((s, t) => s + area2(p, t), 0);
    assert.ok(Math.abs(sum - shoelace(p)) < 1e-9 * Math.abs(sum));
  }
});

test('objLibraries: the MTL files named, each once, in order, across lines; none without mtllib', () => {
  assert.deepEqual(objLibraries(text('# c\nmtllib a.mtl b.mtl\nv 0 0 0\nmtllib b.mtl c.mtl \\\n d.mtl\n')),
    ['a.mtl', 'b.mtl', 'c.mtl', 'd.mtl']);
  assert.deepEqual(objLibraries(text('v 0 0 0\n# mtllib x.mtl\n')), []);
});
