// Definitions placed nowhere (a part or component no root reaches): legal, walked past, and numbered past by
// placedNumbers. Expectations by hand from unplaced.ts's fixtures.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dropUnplaced, exportView, identity, instances, keepDefinitions, partInstances, placedNumbers, sceneBounds,
  sceneProblems, TreePaths, type Scene } from '../src/index.ts';
import { placedScene, withUnplaced } from './unplaced.ts';

test('a scene with a part and a component placed nowhere is valid', () => {
  const s = withUnplaced(placedScene());
  assert.deepEqual(sceneProblems(s), []);
});

test('the walkers pass definitions placed nowhere by: the same instances as without them', () => {
  const p = placedScene(), u = withUnplaced(p);
  // (u's indices one above p's.)
  assert.deepEqual([...instances(u)].map((i) => ({ ...i, component: i.component - 1 })), [...instances(p)]);
  const placed = (s: Scene, shift: number) => [...partInstances(s)].map((i) => ({ path: i.path, part: i.part - shift,
    id: i.ref.id, transform: Array.from(i.transform), material: i.material, visible: i.visible }));
  assert.deepEqual(placed(u, 1), placed(p, 0));
  assert.equal(placed(u, 1).length, 5);
  assert.deepEqual(sceneBounds(u), sceneBounds(p));
});

test('tree paths name the same placed nodes, and none for what is placed nowhere', () => {
  const p = placedScene(), u = withUnplaced(p);
  const tp = new TreePaths(p), tu = new TreePaths(u);
  for (const node of [{ path: [0] }, { path: [0, 0] }, { path: [0, 0], ref: 1 }, { path: [1], ref: 0 },
    { path: [], ref: 0 }]) {
    assert.equal(tu.pathOf(node), tp.pathOf(node));
    assert.notEqual(tu.pathOf(node), undefined);
  }
});

test('placedNumbers: the placed definitions numbered in table order, -1 for the rest', () => {
  const u = withUnplaced(placedScene());
  // Components: spare (placed nowhere), asm, top; parts: lone (placed nowhere), a, b.
  assert.deepEqual(Array.from(placedNumbers(u).components), [-1, 0, 1]);
  assert.deepEqual(Array.from(placedNumbers(u).parts), [-1, 0, 1]);
  // A part placed only by a root part reference, a component reached only below another: placed.
  const s = placedScene();
  s.components[0]!.parts = [];
  assert.deepEqual(Array.from(placedNumbers(s).parts), [-1, 0]);
  s.roots = [s.roots[0]!];
  assert.deepEqual(Array.from(placedNumbers(s).components), [0, 1]);
  // A component that contains itself: numbered once, the walk ending.
  s.components[0]!.children.push({ component: 1, transform: s.roots[0]!.transform, sources: [], properties: {} });
  assert.deepEqual(Array.from(placedNumbers(s).components), [0, 1]);
  // Nothing at the root: nothing placed.
  s.roots = [];
  s.rootParts = [];
  assert.deepEqual(Array.from(placedNumbers(s).components), [-1, -1]);
  assert.deepEqual(Array.from(placedNumbers(s).parts), [-1, -1]);
});

test('the export view holds what is placed only', () => {
  const p = placedScene(), u = withUnplaced(p);
  const vp = exportView(p), vu = exportView(u);
  assert.deepEqual(vu.looks.map((l) => ({ ...l, part: l.part - 1 })), vp.looks);
  assert.equal(vu.looks.some((l) => l.part === 0), false);
  assert.deepEqual(vu.roots.map((n) => n.path), vp.roots.map((n) => n.path));
});

test('dropUnplaced: the scene as it was without them, every index back in place', () => {
  const p = placedScene(), u = withUnplaced(p);
  assert.deepEqual(dropUnplaced(u), { components: 1, parts: 1 });
  assert.deepEqual(u, { ...p, nextId: u.nextId });
  // Nothing placed nowhere: nothing changed.
  const q = placedScene();
  assert.deepEqual(dropUnplaced(q), { components: 0, parts: 0 });
  assert.deepEqual(q, placedScene());
});

test('dropUnplaced: layers\', overrides\' and copies\' references to dropped parts go, the rest move', () => {
  const u = withUnplaced(placedScene());
  // Part 0 (lone) placed nowhere; parts 1 (a), 2 (b) placed.
  u.layers[0]!.parts = [0, 2];
  u.layers[0]!.faces = [{ part: 0, face: 1 }, { part: 1, face: 2 }];
  u.overrides[0]!.faceMaterials = [{ part: 0, face: 1, material: 0 }, { part: 2, face: 1, material: 1 }];
  const stretch = identity();
  stretch[0] = -1;
  u.parts[1]!.stretched = { stretch, of: 0 };
  u.parts[2]!.stretched = { stretch, of: 1 };
  dropUnplaced(u);
  assert.deepEqual(u.layers[0]!.parts, [1]);
  assert.deepEqual(u.layers[0]!.faces, [{ part: 0, face: 2 }]);
  assert.deepEqual(u.overrides[0]!.faceMaterials, [{ part: 1, face: 1, material: 1 }]);
  assert.deepEqual(u.parts.map((x) => x.stretched), [{ stretch }, { stretch, of: 0 }]);
  assert.deepEqual(sceneProblems(u), []);
});

test('keepDefinitions: the flagged kept, every index moved; a placement of what is dropped left at -1', () => {
  const s = placedScene();
  // Keep b and asm: a and top go.
  const dropped = keepDefinitions(s, { components: [1, 0], parts: [0, 1] });
  assert.deepEqual(dropped, { components: 1, parts: 1 });
  assert.deepEqual(s.parts.map((p) => p.name), ['b']);
  assert.deepEqual(s.components.map((c) => c.name), ['asm']);
  // asm's placements of a (gone: -1) and b (now 0).
  assert.deepEqual(s.components[0]!.parts.map((r) => r.part), [-1, 0]);
  // The roots: top (gone) -1, asm 0; the root part b 0; the layer's a goes, its face on b moves.
  assert.deepEqual(s.roots.map((o) => o.component), [-1, 0]);
  assert.deepEqual(s.rootParts!.map((r) => r.part), [0]);
  assert.deepEqual([s.layers[0]!.parts, s.layers[0]!.faces], [[], [{ part: 0, face: 1 }]]);
  // Everything kept: nothing changes.
  const t = placedScene();
  assert.deepEqual(keepDefinitions(t, { components: [1, 1], parts: [1, 1] }), { components: 0, parts: 0 });
  assert.deepEqual(t, placedScene());
});
