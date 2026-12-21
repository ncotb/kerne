// A mesh's classes (split.ts): made by position, checked, merged, and carried through copies, renumbering and
// concatenation; expectations worked out by hand on a cube of 24 split vertices.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkSplitOf, classesByPosition, faceNeighbours, fansOf, manifoldProblems, mergedIndices, mergePairs,
  splitAfterCopies, splitAfterRenumber, splitAfterTouch, splitByPosition, splitConcat, splitPerFan, toMesh,
  topologyProblems, withSplit } from '../src/index.ts';
import { cube } from '../../cad-brep/test/models.ts';

// The unit cube's corners, then its faces by corner (each wound outward), each face its own 4 vertices.
const CORNERS = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
const FACES = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
const positions = Float32Array.from(FACES.flatMap((f) => f.flatMap((c) => CORNERS[c]!)));
const indices = Uint32Array.from(FACES.flatMap((_, f) => [4 * f, 4 * f + 1, 4 * f + 2, 4 * f + 0, 4 * f + 2,
  4 * f + 3]));
// Each vertex's class: the first vertex at its corner (corners 0, 3, 2, 1 first met at vertices 0-3; 4-7 at 4-7).
const EXPECTED = [0, 1, 2, 3, 4, 5, 6, 7, 0, 3, 5, 4, 3, 2, 6, 5, 2, 1, 7, 6, 1, 0, 4, 7];

test('splitByPosition: each vertex a split of the first at its position; none stored where none is shared', () => {
  const c = splitByPosition(positions, indices);
  assert.equal(c.splitOfBy, 'position');
  assert.deepEqual(Array.from(c.splitOf!), EXPECTED);
  const one = splitByPosition(Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0), Uint32Array.of(0, 1, 2));
  assert.deepEqual(one, { splitOfBy: 'position' });
  // -0 and 0 one position.
  assert.deepEqual(Array.from(splitByPosition(Float32Array.of(0, 0, 0, -0, 0, 0), new Uint32Array()).splitOf!), [0, 0]);
});

test('classesByPosition: a mesh without classes welded once, in place; one with classes, by topology or the '
  + 'identity, left as it is', () => {
  const m: { positions: Float32Array; indices: Uint32Array; splitOf?: Uint32Array; splitOfBy?: 'topology' | 'position' }
    = { positions, indices };
  assert.equal(classesByPosition(m), m);
  assert.deepEqual([Array.from(m.splitOf!), m.splitOfBy], [EXPECTED, 'position']);
  const own = { positions, indices, splitOfBy: 'topology' as const };
  classesByPosition(own);
  assert.deepEqual(own, { positions, indices, splitOfBy: 'topology' });
  // None shared: only the field.
  const one = { positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0), indices: Uint32Array.of(0, 1, 2) };
  assert.deepEqual(Object.keys(classesByPosition(one)).sort(), ['indices', 'positions', 'splitOfBy']);
});

test('mergedIndices and topologyProblems: the split cube closed by its classes, open without them', () => {
  // Every face alone: its 4 sides each a boundary edge.
  assert.deepEqual(manifoldProblems(positions, indices), [{ kind: 'boundary', edges: 24 }]);
  const splitOf = Uint32Array.from(EXPECTED);
  const merged = mergedIndices({ indices, splitOf });
  assert.deepEqual(Array.from(merged.subarray(6, 12)), [4, 5, 6, 4, 6, 7]);
  assert.deepEqual(Array.from(merged.subarray(12, 18)), [0, 3, 5, 0, 5, 4]);
  assert.deepEqual(topologyProblems({ positions, indices, splitOf, splitOfBy: 'topology' }),
    { by: 'topology', problems: [] });
  // The identity, said: every face alone again.
  assert.deepEqual(topologyProblems({ positions, indices, splitOfBy: 'topology' }),
    { by: 'topology', problems: [{ kind: 'boundary', edges: 24 }] });
  // Unknown: welded by position.
  assert.deepEqual(topologyProblems({ positions, indices }), { by: 'position', problems: [] });
  assert.equal(mergedIndices({ indices }), indices);
});

