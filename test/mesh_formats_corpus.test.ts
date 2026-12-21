// mesh_formats_corpus's parts on hand-worked input: the placed parts' counts and areas it expects, a read-back scene's,
// the lines it counts and its plants; and one file through the check whole (a mesh-only STEP file, so nothing is
// meshed), which must find no problem.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { exportView } from '../packages/cad-scene/src/index.ts';
import { exportStep } from '../packages/step-export/src/index.ts';
import { stl } from '../packages/stl-export/src/index.ts';
import { importStl } from '../packages/stl-import/src/index.ts';
import { scene } from '../packages/importers/test/placed.ts';
import { check, dropLastFace, linesStarting, moveObjCorner, moveStlCorner, placedParts, pushedOut, readParts }
  from '../corpus_checks/mesh_formats_corpus.ts';

const text = (s: string) => new TextEncoder().encode(s);
const back = (b: Uint8Array) => new TextDecoder().decode(b);
// The fixture's tetrahedron (corners at the origin and a unit along each axis, placed at (10, 0, 0)): three right
// triangles of area 1/2 and one equilateral of side sqrt(2), sqrt(3)/2.
const AREA = 1.5 + Math.sqrt(3) / 2;

test('placedParts: each placed part\'s triangles and area at its world transform, and a bound from its size', () => {
  const s = scene();
  const [p, ...rest] = placedParts(exportView(s));
  assert.deepEqual(rest, []);
  assert.equal(p!.part, 0);
  assert.equal(p!.triangles, 4);
  assert.ok(Math.abs(p!.area - AREA) < 1e-12);
  // (The right triangles' perimeters 2 + sqrt(2), two of them at (11, 0, 0) and one, (10, 0, 1) (10, 1, 0), with
  // 10 its largest coordinate; the equilateral's 3 sqrt(2) at 11; times 2^-21.)
  const want = ((2 + Math.SQRT2) * (11 + 11 + 10) + 3 * Math.SQRT2 * 11) * 2 ** -21;
  assert.ok(Math.abs(p!.bound - want) < 1e-18);
  // The root 100 up: the same area, the bound from the coordinates there (the right triangles' largest 100 in the
  // plane z = 100, 101 in the other two, at (10, 0, 101); the equilateral's 101).
  s.roots[0]!.transform = Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 100, 1);
  const [up] = placedParts(exportView(s));
  assert.ok(Math.abs(up!.area - AREA) < 1e-12);
  const upWant = ((2 + Math.SQRT2) * (100 + 101 + 101) + 3 * Math.SQRT2 * 101) * 2 ** -21;
  assert.ok(Math.abs(up!.bound - upWant) < 1e-18);
});

test('readParts: a read-back scene\'s parts, their triangles and areas in mm; linesStarting', () => {
  const s = scene(), file = new Uint8Array(Buffer.concat([...stl(s, exportView(s)).chunks]));
  const [r] = readParts(importStl(file, { dropDegenerate: false }).scene);
  assert.equal(r!.triangles, 4);
  assert.ok(Math.abs(r!.area - AREA) < 1e-5);
  assert.equal(linesStarting(text('f 1 2 3\nv 1\nf 2\n  f 3\nf'), 'f '), 2);
  assert.equal(linesStarting(text(''), 'f '), 0);
});

