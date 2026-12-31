// The scene editor (edit.ts) and copyStructure. Expectations by hand from unplaced.ts's placedScene, whose ids
// (giveSceneIds' order) are: materials red 1, green 2; layer 3; parts a 4, b 5; component asm 6 with its placements
// of a 7 and b 8; component top 9 with its occurrence of asm 10; the roots top 11 and asm 12; the root part b 13.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copyStructure, type EditProblem, type EditResult, hasCode, identity, type Mat4, sceneEditor, SceneEditor,
  sceneProblems, type Scene, stretchPart } from '../src/index.ts';
import { placedScene } from './unplaced.ts';

const at = (x: number, y = 0, z = 0): Mat4 => {
  const m = identity();
  m[12] = x; m[13] = y; m[14] = z;
  return m;
};
const ok = <T>(r: EditResult<T>): T => {
  if (!r.ok) assert.fail(`${r.problem.code}: ${JSON.stringify(r.problem.data)}`);
  return r.value;
};
const problem = (r: EditResult<unknown>): EditProblem => {
  if (r.ok) assert.fail('refused');
  return r.problem;
};
const valid = (s: Scene) => assert.deepEqual(sceneProblems(s), []);

test('find: every kind by its id, nothing for an id not given', () => {
  const e = sceneEditor(placedScene());
  assert.deepEqual(e.find(1), { kind: 'material', index: 0 });
  assert.deepEqual(e.find(3), { kind: 'layer', index: 0 });
  assert.deepEqual(e.find(5), { kind: 'part', index: 1 });
  assert.deepEqual(e.find(9), { kind: 'component', index: 1 });
  assert.deepEqual(e.find(8), { kind: 'partRef', parent: 0, index: 1 });
  assert.deepEqual(e.find(10), { kind: 'occurrence', parent: 1, index: 0 });
  assert.deepEqual(e.find(12), { kind: 'occurrence', parent: -1, index: 1 });
  assert.deepEqual(e.find(13), { kind: 'partRef', parent: -1, index: 0 });
  for (const id of [0, -1, 1.5, 14, 1e9]) assert.equal(e.find(id), undefined);
});

test('a scene with nodes without ids is numbered first; two nodes of one id refused', () => {
  const s = placedScene();
  delete s.parts[1]!.id;
  const e = new SceneEditor(s);
  assert.equal(s.parts[1]!.id, 14);
  assert.deepEqual(e.find(14), { kind: 'part', index: 1 });
  const d = placedScene();
  d.parts[1]!.id = d.parts[0]!.id;
  assert.throws(() => new SceneEditor(d), Error);
});

test('rename: every kind, nothing else changed', () => {
  const s = placedScene(), e = sceneEditor(s);
  for (const [id, name] of [[1, 'm'], [3, 'L'], [4, 'A'], [6, 'ASM'], [7, 'pa'], [10, 'o'], [13, 'rp']] as const) {
    ok(e.rename(id, name));
  }
  e.finish();
  const want = placedScene();
  want.materials[0]!.name = 'm';
  want.layers[0]!.name = 'L';
  want.parts[0]!.name = 'A';
  want.components[0]!.name = 'ASM';
  want.components[0]!.parts[0]!.name = 'pa';
  want.components[1]!.children[0]!.name = 'o';
  want.rootParts![0]!.name = 'rp';
  assert.deepEqual(s, want);
});

test('remove a part: its placements, its layer entries and overrides\' face materials of it go', () => {
  const s = placedScene();
  s.overrides.push({ path: [0], faceMaterials: [{ part: 1, face: 1, material: 0 }, { part: 0, face: 1, material: 1 }],
    sources: [] });
  const e = sceneEditor(s);
  ok(e.remove(5));
  e.finish();
  assert.deepEqual(s.parts.map((p) => p.name), ['a']);
  assert.deepEqual(s.components[0]!.parts.map((r) => [r.id, r.part]), [[7, 0]]);
  assert.deepEqual(s.rootParts, []);
  assert.deepEqual(s.layers[0]!.parts, [0]);
  assert.deepEqual(s.layers[0]!.faces, []);
  assert.deepEqual(s.overrides.map((o) => [o.path, o.faceMaterials]),
    [[[0, 0], undefined], [[0], [{ part: 0, face: 1, material: 1 }]]]);
  valid(s);
  for (const id of [5, 8, 13]) assert.equal(e.find(id), undefined);
});

