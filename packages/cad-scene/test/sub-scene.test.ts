import assert from 'node:assert/strict';
import { test } from 'node:test';
import { identity, instances, multiply, partInstances, validate, type Mat4, type Scene } from '../src/index.ts';
import { subScene } from '../src/sub-scene.ts';
import { TreePaths, type TreeNodeRef } from '../src/tree-paths.ts';

const move = (x: number, y: number, z: number): Mat4 => {
  const m = identity();
  m[12] = x; m[13] = y; m[14] = z;
  return m;
};
/** A quarter turn about z, then a move. */
const turn = (x: number, y: number, z: number): Mat4 => Float64Array.of(0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, x, y, z,
  1);
/** A rigid transform's inverse. */
function inverse(m: Mat4): Mat4 {
  const r = identity();
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r[j * 4 + i] = m[i * 4 + j]!;
  for (let i = 0; i < 3; i++) r[12 + i] = -(r[i]! * m[12]! + r[4 + i]! * m[13]! + r[8 + i]! * m[14]!);
  return r;
}

// top (component 0, material 0) holds sub twice (component 1, the second turned and hidden by an override), its own
// plate, and itself (a cycle); sub holds a bolt (material 1 by its reference) and leaf (component 2, material 2); leaf
// a nut with a face material and an override recolouring a face. A root part (the plate again) beside, and a lone
// assembly root (component 3) placing a stretched copy of the plate, and the plate. Six materials, one never used; top
// recoloured by an override (material 4); a layer of the nut's face, one of the plate.
function scene(cycle = true): Scene {
  const occ = (component: number, transform: Mat4, name?: string) => ({ component, transform,
    ...(name ? { name } : {}), sources: [], properties: {} });
  const comp = (name: string, parts: object[], children: object[], material?: number) => ({ name, sources: [],
    properties: {}, parts, children, ...(material !== undefined ? { material } : {}) });
  const part = (name: string, extra: object = {}) => ({ name, sources: [], properties: {},
    origin: [0, 0, 0] as [number, number, number], lods: [], meshesFromFile: [], ...extra });
  return {
    unit: 'millimetre',
    components: [
      comp('top', [{ part: 0, transform: move(1, 0, 0) }], [occ(1, move(0, 10, 0), 'sub.1'),
        occ(1, turn(0, 20, 0), 'sub.2'), ...cycle ? [occ(0, identity())] : []], 0),
      comp('sub', [{ part: 1, transform: move(0, 0, 5), material: 1 }], [occ(2, turn(3, 0, 0))]),
      comp('leaf', [{ part: 2, transform: move(0, 2, 0) }], [], 2),
      comp('lone', [{ part: 3, transform: identity() }, { part: 0, transform: move(5, 0, 0) }], []),
    ],
    roots: [occ(0, turn(100, 0, 0)), occ(3, move(0, 0, 50))],
    rootParts: [{ part: 0, transform: move(7, 7, 7), name: 'loose' }],
    parts: [part('plate'), part('bolt'), part('nut', { faceMaterials: [{ face: 11, material: 3 }] }),
      part('plate-copy', { stretched: { stretch: Float64Array.of(-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1),
        of: 0 } })],
    materials: [0, 1, 2, 3, 4, 5].map((k) => ({ color: [k / 5, 0, 0], opacity: 1, sources: [] })),
    layers: [{ name: 'nut face', visible: true, parts: [], faces: [{ part: 2, face: 11 }], sources: [] },
      { name: 'plate', visible: true, parts: [0], faces: [], sources: [] },
      { name: 'empty', visible: true, parts: [], faces: [], sources: [] }],
    overrides: [
      { path: [0], material: 4, sources: [] },
      { path: [0, 1], visible: false, sources: [] },
      { path: [0, 0, 0], faceMaterials: [{ part: 2, face: 12, material: 3 }], sources: [] },
      { path: [0, 0], ref: 0, material: 2, sources: [] },
    ],
    properties: { format: 'test' },
    diagnostics: [],
    sourceUnit: 25.4,
  } as unknown as Scene;
}

/** Each placed part as drawn: its part's name, world transform, colour, faces' colours and visibility. */
function drawn(s: Scene, root: Mat4 = identity()) {
  const color = (m?: number) => (m === undefined ? null : s.materials[m]!.color.join());
  return [...partInstances(s)].map((pi) => ({ name: s.parts[pi.part]!.name,
    transform: Array.from(multiply(root, pi.transform)).map((x) => Math.round(x * 1e9) / 1e9),
    color: color(pi.material), faces: [...pi.faceMaterials].map(([f, m]) => [f, color(m)]).sort(),
    visible: pi.visible }));
}

