// A mesh's classes (split.ts): made by position, checked, merged, and carried through copies, renumbering and
// concatenation; expectations worked out by hand on a cube of 24 split vertices.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkSplitOf, faceNeighbours, manifoldProblems, mergedIndices, mergePairs, splitAfterCopies,
  splitAfterRenumber, splitAfterTouch, splitByPosition, splitConcat, toMesh, topologyProblems, withSplit }
  from '../src/index.ts';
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
  const c = splitByPosition(positions);
  assert.equal(c.splitOfBy, 'position');
  assert.deepEqual(Array.from(c.splitOf!), EXPECTED);
  const one = splitByPosition(Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0));
  assert.deepEqual(one, { splitOfBy: 'position' });
  // -0 and 0 one position.
  assert.deepEqual(Array.from(splitByPosition(Float32Array.of(0, 0, 0, -0, 0, 0)).splitOf!), [0, 0]);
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
  const a = { splitOf: Uint32Array.of(0, 0), splitOfBy: 'topology' as const, vertices: 2 };
  assert.deepEqual(splitConcat([a, { splitOfBy: 'topology', vertices: 1 }], p),
    { splitOf: Uint32Array.of(0, 0, 2), splitOfBy: 'topology' });
  assert.deepEqual(splitConcat([{ splitOfBy: 'topology', vertices: 2 }, { splitOfBy: 'topology', vertices: 1 }], p),
    { splitOfBy: 'topology' });
  // A later part's classes after the earlier parts' vertices.
  assert.deepEqual(splitConcat([{ splitOfBy: 'topology', vertices: 1 }, a], p),
    { splitOf: Uint32Array.of(0, 1, 1), splitOfBy: 'topology' });
  assert.deepEqual(splitConcat([a, { splitOfBy: 'position', vertices: 1 }], p),
    { splitOf: Uint32Array.of(0, 0, 0), splitOfBy: 'position' });
  assert.deepEqual(splitConcat([a, { vertices: 1 }], p), {});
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
