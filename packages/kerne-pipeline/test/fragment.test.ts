// Fragments (fragment.ts): what an import takes, ids carried over from an earlier fragment, edges found, the import
// runner. Expectations by hand from cad-scene's placedScene, whose ids (giveSceneIds' order) are: materials red 1,
// green 2; layer 3; parts a 4, b 5; component asm 6 with its placements of a 7 and b 8; component top 9 with its
// occurrence of asm 10; the roots top 11 and asm 12; the root part b 13; nextId 14.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { giveSceneIds, hasCode, identity, PoolError, type PoolErrorCode, type Scene, sceneNodes, sceneProblems }
  from '@ncotb/cad-scene';
import { Executor, isProblem, parseOptree } from '@ncotb/kerne-optree';
import { placedScene } from '../../cad-scene/test/unplaced.ts';
import { carryIds, detectEdges, type Fragment, FragmentError, Fragments, healRest, importFragment, importKeys,
  importRunner, type ModelEvent, PartStore, partsLackingMesh, prepareImports, takeOf } from '../src/index.ts';

const ids = (s: Scene) => [...sceneNodes(s)].map((n) => n.node.id);
const names = (s: Scene) => ({ parts: s.parts.map((p) => p.name), components: s.components.map((c) => c.name) });

test('take: all, parts, definitions', () => {
  const all = placedScene();
  assert.equal(takeOf(all, { kind: 'all' }), all);
  assert.equal(all.roots.length, 2);
  const parts = takeOf(placedScene(), { kind: 'parts' })!;
  assert.deepEqual(names(parts), { parts: ['a', 'b'], components: [] });
  assert.deepEqual([parts.roots, parts.rootParts, parts.overrides], [[], [], []]);
  // The layer keeps its parts.
  assert.deepEqual(parts.layers[0]!.parts, [0]);
  const defs = takeOf(placedScene(), { kind: 'definitions' })!;
  assert.deepEqual(names(defs), { parts: ['a', 'b'], components: ['asm', 'top'] });
  assert.deepEqual([defs.roots, defs.rootParts, defs.overrides], [[], [], []]);
  assert.deepEqual(sceneProblems(defs), []);
});

test('take a subtree: its path; none there, undefined', () => {
  const s = takeOf(placedScene(), { kind: 'subtree', path: 'top/asm' })!;
  assert.deepEqual(names(s).components, ['asm']);
  assert.equal(takeOf(placedScene(), { kind: 'subtree', path: 'nothing' }), undefined);
});

test('take named definitions: each so named with what it places, placed nowhere; names matching nothing warned of',
  () => {
    const asm = takeOf(placedScene(), { kind: 'only', names: ['asm'] })!;
    assert.deepEqual(names(asm), { parts: ['a', 'b'], components: ['asm'] });
    assert.deepEqual(asm.components[0]!.parts.map((r) => r.part), [0, 1]);
    assert.deepEqual(asm.roots, []);
    assert.deepEqual(sceneProblems(asm), []);
    // top places asm, which places a and b: all kept, top's occurrence pointing at asm's new index.
    const top = takeOf(placedScene(), { kind: 'only', names: ['top'] })!;
    assert.deepEqual(names(top), { parts: ['a', 'b'], components: ['asm', 'top'] });
    const b = takeOf(placedScene(), { kind: 'only', names: ['b', 'zz', 'b', 'yy', 'zz'] })!;
    assert.deepEqual(names(b), { parts: ['b'], components: [] });
    // The layer's part a goes; its face on b stays, at b's new index.
    assert.deepEqual(b.layers[0]!.parts, []);
    assert.deepEqual(b.layers[0]!.faces, [{ part: 0, face: 1 }]);
    const warned = b.diagnostics.filter((d) => hasCode(d, 'import.namesUnmatched'));
    assert.equal(warned.length, 1);
    assert.equal(warned[0]!.severity, 'warning');
    assert.deepEqual(warned[0]!.data, { names: ['zz', 'yy'] });
    assert.ok(!takeOf(placedScene(), { kind: 'only', names: ['a'] })!.diagnostics
      .some((d) => hasCode(d, 'import.namesUnmatched')));
  });

/** A translation, as placedScene's placements are (identity with x, y, z in the last column). */
function at(x: number, y = 0, z = 0): ReturnType<typeof identity> {
  const m = identity();
  m[12] = x;
  m[13] = y;
  m[14] = z;
  return m;
}

/** carryIds' counts without its work. */
const tiers = (r: ReturnType<typeof carryIds>) => ({ source: r.source, path: r.path, placement: r.placement,
  fresh: r.fresh, lost: r.lost });

/** `scene` with every node renumbered from 1000, as an import numbers a fragment afresh. */
/** A scene's ids given afresh, 1 up in sceneNodes' order (giveSceneIds alone keeps those it has). */
function numbered(scene: Scene): void {
  for (const { node } of sceneNodes(scene)) delete node.id;
  delete scene.nextId;
  giveSceneIds(scene);
}

function renumbered(scene: Scene): Scene {
  for (const { node } of sceneNodes(scene)) node.id = 1000 + (node.id ?? 0);
  return scene;
}

