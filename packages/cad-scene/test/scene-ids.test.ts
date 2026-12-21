// Scene node ids (scene-ids.ts): one counter for components, placements, parts, materials and layers; given in one
// pass, kept by what changes the tree, checked by validate where the scene has a counter.

import assert from 'node:assert/strict';
import test from 'node:test';
import { dropRepeatedIds } from '../src/scene-ids.ts';
import { giveSceneIds, identity, leafParts, SceneBuilder, sceneNodes, sceneProblems, validate, type Part,
  type Scene } from '../src/index.ts';

const part = (name: string): Part => ({ name, sources: [], properties: {}, origin: [0, 0, 0] });
const bare = { sources: [], properties: {} };
/** A material, a layer, two parts, a component placing one of them, placed twice at the root, and a root part. */
function scene(): Scene {
  return { unit: 'millimetre', materials: [{ color: [1, 0, 0], opacity: 1, sources: [] }],
    layers: [{ name: 'l', visible: true, parts: [0], faces: [], sources: [] }], parts: [part('a'), part('b')],
    components: [{ name: 'c', ...bare, parts: [{ part: 0, transform: identity() }], children: [] },
      { name: 'top', ...bare, parts: [], children: [{ component: 0, transform: identity(), ...bare }] }],
    roots: [{ component: 1, transform: identity(), ...bare }, { component: 0, transform: identity(), ...bare }],
    rootParts: [{ part: 1, transform: identity() }], overrides: [], properties: {}, diagnostics: [] };
}
const ids = (s: Scene) => Object.fromEntries([...sceneNodes(s)].map((n) => [n.at, n.node.id]));
const kinds = (s: Scene) => sceneProblems(s).map((p) => [p.kind, p.at]);

test('giveSceneIds: every node one, in order (materials, layers, parts, each component with its placements, roots, ' +
  'root parts), the counter above them; ids given kept, the counter never lowered', () => {
  const s = scene();
  giveSceneIds(s);
  assert.deepEqual(ids(s), { 'materials[0]': 1, 'layers[0]': 2, 'parts[0]': 3, 'parts[1]': 4, 'components[0]': 5,
    'components[0].parts[0]': 6, 'components[1]': 7, 'components[1].children[0]': 8, 'roots[0]': 9, 'roots[1]': 10,
    'rootParts[0]': 11 });
  assert.equal(s.nextId, 12);
  assert.deepEqual(validate(s), []);
  // Again: nothing changes.
  giveSceneIds(s);
  assert.equal(s.nextId, 12);
  assert.equal(ids(s)['rootParts[0]'], 11);
  // Some given (one above the counter's start), the rest numbered above every one; the counter kept where higher.
  const t = scene();
  t.parts[1]!.id = 40;
  t.components[0]!.id = 3;
  giveSceneIds(t);
  assert.deepEqual(ids(t), { 'materials[0]': 41, 'layers[0]': 42, 'parts[0]': 43, 'parts[1]': 40, 'components[0]': 3,
    'components[0].parts[0]': 44, 'components[1]': 45, 'components[1].children[0]': 46, 'roots[0]': 47,
    'roots[1]': 48, 'rootParts[0]': 49 });
  assert.equal(t.nextId, 50);
  const u = scene();
  u.nextId = 100;
  u.materials[0]!.id = 7;
  giveSceneIds(u);
  assert.equal(u.layers[0]!.id, 100);
  assert.equal(u.nextId, 110);
});

test('dropRepeatedIds: each id kept by its first holder in scene order, a repeat of any kind dropped (three '
  + 'holders, two), then given fresh ids above the counter', () => {
  const s = scene();
  // #5 on a material, a part and a placement; #9 on both roots; the rest unique.
  const given = [5, 2, 5, 4, 6, 5, 7, 8, 9, 9, 11];
  [...sceneNodes(s)].forEach((n, k) => { n.node.id = given[k]; });
  s.nextId = 20;
  assert.equal(dropRepeatedIds(s), 3);
  assert.deepEqual(ids(s), { 'materials[0]': 5, 'layers[0]': 2, 'parts[0]': undefined, 'parts[1]': 4,
    'components[0]': 6, 'components[0].parts[0]': undefined, 'components[1]': 7, 'components[1].children[0]': 8,
    'roots[0]': 9, 'roots[1]': undefined, 'rootParts[0]': 11 });
  giveSceneIds(s);
  assert.deepEqual([s.parts[0]!.id, s.components[0]!.parts[0]!.id, s.roots[1]!.id, s.nextId], [20, 21, 22, 23]);
  assert.deepEqual(validate(s), []);
  // None repeated: none dropped.
  assert.equal(dropRepeatedIds(s), 0);
});