test('mergePairs: each vertex that is a split of another, with its representative', () => {
  const pairs = mergePairs({ splitOf: Uint32Array.from(EXPECTED) });
  assert.equal(pairs.length, 32);
  assert.deepEqual(Array.from(pairs.subarray(0, 8)), [8, 0, 9, 3, 10, 5, 11, 4]);
  assert.deepEqual(Array.from(pairs.subarray(28)), [22, 4, 23, 7]);
  assert.equal(mergePairs({}).length, 0);
});

test('checkSplitOf: each kind of invalid class, with its first vertex and count', () => {
  const p3 = Float32Array.of(0, 0, 0, 0, 0, 0, 0, 0, 0);
  assert.deepEqual(checkSplitOf({ positions, splitOf: Uint32Array.from(EXPECTED) }), []);
  assert.deepEqual(checkSplitOf({ positions: p3 }), []);
  assert.deepEqual(checkSplitOf({ positions: p3, splitOf: Uint32Array.of(0, 0) }),
    [{ kind: 'length', length: 2, vertices: 3 }]);
  assert.deepEqual(checkSplitOf({ positions: p3, splitOf: Uint32Array.of(0, 5, 7) }),
    [{ kind: 'outOfRange', vertex: 1, count: 2 }]);
  // Vertex 2's representative 1 is itself a split of 0.
  assert.deepEqual(checkSplitOf({ positions: p3, splitOf: Uint32Array.of(0, 0, 1) }),
    [{ kind: 'notIdempotent', vertex: 2, count: 1 }]);
  assert.deepEqual(checkSplitOf({ positions: p3, splitOf: Uint32Array.of(1, 1, 2) }),
    [{ kind: 'notSmallest', vertex: 0, count: 1 }]);
  assert.deepEqual(checkSplitOf({ positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 0, -0),
    splitOf: Uint32Array.of(0, 0, 0) }), [{ kind: 'positionDiffers', vertex: 1, count: 1 }]);
});

test('splitAfterCopies: each copy a split of its vertex\'s class; unknown stays unknown', () => {
  const c = splitAfterCopies({ splitOf: Uint32Array.from(EXPECTED), splitOfBy: 'topology' }, 24, [0, 9]);
  assert.deepEqual(Array.from(c.splitOf!.subarray(22)), [4, 7, 0, 3]);
  assert.equal(c.splitOfBy, 'topology');
  assert.deepEqual(Array.from(splitAfterCopies({ splitOfBy: 'position' }, 3, [2]).splitOf!), [0, 1, 2, 2]);
  assert.deepEqual(splitAfterCopies({ splitOfBy: 'position' }, 3, []), { splitOfBy: 'position' });
  assert.deepEqual(splitAfterCopies({}, 3, [2]), {});
});

test('splitAfterRenumber: a class whose representative is dropped takes its smallest kept member', () => {
  // Classes {0, 1, 2} and {3, 4}; vertex 0 dropped, the rest one down.
  const c = splitAfterRenumber({ splitOf: Uint32Array.of(0, 0, 0, 3, 3), splitOfBy: 'topology' },
    Int32Array.of(-1, 0, 1, 2, 3), 4);
  assert.deepEqual(c, { splitOf: Uint32Array.of(0, 0, 2, 2), splitOfBy: 'topology' });
  // Reordered: 4 first, then 3, 2, 1, 0.
  assert.deepEqual(Array.from(splitAfterRenumber({ splitOf: Uint32Array.of(0, 0, 0, 3, 3), splitOfBy: 'position' },
    Int32Array.of(4, 3, 2, 1, 0), 5).splitOf!), [0, 0, 2, 2, 2]);
  // What's left shares nothing: no array.
  assert.deepEqual(splitAfterRenumber({ splitOf: Uint32Array.of(0, 0, 2), splitOfBy: 'position' },
    Int32Array.of(0, -1, 1), 2), { splitOfBy: 'position' });
  assert.deepEqual(splitAfterRenumber({}, Int32Array.of(0), 1), {});
});

