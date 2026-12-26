// The thin meshes' encoders (thin.ts), against expectations of their own: oct16's angle errors against the bounds
// Cigolle et al. measured (JCGT 2014, table 1: oct16P mean 0.31485 and max 0.63575 degrees; plain oct16 max 0.94424),
// decoded here by the paper's listing; the grid's error against its bound; the reorder's misses counted with a
// simulated FIFO cache, and each face's triangles unchanged as sets; renumbering and narrowing by hand.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dequantizePositions, dropCollapsed, firstUseOrder, gridAdmits, gridError, GRID_FRACTION, narrowIndices,
  octDecode, octEncode, permuteVertices, positionGrid, quantizePositions, renumberIndices, reorderForCache }
  from '../src/thin.ts';

/** A seeded generator on [0, 1) (mulberry32). */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The paper's decode (its listing 2) of an oct16 pair, snorm8 read as max(c / 127, -1). */
function paperDecode(cx: number, cy: number): [number, number, number] {
  const ex = Math.max(cx / 127, -1), ey = Math.max(cy / 127, -1);
  let x = ex, y = ey;
  const z = 1 - Math.abs(ex) - Math.abs(ey);
  if (z < 0) { x = (1 - Math.abs(ey)) * Math.sign(ex || 1); y = (1 - Math.abs(ex)) * Math.sign(ey || 1); }
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
}

/** The angle in degrees between a unit vector and another vector. */
function degrees(a: readonly number[], b: readonly number[]): number {
  const l = Math.hypot(b[0]!, b[1]!, b[2]!);
  const c = (a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!) / l;
  return Math.acos(Math.min(1, Math.max(-1, c))) * 180 / Math.PI;
}

/** Directions spread over the sphere (a Fibonacci lattice), then random ones, then the axes and the diagonals. */
function directions(lattice: number, randoms: number): Float32Array {
  const out: number[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < lattice; i++) {
    const z = 1 - (2 * i + 1) / lattice, r = Math.sqrt(1 - z * z);
    out.push(r * Math.cos(golden * i), r * Math.sin(golden * i), z);
  }
  const rnd = random(7);
  for (let i = 0; i < randoms; i++) {
    const z = 2 * rnd() - 1, t = 2 * Math.PI * rnd(), r = Math.sqrt(1 - z * z);
    out.push(r * Math.cos(t), r * Math.sin(t), z);
  }
  for (const s of [1, -1]) out.push(s, 0, 0, 0, s, 0, 0, 0, s);
  for (const x of [1, -1]) for (const y of [1, -1]) for (const z of [1, -1]) out.push(x, y, z, x, y, 0, x, 0, z);
  return Float32Array.from(out);
}

/** The plain rounding of a unit vector to oct16 (the paper's listing 1 then round), for comparison. */
function plainOct(x: number, y: number, z: number): [number, number] {
  const l1 = Math.abs(x) + Math.abs(y) + Math.abs(z);
  let px = x / l1, py = y / l1;
  if (z <= 0) {
    const qx = (1 - Math.abs(py)) * (px >= 0 ? 1 : -1), qy = (1 - Math.abs(px)) * (py >= 0 ? 1 : -1);
    px = qx; py = qy;
  }
  return [Math.round(px * 127), Math.round(py * 127)];
}

test('octEncode: oct16 within the paper\'s precise bounds over the sphere, and never worse than plain rounding', () => {
  const dirs = directions(200000, 50000), n = dirs.length / 3;
  const oct = octEncode(dirs);
  assert.ok(oct instanceof Int8Array);
  assert.equal(oct.length, 2 * n);
  let sum = 0, max = 0, plainMax = 0;
  for (let i = 0; i < n; i++) {
    const v = [dirs[3 * i]!, dirs[3 * i + 1]!, dirs[3 * i + 2]!];
    const cx = oct[2 * i]!, cy = oct[2 * i + 1]!;
    assert.ok(cx >= -127 && cx <= 127 && cy >= -127 && cy <= 127, `code ${cx} ${cy}`);
    const e = degrees(paperDecode(cx, cy), v);
    const [px, py] = plainOct(v[0]!, v[1]!, v[2]!);
    const p = degrees(paperDecode(px, py), v);
    assert.ok(e <= p + 1e-9, `direction ${i}: ${e} against plain ${p}`);
    sum += e;
    max = Math.max(max, e);
    plainMax = Math.max(plainMax, p);
  }
  // The paper's 0.63575 is the largest of a million random vectors' errors, not the sphere's worst, which this denser
  // sample finds a little above it; a plain-rounding encoder reaches 0.94.
  assert.ok(max <= 0.65, `max ${max}`);
  assert.ok(Math.abs(sum / n - 0.31485) < 0.005, `mean ${sum / n}`);
  // The control: plain rounding near the paper's larger figure, so the sample reaches the bad cases.
  assert.ok(plainMax > 0.9 && plainMax <= 0.9443, `plain max ${plainMax}`);
  // The axes exactly.
  const axes = octDecode(octEncode(Float32Array.of(1, 0, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1)));
  assert.deepEqual(Array.from(axes), [1, 0, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1]);
});