for (const cycle of [true, false]) test(`subScene: every node alone in its own frame, drawn beneath as in the whole `
  + `model${cycle ? ', a cycle beside' : ''}`, () => {
  const s = scene(cycle);
  const paths = new TreePaths(s);
  const nodes: TreeNodeRef[] = [...instances(s)].map((i) => ({ path: i.path }));
  for (const i of [{ path: [], component: -1 }, ...instances(s)]) {
    const refs = i.component < 0 ? s.rootParts! : s.components[i.component]!.parts;
    refs.forEach((_, r) => nodes.push({ path: i.path, ref: r }));
  }
  // (Six component instances, the cycle's left out; eight part references placed.)
  assert.equal(nodes.length, 6 + 8);
  for (const node of nodes) {
    const name = paths.pathOf(node)!;
    const sub = subScene(s, node)!;
    // (The cycle makes the scene invalid, and the sub-scenes holding it.)
    if (!cycle) assert.deepEqual(validate(sub), [], name);
    // The node's world transform: its instance's, then its reference's for a part.
    const inst = [...instances(s)].find((i) => i.path.join('/') === node.path.join('/'));
    const refs = inst ? s.components[inst.component]!.parts : s.rootParts!;
    const ref = node.ref === undefined ? undefined : refs[node.ref]!;
    const world = node.ref === undefined ? inst!.transform : multiply(inst?.transform ?? identity(), ref!.transform);
    // Beneath the node in the whole model: the placed parts at or under its path (for a part, it alone).
    const all = [...partInstances(s)];
    const under = all.map((pi) => (node.ref === undefined
      ? pi.path.length >= node.path.length && node.path.every((x, k) => pi.path[k] === x)
      : pi.path.join('/') === node.path.join('/') && pi.ref === ref));
    const want = drawn(s, inverse(world)).filter((_, k) => under[k]);
    assert.ok(want.length > 0, name);
    assert.deepEqual(drawn(sub), want, name);
    // Only what it reaches, every material used.
    const used = new Set([...sub.components.flatMap((c) => [c.material, ...c.parts.map((r) => r.material)]),
      ...sub.rootParts?.map((r) => r.material) ?? [], ...sub.parts.flatMap((p) => [p.material,
        ...p.faceMaterials?.map((f) => f.material) ?? []]),
      ...sub.overrides.flatMap((o) => [o.material, ...o.faceMaterials?.map((f) => f.material) ?? []])]);
    assert.deepEqual(sub.materials.map((_, m) => used.has(m)), sub.materials.map(() => true), name);
    assert.ok(sub.parts.every((_, k) => [...partInstances(sub)].some((pi) => pi.part === k)), name);
    assert.deepEqual([sub.properties, sub.sourceUnit, sub.bounds], [s.properties, 25.4, undefined], name);
  }
});

test('subScene: the root named as the node, its layers, nothing for a node not there', () => {
  const s = scene();
  const sub = subScene(s, { path: [0, 0, 0] })!;
  assert.deepEqual(new TreePaths(sub).pathOf({ path: [0] }), 'leaf');
  assert.deepEqual(new TreePaths(sub).pathOf({ path: [0], ref: 0 }), 'leaf/nut');
  // (The nut's face layer kept, renumbered; the plate's dropped; the one that was empty kept.)
  assert.deepEqual(sub.layers.map((l) => [l.name, l.parts, l.faces]), [['nut face', [], [{ part: 0, face: 11 }]],
    ['empty', [], []]]);
  // A stretched copy with its original: what it's a copy of renumbered; alone, its stretch kept, not what it's a copy
  // of.
  const lone = subScene(s, { path: [1] })!;
  assert.deepEqual([lone.parts.map((p) => p.name), lone.parts[0]!.stretched!.of], [['plate-copy', 'plate'], 1]);
  const copy = subScene(s, { path: [1], ref: 0 })!;
  assert.deepEqual([copy.parts.length, Array.from(copy.parts[0]!.stretched!.stretch), copy.parts[0]!.stretched!.of],
    [1, Array.from(s.parts[3]!.stretched!.stretch), undefined]);
  const named = subScene(s, { path: [0, 1] })!;
  assert.deepEqual(new TreePaths(named).pathOf({ path: [0] }), 'sub.2');
  // (Nothing there: no path, past the ends, through the cycle, below a leaf.)
  for (const n of [{ path: [] }, { path: [2] }, { path: [0, 2] }, { path: [0, 2, 0] }, { path: [0, 5] },
    { path: [0], ref: 1 },
    { path: [], ref: 1 }, { path: [0, 0, 0, 0] }]) assert.equal(subScene(s, n), undefined, JSON.stringify(n));
  // The source scene unchanged, and the parts' meshes lists not shared.
  const before = JSON.stringify(scene());
  const p = subScene(s, { path: [0] })!;
  p.parts[0]!.meshesFromFile!.push({} as never);
  assert.equal(JSON.stringify(s), before);
});