test('the plants: the last face line removed; a corner pushed off its triangle\'s plane', () => {
  assert.equal(back(dropLastFace(text('v 0 0 0\nf 1 2 3\ng x\nf 3 2 1\nl 1 2\n'))), 'v 0 0 0\nf 1 2 3\ng x\nl 1 2\n');
  assert.equal(back(dropLastFace(text('v 0 0 0\nf 1 2 3'))), 'v 0 0 0\n');
  // A cube's corner (0, 0, 0) with its opposite edge (0, 1, 0) (1, 1, 0) along x: a move along x is a shear, the
  // area 1/2 before and after ((-1, 1, 0) x (0, 1, 0) = (0, 0, -1)). Along the normal (0, 0, -1) instead, by
  // 4 x 10 / 1 = 40 (more than 1): the area 1/2 x 1 x sqrt(1 + 40^2), at least twice 10.
  const half = (p: number[], q: number[]) => Math.hypot(p[1]! * q[2]! - p[2]! * q[1]!,
    p[2]! * q[0]! - p[0]! * q[2]!, p[0]! * q[1]! - p[1]! * q[0]!) / 2;
  assert.equal(half([-1, 1, 0], [0, 1, 0]), 0.5);
  assert.deepEqual(pushedOut([0, 0, 0], [0, 1, 0], [1, 1, 0], 1, 10), [0, 0, -40]);
  assert.ok(half([0, 1, 40], [1, 1, 40]) >= 20);
  assert.deepEqual(pushedOut([0, 0, 0], [0, 1, 0], [1, 1, 0], 100, 10), [0, 0, -100]);
  // Twice the size: the cross product (0, 0, -4), not a unit; the opposite edge 2, so 4 x 10 / 2 = 20.
  assert.deepEqual(pushedOut([0, 0, 0], [0, 2, 0], [2, 2, 0], 1, 10), [0, 0, -20]);
  assert.equal(pushedOut([0, 0, 0], [1, 1, 1], [2, 2, 2], 1, 10), undefined);
  assert.equal(pushedOut([0, 0, 0], [1, 1, 0], [1, 1, 0], 1, 10), undefined);
  // The STL: the first facet with area (the first one has none), its first corner; the others as they were.
  const corners = [[0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 1, 0, 1, 1, 0]];
  const bin = new Uint8Array(84 + 50 * corners.length), dv = new DataView(bin.buffer);
  dv.setUint32(80, corners.length, true);
  for (const [t, c] of corners.entries()) for (const [k, x] of c.entries()) dv.setFloat32(96 + 50 * t + 4 * k, x, true);
  const before = bin.slice();
  assert.equal(moveStlCorner(bin, 1, 10), true);
  const read = (t: number) => Array.from({ length: 9 }, (_, k) => dv.getFloat32(96 + 50 * t + 4 * k, true));
  assert.deepEqual(read(0), corners[0]);
  assert.deepEqual(read(1), [0, 0, -40, 0, 1, 0, 1, 1, 0]);
  assert.deepEqual([...bin.subarray(0, 96)], [...before.subarray(0, 96)]);
  const flat = new Uint8Array(84 + 50);
  new DataView(flat.buffer).setUint32(80, 1, true);
  assert.equal(moveStlCorner(flat, 1, 10), false);
  // The OBJ: the first face with area (the first repeats a corner), its first corner's v line; normals' indices too.
  const objText = 'o a\nv 0 0 0\nv 0 1 0\nvn 0 0 1\nv 1 1 0\nf 1//1 1//1 2//1\nf 1//1 2//1 3//1\n';
  assert.equal(back(moveObjCorner(text(objText), 1, 10)!),
    'o a\nv 0 0 -40\nv 0 1 0\nvn 0 0 1\nv 1 1 0\nf 1//1 1//1 2//1\nf 1//1 2//1 3//1\n');
  // (A face not starting at its first vertex: (0, 1, 0)'s normal (1, 0, 0) x (0, -1, 0) = (0, 0, -1); the least 40
  // more than 4 x 1 / sqrt(2).)
  assert.equal(back(moveObjCorner(text('v 0 0 0\nv 0 1 0\nv 1 1 0\nf 2 3 1\n'), 40, 1)!),
    'v 0 0 0\nv 0 1 -40\nv 1 1 0\nf 2 3 1\n');
  assert.equal(moveObjCorner(text('v 0 0 0\nf 1 1 1\n'), 1, 10), undefined);
});

test('check.file: a mesh-only STEP file through STL and OBJ, no problem', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-formats-'));
  try {
    const s = scene();
    const file = path.join(dir, 'tet.stp');
    fs.writeFileSync(file, Buffer.concat([...exportStep(s, { meshes: true }).chunks]));
    await check.setup!({ meshWorkers: 1, args: [] });
    try {
      const r = await check.file(file, undefined, { progress() {} });
      assert.deepEqual(r.problems, []);
      assert.deepEqual([r.totals.files, r.totals.placed, r.totals.triangles, r.totals.problems], [1, 1, 4, 0]);
      assert.ok(r.totals.stlBytes === 84 + 4 * 50 && r.totals.objBytes > 0 && r.totals.asciiBytes > 0);
    } finally {
      await check.teardown!();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