test('octEncode: length doesn\'t matter; a zero or non-finite normal comes back as +z', () => {
  const dirs = directions(500, 0);
  // Powers of two, so each scaled normal is the same direction exactly.
  const scaled = dirs.map((x, i) => x * 2 ** ((((i / 3) | 0) % 9) - 4));
  assert.deepEqual(octEncode(scaled), octEncode(dirs));
  const odd = octDecode(octEncode(Float32Array.of(0, 0, 0, NaN, 1, 0, Infinity, 0, 0)));
  assert.deepEqual(Array.from(odd), [0, 0, 1, 0, 0, 1, 0, 0, 1]);
});

test('octDecode: the paper\'s decode, unit length', () => {
  const codes = new Int8Array(2 * 255 * 255);
  let k = 0;
  for (let x = -127; x <= 127; x++) for (let y = -127; y <= 127; y++) { codes[k++] = x; codes[k++] = y; }
  const out = octDecode(codes);
  for (let i = 0; i < codes.length / 2; i++) {
    const e = paperDecode(codes[2 * i]!, codes[2 * i + 1]!);
    for (let j = 0; j < 3; j++) assert.ok(Math.abs(out[3 * i + j]! - e[j]!) < 1e-7, `code ${i}`);
    assert.ok(Math.abs(Math.hypot(out[3 * i]!, out[3 * i + 1]!, out[3 * i + 2]!) - 1) < 1e-6);
  }
});

test('positionGrid and quantizePositions: every position within the grid\'s error, at any scale and offset', () => {
  for (const [scale, offset, long] of [[1, 0, 0], [1e-3, 5, 1], [2500, -1e4, 2], [7, 1e5, 0]] as const) {
    const rnd = random(scale * 13 + 1);
    const p = new Float32Array(3 * 5000);
    // Extents differing by axis, a different one longest in each case: the step comes from the longest.
    for (let i = 0; i < p.length; i++) p[i] = offset + scale * rnd() * (i % 3 === long ? 3 : 1 - (i % 3) * 0.3);
    const grid = positionGrid(p);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i++) {
      lo[i % 3] = Math.min(lo[i % 3]!, p[i]!);
      hi[i % 3] = Math.max(hi[i % 3]!, p[i]!);
    }
    assert.deepEqual(grid.min, lo);
    assert.equal(grid.step, (hi[long]! - lo[long]!) / 65535);
    assert.equal(gridError(grid), Math.sqrt(3) / 2 * grid.step);
    const q = quantizePositions(p, grid);
    assert.ok(q instanceof Uint16Array);
    let far = 0, top = 0;
    for (let v = 0; v < p.length / 3; v++) {
      let d2 = 0;
      for (let k = 0; k < 3; k++) {
        const back = grid.min[k]! + q[3 * v + k]! * grid.step;
        d2 += (back - p[3 * v + k]!) ** 2;
        if (k === long) top = Math.max(top, q[3 * v + k]!);
      }
      far = Math.max(far, Math.sqrt(d2));
    }
    assert.ok(far <= gridError(grid) * (1 + 1e-9), `scale ${scale}: ${far} > ${gridError(grid)}`);
    assert.equal(top, 65535);
    // Decoded as float32: within the error plus the float's own rounding.
    const back = dequantizePositions(q, grid);
    for (let i = 0; i < p.length; i++) {
      const exact = grid.min[i % 3]! + q[i]! * grid.step;
      assert.ok(Math.abs(back[i]! - exact) <= Math.abs(exact) * 2 ** -24, `decoded ${i}`);
    }
  }
});

