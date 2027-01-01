// A run's parts traced to their fragments, the stretches that need a part's mesh, the fragment's copy given for one
// run, first tree paths (optree-run.ts). The fragment is cad-scene's placedScene, part a given a B-rep: its ids (as
// fragment.test.ts lists them) are materials 1, 2; layer 3; parts a 4, b 5; component asm 6 placing a 7 and b 8;
// top 9 with its occurrence of asm 10; roots top 11, asm 12; root part b 13.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Mesh, Scene } from '@ncotb/cad-scene';
import { Executor, isProblem, parseOptree } from '@ncotb/kerne-optree';
import { cube } from '../../cad-brep/test/models.ts';
import { placedScene } from '../../cad-scene/test/unplaced.ts';
import { type Fragment, Fragments, importKeys, importRunner } from '../src/fragment.ts';
import { fragmentBytes } from '../src/fragment-bytes.ts';
import { FIRST_PATHS_VISITS, firstPaths, partOrigins, stretchNeeds, withSlots } from '../src/optree-run.ts';
import { TreePaths } from '@ncotb/cad-scene';
import { plate } from './fixtures.ts';

const HASH = 'ab'.repeat(32);
const tree = (lines: string[]) => {
  const r = parseOptree(['kerne 1 next=10', ...lines].join('\n') + '\n');
  assert.deepEqual(r.problems, []);
  return r.optree;
};

/** placedScene with part a a B-rep, as a fragment of two parts (their keys by hand). */
function fragment(): Fragment {
  const s = placedScene();
  s.parts[0] = { ...s.parts[0]!, brep: { model: cube().finish() } };
  return { scene: s, partKeys: ['ka', 'kb'], unhealed: [] };
}

/** The executor over a fragment for a1 (and a second import of the same, a3, where the tree has it). */
async function setUp(lines: string[]) {
  const t = tree(lines), keys = await importKeys(t), f = fragment(), fragments = new Fragments();
  const k = keys.get('a1')!;
  assert.ok(!isProblem(k));
  fragments.set(k.key, f, 'a1');
  const over = new Map<string, Fragment>();
  const executor = new Executor({ runners: { import: importRunner({ get: (x) => over.get(x) ?? fragments.get(x) },
    keys) } });
  const fragmentOf = (op: string) => {
    const x = keys.get(op);
    return x && !isProblem(x) ? over.get(x.key) ?? fragments.get(x.key) : undefined;
  };
  return { t, f, key: k.key, over, executor, fragmentOf };
}

const IMPORT = `import a1 "p.stl" size=1 sha256=${HASH}`;
// (A shear: a B-rep can't be stretched so.)
const SHEAR = 'stretch a2 a1.4 m=(1 0 0 0.5 1 0 0 0 1) to=(a1.7)';

test('partOrigins: each grafted part to its fragment part; geometry the same, or not (a stretch\'s copy)', async () => {
  const { t, f, executor, fragmentOf } = await setUp([IMPORT, `import a3 "p.stl" size=1 sha256=${HASH}`, SHEAR]);
  const r = executor.run(t);
  const o = partOrigins(r.scene, r.names, fragmentOf);
  // Both imports' parts a and b, then the stretch's copy.
  assert.equal(r.scene.parts.length, 5);
  assert.deepEqual(o.map((x) => x && [x.operation, x.index, x.key, x.same]),
    [['a1', 0, 'ka', true], ['a1', 1, 'kb', true], ['a3', 0, 'ka', true], ['a3', 1, 'kb', true], undefined]);
  assert.ok(o.slice(0, 4).every((x) => x!.fragment === f));
  // A fragment not given: its parts untraced.
  assert.deepEqual(partOrigins(r.scene, r.names, (op) => (op === 'a1' ? f : undefined)).map((x) => x?.operation),
    ['a1', 'a1', undefined, undefined, undefined]);
});

