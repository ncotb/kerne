// The executor. Expectations by hand from `fragment`, whose ids (giveSceneIds' order) are: material 1; parts p 2,
// q 3; component asm 4 with its placement of p 5; the root occurrence of asm 6; the root part q 7. Grafted first
// into an empty scene its nodes keep those ids, and the next ids given are 8, 9, ...
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { giveSceneIds, identity, type Mat4, type Mesh, type Scene, sceneProblems } from '@ncotb/cad-scene';
import { Executor, graftRunner, isProblem, Names, parseOptree, problem, PROBLEM_MESSAGES } from '../src/index.ts';
import type { Optree, Outcome, Runner } from '../src/index.ts';

const at = (x: number, y = 0, z = 0): Mat4 => {
  const m = identity();
  m[12] = x; m[13] = y; m[14] = z;
  return m;
};
const triangle = (): Mesh => ({ origin: [0, 0, 0], positions: Float32Array.of(1, 0, 0, 2, 0, 0, 1, 1, 0),
  normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1), indices: Uint32Array.of(0, 1, 2),
  faces: [{ source: 1, start: 0, count: 3 }], provenance: 'file' });

function fragment(): Scene {
  const part = (name: string) => {
    const mesh = triangle();
    return { name, sources: [], properties: {}, origin: [0, 0, 0] as [number, number, number],
      meshesFromFile: [mesh], meshForExport: mesh };
  };
  const s: Scene = {
    unit: 'millimetre',
    materials: [{ name: 'red', color: [1, 0, 0], opacity: 1, sources: [] }],
    parts: [{ ...part('p'), material: 0 }, part('q')],
    components: [{ name: 'asm', sources: [], properties: {}, children: [], parts: [{ part: 0, transform: at(10) }] }],
    roots: [{ component: 0, transform: at(0, 5), sources: [], properties: {} }],
    rootParts: [{ part: 1, transform: at(30) }],
    layers: [], overrides: [], properties: {}, diagnostics: [],
  };
  giveSceneIds(s);
  return s;
}

function tree(lines: string[]): Optree {
  const r = parseOptree(['kerne 1 next=100', ...lines].join('\n') + '\n');
  assert.deepEqual(r.problems, []);
  return r.optree;
}

/** An executor whose imports graft `source` at the root, and how many times they did. */
function executor(source: Scene, options: { checkpointEvery?: number; maxCheckpoints?: number } = {}) {
  const count = { imports: 0 };
  const imports: Runner = graftRunner(() => {
    count.imports++;
    return { fragment: source, under: 'root', placement: { t: [0, 0, 0] } };
  });
  return { count, executor: new Executor({ runners: { import: imports }, ...options }) };
}
const statuses = (outcomes: Outcome[]) => outcomes.map((o) => `${o.operation} ${o.status}`);
const failure = (outcomes: Outcome[], id: string) => {
  const o = outcomes.find((x) => x.operation === id)!;
  assert.equal(o.status, 'failed', id);
  return o.problem!;
};
const why = (operation: string, name: string, status: string, by?: string) =>
  problem('optree.unresolved', { operation, name, why: status as 'lost', ...(by ? { by } : {}) });

test('an empty tree: an empty scene', () => {
  const r = new Executor().run(tree([]));
  assert.deepEqual(r.scene.components, []);
  assert.deepEqual(r.scene.roots, []);
  assert.deepEqual(r.scene.parts, []);
  assert.deepEqual(r.outcomes, []);
  assert.equal(r.replayed, 0);
});

test('an import: its fragment grafted, its nodes named by their ids in it; the fragment left as it was', () => {
  const source = fragment();
  const r = executor(source).executor.run(tree(['import a1 "f.step"']));
  assert.deepEqual(statuses(r.outcomes), ['a1 ran']);
  const want = fragment();
  assert.deepEqual(r.scene.components, want.components);
  assert.deepEqual(r.scene.roots, want.roots);
  assert.deepEqual(r.scene.rootParts, want.rootParts);
  assert.deepEqual(r.scene.parts, want.parts);
  assert.deepEqual(sceneProblems(r.scene), []);
  assert.deepEqual(source, want);
  for (let n = 1; n <= 7; n++) {
    assert.equal(r.names.sceneId({ operation: 'a1', number: n }), n);
    assert.deepEqual(r.names.refOf(n), { operation: 'a1', number: n });
  }
  for (const n of [0, 8]) assert.equal(r.names.sceneId({ operation: 'a1', number: n }), undefined);
  assert.equal(r.names.sceneId({ operation: 'a2', number: 1 }), undefined);
  assert.equal(r.names.refOf(8), undefined);
  assert.equal(r.names.refOf(0), undefined);
});