test('splitConcat: by topology each part keeps its own; by position welded again; unknown if any part is', () => {
  const p = Float32Array.of(0, 0, 0, 0, 0, 0, 0, 0, 0);
  const none = new Uint32Array();
  const a = { splitOf: Uint32Array.of(0, 0), splitOfBy: 'topology' as const, vertices: 2 };
  assert.deepEqual(splitConcat([a, { splitOfBy: 'topology', vertices: 1 }], p, none),
    { splitOf: Uint32Array.of(0, 0, 2), splitOfBy: 'topology' });
  assert.deepEqual(splitConcat([{ splitOfBy: 'topology', vertices: 2 }, { splitOfBy: 'topology', vertices: 1 }], p,
    none),
    { splitOfBy: 'topology' });
  // A later part's classes after the earlier parts' vertices.
  assert.deepEqual(splitConcat([{ splitOfBy: 'topology', vertices: 1 }, a], p, none),
    { splitOf: Uint32Array.of(0, 1, 1), splitOfBy: 'topology' });
  assert.deepEqual(splitConcat([a, { splitOfBy: 'position', vertices: 1 }], p, none),
    { splitOf: Uint32Array.of(0, 0, 0), splitOfBy: 'position' });
  assert.deepEqual(splitConcat([a, { vertices: 1 }], p, none), {});
});

test('withSplit: both fields replaced, set or removed as the classes say', () => {
  const m = { indices, splitOf: Uint32Array.of(0), splitOfBy: 'topology' as const };
  assert.deepEqual(withSplit(m, { splitOfBy: 'position' }), { indices, splitOfBy: 'position' });
  assert.deepEqual(withSplit(m, {}), { indices });
});

test('toMesh: a result\'s classes on its mesh, the identity as the identity', () => {
  const r = { origin: [0, 0, 0] as [number, number, number], positions, indices, faces: [],
    splitOf: Uint32Array.from(EXPECTED), splitOfBy: 'topology' as const, diagnostics: [] };
  const m = toMesh(r);
  assert.deepEqual([m.splitOf, m.splitOfBy], [r.splitOf, 'topology']);
  const { splitOf: _, ...identity } = r;
  const n = toMesh({ ...identity, splitOfBy: 'position' });
  assert.deepEqual(['splitOf' in n, n.splitOfBy], [false, 'position']);
});

test('splitAfterTouch: a touched vertex one with those at it in its face and its neighbours, not others', () => {
  // Vertices 0-2 at one point in faces 1, 2 and 3; vertex 3, added, there too in face 2. Faces 1 and 2 neighbours,
  // 3 neither's.
  const p = Float32Array.of(1, 2, 3, 1, 2, 3, 1, 2, 3, 1, 2, 3);
  const r = { positions: p, indices: Uint32Array.of(0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3),
    faces: [{ entityId: 1, start: 0, count: 3 }, { entityId: 2, start: 3, count: 3 },
      { entityId: 3, start: 6, count: 3 }, { entityId: 2, start: 9, count: 3 }] };
  const near = (a: number | null, b: number | null) => a !== null && b !== null && (a === b || a + b === 3);
  assert.deepEqual(splitAfterTouch({ splitOfBy: 'topology' }, 3, r, [3], near),
    { splitOf: Uint32Array.of(0, 0, 2, 0), splitOfBy: 'topology' });
  // Nothing touched: the classes as they were (the identity).
  assert.deepEqual(splitAfterTouch({ splitOfBy: 'topology' }, 3, r, [], near), { splitOfBy: 'topology' });
  // By position: made again by position, every face alike.
  assert.deepEqual(splitAfterTouch({ splitOfBy: 'position' }, 3, r, [3], near),
    { splitOf: Uint32Array.of(0, 0, 0, 0), splitOfBy: 'position' });
});