test('remove a component: its placements and what it holds go, its parts stay (placed or not)', () => {
  const s = placedScene(), e = sceneEditor(s);
  ok(e.remove(6));
  // Before finish: gone by id, and what it held or was placed by too.
  for (const id of [6, 7, 8, 10, 12]) assert.equal(problem(e.remove(id)).code, 'edit.notFound');
  e.finish();
  assert.deepEqual(s.components.map((c) => [c.name, c.children.length]), [['top', 0]]);
  assert.deepEqual(s.roots.map((o) => [o.id, o.component]), [[11, 0]]);
  assert.deepEqual(s.parts.map((p) => p.name), ['a', 'b']);
  // (The override was through top's occurrence of asm.)
  assert.deepEqual(s.overrides, []);
  valid(s);
});

test('remove a placement: what it placed stays; overrides after it in its list move up, those through it go', () => {
  const s = placedScene();
  s.overrides.push({ path: [1], material: 0, sources: [] }, { path: [1], ref: 1, visible: false, sources: [] });
  const e = sceneEditor(s);
  ok(e.remove(11));
  e.finish();
  assert.deepEqual(s.roots.map((o) => o.id), [12]);
  assert.deepEqual(s.components.map((c) => c.name), ['asm', 'top']);
  assert.deepEqual(s.overrides.map((o) => [o.path, o.ref]), [[[0], undefined], [[0], 1]]);
  valid(s);
  // A part reference: an override of a later one in the list moves up.
  const t = placedScene();
  t.overrides = [{ path: [1], ref: 1, material: 0, sources: [] }, { path: [1], ref: 0, material: 0, sources: [] }];
  const f = sceneEditor(t);
  ok(f.remove(7));
  f.finish();
  assert.deepEqual(t.overrides.map((o) => [o.path, o.ref]), [[[1], 0]]);
  assert.deepEqual(t.parts.map((p) => p.name), ['a', 'b']);
  valid(t);
});

test('remove a root part reference: an override of it goes, one of a later one moves up', () => {
  const s = placedScene();
  s.rootParts!.push({ id: 14, part: 0, transform: identity() });
  s.nextId = 15;
  s.overrides = [{ path: [], ref: 0, visible: false, sources: [] }, { path: [], ref: 1, material: 0, sources: [] }];
  const e = sceneEditor(s);
  ok(e.remove(13));
  e.finish();
  assert.deepEqual(s.rootParts!.map((r) => r.id), [14]);
  assert.deepEqual(s.overrides.map((o) => [o.path, o.ref, o.material]), [[[], 0, 0]]);
  valid(s);
});

test('refused: an id not there, a material, the wrong kind; the scene unchanged', () => {
  const s = placedScene(), e = sceneEditor(s);
  assert.deepEqual(problem(e.remove(99)).data, { id: 99 });
  const m = problem(e.remove(1));
  assert.equal(m.code, 'edit.wrongKind');
  assert.deepEqual((m.data as { kind: string }).kind, 'material');
  assert.equal(problem(e.addOccurrence(4, null, identity())).code, 'edit.wrongKind');
  assert.equal(problem(e.addPartRef(4, 7, identity())).code, 'edit.wrongKind');
  assert.equal(problem(e.setTransform(6, identity())).code, 'edit.wrongKind');
  assert.equal(problem(e.retarget(13, 6)).code, 'edit.wrongKind');
  assert.equal(problem(e.retarget(10, 4)).code, 'edit.wrongKind');
  assert.equal(problem(e.stretchPart(6, identity())).code, 'edit.wrongKind');
  e.finish();
  assert.deepEqual(s, placedScene());
  const p = problem(e.rename(99, 'x'));
  assert.ok(hasCode(p, 'edit.notFound') && p.data.id === 99);
});