test('validate: with a counter, every node an id, valid, below it, no two nodes one whatever their kinds; ' +
  'without, a hand-built scene as it was', () => {
  const s = scene();
  assert.deepEqual(validate(s), []);
  // Without a counter, ids present are still checked: valid, not shared.
  s.parts[0]!.id = 5;
  s.layers[0]!.id = 5;
  s.materials[0]!.id = 0;
  assert.deepEqual(kinds(s), [['idInvalid', 'materials[0]'], ['idDuplicate', 'parts[0]']]);
  // With one: missing ones too, and ids not below it.
  const t = scene();
  giveSceneIds(t);
  delete t.components[0]!.parts[0]!.id;
  t.roots[1]!.id = t.nextId;
  t.rootParts![0]!.id = 1.5;
  assert.deepEqual(kinds(t), [['idMissing', 'components[0].parts[0]'], ['idPastCounter', 'roots[1]'],
    ['idInvalid', 'rootParts[0]']]);
  // Shared across kinds: each later holder said, as the first; three holders, two said.
  const u = scene();
  giveSceneIds(u);
  u.components[1]!.children[0]!.id = u.materials[0]!.id;
  u.rootParts![0]!.id = u.materials[0]!.id;
  assert.deepEqual(kinds(u), [['idDuplicate', 'components[1].children[0]'], ['idDuplicate', 'rootParts[0]']]);
  assert.deepEqual(sceneProblems(u).map((p) => p.message.endsWith('as materials[0]')), [true, true]);
  // A counter that isn't an id.
  const v = scene();
  giveSceneIds(v);
  v.nextId = -1;
  assert.deepEqual(kinds(v), [['idInvalid', 'nextId']]);
});

test('SceneBuilder.finish: ids given; a second finish keeps them, nodes added since numbered above', () => {
  const b = new SceneBuilder();
  const p = b.addPart(part('p'));
  const c = b.addComponent({ name: 'c', ...bare });
  b.addPartRef(c, { part: p, transform: identity() });
  b.addOccurrence('root', { component: c, transform: identity(), ...bare });
  const first = b.finish();
  assert.deepEqual(ids(first), { 'parts[0]': 1, 'components[0]': 2, 'components[0].parts[0]': 3, 'roots[0]': 4 });
  assert.equal(first.nextId, 5);
  b.addOccurrence('root', { component: c, transform: identity(), ...bare });
  const second = b.finish();
  assert.deepEqual(ids(second), { 'parts[0]': 1, 'components[0]': 2, 'components[0].parts[0]': 3, 'roots[0]': 4,
    'roots[1]': 5 });
  assert.equal(second.nextId, 6);
  assert.deepEqual(validate(second), []);
});

test('leafParts: a leaf\'s placements as part references take the occurrences\' ids, not the leaf\'s own ' +
  'reference\'s', () => {
  const s = scene();
  giveSceneIds(s);
  const occurrences = [s.components[1]!.children[0]!.id, s.roots[1]!.id];
  leafParts(s);
  // Component 0 (one part, nothing else) is a leaf, removed: its occurrence in 'top' (now components[0]) and its
  // root occurrence moved.
  assert.deepEqual(s.components.map((c) => c.name), ['top']);
  assert.deepEqual([s.components[0]!.parts[0]!.id, s.rootParts![1]!.id], occurrences);
  assert.deepEqual(kinds(s), []);
  // Occurrences without ids: the moved references without, not each the leaf's reference's (two nodes sharing it).
  const t = scene();
  t.components[0]!.parts[0]!.id = 9;
  leafParts(t);
  assert.deepEqual([t.components[0]!.parts[0]!.id, t.rootParts![1]!.id], [undefined, undefined]);
  assert.deepEqual(kinds(t), []);
});
