import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Diagnostic, Mesh, Scene } from '@ncotb/cad-scene';
import { importStl } from '../src/index.ts';

type Tri = [[number, number, number], [number, number, number], [number, number, number]];

/** A binary STL of these facets; `count` the header's (default the facets'), `header` its first bytes. */
function binary(facets: Tri[],
  opts: { count?: number; header?: string; attribute?: (f: number) => number; extra?: number } = {}) {
  const out = new Uint8Array(84 + 50 * facets.length + (opts.extra ?? 0));
  const view = new DataView(out.buffer);
  if (opts.header) out.set(new TextEncoder().encode(opts.header));
  view.setUint32(80, opts.count ?? facets.length, true);
  facets.forEach((t, f) => {
    t.forEach((p, k) => p.forEach((x, j) => view.setFloat32(84 + 50 * f + 12 + 12 * k + 4 * j, x, true)));
    view.setUint16(84 + 50 * f + 48, opts.attribute?.(f) ?? 0, true);
  });
  return out;
}

const text = (s: string) => new TextEncoder().encode(s);
const codes = (d: Diagnostic[]) => d.map((x) => [x.severity, x.code, x.data]);
const meshOf = (s: Scene): Mesh => s.parts[0]!.meshesFromFile![0]!;

/** Each triangle's corners in the scene's coordinates (origin added back), as float32 positions plus a double. */
function corners(s: Scene): number[][][] {
  const m = meshOf(s), out: number[][][] = [];
  for (let t = 0; t < m.indices.length; t += 3) {
    out.push([0, 1, 2].map((k) => [0, 1, 2].map((j) => m.positions![3 * m.indices[t + k]! + j]! + m.origin[j]!)));
  }
  return out;
}

const close = (a: number[][][], b: number[][][], tol = 1e-5) => {
  assert.equal(a.length, b.length);
  a.forEach((t, i) => t.forEach((p, k) => p.forEach((x, j) => assert.ok(Math.abs(x - b[i]![k]![j]!) <= tol,
    `triangle ${i} corner ${k}: ${x} against ${b[i]![k]![j]}`))));
};

// A tetrahedron, outward facets.
const O: [number, number, number] = [0, 0, 0], X: [number, number, number] = [10, 0, 0];
const Y: [number, number, number] = [0, 10, 0], Z: [number, number, number] = [0, 0, 10];
const TET: Tri[] = [[O, Y, X], [O, X, Z], [O, Z, Y], [X, Y, Z]];

test('binary: one part, one face, its facets as triangles; the header\'s name not read, the file\'s given', () => {
  const r = importStl(binary(TET), { name: 'tet.stl' });
  assert.deepEqual(codes(r.diagnostics), []);
  assert.equal(r.scene.parts.length, 1);
  const p = r.scene.parts[0]!;
  assert.equal(p.name, 'tet.stl');
  assert.deepEqual(p.sources, [{ format: 'stl', id: 0 }]);
  assert.deepEqual(r.scene.properties, { format: 'stl' });
  assert.deepEqual(r.scene.rootParts!.map((x) => [x.part, Array.from(x.transform)]),
    [[0, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]]]);
  const m = meshOf(r.scene);
  assert.equal(m.provenance, 'file');
  assert.deepEqual(m.faces, [{ source: 1, start: 0, count: 12 }]);
  // (The part's counter above its one face: cad-scene's mesh-ids.ts.)
  assert.equal(p.nextId, 2);
  // The box's centre: (5, 5, 5).
  assert.deepEqual(m.origin, [5, 5, 5]);
  close(corners(r.scene), TET);
  // Sharp edges (every dihedral angle past 30 degrees): a vertex per corner, each with its facet's normal.
  assert.equal(m.positions!.length / 3, 12);
  assert.equal(r.scene.sourceUnit, undefined);
  assert.equal(r.scene.fileAxes, undefined);
  assert.ok(r.scene.bounds);
});

test('binary whose header starts with "solid": read as binary, its size deciding', () => {
  const r = importStl(binary(TET, { header: 'solid made by a writer that does this' }), { name: 'f' });
  assert.deepEqual(codes(r.diagnostics), []);
  assert.equal(r.scene.parts[0]!.name, 'f');
  close(corners(r.scene), TET);
});