test('addOccurrence, addPartRef: last in their lists, fresh ids; cycles and stretches refused', () => {
  const s = placedScene(), e = sceneEditor(s);
  assert.equal(ok(e.addOccurrence(6, 9, at(1), 'again')), 14);
  assert.equal(ok(e.addPartRef(4, null, at(2))), 15);
  assert.equal(ok(e.addOccurrence(9, null, at(3))), 16);
  assert.equal(s.nextId, 17);
  assert.deepEqual(e.find(14), { kind: 'occurrence', parent: 1, index: 1 });
  assert.deepEqual(problem(e.addOccurrence(9, 6, identity())).data, { component: 9, under: 6 });
  assert.equal(problem(e.addOccurrence(6, 6, identity())).code, 'edit.cycle');
  const scale = at(0);
  scale[0] = 2;
  assert.equal(problem(e.addPartRef(4, 6, scale)).code, 'edit.notRigid');
  assert.throws(() => e.addPartRef(4, 6, new Float64Array(15)), TypeError);
  e.finish();
  assert.deepEqual(s.components[1]!.children.map((o) => [o.id, o.component, o.name, o.transform[12]]),
    [[10, 0, undefined, 0], [14, 0, 'again', 1]]);
  assert.deepEqual(s.rootParts!.map((r) => [r.id, r.part]), [[13, 1], [15, 0]]);
  assert.deepEqual(s.roots.map((o) => [o.id, o.component]), [[11, 1], [12, 0], [16, 1]]);
  valid(s);
});

test('reparent: moved last under its new parent, its id and name kept; overrides through it dropped', () => {
  const s = placedScene();
  s.roots[1]!.name = 'z';
  s.overrides.push({ path: [1], material: 0, sources: [] });
  const e = sceneEditor(s);
  ok(e.reparent(12, 9, at(4)));
  assert.deepEqual(e.find(12), { kind: 'occurrence', parent: 1, index: 1 });
  assert.equal(problem(e.reparent(11, 6, identity())).code, 'edit.cycle');
  ok(e.reparent(13, 6, at(5)));
  e.finish();
  assert.deepEqual(s.roots.map((o) => o.id), [11]);
  assert.deepEqual(s.components[1]!.children.map((o) => [o.id, o.name, o.transform[12]]),
    [[10, undefined, 0], [12, 'z', 4]]);
  assert.deepEqual(s.components[0]!.parts.map((r) => [r.id, r.part, r.transform[12]]),
    [[7, 0, 10], [8, 1, 20], [13, 1, 5]]);
  assert.deepEqual(s.rootParts, []);
  assert.deepEqual(s.overrides.map((o) => o.path), [[0, 0]]);
  valid(s);
});

test('setTransform: rigid only', () => {
  const s = placedScene(), e = sceneEditor(s);
  const t = at(0);
  t[0] = -1;
  assert.equal(problem(e.setTransform(10, t)).code, 'edit.notRigid');
  ok(e.setTransform(10, at(7, 8, 9)));
  e.finish();
  assert.deepEqual(Array.from(s.components[1]!.children[0]!.transform.slice(12, 15)), [7, 8, 9]);
});

