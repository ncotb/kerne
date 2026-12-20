// appendScene (append.ts): a second scene merged into a first, its ids offset above the first's counter, every index
// moved to its new place. Expectations by hand from the fixtures.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendScene, giveSceneIds, identity, partInstances, sceneNodes, validate, type Mat4, type Scene }
  from '../src/index.ts';

const at = (x: number): Mat4 => {
  const m = identity();
  m[12] = x;
  return m;
};

/**
 * A scene named `n`: two materials, two parts (the first with materials of its own, on the whole and on face 3), a
 * component placing both (the second placement recoloured with the second material) placed at the root, and again
 * inside a second component (the second material) placed at the root (that instance recoloured by override; the
 * first's second placement hidden by override), a root part with its own material and override (the second
 * material), and a layer of the first part and the second's face 4. Numbered (ids from 1).
 */
function scene(n: string): Scene {
  const s: Scene = {
    unit: 'millimetre',
    materials: [{ name: `${n}0`, color: [1, 0, 0], opacity: 1, sources: [] },
      { name: `${n}1`, color: [0, 1, 0], opacity: 1, sources: [] }],
    parts: [{ name: `${n}-a`, sources: [{ format: 'step', id: 5 }], properties: {}, origin: [0, 0, 0], material: 0,
      faceMaterials: [{ face: 3, material: 1 }] },
    { name: `${n}-b`, sources: [], properties: {}, origin: [0, 0, 0] }],
    components: [{ name: `${n}-c`, sources: [], properties: {},
      parts: [{ part: 0, transform: at(1) }, { part: 1, transform: at(2), material: 1 }], children: [] },
    { name: `${n}-top`, sources: [], properties: {}, parts: [], material: 1,
      children: [{ component: 0, transform: at(5), sources: [], properties: {} }] }],
    roots: [{ component: 0, transform: at(10), sources: [], properties: {} },
      { component: 1, transform: at(20), sources: [], properties: {} }],
    rootParts: [{ part: 1, transform: at(30), material: 0 }],
    layers: [{ name: `${n}-l`, visible: true, parts: [0], faces: [{ part: 1, face: 4 }], sources: [] }],
    overrides: [{ path: [1], material: 0, sources: [] }, { path: [0], ref: 1, visible: false, sources: [] },
      { path: [], ref: 0, material: 1, faceMaterials: [{ part: 1, face: 4, material: 0 }], sources: [] }],
    properties: { from: n }, diagnostics: [{ severity: 'info', message: n, code: 'import.noColour',
      data: { path: n, group: 1, why: 'undefined' } } as Scene['diagnostics'][number]],
  };
  giveSceneIds(s);
  return s;
}

/**
 * Each placed part as its names and what's resolved: where, the material's name, face materials' names, shown; sorted
 * (partInstances walks the root parts before the roots).
 */
const drawn = (s: Scene) => [...partInstances(s)].map((p) => JSON.stringify([s.parts[p.part]!.name, p.transform[12],
  p.material === undefined ? null : s.materials[p.material]!.name,
  [...p.faceMaterials].map(([f, m]) => [f, s.materials[m]!.name]), p.visible])).sort();

test('appendScene: the second scene\'s nodes after the first\'s, drawn as they were, its ids above the first\'s',
  () => {
  const a = scene('A'), b = scene('B');
  const want = [...drawn(a), ...drawn(b)].sort();
  const ids = (s: Scene) => [...sceneNodes(s)].map((x) => x.node.id!);
  const aIds = ids(a), bIds = ids(b);
  // (Ids 1 to 13, in sceneNodes' order: two materials, a layer, two parts, a component and its two placements, the
  // second component and its child, two roots, a root part.)
  assert.equal(a.nextId, 14);
  a.firstFreshId = 100, b.firstFreshId = 50, b.bounds = a.bounds = { center: [0, 0, 0], radius: 1, from: 'source' };
  const r = appendScene(a, b);
  assert.deepEqual(r, { idOffset: 13, components: 2, parts: 2, materials: 2, layers: 1, roots: 2, rootParts: 1 });
  assert.deepEqual(validate(a), []);
  assert.deepEqual(drawn(a), want);
  // A's nodes kept theirs; B's offset by A's counter less one, in their own order; the counter above them all.
  const sorted = (xs: number[]) => xs.sort((x, y) => x - y);
  assert.deepEqual(sorted(ids(a)), sorted([...aIds, ...bIds.map((x) => x + 13)]));
  assert.equal(a.nextId, 27);
  assert.deepEqual(a.parts.map((p) => p.id), [4, 5, 17, 18]);
  // Each index B's nodes hold, moved.
  assert.deepEqual([a.parts[2]!.material, a.parts[2]!.faceMaterials, a.components[2]!.parts.map((x) => [x.part,
    x.material]), a.components[3]!.children[0]!.component, a.rootParts![1]], [2, [{ face: 3, material: 3 }],
  [[2, undefined], [3, 3]], 2, { id: 26, part: 3, transform: at(30), material: 2 }]);
  assert.deepEqual([a.components[3]!.material, a.firstFreshId, a.bounds], [3, 100, undefined]);
  // Layers', overrides' and sources' references.
  assert.deepEqual(a.layers[1]!.parts, [2]);
  assert.deepEqual(a.layers[1]!.faces, [{ part: 3, face: 4 }]);
  assert.deepEqual(a.parts[2]!.sources, [{ format: 'step', id: 5 }]);
  assert.deepEqual(a.overrides.slice(3).map((o) => [o.path, o.ref, o.material]),
    [[[3], undefined, 2], [[2], 1, undefined], [[], 1, 3]]);
  assert.deepEqual(a.overrides[5]!.faceMaterials, [{ part: 3, face: 4, material: 2 }]);
  assert.deepEqual(a.diagnostics.map((d) => d.message), ['A', 'B']);
  assert.deepEqual(a.properties, { from: 'A' });
});

test('appendScene: a first scene without a counter numbered first; a second\'s nodes without ids numbered after',
  () => {
    const a = scene('A'), b = scene('B');
    for (const { node } of sceneNodes(a)) delete node.id;
    delete a.nextId;
    // B: its first part without an id, its counter past its ids.
    delete b.parts[0]!.id;
    b.nextId = 40;
    appendScene(a, b);
    assert.deepEqual(validate(a), []);
    // A numbered 1 to 13, B's ids offset by 13 (its counter so 53), B's first part then given 53.
    assert.deepEqual([a.parts.map((p) => p.id), a.nextId], [[4, 5, 53, 18], 54]);
  });