test('positionGrid: one point, and none', () => {
  const one = Float32Array.of(1.5, -2, 3, 1.5, -2, 3);
  const g = positionGrid(one);
  assert.deepEqual(g, { min: [1.5, -2, 3], step: 0 });
  assert.equal(gridError(g), 0);
  assert.deepEqual(Array.from(quantizePositions(one, g)), [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(Array.from(dequantizePositions(new Uint16Array(6), g)), Array.from(one));
  assert.deepEqual(positionGrid(new Float32Array()), { min: [0, 0, 0], step: 0 });
  // Positions off a grid not their own come to its edges.
  const off = quantizePositions(Float32Array.of(-5, 0, 70000), { min: [0, 0, 0], step: 1 });
  assert.deepEqual(Array.from(off), [0, 0, 65535]);
});

test('gridAdmits: the error at most an eighth of the linear deflection', () => {
  assert.equal(GRID_FRACTION, 1 / 8);
  const grid = { min: [0, 0, 0] as [number, number, number], step: 2 / Math.sqrt(3) }; // error exactly 1
  assert.equal(gridAdmits(grid, 8), true);
  assert.equal(gridAdmits(grid, 7.999), false);
  assert.equal(gridAdmits({ min: [0, 0, 0], step: 0 }, 0), true);
});

test('dropCollapsed: triangles with two corners at one grid point go, ranges shrunk, an emptied face kept', () => {
  // Vertices 0-6; 3 and 4 are distinct vertices at one grid point; 6 differs from 0 in z alone.
  const q = Uint16Array.of(0, 0, 0, 9, 0, 0, 0, 9, 0, 5, 5, 0, 5, 5, 0, 0, 0, 9, 0, 0, 5);
  const indices = Uint32Array.of(0, 1, 2, 1, 3, 4, 0, 1, 3, 3, 4, 5, 4, 5, 3, 2, 1, 5, 0, 6, 1);
  const faces = [{ start: 0, count: 6 }, { start: 6, count: 3 }, { start: 9, count: 6 }, { start: 15, count: 6 }];
  const r = dropCollapsed(indices, faces, q);
  assert.deepEqual(Array.from(r.indices), [0, 1, 2, 0, 1, 3, 2, 1, 5, 0, 6, 1]);
  assert.deepEqual(r.faces, [{ start: 0, count: 3 }, { start: 3, count: 3 }, { start: 6, count: 0 },
    { start: 6, count: 6 }]);
  assert.deepEqual(Array.from(r.dropped), [3, 9, 12]);
});

/** Misses per triangle of a FIFO cache of `size` vertices drawing `indices`. */
function acmr(indices: Uint32Array, vertices: number, size = 32): number {
  const at = new Float64Array(vertices).fill(-Infinity);
  let misses = 0;
  for (const v of indices) {
    if (misses - at[v]! > size) { at[v] = misses; misses++; }
  }
  return misses / (indices.length / 3);
}

/** An n x n grid of quads as triangles, row by row, those before triangle `cut` and those after each shuffled. */
function shuffledGrid(n: number, seed: number, cut = 0): { indices: Uint32Array; vertices: number } {
  const tris: number[][] = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const a = i * (n + 1) + j, b = a + 1, c = a + n + 1, d = c + 1;
      tris.push([a, b, d], [a, d, c]);
    }
  }
  const rnd = random(seed);
  for (const [lo, hi] of [[0, cut], [cut, tris.length]] as const) {
    for (let i = hi - 1; i > lo; i--) {
      const j = lo + Math.floor(rnd() * (i - lo + 1));
      [tris[i], tris[j]] = [tris[j]!, tris[i]!];
    }
  }
  return { indices: Uint32Array.from(tris.flat()), vertices: (n + 1) * (n + 1) };
}

/** Each range's triangles as sorted strings (corners in their order). */
function triangleSets(indices: Uint32Array, faces: readonly { start: number; count: number }[]): string[][] {
  return faces.map((f) => {
    const out: string[] = [];
    for (let i = f.start; i < f.start + f.count; i += 3) out.push(`${indices[i]},${indices[i + 1]},${indices[i + 2]}`);
    return out.sort();
  });
}

test('reorderForCache: far fewer cache misses, each face\'s triangles kept with their windings', () => {
  // Two faces, each a band of rows, as a face's triangles are connected.
  const { indices, vertices } = shuffledGrid(60, 3, 3000);
  const half = 3 * 3000;
  const faces = [{ start: 0, count: half }, { start: half, count: indices.length - half }];
  const before = acmr(indices, vertices);
  const out = reorderForCache(indices, faces, vertices);
  const after = acmr(out, vertices);
  assert.ok(before > 2, `before ${before}`);
  assert.ok(after < 0.7, `after ${after}`);
  assert.deepEqual(triangleSets(out, faces), triangleSets(indices, faces));
  assert.deepEqual(reorderForCache(indices, faces, vertices), out);
  assert.deepEqual(indices, shuffledGrid(60, 3, 3000).indices); // input untouched
});