test('retarget: the placement kept, what it places changed; overrides below an occurrence dropped', () => {
  // x places a, y places b, z places x; the root z; overrides on z's x and on its part reference below.
  const s: Scene = { ...placedScene(), components: [
    { name: 'x', sources: [], properties: {}, parts: [{ part: 0, transform: identity() }], children: [] },
    { name: 'y', sources: [], properties: {}, parts: [{ part: 1, transform: identity() }], children: [] },
    { name: 'z', sources: [], properties: {}, parts: [], children: [{ component: 0, transform: at(1), name: 'zx',
      sources: [], properties: {} }] }],
  roots: [{ component: 2, transform: identity(), sources: [], properties: {} }], rootParts: [],
  overrides: [{ path: [0, 0], material: 0, sources: [] }, { path: [0, 0], ref: 0, visible: false, sources: [] }],
  layers: [], nextId: undefined };
  for (const n of [...s.materials, ...s.parts]) delete n.id;
  const e = sceneEditor(s);
  // Ids: materials 1, 2; parts 3, 4; x 5 (its reference 6), y 7 (8), z 9 (its occurrence 10); the root 11.
  assert.equal(problem(e.retarget(10, 9)).code, 'edit.cycle');
  ok(e.retarget(10, 7));
  ok(e.retarget(6, 4));
  e.finish();
  assert.deepEqual(s.components[2]!.children.map((o) => [o.id, o.component, o.name, o.transform[12]]),
    [[10, 1, 'zx', 1]]);
  assert.equal(s.components[0]!.parts[0]!.part, 1);
  assert.deepEqual(s.overrides.map((o) => [o.path, o.ref]), [[[0, 0], undefined]]);
  valid(s);
});

test('graft at the top: the fragment appended, its ids offset, its tops placed by the placement', () => {
  const s = placedScene(), e = sceneEditor(s);
  const g = ok(e.graft(placedScene(), null, at(100)));
  e.finish();
  assert.equal(g.idOffset, 13);
  assert.equal(g.sceneId(6), 19);
  assert.equal(g.sceneId(14), undefined);
  assert.equal(g.sceneId(0), undefined);
  assert.deepEqual(g.placed, [24, 25, 26]);
  assert.deepEqual(s.roots.map((o) => [o.id, o.component, o.transform[12], o.transform[14]]),
    [[11, 1, 0, 0], [12, 0, 0, 7], [24, 3, 100, 0], [25, 2, 100, 7]]);
  assert.deepEqual(s.rootParts!.map((r) => [r.id, r.part, r.transform[12]]), [[13, 1, 30], [26, 3, 130]]);
  assert.deepEqual(s.overrides.map((o) => o.path), [[0, 0], [2, 0]]);
  assert.deepEqual(e.find(19), { kind: 'component', index: 2 });
  valid(s);
});

test('graft under a component: its tops last among the component\'s, its overrides once per instance', () => {
  const s = placedScene();
  // top placed twice: at the root, and again by a second root.
  s.roots.push({ id: 14, component: 1, transform: at(0, 50), sources: [], properties: {} });
  s.nextId = 15;
  const e = sceneEditor(s);
  const fragment = placedScene();
  for (const n of [...fragment.materials, ...fragment.parts]) delete n.id;
  fragment.nextId = undefined;
  const g = ok(e.graft(fragment, 9, at(100)));
  e.finish();
  // The fragment numbered first (its materials and parts last: ids 14-17 there), then offset by 14.
  assert.equal(g.idOffset, 14);
  assert.deepEqual(g.placed, [11 + 14, 12 + 14, 13 + 14]);
  assert.deepEqual(s.components[1]!.children.map((o) => [o.id, o.component, o.transform[12], o.transform[14]]),
    [[10, 0, 0, 0], [25, 3, 100, 0], [26, 2, 100, 7]]);
  assert.deepEqual(s.components[1]!.parts.map((r) => [r.id, r.part, r.transform[12]]), [[27, 3, 130]]);
  assert.equal(s.rootParts!.length, 1);
  assert.equal(s.roots.length, 3);
  // The fragment's override [0, 0] (its top's asm), under each instance of top: [0] and [2].
  assert.deepEqual(s.overrides.map((o) => o.path), [[0, 0], [0, 1, 0], [2, 1, 0]]);
  valid(s);
  // Under a component placed nowhere: its overrides have nowhere to go.
  const t = placedScene(), f = sceneEditor(t);
  ok(f.remove(11));
  ok(f.remove(10));
  f.finish();
  ok(f.graft(placedScene(), 9, identity()));
  f.finish();
  assert.deepEqual(t.overrides, []);
  valid(t);
});