test('the same fragment imported twice: each with its own ids, the geometry shared and not copied', () => {
  const source = fragment();
  const r = executor(source).executor.run(tree(['import a1 "f.step"', 'import a2 "f.step"']));
  assert.deepEqual(statuses(r.outcomes), ['a1 ran', 'a2 ran']);
  assert.deepEqual(r.scene.parts.map((p) => p.id), [2, 3, 9, 10]);
  assert.deepEqual(r.scene.roots.map((o) => [o.id, o.component]), [[6, 0], [13, 1]]);
  assert.deepEqual(r.scene.components[1]!.parts.map((p) => [p.id, p.part]), [[12, 2]]);
  assert.equal(r.scene.parts[2]!.meshForExport, source.parts[0]!.meshForExport);
  assert.equal(r.scene.parts[0]!.meshForExport, source.parts[0]!.meshForExport);
  assert.equal(r.names.sceneId({ operation: 'a2', number: 2 }), 9);
  assert.deepEqual(r.names.refOf(14), { operation: 'a2', number: 7 });
  assert.deepEqual(r.names.refOf(7), { operation: 'a1', number: 7 });
  assert.equal(r.names.refOf(15), undefined);
  assert.deepEqual(Array.from(r.names.entries()), [['a1', { offset: 0, limit: 8 }], ['a2', { offset: 7, limit: 8 }]]);
  assert.deepEqual(sceneProblems(r.scene), []);
  assert.deepEqual(source, fragment());
});