test('faceNeighbours: each of a cube\'s faces itself and the 4 it shares an edge with', () => {
  const d = cube().finish(), ids = Array.from(d.face.id), near = faceNeighbours(d);
  for (const a of ids) {
    assert.equal(ids.filter((b) => b !== a && near(a, b)).length, 4, `face ${a}`);
    assert.ok(near(a, a) && !near(a, null) && !near(null, null));
  }
});

test('fansOf: corners joined through the edges they share at their vertex, overused ones too; only multi-fan vertices',
  () => {
  const fans = (m: number[], n = 8) => {
    const r = fansOf(Uint32Array.from(m), n);
    return [Array.from(r.fanOfCorner), Array.from(r.multiFan)];
  };
  // Two triangles meeting only at vertex 0: every corner its own fan, vertex 0 two.
  assert.deepEqual(fans([0, 1, 2, 0, 3, 4]), [[0, 1, 2, 3, 4, 5], [0]]);
  // A quad's two triangles: their corners at 0 and at 2 joined through the diagonal (0, 2).
  assert.deepEqual(fans([0, 1, 2, 0, 2, 3]), [[0, 1, 2, 0, 2, 3], []]);
  // An edge used three times (two of them the same way) joins all three at both its ends.
  assert.deepEqual(fans([0, 1, 2, 0, 1, 3, 1, 0, 4]), [[0, 1, 2, 0, 1, 3, 1, 0, 4], []]);
  // A triangle with all three corners at vertex 0 is no fan of it; one with two there joins them, and its edge (0, 1)
  // nothing at 0 beyond itself.
  assert.deepEqual(fans([0, 0, 0, 0, 1, 2]), [[0, 0, 0, 1, 2, 3], []]);
  assert.deepEqual(fans([0, 0, 1, 0, 2, 3]), [[0, 0, 1, 2, 3, 4], [0]]);
  // A ring of four triangles around 0, and a fifth meeting it only there: two fans at 0.
  assert.deepEqual(fans([0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 1, 0, 5, 6])[1], [0]);
  // A few corners of many vertices (a face's range of a large mesh): the same fans, by the vertices' own numbers.
  assert.deepEqual(fans([1000, 1001, 1002, 1000, 1003, 1004], 1e6), [[0, 1, 2, 3, 4, 5], [1000]]);
  assert.deepEqual(fans([1000, 1001, 1002, 1000, 1002, 1003], 1e6), [[0, 1, 2, 0, 2, 3], []]);
});

test('fansOf: a call per face over a part costs the part\'s size, not faces x vertices', () => {
  // A part of n faces, each a quad of four vertices of its own (two triangles), fansOf called on each face's range
  // with the part's vertex count: the work summed over the faces doubles with the faces, not quadruples.
  const perFace = (n: number) => {
    const merged = new Uint32Array(6 * n);
    for (let f = 0; f < n; f++) merged.set([4 * f, 4 * f + 1, 4 * f + 2, 4 * f, 4 * f + 2, 4 * f + 3], 6 * f);
    let work = 0;
    for (let f = 0; f < n; f++) {
      const r = fansOf(merged.subarray(6 * f, 6 * f + 6), 4 * n);
      assert.deepEqual(Array.from(r.fanOfCorner), [0, 1, 2, 0, 2, 3]);
      work += r.work;
    }
    return work;
  };
  const w1 = perFace(1000), w2 = perFace(2000);
  // (Every corner is walked at least once: a count below that counts nothing.)
  assert.ok(w1 >= 6000 && w2 <= 2.2 * w1, `work ${w1} for 1000 faces, ${w2} for 2000`);
  // The whole part in one call the same: linear in its corners and vertices.
  const whole = (n: number) => fansOf(new Uint32Array(6 * n).map((_, k) => 4 * Math.floor(k / 6)
    + [0, 1, 2, 0, 2, 3][k % 6]!), 4 * n).work;
  // (At least each corner and each vertex once.)
  assert.ok(whole(1000) >= 10000 && whole(2000) <= 2.2 * whole(1000), `work ${whole(1000)}, ${whole(2000)}`);
});