test('graft refused: under no component, or a placement not rigid; the scene unchanged', () => {
  const s = placedScene(), e = sceneEditor(s);
  assert.equal(problem(e.graft(placedScene(), 4, identity())).code, 'edit.wrongKind');
  const m = at(0);
  m[5] = 2;
  assert.equal(problem(e.graft(placedScene(), null, m)).code, 'edit.notRigid');
  e.finish();
  assert.deepEqual(s, placedScene());
});

test('stretchPart: a mirrored copy placed nowhere, its own id; a stretch with a translation refused', () => {
  const s = placedScene(), e = sceneEditor(s);
  const mirror = identity();
  mirror[0] = -1;
  const { id, diagnostics } = ok(e.stretchPart(4, mirror));
  assert.equal(id, 14);
  assert.deepEqual(diagnostics, []);
  e.finish();
  const copy = s.parts[2]!;
  assert.equal(copy.id, 14);
  assert.deepEqual(copy.stretched, { stretch: mirror, of: 0 });
  // The triangle's corners (0, 0, 0), (1, 0, 0), (0, 1, 0) mirrored in x; its origin (2, 0, 0) to (-2, 0, 0).
  const m = copy.meshForExport!;
  assert.deepEqual(m.origin, [-2, 0, 0]);
  const corners = [0, 1, 2].map((v) => [0, 1, 2].map((c) => m.positions![3 * v + c]! + m.origin[c]!));
  assert.deepEqual(corners, [[0, 0, 0], [-1, 0, 0], [0, 1, 0]]);
  // (A mirror turns the triangle over: its order reversed.)
  assert.deepEqual(Array.from(m.indices), [0, 2, 1]);
  assert.equal(s.parts[0]!.meshForExport!.positions![3], -1);
  valid(s);
  assert.equal(problem(e.stretchPart(4, at(1))).code, 'edit.notStretch');
  assert.equal(problem(e.stretchPart(4, new Float64Array(16))).code, 'edit.notStretch');
  // Its original removed: the copy no longer says whose copy it is.
  ok(e.remove(4));
  e.finish();
  assert.deepEqual(s.parts.map((p) => [p.id, p.stretched]), [[5, undefined], [14, { stretch: mirror }]]);
  valid(s);
});

test('stretchPart on its own: a copy, the original untouched; refused for a map that isn\'t a stretch', () => {
  const part = placedScene().parts[0]!;
  const k = identity();
  k[5] = 3;
  const { part: copy } = stretchPart(part, k);
  assert.deepEqual(copy.stretched, { stretch: k });
  assert.equal(copy.meshForExport!.positions![7], 3);
  assert.equal(part.meshForExport!.positions![7], 1);
  assert.throws(() => stretchPart(part, at(1)), RangeError);
});

test('copyStructure: edits of the copy leave the scene as it was; parts\' geometry shared', () => {
  const s = placedScene(), c = copyStructure(s), e = sceneEditor(c);
  ok(e.rename(4, 'A'));
  ok(e.rename(7, 'r'));
  ok(e.setTransform(10, at(3)));
  ok(e.remove(6));
  ok(e.addPartRef(5, null, identity()));
  e.finish();
  assert.deepEqual(s, placedScene());
  assert.equal(c.parts[0]!.meshForExport, s.parts[0]!.meshForExport);
  assert.equal(c.parts[0]!.name, 'A');
  const d = copyStructure(s);
  assert.deepEqual(d, s);
  // Transforms copied, not shared: written in place in the copy, the scene's stay.
  d.components[0]!.parts[0]!.transform[12] = 99;
  d.components[1]!.children[0]!.transform[12] = 99;
  d.roots[0]!.transform[12] = 99;
  d.rootParts![0]!.transform[12] = 99;
  assert.deepEqual(s, placedScene());
});