test('binary with a header count its size doesn\'t hold: the whole facets read, said with the count and the rest',
  () => {
  const r = importStl(binary(TET, { count: 9, extra: 7 }));
  assert.deepEqual(codes(r.diagnostics), [['warning', 'import.stlSize', { count: 9, facets: 4, extraBytes: 7 }]]);
  close(corners(r.scene), TET);
  const short = importStl(binary(TET, { count: 2 }));
  assert.deepEqual(codes(short.diagnostics),
    [['warning', 'import.stlSize', { count: 2, facets: 4, extraBytes: 0 }]]);
  assert.equal(meshOf(short.scene).indices.length, 12);
});

test('binary attribute bytes: not read, the facets with any counted, the first named; none, nothing said', () => {
  // A high byte alone (0x8000, a colour's valid bit in one convention) counts too.
  const r = importStl(binary(TET, { attribute: (f) => [0, 0x8000, 0, 0x7c1f][f]! }));
  assert.deepEqual(codes(r.diagnostics), [['warning', 'import.stlAttributes', { facets: 2, first: 1 }]]);
  assert.equal(r.scene.parts[0]!.meshesFromFile![0]!.indices.length, 12);
  const one = importStl(binary(TET, { attribute: (f) => f === 3 ? 1 : 0 }));
  assert.deepEqual(codes(one.diagnostics), [['warning', 'import.stlAttributes', { facets: 1, first: 3 }]]);
  // A file whose size is off: the whole facets read are counted.
  const short = importStl(binary(TET, { count: 9, attribute: () => 2 }));
  assert.deepEqual(codes(short.diagnostics).map((c) => c[2]), [{ count: 9, facets: 4, extraBytes: 0 },
    { facets: 4, first: 0 }]);
});

test('neither binary nor ASCII: an error, no part', () => {
  for (const bytes of [text('hello'), new Uint8Array(0), text('  sol')]) {
    const r = importStl(bytes);
    assert.deepEqual(codes(r.diagnostics), [['error', 'import.notStl', { size: bytes.length }]]);
    assert.equal(r.scene.parts.length, 0);
  }
});

const asciiTet = `solid tetra
  facet normal 0 0 -1
    outer loop
      vertex 0 0 0
      vertex 0 10 0
      vertex 10 0 0
    endloop
  endfacet
  facet normal 0 -1 0
    outer loop
      vertex 0 0 0
      vertex 10 0 0
      vertex 0 0 10
    endloop
  endfacet
endsolid tetra
solid second
  facet normal -1 0 0
    outer loop
      vertex 0.0e0 0 0
      vertex 0 0 1.0E1
      vertex 0 +10 0
    endloop
  endfacet
  facet normal 1 1 1
    outer loop
      vertex 10 0 0
      vertex 0 10 0
      vertex 0 0 10
    endloop
  endfacet
endsolid second
`;

test('ASCII: named by its first solid, each solid a face, numbers in any of their forms', () => {
  const r = importStl(text(asciiTet), { name: 'file.stl' });
  assert.deepEqual(codes(r.diagnostics), []);
  assert.equal(r.scene.parts[0]!.name, 'tetra');
  const m = meshOf(r.scene);
  assert.deepEqual(m.faces, [{ source: 1, start: 0, count: 6 }, { source: 2, start: 6, count: 6 }]);
  close(corners(r.scene), TET);
});

test('ASCII without a name: the file\'s; leading whitespace and CRLF lines read', () => {
  const r = importStl(text('\r\n  solid\r\nfacet normal 0 0 1\r\nouter loop\r\nvertex 0 0 0\r\nvertex 1 0 0\r\n'
    + 'vertex 0 1 0\r\nendloop\r\nendfacet\r\nendsolid\r\n'), { name: 'f.stl' });
  assert.deepEqual(codes(r.diagnostics), []);
  assert.equal(r.scene.parts[0]!.name, 'f.stl');
  close(corners(r.scene), [[[0, 0, 0], [1, 0, 0], [0, 1, 0]]]);
});

test('ASCII problems: counted by kind with the first one\'s line; bad facets left out, the rest read', () => {
  const r = importStl(text(`solid s
facet normal 0 0 1
outer loop
vertex 0 0 0
vertex 1 0 0
endloop
endfacet
facet normal 0 0 1
outer loop
vertex 0 0 0
vertex 1 x 0
vertex 0 1 0
endloop
endfacet
bogus
facet normal 0 0 1
outer loop
vertex 0 0 0
vertex 1 0 0
vertex 0 1 0
endloop
endfacet
facet normal 0 0 1
outer loop
vertex 5 5 5
vertex 6 5 5
endloop
endfacet
wrong words
`));
  assert.deepEqual(codes(r.diagnostics), [
    ['warning', 'import.stlText', { problem: 'facet', count: 2, line: 7 }],
    ['warning', 'import.stlText', { problem: 'number', count: 1, line: 11 }],
    ['warning', 'import.stlText', { problem: 'token', count: 3, line: 15 }],
    ['warning', 'import.stlText', { problem: 'end', count: 1, line: 30 }]]);
  close(corners(r.scene), [[[0, 0, 0], [1, 0, 0], [0, 1, 0]]]);
});