test('reorderForCache: a fan, a lone triangle, degenerate triangles, faces sharing vertices', () => {
  // A fan of 3000 triangles round vertex 0, shuffled: one new vertex a triangle at best.
  const rnd = random(11), fan: number[][] = [];
  for (let i = 0; i < 3000; i++) fan.push([0, 1 + i, 1 + (i + 1) % 3000]);
  for (let i = fan.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [fan[i], fan[j]] = [fan[j]!, fan[i]!];
  }
  const fi = Uint32Array.from(fan.flat()), ff = [{ start: 0, count: fi.length }];
  const fo = reorderForCache(fi, ff, 3001);
  assert.ok(acmr(fo, 3001) < 1.05, `fan ${acmr(fo, 3001)}`);
  assert.deepEqual(triangleSets(fo, ff), triangleSets(fi, ff));
  // A lone triangle, a face with a repeated corner, and two faces using the same vertices.
  const mixed = Uint32Array.of(5, 6, 7, 1, 1, 2, 2, 3, 1, 3, 1, 4, 1, 2, 3, 3, 4, 1, 4, 2, 1);
  const mf = [{ start: 0, count: 3 }, { start: 3, count: 9 }, { start: 12, count: 9 }];
  const mo = reorderForCache(mixed, mf, 8);
  assert.deepEqual(triangleSets(mo, mf), triangleSets(mixed, mf));
  assert.deepEqual(Array.from(mo.subarray(0, 3)), [5, 6, 7]);
  assert.deepEqual(reorderForCache(new Uint32Array(), [], 0), new Uint32Array());
});

test('reorderForCache: a face of two pieces, and a face over the vertices of one before it', () => {
  // Face 1: two 20 x 20 grids, vertices 0-440 and 441-881, their triangles interleaved and shuffled; face 2: the
  // first grid's triangles again, shuffled otherwise.
  const a = shuffledGrid(20, 5).indices, b = shuffledGrid(20, 6).indices, c = shuffledGrid(20, 7).indices;
  const indices = new Uint32Array(a.length + b.length + c.length);
  for (let t = 0; t < a.length / 3; t++) {
    for (let j = 0; j < 3; j++) {
      indices[6 * t + j] = a[3 * t + j]!;
      indices[6 * t + 3 + j] = b[3 * t + j]! + 441;
    }
  }
  indices.set(c, a.length + b.length);
  const cut = a.length + b.length, faces = [{ start: 0, count: cut }, { start: cut, count: c.length }];
  const out = reorderForCache(indices, faces, 882);
  assert.deepEqual(triangleSets(out, faces), triangleSets(indices, faces));
  assert.ok(acmr(indices.subarray(cut), 882) > 2);
  const first = acmr(out.subarray(0, cut), 882), second = acmr(out.subarray(cut), 882);
  assert.ok(first < 0.75 && second < 0.75, `${first} ${second}`);
});

test('firstUseOrder, renumberIndices and permuteVertices: first use, then the unused in order', () => {
  const indices = Uint32Array.of(4, 2, 5, 2, 0, 5);
  const order = firstUseOrder(indices, 7); // 4->0, 2->1, 5->2, 0->3; unused 1->4, 3->5, 6->6
  assert.deepEqual(Array.from(order), [3, 4, 1, 5, 0, 2, 6]);
  assert.deepEqual(Array.from(renumberIndices(indices, order)), [0, 1, 2, 1, 3, 2]);
  const pos = Float32Array.from({ length: 21 }, (_, i) => i);
  const moved = permuteVertices(pos, order, 3);
  assert.ok(moved instanceof Float32Array);
  assert.deepEqual(Array.from(moved), [12, 13, 14, 6, 7, 8, 15, 16, 17, 0, 1, 2, 3, 4, 5, 9, 10, 11, 18, 19, 20]);
  const oct = permuteVertices(Int8Array.of(0, 1, 10, 11, 20, 21, 30, 31, 40, 41, 50, 51, 60, 61), order, 2);
  assert.ok(oct instanceof Int8Array);
  assert.deepEqual(Array.from(oct), [40, 41, 20, 21, 50, 51, 0, 1, 10, 11, 30, 31, 60, 61]);
});

test('narrowIndices: 16 bits up to 65535 vertices, 65535 itself never an index', () => {
  const i = Uint32Array.of(0, 65534, 7);
  const narrow = narrowIndices(i, 65535);
  assert.ok(narrow instanceof Uint16Array);
  assert.deepEqual(Array.from(narrow), [0, 65534, 7]);
  const wide = Uint32Array.of(0, 65535, 7);
  const kept = narrowIndices(wide, 65536);
  assert.ok(kept instanceof Uint32Array);
  assert.deepEqual(Array.from(kept), [0, 65535, 7]);
});