test('carryIds: the same scene made again keeps every id; by source only from the same bytes', () => {
  const next = renumbered(placedScene());
  const r = carryIds(next, placedScene(), true);
  assert.deepEqual(ids(next), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  // By source: a (#10), asm (#20), top's occurrence of asm (#30); the other ten by path.
  assert.deepEqual(tiers(r), { source: 3, path: 10, placement: 0, fresh: 0, lost: [] });
  assert.equal(next.nextId, 14);
  // From other bytes: the same ids, every one by path.
  const other = renumbered(placedScene());
  assert.deepEqual(tiers(carryIds(other, placedScene(), false)), { source: 0, path: 13, placement: 0, fresh: 0,
    lost: [] });
  assert.deepEqual(ids(other), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
});

test('carryIds: an equal source number in other bytes matches nothing; in the same bytes, it does', () => {
  // A revision renumbered: #10 now b's, a's #99. From other bytes a and b keep theirs by path.
  const revised = () => {
    const s = renumbered(placedScene());
    s.parts[0]!.sources = [{ format: 'step', id: 99 }];
    s.parts[1]!.sources = [{ format: 'step', id: 10 }];
    return s;
  };
  const next = revised();
  const r = carryIds(next, placedScene(), false);
  assert.deepEqual(next.parts.map((p) => p.id), [4, 5]);
  assert.equal(r.source, 0);
  // Said to be the same bytes, #10 is taken at its word: b takes a's 4; a, its path's id (4) taken, fresh.
  const same = revised();
  carryIds(same, placedScene(), true);
  assert.deepEqual(same.parts.map((p) => p.id), [14, 4]);
});

test('carryIds: renamed and reordered, matched by source (same bytes), by name, then by place', () => {
  const next = placedScene();
  // a renamed a2 (its source #10 still matches), the parts' order swapped, a new part c at the end.
  next.parts.reverse();
  for (const c of next.components) for (const r of c.parts) r.part = 1 - r.part;
  for (const r of next.rootParts ?? []) r.part = 1 - r.part;
  next.layers[0]!.parts = [1];
  next.layers[0]!.faces = [{ part: 0, face: 1 }];
  next.parts[1]!.name = 'a2';
  next.parts.push({ ...next.parts[0]!, name: 'c', sources: [] });
  giveSceneIds(next);
  const earlier = placedScene();
  earlier.nextId = 40;
  const r = carryIds(next, earlier, true);
  // Parts b 5 (by name), a2 4 (by source), c fresh 40. asm's placement of a2 is named for its target, a2, a name
  // earlier hadn't: by its place (asm 6, a2 4, at 10), a's placement 7.
  assert.deepEqual(ids(next), [1, 2, 3, 5, 4, 40, 6, 7, 8, 9, 10, 11, 12, 13]);
  assert.deepEqual(tiers(r), { source: 3, path: 9, placement: 1, fresh: 1, lost: [] });
  assert.equal(next.nextId, 41);
});

test('carryIds: definitions alike by name stay unmatched, and what they hold; the same bytes match them all', () => {
  // top renamed asm in both: two components named asm. top gets a source of its own (#40).
  const twin = () => {
    const s = placedScene();
    s.components[1]!.name = 'asm';
    s.components[1]!.sources = [{ format: 'step', id: 40 }];
    return s;
  };
  const next = renumbered(twin());
  const r = carryIds(next, twin(), false);
  // red, green, l, a, b by name; the rootPart b by name under the top. The two asm and, their parents unmatched,
  // asm's placements of a and b and top's occurrence; the roots (named asm both, under the top) whose targets are
  // unmatched: fresh, in sceneNodes' order from 14.
  assert.deepEqual(ids(next), [1, 2, 3, 4, 5, 14, 15, 16, 17, 18, 19, 20, 13]);
  assert.deepEqual(tiers(r), { source: 0, path: 6, placement: 0, fresh: 7, lost: [6, 7, 8, 9, 10, 11, 12] });
  // The same bytes: the components and top's occurrence by source; asm's placements under asm as matched by name;
  // the roots, alike by name, by place (their targets 9 and 6, their transforms).
  const same = renumbered(twin());
  const r2 = carryIds(same, twin(), true);
  assert.deepEqual(ids(same), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  assert.deepEqual(tiers(r2), { source: 4, path: 7, placement: 2, fresh: 0, lost: [] });
});

test('carryIds: placements alike by name matched by place, whatever their order; alike in place too, none', () => {
  // asm places b three times more, at 40, 50 and 60 (unnamed: each named for b).
  const bolts = (xs: number[]) => {
    const s = placedScene();
    for (const x of xs) s.components[0]!.parts.push({ part: 1, transform: at(x) });
    numbered(s);
    return s;
  };
  // Ids: red 1, green 2, l 3, a 4, b 5, asm 6, asm's placements a 7, b 8, b 9, b 10, b 11; top 12, its occurrence
  // 13; roots 14, 15; the rootPart 16; nextId 17.
  const earlier = () => bolts([40, 50, 60]);
  const next = renumbered(bolts([60, 40, 50]));
  const r = carryIds(next, earlier(), false);
  assert.deepEqual(next.components[0]!.parts.map((p) => p.id), [7, 8, 11, 9, 10]);
  assert.deepEqual(tiers(r), { source: 0, path: 12, placement: 4, fresh: 0, lost: [] });
  // One moved (50 to 55): fresh, its earlier id lost; two at one place (60 twice): both fresh, 11 lost.
  const moved = renumbered(bolts([40, 55, 60, 60]));
  const r2 = carryIds(moved, earlier(), false);
  assert.deepEqual(moved.components[0]!.parts.map((p) => p.id), [7, 8, 9, 17, 18, 19]);
  assert.deepEqual(tiers(r2), { source: 0, path: 12, placement: 2, fresh: 3, lost: [10, 11] });
  // The same bytes change none of that: placements have no source.
  const same = renumbered(bolts([40, 55, 60, 60]));
  carryIds(same, earlier(), true);
  assert.deepEqual(same.components[0]!.parts.map((p) => p.id), [7, 8, 9, 17, 18, 19]);
  // Alike in place before, one now: it takes neither (ids: asm's placements a 7, b 8, b 9, b 10; nextId 16).
  const one = renumbered(bolts([60]));
  const r3 = carryIds(one, bolts([60, 60]), false);
  assert.deepEqual(one.components[0]!.parts.map((p) => p.id), [7, 8, 16]);
  assert.deepEqual(r3.lost, [9, 10]);
});

test('carryIds: placements alike under two parents, each matched under its own', () => {
  // asm and top each place b at 40 and at 50: by place, the parent tells them apart.
  const two = () => {
    const s = placedScene();
    for (const c of s.components) c.parts.push({ part: 1, transform: at(40) }, { part: 1, transform: at(50) });
    numbered(s);
    return s;
  };
  // Ids: asm 6, its placements a 7, b 8, b 9, b 10; top 11, its placements b 12, b 13, its occurrence 14.
  const next = renumbered(two());
  next.components[1]!.parts.reverse();
  const r = carryIds(next, two(), false);
  assert.deepEqual(next.components.map((c) => c.parts.map((p) => p.id)), [[7, 8, 9, 10], [13, 12]]);
  assert.equal(r.placement, 5);
});

test('carryIds: placements alike by name and by transform told apart by their targets', () => {
  // asm places a and b, both named x, both at 40: the name alike, so by place, where only the target differs.
  const x = () => {
    const s = placedScene();
    s.components[0]!.parts.push({ part: 0, name: 'x', transform: at(40) }, { part: 1, name: 'x', transform: at(40) });
    numbered(s);
    return s;
  };
  // Ids: asm 6, its placements a 7, b 8, x (a) 9, x (b) 10.
  const next = renumbered(x());
  next.components[0]!.parts.reverse();
  const r = carryIds(next, x(), false);
  assert.deepEqual(next.components[0]!.parts.map((p) => p.id), [10, 9, 8, 7]);
  assert.equal(r.placement, 2);
});

test('carryIds: a placement under an unmatched parent is never taken for one at the top', () => {
  // The top places a, at 10 as asm does. asm renamed in next (and other bytes): unmatched, so its placements are
  // fresh, and so are top's occurrence of it and the root placing it (named for it, their target unmatched); the
  // top's a, moved to 11, keeps its id by name.
  const top = (xs: number[]) => {
    const s = placedScene();
    for (const x of xs) s.rootParts!.push({ part: 0, transform: at(x) });
    numbered(s);
    return s;
  };
  // Ids: asm 6, its placements a 7, b 8; top 9, its occurrence 10; roots 11, 12; the rootParts b 13, a 14 (and a 15).
  const next = renumbered(top([11]));
  next.components[0]!.name = 'asm2';
  const r = carryIds(next, top([10]), false);
  assert.deepEqual(next.rootParts!.map((p) => p.id), [13, 14]);
  assert.deepEqual(r.lost, [6, 7, 8, 10, 12]);
  // Two a at the top (at 10 and 50), so by place: the top's at 10 still its own.
  const twice = renumbered(top([10, 50]));
  twice.components[0]!.name = 'asm2';
  carryIds(twice, top([10, 50]), false);
  assert.deepEqual(twice.rootParts!.map((p) => p.id), [13, 14, 15]);
});

test('carryIds: a placement whose target is unmatched isn\'t matched by place', () => {
  // asm places b twice (at 40 and 50), so b's placements go by place. In next, b renamed (no source, so unmatched
  // by any tier): its placements can't be placed; a's keeps its id by name.
  const s0 = () => {
    const s = placedScene();
    s.components[0]!.parts.push({ part: 1, transform: at(40) });
    numbered(s);
    return s;
  };
  const next = renumbered(s0());
  next.parts[1]!.name = 'b2';
  const r = carryIds(next, s0(), true);
  // Ids earlier: a 4, b 5, asm 6, placements a 7, b 8, b 9; top 10, occurrence 11; roots 12, 13; rootPart 14.
  assert.deepEqual(next.components[0]!.parts.map((p) => p.id), [7, 16, 17]);
  assert.equal(next.parts[1]!.id, 15);
  assert.deepEqual(r.lost, [5, 8, 9, 14]);
});

test('carryIds: nodes sharing a source are never dealt in order; a node dropped since leaves its id lost', () => {
  const earlier = placedScene();
  // Two components with one source: asm's (step #20) given to top too.
  earlier.components[1]!.sources = [{ format: 'step', id: 20 }];
  const next = placedScene();
  next.components[1]!.sources = [{ format: 'step', id: 20 }];
  // A third with that source, and a name of its own: matched by neither; asm and top by name.
  next.components.push({ name: 'extra', sources: [{ format: 'step', id: 20 }], properties: {}, parts: [],
    children: [] });
  giveSceneIds(next);
  const r = carryIds(next, earlier, true);
  assert.deepEqual(ids(next), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 14, 11, 12, 13]);
  assert.deepEqual([r.source, r.fresh], [2, 1]);
  // b dropped: b's 5 and its placements' 8 and 13 lost, not given again.
  const fewer = placedScene();
  fewer.parts.pop();
  fewer.components[0]!.parts.pop();
  fewer.rootParts = [];
  fewer.layers[0]!.faces = [];
  giveSceneIds(fewer);
  assert.deepEqual(carryIds(fewer, placedScene(), true).lost, [5, 8, 13]);
  assert.deepEqual(ids(fewer), [1, 2, 3, 4, 6, 7, 9, 10, 11, 12]);
  // Lost ids ascending, whatever their order before: parts a and b numbered 5 and 4, both renamed (so are their
  // placements, named for them, whose targets are unmatched), with the rootPart b.
  const swapped = placedScene();
  swapped.parts[0]!.id = 5;
  swapped.parts[1]!.id = 4;
  const renamed = renumbered(placedScene());
  renamed.parts[0]!.name = 'x';
  renamed.parts[1]!.name = 'y';
  assert.deepEqual(carryIds(renamed, swapped, false).lost, [4, 5, 7, 8, 13]);
  // A later node, unmatched, fresh from 14, not 5.
  const after = structuredClone(fewer);
  after.parts.push({ ...after.parts[0]!, name: 'new', sources: [] });
  giveSceneIds(after);
  carryIds(after, fewer, true);
  assert.equal(after.parts[1]!.id, 14);
});

test('carryIds: an earlier id goes once, though another node takes its path', () => {
  // a renamed z (its source #10: a's id, 4) and a new part named a, no source: a's path, but 4 is taken.
  const next = placedScene();
  next.parts[0]!.name = 'z';
  next.parts.push({ ...next.parts[1]!, name: 'a', sources: [] });
  giveSceneIds(next);
  carryIds(next, placedScene(), true);
  assert.deepEqual(next.parts.map((p) => p.id), [4, 5, 14]);
});

test('carryIds: fresh ids above every earlier id, whatever its counter says', () => {
  const earlier = placedScene();
  delete earlier.nextId;
  const next = placedScene();
  next.parts.push({ ...next.parts[1]!, name: 'new', sources: [] });
  giveSceneIds(next);
  carryIds(next, earlier, false);
  assert.equal(next.parts[2]!.id, 14);
  assert.equal(next.nextId, 15);
});

test('carryIds: a part reference never takes an occurrence\'s id, though named the same or placed alike', () => {
  // top's occurrence of asm (10) gone; a part reference named asm in its place, at its transform: fresh.
  const next = placedScene();
  next.components[1]!.children = [];
  next.components[1]!.parts = [{ part: 0, name: 'asm', transform: at(0, 5) }];
  giveSceneIds(next);
  const r = carryIds(next, placedScene(), false);
  assert.equal(next.components[1]!.parts[0]!.id, 14);
  assert.deepEqual(r.lost, [10]);
});

test('carryIds: its work grows linearly with the scene', () => {
  // Parts named apart (half with sources), placed by asm under one name, each at its own place.
  const wide = (n: number): Scene => {
    const s = placedScene();
    const asm = s.components[0]!;
    for (let i = 0; i < n; i++) {
      s.parts.push({ ...s.parts[0]!, name: `p${i}`, sources: i % 2 ? [{ format: 'step', id: 100 + i }] : [] });
      asm.parts.push({ part: s.parts.length - 1, name: 'bolt', transform: at(i) });
    }
    giveSceneIds(s);
    return s;
  };
  const run = (n: number) => {
    const next = renumbered(wide(n));
    const r = carryIds(next, wide(n), true);
    assert.equal(r.fresh, 0);
    assert.equal(r.placement, n);
    return r.work;
  };
  const small = run(2000), large = run(16000);
  assert.ok(large / small < 8 * 1.2, `${small} then ${large}`);
  assert.ok(large / small > 8 * 0.8, `${small} then ${large}`);
});

/** An ASCII STL of a tetrahedron: four faces, every edge sharp (none on the file's own). */
const TET = new TextEncoder().encode(['solid t',
  ...[[[0, 0, 0], [0, 1, 0], [1, 0, 0]], [[0, 0, 0], [1, 0, 0], [0, 0, 1]], [[0, 0, 0], [0, 0, 1], [0, 1, 0]],
    [[1, 0, 0], [0, 1, 0], [0, 0, 1]]].flatMap((t) => ['facet normal 0 0 0', 'outer loop',
    ...t.map((v) => `vertex ${v.join(' ')}`), 'endloop', 'endfacet']), 'endsolid t', ''].join('\n'));
const HASH = 'ab'.repeat(32);
const LINE = `import a1 "t.stl" size=${TET.length} sha256=${HASH}`;
const tree = (lines: string[]) => {
  const r = parseOptree(['kerne 1 next=10', ...lines].join('\n') + '\n');
  assert.deepEqual(r.problems, []);
  return r.optree;
};

test('a fragment from a file: imported, edges found, parts in the store; made again, its ids carried', async () => {
  const keys = await importKeys(tree([LINE]));
  const k = keys.get('a1')!;
  assert.ok(!isProblem(k));
  const store = new PartStore();
  const made = (await importFragment({ format: 'stl', bytes: TET, name: 't.stl' }, k.params, { store }))!;
  const f = made.scene;
  assert.equal(f.parts.length, 1);
  // Each part's key the store's.
  assert.deepEqual(made.partKeys, [...store.keys()]);
  // The tet's six edges, each a polyline of its two corners (every corner has three: no chain passes one), sharp.
  const m = f.parts[0]!.meshesFromFile![0]!, ep = m.edgePositions!;
  assert.deepEqual(m.edges!.map((e) => [e.kind, e.source, e.count]), Array(6).fill(['shared', null, 2]));
  const corner = (k: number) => [0, 1, 2].map((i) => ep[3 * k + i]! + m.origin[i]!).join(' ');
  assert.deepEqual(m.edges!.map((e) => [corner(e.start), corner(e.start + 1)].sort().join(' | ')).sort(),
    ['0 0 0 | 0 0 1', '0 0 0 | 0 1 0', '0 0 0 | 1 0 0', '0 0 1 | 0 1 0', '0 0 1 | 1 0 0', '0 1 0 | 1 0 0']);
  for (const e of m.edges!) assert.ok(e.dihedral! > Math.PI / 6 && e.dihedral! <= Math.PI, `${e.dihedral}`);
  assert.equal(store.size, 1);
  assert.equal(f.parts[0]!.work, undefined);
  // The same geometry again: one entry, the mesh the store's.
  const again = (await importFragment({ format: 'stl', bytes: TET, name: 't.stl' }, k.params,
    { store, earlier: f }))!;
  const g = again.scene;
  assert.deepEqual(again.partKeys, made.partKeys);
  assert.equal(store.size, 1);
  assert.equal(g.parts[0]!.meshesFromFile![0], f.parts[0]!.meshesFromFile![0]);
  assert.deepEqual(ids(g), ids(f));
  // Its part renamed since (in the earlier fragment: as if the file said otherwise): from the same bytes its source
  // (stl #0) still matches; told otherwise, it's fresh.
  const renamed = structuredClone(f);
  renamed.parts[0]!.name = 'old';
  renamed.parts[0]!.id = 77;
  renamed.nextId = 78;
  const input = () => ({ format: 'stl', bytes: TET, name: 't.stl' }) as const;
  const same = (await importFragment(input(), k.params, { store, earlier: renamed, sameSource: true }))!.scene;
  assert.equal(same.parts[0]!.id, 77);
  const other = (await importFragment(input(), k.params, { store, earlier: renamed }))!.scene;
  assert.ok(other.parts[0]!.id! >= 78);
  // Given as the earlier fragment (its part keys): the same geometry matches by content, whatever the bytes; its root
  // placement by its place.
  const byContent = (await importFragment(input(), k.params, { store, earlier: { ...made, scene: renamed } }))!;
  assert.deepEqual([byContent.scene.parts[0]!.id, byContent.ledger!.carried.map((c) => c.tier)],
    [77, ['content', 'placement']]);
  // Found once: the mesh has its edges now. Edges off: none found.
  assert.equal(detectEdges(f, { edges: { angle: 30, grid: 0.001 } }), 0);
  const bare = (await importFragment({ format: 'stl', bytes: TET, name: 't.stl' }, { ...k.params, edges: 'off' },
    { store: new PartStore() }))!.scene;
  assert.equal(bare.parts[0]!.meshesFromFile![0]!.edges, undefined);
  // A part with a B-rep: its file meshes left without.
  const withModel = (await importFragment({ format: 'stl', bytes: TET, name: 't.stl' }, k.params,
    { store: new PartStore() }))!.scene;
  const mesh = withModel.parts[0]!.meshesFromFile![0]!;
  delete mesh.edges;
  delete mesh.edgePositions;
  withModel.parts[0]!.brep = {} as never;
  assert.equal(detectEdges(withModel, k.params), 0);
  assert.equal(mesh.edges, undefined);
});

test('prepareImports: an import made again carries ids by source only where its source\'s hash is the one before',
  async () => {
    const fragments = new Fragments(), store = new PartStore();
    const open = async () => ({ format: 'stl', bytes: TET, name: 't.stl' }) as const;
    const made = async (line: string) => {
      const t = tree([line]);
      assert.equal((await prepareImports(t, fragments, await importKeys(t), open, { store })).size, 0);
      return fragments.latest('a1')!;
    };
    // Its part renamed in the fragment kept, and its geometry key another, so only its source (stl #0) can match it.
    const rename = (f: Fragment) => {
      f.scene.parts[0]!.name = 'old';
      f.scene.parts[0]!.id = 77;
      f.scene.nextId = Math.max(f.scene.nextId ?? 0, 78);
      f.partKeys[0] = 'another';
    };
    rename(await made(LINE));
    assert.equal(fragments.latestSource('a1'), HASH);
    // Other options (another key: made again), the same hash: carried.
    const moved = await made(`${LINE} edges=off`);
    assert.equal(moved.scene.parts[0]!.id, 77);
    rename(moved);
    // Another hash (the same bytes opened, but the line says they differ): fresh; that hash now the latest's.
    const other = 'cd'.repeat(32);
    const revised = await made(`import a1 "t.stl" size=${TET.length} sha256=${other}`);
    assert.ok(revised.scene.parts[0]!.id! >= 78);
    assert.equal(fragments.latestSource('a1'), other);
    // Kept without a source: none said, so none matches by source.
    fragments.set('k', fragments.latest('a1')!, 'a1');
    assert.equal(fragments.latestSource('a1'), undefined);
  });

test('the import runner: a fragment grafted where its line says; not at hand, not ready, saying why', async () => {
  const t = tree([LINE, `import a2 "u.stl" size=1 sha256=${'cd'.repeat(32)}`,
    `import a3 "v.stl" size=1 sha256=${HASH} subtree="nothing"`, 'import a4 "w.stl"']);
  const keys = await importKeys(t);
  assert.ok(isProblem(keys.get('a4'), 'optree.badOperation'));
  const fragments = new Fragments();
  const opened: string[] = [];
  const failed = await prepareImports(t, fragments, keys, async (p) => {
    opened.push(p.source.name);
    return p.source.name === 't.stl' ? { format: 'stl', bytes: TET, name: 't.stl' } : p.source.name === 'v.stl'
      ? { format: 'stl', bytes: TET, name: 'v.stl' } : undefined;
  }, { store: new PartStore() }, (op) => [{ severity: 'error', message: `${op} failed`, source: null,
    code: 'import.unreadable', data: {} } as never]);
  assert.deepEqual(opened, ['t.stl', 'u.stl', 'v.stl']);
  assert.deepEqual([...failed.keys()], ['a2', 'a3']);
  assert.equal(failed.get('a2')!.why, 'noSource');
  assert.equal(failed.get('a3')!.why, 'failed');
  const r = new Executor({ runners: { import: importRunner(fragments, keys, failed) } }).run(t);
  assert.deepEqual(r.outcomes.map((o) => [o.operation, o.status, o.problem?.code,
    (o.problem?.data as { why?: string } | undefined)?.why]), [['a1', 'ran', undefined, undefined],
    ['a2', 'failed', 'optree.notReady', 'noSource'], ['a3', 'failed', 'optree.notReady', 'failed'],
    ['a4', 'failed', 'optree.badOperation', undefined]]);
  assert.equal(r.scene.parts.length, 1);
  assert.equal(r.scene.rootParts?.length ?? r.scene.roots.length, 1);
  // Made once: prepared again, only those not made opened.
  const again: string[] = [];
  await prepareImports(t, fragments, keys, async (p) => void again.push(p.source.name), { store: new PartStore() });
  assert.deepEqual(again, ['u.stl', 'v.stl']);
});

test('imports not run (suppressed, or past the bar) get no key and are not made', async () => {
  const t = tree([`-import a1 "s.stl" size=1 sha256=${HASH}`, `import a2 "t.stl" size=1 sha256=${HASH}`, 'rollback',
    `import a3 "r.stl" size=1 sha256=${HASH}`]);
  const keys = await importKeys(t);
  assert.deepEqual([...keys.keys()], ['a2']);
  const opened: string[] = [];
  await prepareImports(t, new Fragments(), keys, async (p) => void opened.push(p.source.name),
    { store: new PartStore() });
  assert.deepEqual(opened, ['t.stl']);
  // Given keys for every import (the same lines all run): still only those that run made.
  const all = await importKeys(tree(['s', 't', 'r']
    .map((x, i) => `import a${i + 1} "${x}.stl" size=1 sha256=${HASH}`)));
  opened.length = 0;
  await prepareImports(t, new Fragments(), all, async (p) => void opened.push(p.source.name),
    { store: new PartStore() });
  assert.deepEqual(opened, ['t.stl']);
});

test('partsLackingMesh: the placed B-rep parts without a mesh in the slot', () => {
  const s = placedScene();
  for (const p of s.parts) p.brep = {} as never;
  delete s.parts[0]!.meshForExport;
  s.parts[1]!.meshForRendering = s.parts[1]!.meshesFromFile![0];
  assert.deepEqual(partsLackingMesh(s, 'meshForExport'), [0]);
  assert.deepEqual(partsLackingMesh(s, 'meshForRendering'), [0]);
  assert.deepEqual(partsLackingMesh(s, 'meshForAnalysis'), [0, 1]);
  // A part without a model: not meshed.
  delete s.parts[1]!.brep;
  assert.deepEqual(partsLackingMesh(s, 'meshForAnalysis'), [0]);
});

// A pool running each job here, as a worker would: healing's own module and export.
const here = { run: async <T>(job: { module: string; export: string }, input: unknown,
  o: { onProgress?: (m: string) => void } = {}): Promise<T> => {
  const mod = await import(job.module) as Record<string, (i: unknown, p: (m: string) => void) => Promise<T>>;
  return mod[job.export]!(input, o.onProgress ?? (() => {}));
} };
const healStep = async () => {
  const { healTestScene, stepOf } = await import('../../cad-heal/test/scene.ts');
  return { format: 'step', bytes: stepOf(healTestScene()), name: 'h.step' } as const;
};

test('a fragment stopped keeps nothing, said by nothing; prepared again, made whole', async () => {
  const t = tree([LINE]);
  const keys = await importKeys(t);
  const k = keys.get('a1')!;
  assert.ok(!isProblem(k));
  const open = async () => ({ format: 'stl', bytes: TET, name: 't.stl' }) as const;
  // Stopped once imported (prepareImports asks first, importFragment next), then after healing (a pool given).
  for (const [stopAt, pool] of [[2, undefined], [3, here]] as const) {
    const fragments = new Fragments(), store = new PartStore();
    let asked = 0;
    const failed = await prepareImports(t, fragments, keys, open, { store, ...(pool ? { pool } : {}),
      cancelled: () => ++asked === stopAt });
    assert.equal(asked, stopAt);
    assert.deepEqual([[...fragments.keys()], fragments.latest('a1'), failed.size, store.size], [[], undefined, 0, 0]);
    await prepareImports(t, fragments, keys, open, { store, ...(pool ? { pool } : {}) });
    const made: Scene = fragments.get(k.key)!.scene;
    assert.equal(made.parts[0]!.meshesFromFile![0]!.edges!.length, 6);
    assert.equal(store.size, 1);
  }
  // Stopped in the first of two imports: the second not opened.
  const two = tree([LINE, `import a2 "u.stl" size=1 sha256=${'cd'.repeat(32)}`]);
  const opened: string[] = [];
  let asked = 0;
  const fragments = new Fragments();
  await prepareImports(two, fragments, await importKeys(two), async (p) => (opened.push(p.source.name), open()),
    { store: new PartStore(), cancelled: () => ++asked === 2 });
  assert.deepEqual([opened, [...fragments.keys()]], [['t.stl'], []]);
  // Stopped while healing (once a part is healed): none; again, every part healed.
  const input = await healStep();
  const store = new PartStore();
  let healed = 0;
  const stopped = await importFragment(input, k.params, { pool: here, workers: 1, store,
    emit: (e: ModelEvent) => void (e.type === 'healed' && healed++), cancelled: () => healed > 0 });
  assert.equal(stopped, undefined);
  assert.equal(store.size, 0);
  const whole = (await importFragment(input, k.params, { pool: here, workers: 2, store }))!.scene;
  assert.equal(whole.parts.length, 4);
  assert.ok(whole.parts.every((p) => p.brep?.analysis), 'every part healed');
  assert.equal(store.size, 4);
});

test('healing B-reps without a pool: refused (noPool), a failure prepareImports reports; heal off, made', async () => {
  const keys = await importKeys(tree([`import a1 "h.step" size=1 sha256=${HASH}`]));
  const k = keys.get('a1')!;
  assert.ok(!isProblem(k));
  const input = await healStep();
  const store = new PartStore();
  await assert.rejects(importFragment(input, k.params, { store }),
    (e) => e instanceof FragmentError && e.code === 'noPool');
  assert.equal(store.size, 0);
  const fragments = new Fragments();
  const errors: unknown[] = [];
  const failed = await prepareImports(tree([`import a1 "h.step" size=1 sha256=${HASH}`]), fragments, keys,
    async () => input, { store }, (_, e) => (errors.push(e), []));
  assert.equal(failed.get('a1')?.why, 'failed');
  assert.ok(errors.length === 1 && errors[0] instanceof FragmentError && errors[0].code === 'noPool');
  assert.equal(fragments.get(k.key), undefined);
  // Healing off: nothing to heal, made as imported.
  const off = (await importFragment(input, { ...k.params, heal: { ...k.params.heal, on: false } },
    { store }))!.scene;
  assert.equal(off.parts.length, 4);
  assert.ok(off.parts.every((p) => p.brep && !p.brep.analysis), 'none healed');
});

test('healing failed for the host (a job that threw, a build refused): refused, nothing kept; a part\'s own failure '
  + '(a trap) said and kept; one that may pass (a time limit, a lost worker) said, kept and listed unhealed; '
  + 'healRest heals those again', async () => {
  const keys = await importKeys(tree([`import a1 "h.step" size=1 sha256=${HASH}`]));
  const k = keys.get('a1')!;
  assert.ok(!isProblem(k));
  const input = await healStep();
  // A pool whose second healing job fails with `code`, the others healed here.
  const failing = (code: PoolErrorCode) => {
    let n = 0;
    return { run: async <T>(job: { module: string; export: string }, req: unknown, o?: object): Promise<T> => {
      if (++n === 2) {
        throw new PoolError('failed', code, { job: job.export, ...(code === 'jobFailed'
          ? { thrownCode: 'ERR_MODULE_NOT_FOUND' } : code === 'timeout' ? { timeoutMs: 9 } : {}) });
      }
      return here.run<T>(job, req, o);
    } };
  };
  for (const code of ['jobFailed', 'buildRefused'] as const) {
    const store = new PartStore();
    await assert.rejects(importFragment(input, k.params, { pool: failing(code), workers: 1, store }),
      (e) => e instanceof FragmentError && e.code === 'healingFailed'
        && (e as FragmentError<'healingFailed'>).data.pool.join() === code
        && (e as FragmentError<'healingFailed'>).data.parts.length === 1, code);
    assert.equal(store.size, 0, code);
  }
  const failedOf = (s: Scene) => s.diagnostics.filter((d) => hasCode(d, 'heal.failed'));
  const unhealedOf = (s: Scene) => s.parts.flatMap((p, i) => (p.brep?.analysis ? [] : [i]));
  for (const code of ['trap', 'workerLost', 'timeout'] as const) {
    const store = new PartStore();
    const f: Fragment = (await importFragment(input, k.params, { pool: failing(code), workers: 1, store }))!;
    const failed = failedOf(f.scene);
    assert.equal(failed.length, 1, code);
    assert.equal(code === 'timeout' ? (failed[0]!.data as { timeoutMs: number }).timeoutMs
      : (failed[0]!.data as { pool?: string }).pool, code === 'timeout' ? 9 : code);
    const left = unhealedOf(f.scene);
    assert.equal(left.length, 1, code);
    assert.deepEqual(f.unhealed, code === 'trap' ? [] : left, code);
    assert.equal(store.size, 4, code);
    if (code === 'trap') continue;
    const [i] = left as [number];
    const before = f.scene.parts[i]!, key = f.partKeys[i]!;
    // Healed again, failing again: still unhealed, said once, nothing new stored.
    const again: Fragment = (await healRest(f, k.params, { pool: { run: async () => {
      throw new PoolError('failed', code, { job: 'healJob', ...(code === 'timeout' ? { timeoutMs: 9 } : {}) });
    } }, workers: 1, store }))!;
    assert.deepEqual([again.unhealed, failedOf(again.scene).length, store.size, again.partKeys[i]],
      [[i], 1, 4, key], code);
    assert.equal(again.scene.parts[i], before, code);
    // Healed: stored under a new key, no longer unhealed nor said to have failed; ids and the others as they were.
    const healed: Fragment = (await healRest(f, k.params, { pool: here, workers: 1, store }))!;
    assert.deepEqual(healed.unhealed, []);
    // Its ledger report kept (the ids are the same).
    const ledger = { carried: [], lost: Int32Array.of(7), candidateAt: new Int32Array(0),
      candidates: new Int32Array(0) };
    assert.equal((await healRest({ ...f, ledger }, k.params, { pool: here, workers: 1, store }))!.ledger, ledger);
    assert.equal('ledger' in healed, false);
    assert.ok(healed.scene.parts[i]!.brep!.analysis);
    assert.notEqual(healed.partKeys[i], key);
    assert.equal(store.get(healed.partKeys[i]!)!.brep, healed.scene.parts[i]!.brep);
    assert.equal(store.size, 5);
    assert.deepEqual(failedOf(healed.scene), []);
    assert.deepEqual(ids(healed.scene), ids(f.scene));
    for (let j = 0; j < 4; j++) if (j !== i) assert.equal(healed.scene.parts[j], f.scene.parts[j]);
    // The fragment given, and what the store held, as they were.
    assert.equal(f.scene.parts[i], before);
    assert.ok(!before.brep!.analysis && !store.get(key)!.brep!.analysis);
    assert.deepEqual([f.unhealed, failedOf(f.scene).length], [[i], 1]);
    // Stopped: none.
    assert.equal(await healRest(f, k.params, { pool: here, workers: 1, store, cancelled: () => true }), undefined);
    // Nothing unhealed: the fragment as it is.
    assert.equal(await healRest(healed, k.params, { pool: here, store }), healed);
  }
  // A fragment with parts unhealed is at hand: prepared again, not made again.
  const fragments = new Fragments();
  const once = tree([`import a1 "h.step" size=1 sha256=${HASH}`]);
  const made: string[] = [];
  await prepareImports(once, fragments, keys, async (p) => (made.push(p.source.name), input),
    { pool: failing('timeout'), workers: 1, store: new PartStore() });
  assert.equal(fragments.get(k.key)!.unhealed.length, 1);
  await prepareImports(once, fragments, keys, async (p) => (made.push(p.source.name), input),
    { pool: here, store: new PartStore() });
  assert.deepEqual(made, ['h.step']);
});

test('Fragments.replace: the new fragment under the key and as the latest of each operation the old one was', () => {
  const f = (n: string): Fragment => ({ scene: { ...placedScene(), properties: { n } }, partKeys: [], unhealed: [] });
  const [x, y, z, w] = [f('x'), f('y'), f('z'), f('w')];
  const t = new Fragments();
  t.set('k', x, 'a1');
  t.set('k', x, 'a2');
  t.set('j', z, 'a3');
  // a4's latest another fragment under the same key, made before: left as it is.
  t.set('k', w, 'a4');
  t.set('k', x);
  t.replace('k', y);
  assert.equal(t.get('k'), y);
  assert.deepEqual(['a1', 'a2', 'a3', 'a4'].map((o) => t.latest(o)), [y, y, z, w]);
  // A key not held: set, no operation's latest changed.
  t.replace('q', x);
  assert.equal(t.get('q'), x);
  assert.equal(t.latest('a1'), y);
});