test('ASCII: a facet of four vertices fanned from its first; corners at one position welded, -0 as 0', () => {
  const r = importStl(text(`solid q
facet normal 0 0 1
outer loop
vertex 0 0 0
vertex 2 0 0
vertex 2 2 0
vertex 0 2 0
endloop
endfacet
facet normal 0 0 1
outer loop
vertex -0 0 0
vertex 2 2 -0
vertex 0 2 0
endloop
endfacet
endsolid q
`));
  assert.deepEqual(codes(r.diagnostics), []);
  close(corners(r.scene), [[[0, 0, 0], [2, 0, 0], [2, 2, 0]], [[0, 0, 0], [2, 2, 0], [0, 2, 0]],
    [[0, 0, 0], [2, 2, 0], [0, 2, 0]]]);
  // One plane, so one normal: a vertex per position, -0 and 0 one.
  assert.equal(meshOf(r.scene).positions!.length / 3, 4);
});

test('units and axes: unit scales to millimetres, said as the source\'s; Y up turned to Z up and said', () => {
  const r = importStl(binary(TET), { unit: 25.4, up: 'y' });
  assert.equal(r.scene.sourceUnit, 25.4);
  assert.deepEqual(Array.from(r.scene.fileAxes!), [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual(Array.from(r.scene.rootParts![0]!.transform), [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1]);
  // The part's own coordinates are the file's, in millimetres; the placement turns them.
  close(corners(r.scene), TET.map((t) => t.map((p) => p.map((x) => x * 25.4))) as number[][][], 1e-4);
  assert.deepEqual(meshOf(r.scene).origin, [127, 127, 127]);
});

test('degenerate facets: dropped with mesh.degenerate, or kept with dropDegenerate false', () => {
  const bytes = binary([...TET, [X, X, Y]]);
  const r = importStl(bytes);
  assert.deepEqual(codes(r.diagnostics), [['info', 'mesh.degenerate', { count: 1 }]]);
  assert.equal(meshOf(r.scene).indices.length, 12);
  const kept = importStl(bytes, { dropDegenerate: false });
  assert.deepEqual(codes(kept.diagnostics), []);
  assert.equal(meshOf(kept.scene).indices.length, 15);
});

test('crease angle: past every dihedral angle, the tetrahedron shades smooth, a vertex per corner position', () => {
  const r = importStl(binary(TET), { creaseAngle: Math.PI });
  assert.equal(meshOf(r.scene).positions!.length / 3, 4);
});

test('ASCII: a facet with two bad numbers counted once; a solid opened in another and a facet without its end '
  + 'said or closed', () => {
  const r = importStl(text(`solid a
facet normal 0 0 1
outer loop
vertex 0 y 0
vertex 1 0 z
vertex 0 1 0
endloop
endfacet
solid b
facet normal 0 0 1
outer loop
vertex 0 0 0
vertex 1 0 0
vertex 0 1 0
endloop
facet normal 0 0 1
outer loop
vertex 0 0 1
vertex 1 0 1
vertex 0 1 1
endloop
endfacet
endsolid b
`));
  assert.deepEqual(codes(r.diagnostics), [
    ['warning', 'import.stlText', { problem: 'number', count: 1, line: 4 }],
    ['warning', 'import.stlText', { problem: 'end', count: 1, line: 9 }]]);
  close(corners(r.scene), [[[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 0, 1], [1, 0, 1], [0, 1, 1]]]);
  // Only solid b has facets: one face, faces numbered from 1 in order of first use.
  assert.deepEqual(meshOf(r.scene).faces, [{ source: 1, start: 0, count: 6 }]);
});

test('ASCII: a facet left open at its solid\'s end is that solid\'s', () => {
  const r = importStl(text(`solid a
facet normal 0 0 1
outer loop
vertex 0 0 0
vertex 1 0 0
vertex 0 1 0
endloop
endsolid a
solid b
facet normal 0 0 1
outer loop
vertex 0 0 1
vertex 1 0 1
vertex 0 1 1
endloop
endfacet
endsolid b
`));
  assert.deepEqual(codes(r.diagnostics), []);
  assert.deepEqual(meshOf(r.scene).faces, [{ source: 1, start: 0, count: 3 }, { source: 2, start: 3, count: 3 }]);
});