// Two triangles meeting only at the origin (vertices 0 and 3), and a third sharing the first's edge from the origin to
// (0, 1, 0) through vertices of its own (6 and 7).
const bow = Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, -1, 1, 0);
const bowIx = Uint32Array.of(0, 1, 2, 3, 4, 5, 6, 8, 7);

test('splitByPosition: points that coincide without an edge stay apart, one class per fan', () => {
  // By position alone 3 and 6 would be splits of 0, 7 of 2; 3's triangle shares no edge with 0's: its own.
  assert.deepEqual(Array.from(splitByPosition(bow, bowIx).splitOf!), [0, 1, 2, 3, 4, 5, 0, 2, 8]);
  // Without the third triangle nothing is shared: no array.
  assert.deepEqual(splitByPosition(bow.slice(0, 18), bowIx.slice(0, 6)), { splitOfBy: 'position' });
  // The unknown state's weld (topologyProblems) the same: two triangles touching at a point are two open sheets.
  const t = topologyProblems({ positions: bow.slice(0, 18), indices: bowIx.slice(0, 6) });
  assert.equal(t.by, 'position');
  assert.deepEqual(fansOf(mergedIndices({ ...splitByPosition(bow, bowIx), indices: bowIx }), 9).multiFan.length, 0);
});

test('splitPerFan: fans of different faces apart, of one face or one vertex index kept one', () => {
  const merged = { splitOf: Uint32Array.of(0, 1, 2, 0, 4, 5, 0, 2, 8), splitOfBy: 'topology' as const };
  // Faces 7 (triangles 1 and 3) and 8 (triangle 2): the class at the origin split, 3 its own.
  const byFace = Float64Array.of(7, 7, 7, 8, 8, 8, 7, 7, 7);
  assert.deepEqual(Array.from(splitPerFan(merged, bowIx, byFace).splitOf!), [0, 1, 2, 3, 4, 5, 0, 2, 8]);
  // All three of face 7: a face's mesh meeting itself at a point, kept for the checks to report.
  assert.deepEqual(Array.from(splitPerFan(merged, bowIx, new Float64Array(9).fill(7)).splitOf!),
    Array.from(merged.splitOf));
  // A vertex without a face (-1) joins by nothing but its fan.
  assert.deepEqual(Array.from(splitPerFan(merged, bowIx, Float64Array.of(7, 7, 7, -1, -1, -1, 7, 7, 7)).splitOf!),
    [0, 1, 2, 3, 4, 5, 0, 2, 8]);
  // Two fans through one vertex index (0 in triangles 1 and 2) stay one; the third, 3's, comes apart.
  const shared = { splitOf: Uint32Array.of(0, 1, 2, 0, 4, 5, 6, 7), splitOfBy: 'position' as const };
  assert.deepEqual(splitPerFan(shared, Uint32Array.of(0, 1, 2, 0, 4, 5, 3, 6, 7)), { splitOfBy: 'position' });
  // A fan reaching the class through two vertex indices (triangles 2 and 4 through 0 and 8) is one with the fan it
  // shares index 0 with (triangle 1's): 8 stays a split of 0.
  const two = { splitOf: Uint32Array.of(0, 1, 2, 0, 4, 5, 6, 7, 0), splitOfBy: 'position' as const };
  assert.deepEqual(Array.from(splitPerFan(two, Uint32Array.of(0, 1, 2, 0, 4, 5, 3, 6, 7, 8, 5, 4)).splitOf!),
    [0, 1, 2, 3, 4, 5, 6, 7, 0]);
  // Unused members of a split class are their own; unknown and identity classes pass through.
  assert.deepEqual(Array.from(splitPerFan({ splitOf: Uint32Array.of(0, 1, 2, 0, 4, 5, 0), splitOfBy: 'position' },
    Uint32Array.of(0, 1, 2, 3, 4, 5)).splitOf ?? []), []);
  assert.deepEqual(splitPerFan({}, bowIx), {});
  assert.deepEqual(splitPerFan({ splitOfBy: 'topology' }, bowIx), { splitOfBy: 'topology' });
});