test('each structural type, over an import', () => {
  const r = executor(fragment()).executor.run(tree([
    'import a1 "f.step"',
    'component a2 "box"',
    'instantiate a3 a2.1 t=(1 2 3) name="B"',
    'instantiate a4 a1.2 under=a2.1 t=(5 0 0)',
    'rename a5 a1.4 "ASM1"',
    'move a6 a1.7 t=(0 0 9)',
    'reparent a7 a1.7 under=a2.1 t=(0 1 0)',
    'stretch a8 a1.2 mirror=x to=(a1.5)',
    'retarget a9 a4.1 a1.3',
    'remove a10 a1.6',
  ]));
  assert.deepEqual(r.outcomes.map((o) => [o.operation, o.status, o.problem]),
    ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9', 'a10'].map((id) => [id, 'ran', undefined]));
  const s = r.scene;
  assert.deepEqual(sceneProblems(s), []);
  assert.deepEqual(s.components.map((c) => [c.id, c.name]), [[4, 'ASM1'], [8, 'box']]);
  assert.deepEqual(s.roots, [{ id: 9, component: 1, transform: at(1, 2, 3), sources: [], properties: {},
    name: 'B' }]);
  assert.deepEqual(s.rootParts ?? [], []);
  assert.deepEqual(s.components[1]!.children, []);
  assert.deepEqual(s.components[1]!.parts.map((p) => [p.id, p.part, Array.from(p.transform.slice(12, 15))]),
    [[10, 1, [5, 0, 0]], [7, 1, [0, 1, 0]]]);
  assert.deepEqual(s.parts.map((p) => p.id), [2, 3, 11]);
  assert.deepEqual(s.components[0]!.parts.map((p) => [p.id, p.part]), [[5, 2]]);
  assert.deepEqual(Array.from(s.parts[2]!.stretched!.stretch), [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  assert.equal(s.parts[2]!.stretched!.of, 0);
  for (const [id, sceneId] of [['a2', 8], ['a3', 9], ['a4', 10], ['a8', 11]] as const) {
    assert.equal(r.names.sceneId({ operation: id, number: 1 }), sceneId);
    assert.equal(r.names.sceneId({ operation: id, number: 2 }), undefined);
    assert.deepEqual(r.names.refOf(sceneId), { operation: id, number: 1 });
  }
  assert.equal(r.names.sceneId({ operation: 'a5', number: 1 }), undefined);
});

test('a move is the whole transform: its rotation too', () => {
  const r = executor(fragment()).executor.run(tree(['import a1 "f.step"', 'move a2 a1.6 t=(1 0 0) r=(0 0 1 90)']));
  assert.deepEqual(Array.from(r.scene.roots[0]!.transform), [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1]);
});

test('an operation that cannot run fails with its problem, and the ones after it run', () => {
  const r = executor(fragment()).executor.run(tree([
    'import a1 "f.step"',
    'frobnicate a2 1',
    'rename a3 a9.1 "x"',
    'rename a4 a1.8 "x"',
    'instantiate a5 a1.4 under=a1.2',
    'move a6 a1.6 r=(0 0 0 90)',
    'stretch a7 a1.2 mirror=x to=(a1.5 a1.6)',
    'remove a8 a1.6',
    'rename a9 a1.6 "x"',
    '-component a10 "c"',
    'instantiate a11 a10.1',
    'instantiate a12 a1.4 under=a1.4',
    'rename a13 a1.2 "P"',
    'rollback',
    'rename a14 a1.2 "Q"',
    '-rename a15 a1.2 "R"',
  ]));
  assert.deepEqual(statuses(r.outcomes), ['a1 ran', 'a2 failed', 'a3 failed', 'a4 failed', 'a5 failed', 'a6 failed',
    'a7 failed', 'a8 ran', 'a9 failed', 'a10 suppressed', 'a11 failed', 'a12 failed', 'a13 ran', 'a14 rolledBack',
    'a15 rolledBack']);
  assert.deepEqual(failure(r.outcomes, 'a2'), problem('optree.unknownType', { operation: 'a2', type: 'frobnicate' }));
  assert.deepEqual(failure(r.outcomes, 'a3'), why('a3', 'a9.1', 'never'));
  assert.deepEqual(failure(r.outcomes, 'a4'), why('a4', 'a1.8', 'never'));
  const a5 = failure(r.outcomes, 'a5');
  assert.ok(isProblem(a5, 'optree.refused'));
  assert.equal(a5.data.edit.code, 'edit.wrongKind');
  assert.deepEqual(a5.data.edit.data, { id: 2, kind: 'part', wanted: ['component'] });
  assert.equal(a5.data.type, 'instantiate');
  assert.ok(isProblem(failure(r.outcomes, 'a6'), 'optree.badOperation'));
  assert.deepEqual(failure(r.outcomes, 'a7'), problem('optree.notPartRef', { operation: 'a7', name: 'a1.6' }));
  assert.deepEqual(failure(r.outcomes, 'a9'),
    problem('optree.unresolved', { operation: 'a9', name: 'a1.6', why: 'removed', by: 'a8' }));
  assert.deepEqual(failure(r.outcomes, 'a11'), why('a11', 'a10.1', 'waiting'));
  const a12 = failure(r.outcomes, 'a12');
  assert.ok(isProblem(a12, 'optree.refused'));
  assert.equal(a12.data.edit.code, 'edit.cycle');
  // Nothing of the failed ones is in the scene: no stretched copy, no placement, the names as they were but p's.
  const s = r.scene;
  assert.deepEqual(s.parts.map((p) => [p.id, p.name]), [[2, 'P'], [3, 'q']]);
  assert.deepEqual(s.components.map((c) => [c.name, c.children.length, c.parts.map((p) => p.part)]),
    [['asm', 0, [0]]]);
  assert.deepEqual(s.roots, []);
  assert.deepEqual(sceneProblems(s), []);
});

test('a runner given for a type replaces the structural one; its problem is the outcome\'s', () => {
  const seen: string[] = [];
  const e = new Executor({ runners: {
    component: (op, c) => { seen.push(`${op.id} ${c.operation === op}`); return undefined; },
    import: graftRunner((op) => problem('optree.unknownNode', { id: op.id })),
  } });
  const r = e.run(tree(['component a1 "c"', 'import a2 "f.step"']));
  assert.deepEqual(seen, ['a1 true']);
  assert.deepEqual(r.scene.components, []);
  assert.deepEqual(statuses(r.outcomes), ['a1 ran', 'a2 failed']);
  assert.deepEqual(failure(r.outcomes, 'a2'), problem('optree.unknownNode', { id: 'a2' }));
});

/** An import and ten renames of its component, to n2 ... n11; the bar after `bar` operations where given. */
function renames(bar?: number, change: { [id: string]: string } = {}): Optree {
  const lines = ['import a1 "f.step"'];
  for (let i = 2; i <= 11; i++) lines.push(`rename a${i} a1.4 "${change['a' + i] ?? 'n' + i}"`);
  if (bar !== undefined) lines.splice(bar, 0, 'rollback');
  return tree(lines);
}
/** The same tree run by an executor that has run nothing. */
const fresh = (t: Optree): Scene => executor(fragment()).executor.run(t).scene;

test('checkpoints: a run replays only from the last one whose operations are still the tree\'s first', () => {
  const { executor: e, count } = executor(fragment(), { checkpointEvery: 4 });
  // (Checkpoints follow the import, then every fourth operation, then the last: after 1, 5, 9, 11.)
  let r = e.run(renames());
  assert.equal(r.replayed, 11);
  assert.equal(r.scene.components[0]!.name, 'n11');
  assert.equal(count.imports, 1);
  const first = r.scene;
  r = e.run(renames());
  assert.equal(r.replayed, 0);
  assert.equal(r.scene, first);
  assert.equal(r.outcomes.length, 11);

  r = e.run(renames(7));
  assert.equal(r.replayed, 2);
  assert.equal(r.scene.components[0]!.name, 'n7');
  assert.deepEqual(r.scene, fresh(renames(7)));
  assert.deepEqual(statuses(r.outcomes).slice(6, 8), ['a7 ran', 'a8 rolledBack']);
  assert.equal(first.components[0]!.name, 'n11');

  // (Checkpoints now after 1, 5, 7.)
  r = e.run(renames());
  assert.equal(r.replayed, 4);
  assert.deepEqual(r.scene, fresh(renames()));
  assert.deepEqual(statuses(r.outcomes), statuses(executor(fragment()).executor.run(renames()).outcomes));

  // (After 1, 5, 7, 11.) Exactly at a checkpoint: nothing replayed, and the checkpoint is not what later runs edit.
  r = e.run(renames(5));
  assert.equal(r.replayed, 0);
  assert.equal(r.scene.components[0]!.name, 'n5');
  r = e.run(renames());
  assert.equal(r.replayed, 6);
  assert.equal(r.scene.components[0]!.name, 'n11');
  r = e.run(renames(5));
  assert.equal(r.replayed, 0);
  assert.deepEqual(r.scene, fresh(renames(5)));
  assert.deepEqual(statuses(r.outcomes).slice(4, 7), ['a5 ran', 'a6 rolledBack', 'a7 rolledBack']);
  assert.deepEqual(r.names.refOf(4), { operation: 'a1', number: 4 });

  // An operation changed: everything from it replayed, nothing before it.
  e.run(renames());
  r = e.run(renames(undefined, { a7: 'other' }));
  assert.equal(r.replayed, 6);
  assert.deepEqual(r.scene, fresh(renames()));
  r = e.run(renames(8, { a7: 'other' }));
  assert.equal(r.scene.components[0]!.name, 'n8');
  r = e.run(renames(7, { a7: 'other' }));
  assert.equal(r.scene.components[0]!.name, 'other');
  assert.equal(count.imports, 1);
});

test('suppressing an operation replays from it; the one suppressed leaves the others\' lines as they were', () => {
  const { executor: e } = executor(fragment(), { checkpointEvery: 1 });
  e.run(renames());
  const t = renames();
  const lines = ['import a1 "f.step"'];
  for (let i = 2; i <= 11; i++) lines.push(`${i === 11 ? '-' : ''}rename a${i} a1.4 "n${i}"`);
  let r = e.run(tree(lines));
  assert.equal(r.replayed, 0);
  assert.equal(r.scene.components[0]!.name, 'n10');
  assert.equal(r.outcomes[10]!.status, 'suppressed');
  r = e.run(t);
  assert.equal(r.replayed, 1);
  assert.equal(r.scene.components[0]!.name, 'n11');
});

test('drop: the checkpoints at and after an operation forgotten, so its runner is asked again', () => {
  const { executor: e, count } = executor(fragment(), { checkpointEvery: 4 });
  e.run(renames());
  e.drop('zz');
  assert.equal(e.run(renames()).replayed, 0);
  e.drop('a7');
  assert.equal(e.run(renames()).replayed, 6);
  // (The checkpoint just before the operation named stays: a6 follows five.)
  e.drop('a6');
  assert.equal(e.run(renames()).replayed, 6);
  e.drop('a1');
  const r = e.run(renames());
  assert.equal(r.replayed, 11);
  assert.equal(count.imports, 2);
  assert.deepEqual(r.scene, fresh(renames()));
  e.drop();
  assert.equal(e.run(renames()).replayed, 11);
  assert.equal(count.imports, 3);
});

test('drop names an operation by its whole id', () => {
  const { executor: e } = executor(fragment(), { checkpointEvery: 1 });
  const t = tree(['import a5 "f.step"', 'rename a10 a5.4 "x"', 'rename a1 a5.4 "y"']);
  e.run(t);
  e.drop('a1');
  assert.equal(e.run(t).replayed, 1);
});

test('an instantiated part takes its name; a stretch by a matrix is that matrix, and what it says is kept', () => {
  const source = fragment();
  // (Any B-rep at all: a stretch that isn't a similarity drops it unread, and says so.)
  source.parts[1]!.brep = {} as never;
  const r = executor(source).executor.run(tree([
    'import a1 "f.step"',
    'instantiate a2 a1.2 name="P2"',
    'stretch a3 a1.2 m=(1 2 3 4 5 6 7 8 10)',
    'stretch a4 a1.3 scale=(1 2 3)',
  ]));
  assert.deepEqual(statuses(r.outcomes), ['a1 ran', 'a2 ran', 'a3 ran', 'a4 ran']);
  assert.equal(r.scene.rootParts![1]!.name, 'P2');
  assert.deepEqual(Array.from(r.scene.parts[2]!.stretched!.stretch), [1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 10, 0, 0, 0, 0, 1]);
  assert.deepEqual(r.outcomes[2]!.diagnostics, []);
  assert.deepEqual(r.outcomes[3]!.diagnostics.map((d) => d.code), ['import.brepNotStretched']);
  assert.equal(r.scene.parts[3]!.brep, undefined);
});

test('a graft goes where its runner says, and fails where that is nowhere a fragment can go', () => {
  const source = fragment();
  const where: { [id: string]: 'root' | { operation: string; number: number } } = {
    a2: { operation: 'a1', number: 4 }, a3: { operation: 'a1', number: 2 }, a4: { operation: 'a9', number: 1 } };
  const e = new Executor({ runners: { import: graftRunner((op) => ({ fragment: source,
    under: where[op.id] ?? 'root', placement: { t: [0, 0, 1] } })) } });
  const r = e.run(tree(['import a1 "f"', 'import a2 "f"', 'import a3 "f"', 'import a4 "f"']));
  assert.deepEqual(statuses(r.outcomes), ['a1 ran', 'a2 ran', 'a3 failed', 'a4 failed']);
  const s = r.scene;
  assert.deepEqual(s.roots.map((o) => o.id), [6]);
  assert.deepEqual(s.components[0]!.children.map((o) => [o.id, o.component, Array.from(o.transform.slice(12, 15))]),
    [[13, 1, [0, 5, 1]]]);
  assert.deepEqual(s.components[0]!.parts.map((p) => [p.id, p.part]), [[5, 0], [14, 3]]);
  const a3 = failure(r.outcomes, 'a3');
  assert.ok(isProblem(a3, 'optree.refused'));
  assert.equal(a3.data.edit.code, 'edit.wrongKind');
  assert.deepEqual(failure(r.outcomes, 'a4'), why('a4', 'a9.1', 'absent'));
  assert.equal(s.parts.length, 4);
  assert.deepEqual(sceneProblems(s), []);
});

test('no more checkpoints than asked: the one closest to its neighbours goes, never the last', () => {
  const { executor: e } = executor(fragment(), { checkpointEvery: 1, maxCheckpoints: 2 });
  // (Kept after each operation in turn, two at most: 1 2, then 2 3, 2 4, 2 5, ... 2 11.)
  assert.equal(e.run(renames()).replayed, 11);
  assert.equal(e.run(renames()).replayed, 0);
  let r = e.run(renames(6));
  assert.equal(r.replayed, 4);
  assert.deepEqual(r.scene, fresh(renames(6)));
  r = e.run(renames(1));
  assert.equal(r.replayed, 1);
  assert.deepEqual(r.scene, fresh(renames(1)));
});

test('names: a name outside what its operation made is none', () => {
  const n = new Names([['a1', { offset: 10, limit: 4 }], ['a3', { offset: 2, limit: 2 }]]);
  assert.equal(n.sceneId({ operation: 'a1', number: 3 }), 13);
  assert.equal(n.sceneId({ operation: 'a1', number: 4 }), undefined);
  assert.equal(n.sceneId({ operation: 'a1', number: 0 }), undefined);
  assert.deepEqual(n.refOf(3), { operation: 'a3', number: 1 });
  assert.equal(n.refOf(4), undefined);
  assert.equal(n.refOf(10), undefined);
  assert.deepEqual(n.refOf(11), { operation: 'a1', number: 1 });
  assert.deepEqual(n.refOf(13), { operation: 'a1', number: 3 });
  assert.equal(n.refOf(14), undefined);
  assert.equal(n.refOf(2), undefined);
});

test('a stretch replayed uses the copy it made before, while the part\'s geometry and the stretch are the same', () => {
  let source = fragment();
  source.parts[1]!.brep = {} as never;
  const e = new Executor({ runners: { import: graftRunner(() => ({ fragment: source, under: 'root',
    placement: { t: [0, 0, 0] } })) } });
  const lines = (name: string, stretch = 'scale=(1 2 3)') => tree(['import a1 "f.step"', `rename a2 a1.4 "${name}"`,
    `stretch a3 a1.3 ${stretch} to=(a1.7)`, 'stretch a4 a1.2 mirror=y']);
  const meshes = (s: Scene) => [s.parts[2]!.meshForExport, s.parts[3]!.meshForExport];
  const first = e.run(lines('one'));
  const made = meshes(first.scene);
  assert.notEqual(made[0], source.parts[1]!.meshForExport);
  // An operation before them changed: both replayed, neither stretched again.
  let r = e.run(lines('two'));
  assert.equal(r.replayed, 3);
  assert.deepEqual(meshes(r.scene), made);
  assert.equal(meshes(r.scene)[0], made[0]);
  assert.equal(meshes(r.scene)[1], made[1]);
  assert.deepEqual(r.scene, new Executor({ runners: { import: graftRunner(() => ({ fragment: source, under: 'root',
    placement: { t: [0, 0, 0] } })) } }).run(lines('two')).scene);
  assert.deepEqual(r.outcomes[2]!.diagnostics.map((d) => d.code), ['import.brepNotStretched']);
  assert.deepEqual([r.scene.parts[2]!.id, r.scene.parts[2]!.stretched!.of, r.scene.rootParts![0]!.part], [8, 1, 2]);
  // Another stretch: stretched again, and the other one not.
  r = e.run(lines('two', 'scale=(1 2 4)'));
  assert.notEqual(meshes(r.scene)[0], made[0]);
  assert.equal(meshes(r.scene)[1], made[1]);
  assert.equal(r.scene.parts[2]!.stretched!.stretch[10], 4);
  // The operation gone from the tree and back: what it kept is gone with it.
  const again = meshes(r.scene)[0];
  e.run(tree(['import a1 "f.step"']));
  r = e.run(lines('two', 'scale=(1 2 4)'));
  assert.notEqual(meshes(r.scene)[0], again);
  // Other geometry behind the same lines: stretched again.
  const before = meshes(r.scene);
  source = fragment();
  e.drop('a1');
  r = e.run(lines('two', 'scale=(1 2 4)'));
  assert.notEqual(meshes(r.scene)[0], before[0]);
  assert.notEqual(meshes(r.scene)[1], before[1]);
  // One slot of one part given another mesh: that part's stretch again, the other's not.
  const now = meshes(r.scene);
  source.parts[0]!.meshForExport = triangle();
  e.drop('a1');
  r = e.run(lines('two', 'scale=(1 2 4)'));
  assert.equal(meshes(r.scene)[0], now[0]);
  assert.notEqual(meshes(r.scene)[1], now[1]);
});

test('a name that is nothing now says why: removed (by whom), lost, waiting, never, absent', () => {
  const source = fragment();
  source.nextId = 12;
  const r = executor(source).executor.run(tree([
    'import a1 "f.step"',
    'remove a2 a1.4',
    'rename a3 a1.5 "x"',
    'rename a4 a1.6 "x"',
    'remove a5 a1.7',
    'rename a6 a1.3 "q2"',
    'rename a7 a1.7 "x"',
    'rename a8 a1.4 "x"',
    'rename a9 a1.9 "x"',
    'rename a10 a1.12 "x"',
    'frobnicate a11 a1.2 a10.1 a1.2 a12.1 a1.9',
    'rename a12 a11.1 "x"',
    '-component a13 "c"',
    'rename a14 a13.1 "x"',
    'rename a15 a16.1 "x"',
    'rename a17 a99.1 "x"',
    'rollback',
    'component a16 "c"',
  ]));
  assert.deepEqual(statuses(r.outcomes), ['a1 ran', 'a2 ran', 'a3 failed', 'a4 failed', 'a5 ran', 'a6 ran',
    'a7 failed', 'a8 failed', 'a9 failed', 'a10 failed', 'a11 failed', 'a12 failed', 'a13 suppressed', 'a14 failed',
    'a15 failed', 'a17 failed', 'a16 rolledBack']);
  // asm's removal takes its placement of p (inside it) and its root occurrence; q's placement goes alone.
  assert.deepEqual(failure(r.outcomes, 'a3'), why('a3', 'a1.5', 'removed', 'a2'));
  assert.deepEqual(failure(r.outcomes, 'a4'), why('a4', 'a1.6', 'removed', 'a2'));
  assert.deepEqual(failure(r.outcomes, 'a7'), why('a7', 'a1.7', 'removed', 'a5'));
  assert.deepEqual(failure(r.outcomes, 'a8'), why('a8', 'a1.4', 'removed', 'a2'));
  // Below the fragment's next id but no node of it: lost; at it: never.
  assert.deepEqual(failure(r.outcomes, 'a9'), why('a9', 'a1.9', 'lost'));
  assert.deepEqual(failure(r.outcomes, 'a10'), why('a10', 'a1.12', 'never'));
  // A failed, suppressed or rolled back maker: waiting.
  assert.deepEqual(failure(r.outcomes, 'a12'), why('a12', 'a11.1', 'waiting'));
  assert.deepEqual(failure(r.outcomes, 'a15'), why('a15', 'a16.1', 'waiting'));
  // A maker no operation of the tree is: absent.
  assert.deepEqual(failure(r.outcomes, 'a17'), why('a17', 'a99.1', 'absent'));
  assert.equal(r.scene.parts.find((p) => p.id === 3)!.name, 'q2');
  // Each running operation's names, resolved as they stood before it ran, repeats once; none for one left out.
  const refs = (id: string) => r.outcomes.find((o) => o.operation === id)!.references;
  assert.deepEqual(refs('a1'), []);
  assert.deepEqual(refs('a2'), [{ name: 'a1.4', status: 'resolved' }]);
  assert.deepEqual(refs('a3'), [{ name: 'a1.5', status: 'removed', by: 'a2' }]);
  assert.deepEqual(refs('a11'), [{ name: 'a1.2', status: 'resolved' }, { name: 'a10.1', status: 'waiting' },
    { name: 'a12.1', status: 'never' }, { name: 'a1.9', status: 'lost' }]);
  assert.deepEqual(refs('a13'), []);
  assert.deepEqual(refs('a14'), [{ name: 'a13.1', status: 'waiting' }]);
  assert.deepEqual(refs('a16'), []);
});

test('a part removed takes its placements in every component; the component stays', () => {
  const r = executor(fragment()).executor.run(tree([
    'import a1 "f.step"',
    'remove a2 a1.2',
    'rename a3 a1.5 "x"',
    'rename a4 a1.4 "x"',
    'rename a5 a1.6 "x"',
    'rename a6 a1.2 "x"',
  ]));
  assert.deepEqual(statuses(r.outcomes), ['a1 ran', 'a2 ran', 'a3 failed', 'a4 ran', 'a5 ran', 'a6 failed']);
  assert.deepEqual(failure(r.outcomes, 'a3'), why('a3', 'a1.5', 'removed', 'a2'));
  assert.deepEqual(failure(r.outcomes, 'a6'), why('a6', 'a1.2', 'removed', 'a2'));
});

test('removals are kept with a checkpoint: a run from it still says who removed a name', () => {
  const { executor: e } = executor(fragment(), { checkpointEvery: 1 });
  e.run(tree(['import a1 "f.step"', 'remove a2 a1.4']));
  const r = e.run(tree(['import a1 "f.step"', 'remove a2 a1.4', 'rename a3 a1.6 "x"']));
  assert.equal(r.replayed, 1);
  assert.deepEqual(failure(r.outcomes, 'a3'), why('a3', 'a1.6', 'removed', 'a2'));
  assert.deepEqual(r.outcomes[1]!.references, [{ name: 'a1.4', status: 'resolved' }]);
});

test('a runner\'s ledger report: kept in its outcome, read for its names\' tiers and lost names\' candidates', () => {
  const source = fragment();
  source.nextId = 12;
  const ledger = { carried: [{ tier: 'path', numbers: Int32Array.of(2, 4) },
    { tier: 'placement', numbers: Int32Array.of(5) }], lost: Int32Array.of(9, 10, 11),
  candidateAt: Int32Array.of(0, 2, 2, 3), candidates: Int32Array.of(3, 7, 6) };
  const e = new Executor({ checkpointEvery: 1, runners: { import: graftRunner(() => ({ fragment: source,
    under: 'root', placement: { t: [0, 0, 0] }, ledger })) } });
  const lines = ['import a1 "f.step"', 'frobnicate a2 a1.4 a1.5 a1.3 a1.9 a1.10 a1.2 a1.11'];
  let r = e.run(tree(lines));
  assert.deepEqual(r.outcomes[0]!.ledger, ledger);
  const expected = [{ name: 'a1.4', status: 'resolved', tier: 'path' },
    { name: 'a1.5', status: 'resolved', tier: 'placement' }, { name: 'a1.3', status: 'resolved' },
    { name: 'a1.9', status: 'lost', candidates: ['a1.3', 'a1.7'] }, { name: 'a1.10', status: 'lost' },
    { name: 'a1.2', status: 'resolved', tier: 'path' }, { name: 'a1.11', status: 'lost', candidates: ['a1.6'] }];
  assert.deepEqual(r.outcomes[1]!.references, expected);
  assert.equal('ledger' in r.outcomes[1]!, false);
  // From a checkpoint after the import: the report still read.
  r = e.run(tree([...lines, 'rename a3 a1.9 "x"']));
  assert.equal(r.replayed, 1);
  assert.deepEqual(r.outcomes[1]!.references, expected);
  assert.deepEqual(r.outcomes[2]!.references, [expected[3]]);
  assert.deepEqual(failure(r.outcomes, 'a3'), why('a3', 'a1.9', 'lost'));
});

test('optree.unresolved\'s words say why, and by whom where removed', () => {
  const m = PROBLEM_MESSAGES['optree.unresolved'];
  assert.equal(m({ operation: 'a3', name: 'a1.5', why: 'removed', by: 'a2' }), 'a3: a1.5 was removed by a2');
  assert.equal(m({ operation: 'a3', name: 'a1.5', why: 'lost' }), 'a3: a1.5 is made no more');
  assert.equal(m({ operation: 'a3', name: 'a1.5', why: 'waiting' }), 'a3: a1.5 waits for its maker, which did not run');
  assert.equal(m({ operation: 'a3', name: 'a1.5', why: 'never' }), 'a3: a1.5 was never made');
  assert.equal(m({ operation: 'a3', name: 'a9.1', why: 'absent' }), 'a3: a9.1 is of an operation not in the tree');
});