test('the work grows with the edits plus the scene: removes and renames of many placements, one finish', () => {
  const work = (n: number) => {
    const s = placedScene();
    s.rootParts = Array.from({ length: n }, () => ({ part: 0, transform: identity() }));
    s.overrides = [];
    const e = sceneEditor(s);
    const base = e.visited;
    for (let k = 0; k < n; k += 2) ok(e.remove(s.rootParts[k]!.id!));
    for (let k = 1; k < n; k += 2) ok(e.rename(s.rootParts[k]!.id!, 'x'));
    e.finish();
    assert.equal(s.rootParts.length, n / 2);
    return e.visited - base;
  };
  const small = work(2000), large = work(8000);
  // Linear: four times the placements, about four times the work (quadratic would be sixteen).
  assert.ok(large < 5 * small, `${small} then ${large}`);
  assert.ok(large > 3 * small, `${small} then ${large}`);
});

test('addComponent: empty, placed nowhere, its own id; placed and filled after', () => {
  const s = placedScene(), e = sceneEditor(s);
  const id = ok(e.addComponent('new'));
  assert.equal(id, 14);
  assert.deepEqual(e.find(id), { kind: 'component', index: 2 });
  ok(e.addPartRef(4, id, at(1)));
  ok(e.addOccurrence(id, 9, at(2)));
  e.finish();
  assert.deepEqual(s.components[2], { id: 14, name: 'new', sources: [], properties: {},
    parts: [{ id: 15, part: 0, transform: at(1) }], children: [] });
  assert.deepEqual(s.components[1]!.children.map((o) => [o.id, o.component]), [[10, 0], [16, 2]]);
  valid(s);
});

test('stretchPart with a ready copy: added as it is, not stretched again, its `of` and id this scene\'s', () => {
  const mirror = identity();
  mirror[0] = -1;
  const made = stretchPart(placedScene().parts[1]!, mirror, { of: 7 });
  made.part.name = 'made';
  const s = placedScene(), e = sceneEditor(s);
  const r = ok(e.stretchPart(5, mirror, { part: made.part, diagnostics: made.diagnostics }));
  e.finish();
  const copy = s.parts[2]!;
  assert.equal(copy.name, 'made');
  assert.equal(copy.meshForExport, made.part.meshForExport);
  assert.deepEqual(copy.stretched, { stretch: mirror, of: 1 });
  assert.equal(copy.id, r.id);
  assert.deepEqual(r.diagnostics, made.diagnostics);
  assert.equal(made.part.stretched!.of, 7);
  valid(s);
  assert.equal(problem(e.stretchPart(5, at(1), made)).code, 'edit.notStretch');
});

test('a fragment copied (copyStructure) then grafted is left as it was, under a component and at the top', () => {
  for (const under of [9, null]) {
    const fragment = placedScene();
    fragment.parts[0]!.faceMaterials = [{ face: 1, material: 1 }];
    fragment.overrides[0]!.faceMaterials = [{ part: 1, face: 1, material: 0 }];
    fragment.layers[0]!.faces = [{ part: 0, face: 1 }];
    const before = structuredClone(fragment);
    const s = placedScene(), e = sceneEditor(s);
    ok(e.graft(copyStructure(fragment), under, at(5)));
    // (Its asm, 6 in the fragment, 19 here: edits after the graft leave the fragment too.)
    ok(e.rename(19, 'renamed'));
    e.finish();
    assert.deepEqual(fragment, before, String(under));
    // (The graft did place it: the scene's face materials offset by its two materials.)
    assert.deepEqual(s.parts[2]!.faceMaterials, [{ face: 1, material: 3 }]);
  }
});