test('stretchNeeds and withSlots: the part a shear copies meshed for the run; the fragment itself unchanged',
  async () => {
    const { t, f, key, over, executor, fragmentOf } = await setUp([IMPORT, SHEAR]);
    const before = { parts: f.scene.parts.slice(), fields: f.scene.parts.map((p) => ({ ...p })),
      bytes: fragmentBytes(f) };
    const r = executor.run(t);
    const copy = r.scene.parts[2]!;
    assert.equal(copy.stretched?.of, 0);
    assert.equal(copy.brep, undefined);
    const o = partOrigins(r.scene, r.names, fragmentOf);
    const needs = stretchNeeds(r.scene, o, 'meshForRendering');
    assert.deepEqual(needs.map((n) => [n.operation, n.index, n.key]), [['a1', 0, 'ka']]);
    // Another slot has a mesh (the fixture's meshForExport): none needed.
    assert.deepEqual(stretchNeeds(r.scene, o, 'meshForExport'), []);
    // Nothing kept for it: no copy.
    assert.equal(withSlots(needs, () => undefined, 'meshForRendering').size, 0);
    const m: Mesh = plate();
    const slotted = withSlots(needs, (k) => (k === 'ka' ? { mesh: m } : undefined), 'meshForRendering');
    assert.deepEqual([...slotted.keys()], ['a1']);
    const g = slotted.get('a1')!;
    assert.notEqual(g, f);
    assert.notEqual(g.scene.parts, f.scene.parts);
    assert.equal(g.scene.parts[0]!.meshForRendering, m);
    assert.equal(g.scene.parts[1], f.scene.parts[1]);
    assert.equal(g.scene.parts[0]!.brep, f.scene.parts[0]!.brep);
    assert.equal(g.partKeys, f.partKeys);
    // Run again with the copy: the stretch maps the mesh, so nothing more is needed.
    over.set(key, g);
    executor.drop('a1');
    const again = executor.run(t);
    const mapped = again.scene.parts[2]!.meshForRendering;
    assert.ok(mapped && mapped !== m);
    assert.deepEqual(stretchNeeds(again.scene, partOrigins(again.scene, again.names, fragmentOf),
      'meshForRendering'), []);
    // The fragment: the same parts, the same fields, the same bytes.
    assert.ok(f.scene.parts.every((p, i) => p === before.parts[i]));
    f.scene.parts.forEach((p, i) => assert.deepEqual({ ...p }, before.fields[i]));
    assert.deepEqual(fragmentBytes(f), before.bytes);
    // A B-rep kept through the stretch (a mirror), or a part without one: nothing needed.
    const { t: t2, executor: e2, fragmentOf: f2 } = await setUp([IMPORT, 'stretch a2 a1.4 mirror=y to=(a1.7)']);
    const r2 = e2.run(t2);
    assert.ok(r2.scene.parts[2]!.brep);
    assert.deepEqual(stretchNeeds(r2.scene, partOrigins(r2.scene, r2.names, f2), 'meshForRendering'), []);
    const { t: t3, executor: e3, fragmentOf: f3 } = await setUp([IMPORT,
      'stretch a2 a1.5 m=(1 0 0 0.5 1 0 0 0 1) to=(a1.8)']);
    const r3 = e3.run(t3);
    assert.deepEqual(stretchNeeds(r3.scene, partOrigins(r3.scene, r3.names, f3), 'meshForRendering'), []);
  });

test('stretchNeeds: a part stretched in place (placed once) needs what it was, by its id', () => {
  const f = fragment();
  const s: Scene = { ...f.scene, parts: f.scene.parts.map((p, i) => (i === 0
    ? { ...p, stretched: { stretch: new Float64Array(16) } } : p)) };
  delete s.parts[0]!.brep;
  const origin = { operation: 'a1', fragment: f, index: 0, key: 'ka', same: false };
  assert.deepEqual(stretchNeeds(s, [origin, undefined], 'meshForRendering'), [origin]);
  // A copy (`of`) whose source isn't the fragment's own geometry (untraced, or traced but not the same): none.
  const t: Scene = { ...s, parts: [{ ...f.scene.parts[0]!, brep: { model: cube().finish() } },
    { ...s.parts[1]!, stretched: { stretch: new Float64Array(16), of: 0 } }] };
  delete t.parts[1]!.meshesFromFile;
  delete t.parts[1]!.meshForExport;
  assert.deepEqual(stretchNeeds(t, [undefined, undefined], 'meshForRendering'), []);
  assert.deepEqual(stretchNeeds(t, [origin, undefined], 'meshForRendering'), []);
  // The same source geometry: needed.
  assert.deepEqual(stretchNeeds(t, [{ ...origin, same: true }, undefined], 'meshForRendering'), [{ ...origin,
    same: true }]);
  // Two stretches of one part: needed once.
  const u: Scene = { ...s, parts: [s.parts[0]!, { ...s.parts[0]! }] };
  assert.deepEqual(stretchNeeds(u, [origin, origin], 'meshForRendering'), [origin]);
});

test('firstPaths: each id\'s first node depth first (root parts, then each root down); a cap on visits', () => {
  const s = placedScene(), paths = new TreePaths(s);
  const at = (path: number[], ref?: number) => paths.pathOf({ path, ...(ref !== undefined ? { ref } : {}) })!;
  // b (5) first as the root part; a (4) under top/asm; asm's component (6) at top's asm; the root asm (12) itself.
  const got = firstPaths(s, new Set([4, 5, 6, 12, 7, 999]));
  assert.deepEqual([...got].sort((x, y) => x[0] - y[0]), [[4, at([0, 0], 0)], [5, at([], 0)], [6, at([0, 0])],
    [7, at([0, 0], 0)], [12, at([1])]]);
  // One node visited (top): only what the root parts and top are.
  assert.deepEqual([...firstPaths(s, new Set([5, 9, 4]), 1)].sort((x, y) => x[0] - y[0]),
    [[5, at([], 0)], [9, at([0])]]);
  assert.ok(FIRST_PATHS_VISITS >= 1000);
});
