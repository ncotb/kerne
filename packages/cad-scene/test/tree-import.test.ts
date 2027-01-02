import assert from 'node:assert/strict';
import { test } from 'node:test';
import { identity, sceneFromTree, type TreeNode } from '../src/index.ts';

const at = (x: number, y: number, z: number) => {
  const m = identity();
  m[12] = x; m[13] = y; m[14] = z;
  return m;
};

test('our layout without extras: a node\'s `edges` child of lines its mesh\'s edges, in the node\'s frame ' +
  '(its matrix applied)',
  () => {
    const tri = { key: 't', mode: 'triangles' as const, positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0),
      indices: Uint32Array.of(0, 1, 2), groups: [{ start: 0, count: 3 }] };
    const line = { key: 'l', mode: 'lines' as const, positions: Float32Array.of(0, 0, 0, 1, 0, 0), groups: [] };
    const edges: TreeNode = { name: 'edges', matrix: at(0, 0, 2), visible: true, meshes: [line], children: [] };
    const part: TreeNode = { name: 'p', matrix: identity(), visible: true, meshes: [tri], children: [edges] };
    const root: TreeNode = { name: '', matrix: identity(), visible: true, meshes: [], children: [part] };
    const { scene } = sceneFromTree(root, { frame: identity(), ourLayout: true });
    // One part, placed (a node of meshes and its own lines is a placed part; the root's only content, so a root part),
    // no component for the edges; its segment lifted by the edges node's matrix.
    assert.deepEqual(scene.components, []);
    assert.deepEqual(scene.rootParts!.map((r) => [r.name, r.part]), [['p', 0]]);
    const mesh = scene.parts[0]!.meshesFromFile![0]!;
    assert.deepEqual(Array.from(mesh.edgePositions!), [0, 0, 2, 1, 0, 2]);
    assert.deepEqual(mesh.edges, [{ source: null, start: 0, count: 2, kind: 'shared' }]);
    // Beside two meshes too: the node's meshes are one part, merged (a face per group of each), the edges its.
    part.meshes = [tri, { ...tri, key: 'u', indices: Uint32Array.of(0, 1, 2, 0, 2, 1), groups: [{ start: 0, count: 3 },
      { start: 3, count: 3 }] }];
    const two = sceneFromTree(root, { frame: identity(), ourLayout: true }).scene;
    assert.deepEqual(two.components, []);
    assert.equal(two.parts.length, 1);
    const merged = two.parts[0]!.meshesFromFile![0]!;
    assert.deepEqual(merged.faces, [{ source: 1, start: 0, count: 3 }, { source: 2, start: 3, count: 3 },
      { source: 3, start: 6, count: 3 }]);
    assert.deepEqual(Array.from(merged.indices), [0, 1, 2, 3, 4, 5, 3, 5, 4]);
    assert.deepEqual(Array.from(merged.edgePositions!), [0, 0, 2, 1, 0, 2]);
    // With normals, each mesh's with its positions; without them on one mesh, or of another length, none.
    const up = Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1), down = Float32Array.of(0, 0, -1, 0, 0, -1, 0, 0, -1);
    const normalsOf = (ms: typeof part.meshes) => {
      part.meshes = ms;
      return sceneFromTree(root, { frame: identity(), ourLayout: true }).scene.parts[0]!.meshesFromFile![0]!.normals;
    };
    assert.deepEqual(Array.from(normalsOf([{ ...tri, normals: up }, { ...tri, key: 'u', normals: down }]) ?? []),
      [...up, ...down]);
    assert.equal(normalsOf([{ ...tri, normals: up }, { ...tri, key: 'u' }]), undefined);
    assert.equal(normalsOf([{ ...tri, normals: up }, { ...tri, key: 'u', normals: up.subarray(3) }]), undefined);
    part.meshes = [tri, { ...tri, key: 'u', indices: Uint32Array.of(0, 1, 2, 0, 2, 1), groups: [{ start: 0, count: 3 },
      { start: 3, count: 3 }] }];
    // Under a node of its own, a part reference of that node's component, named as its node.
    const holder: TreeNode = { name: 'h', matrix: identity(), visible: true, meshes: [], children: [part,
      { ...part, name: 'q', matrix: at(5, 0, 0), visible: false }] };
    const held = sceneFromTree({ ...root, children: [holder] }, { frame: identity(), ourLayout: true }).scene;
    assert.deepEqual(held.components.map((c) => [c.name, c.parts.map((r) => [r.name, r.part, r.visible]),
      c.children.length]), [['', [], 1], ['h', [['p', 0, undefined], ['q', 0, false]], 0]]);
    // The root a container (a file's scene): its nodes the roots.
    const contained = sceneFromTree({ ...root, children: [holder] },
      { frame: identity(), container: true, ourLayout: true }).scene;
    assert.deepEqual(contained.components.map((c) => c.name), ['h']);
    assert.deepEqual([...held.components[1]!.parts[1]!.transform].slice(12, 15), [5, 0, 0]);
  });

test('anyone else\'s file: a child named `edges` (or `curves`, `points`) a node like any other, never its parent\'s ' +
  'lines',
  () => {
    const tri = { key: 't', mode: 'triangles' as const, positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0),
      indices: Uint32Array.of(0, 1, 2), groups: [{ start: 0, count: 3 }] };
    const line = { key: 'l', mode: 'lines' as const, positions: Float32Array.of(0, 0, 0, 1, 0, 0), groups: [] };
    for (const name of ['edges', 'curves', 'points']) {
      const child: TreeNode = { name, matrix: at(0, 0, 2), visible: true, meshes: [line], children: [] };
      const part: TreeNode = { name: 'p', matrix: identity(), visible: true, meshes: [tri], children: [child] };
      const root: TreeNode = { name: '', matrix: identity(), visible: true, meshes: [], children: [part] };
      const { scene } = sceneFromTree(root, { frame: identity(), container: true });
      // `p` has a child, so it's a component: its triangles a part of its own, without lines, and the child a placed
      // part in it, named as its node, at its node's matrix.
      assert.equal(scene.rootParts, undefined, name);
      assert.deepEqual(scene.components.map((c) => c.name), ['p'], name);
      const [own, placed] = scene.components[0]!.parts;
      assert.equal(scene.parts[own!.part]!.meshesFromFile![0]!.edgePositions, undefined, name);
      assert.deepEqual([placed!.name, [...placed!.transform].slice(12, 15)], [name, [0, 0, 2]], name);
    }
  });

test('the file\'s axes: a root frame\'s turn alone; none where it only scales and moves', () => {
  const root: TreeNode = { name: '', matrix: identity(), visible: true, meshes: [], children: [] };
  // glTF's and three.js's (the default): the file's X the scene's X, its Y the scene's Z, its Z the scene's -Y.
  assert.deepEqual(Array.from(sceneFromTree(root).scene.fileAxes ?? []),
    [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1]);
  assert.equal(sceneFromTree(root, { frame: identity(), ourLayout: true }).scene.fileAxes, undefined);
  const inches = Float64Array.of(25.4, 0, 0, 0, 0, 25.4, 0, 0, 0, 0, 25.4, 0, 7, 8, 9, 1);
  assert.equal(sceneFromTree(root, { frame: inches }).scene.fileAxes, undefined);
  // A turn about Z by 90 degrees, in inches and moved: the turn alone, columns of length 1, no translation.
  const turned = Float64Array.of(0, 25.4, 0, 0, -25.4, 0, 0, 0, 0, 0, 25.4, 0, 7, 8, 9, 1);
  assert.deepEqual(Array.from(sceneFromTree(root, { frame: turned }).scene.fileAxes ?? []),
    [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
});

test('our tree: a part placed twice takes its file mesh from its first placement', () => {
  const tri = (x: number) => ({ key: `t${x}`, mode: 'triangles' as const,
    positions: Float32Array.of(x, 0, 0, x + 1, 0, 0, x, 1, 0), indices: Uint32Array.of(0, 1, 2),
    groups: [{ start: 0, count: 3 }] });
  const placement = (x: number, name: string): TreeNode => ({ name, matrix: at(10 * x, 0, 0), visible: true,
    meshes: [tri(x)], children: [], extras: { part: 0, partName: 'p' } });
  const root: TreeNode = { name: '', matrix: identity(), visible: true, meshes: [],
    children: [placement(0, 'first'), placement(5, 'second')], extras: { unit: 'millimetre', up: 'z' } };
  const { scene } = sceneFromTree(root, { frame: identity() });
  assert.equal(scene.parts.length, 1);
  assert.deepEqual(Array.from(scene.parts[0]!.meshesFromFile![0]!.positions!).slice(0, 3), [0, 0, 0]);
});

test('our tree\'s node ids: kept where valid, else none (giveSceneIds numbers the node above the counter)', () => {
  const tri = { key: 't', mode: 'triangles' as const, positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0),
    groups: [{ start: 0, count: 3 }] };
  // A component node and two of its placed parts, ids valid and not: 0, negative, fractional, past 2^53, a string.
  const part = (partId: unknown, id: unknown, index: number): TreeNode => ({ name: `p${index}`, matrix: identity(),
    visible: true, extras: { part: index, partId, placement: { index, id } }, meshes: [tri], children: [] });
  const node = (id: unknown, compId: unknown): TreeNode => ({ name: 'c', matrix: identity(), visible: true,
    extras: { id, component: { index: 0, id: compId } }, meshes: [], children: [part(7, 0, 0), part(-3, 1.5, 1)] });
  const root = (nextId: unknown, child: TreeNode): TreeNode => ({ name: '', matrix: identity(), visible: true,
    extras: { unit: 'millimetre', up: 'z', nextId }, meshes: [], children: [child] });
  const ok = sceneFromTree(root(20, node(9, 8)), { frame: identity() }).scene;
  assert.deepEqual([ok.nextId, ok.roots[0]!.id, ok.components[0]!.id, ok.parts.map((p) => p.id)],
    [20, 9, 8, [7, undefined]]);
  assert.deepEqual(ok.components[0]!.parts.map((r) => r.id), [undefined, undefined]);
  // Each valid one the id the file keeps too (persistentId, as text), which a fragment's matching keeps.
  assert.deepEqual([ok.roots[0]!.persistentId, ok.components[0]!.persistentId, ok.parts.map((p) => p.persistentId),
    ok.components[0]!.parts.map((r) => r.persistentId)], ['9', '8', ['7', undefined], [undefined, undefined]]);
  const two = { ...node(9, 8), children: [part(7, 4, 0), part(-3, 1.5, 1)] };
  const placed = sceneFromTree(root(20, two), { frame: identity() }).scene;
  assert.deepEqual(placed.components[0]!.parts.map((r) => [r.id, r.persistentId]), [[4, '4'], [undefined, undefined]]);
  const bad = sceneFromTree(root(2 ** 53, node('9', -8)), { frame: identity() }).scene;
  assert.deepEqual([bad.nextId, bad.roots[0]!.id, bad.components[0]!.id], [undefined, undefined, undefined]);
  assert.deepEqual([bad.roots[0]!.persistentId, bad.components[0]!.persistentId], [undefined, undefined]);
});

test('a file\'s own classes (which vertices are one point) kept, laid end to end; meshes without, welded by position',
  () => {
  // Two triangles of a square, each its own 3 vertices: the file says 3 is 1 and 5 is 2 (`joined`), or only 3 is 1
  // (`apart`: 5 another point at 2's position).
  const square = (key: string, splitOf?: number[]) => ({ key, mode: 'triangles' as const,
    positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0),
    indices: Uint32Array.of(0, 1, 2, 3, 4, 5), groups: [{ start: 0, count: 6 }],
    ...splitOf ? { splitOf: Uint32Array.from(splitOf), splitOfBy: 'topology' as const } : {} });
  const joined = [0, 1, 2, 1, 4, 2], apart = [0, 1, 2, 1, 4, 5];
  const node = (name: string, meshes: TreeNode['meshes'], extras?: TreeNode['extras']): TreeNode => ({ name,
    matrix: identity(), visible: true, meshes, children: [], ...extras ? { extras } : {} });
  const classes = (root: TreeNode) => sceneFromTree(root, { frame: identity() }).scene.parts.map((p) => {
    const m = p.meshesFromFile![0]!;
    return [m.splitOfBy, m.splitOf && Array.from(m.splitOf)];
  });
  // Anyone else's: one mesh as it is; two laid end to end (the second's 6 on); none welded by position, where the
  // file's 5 and 2 are one.
  const others = { ...node('', []), children: [node('a', [square('a', apart)]),
    node('b', [square('b', joined), square('c', apart)]), node('c', [square('d')])] };
  assert.deepEqual(classes(others), [['topology', apart], ['topology', [...joined, ...apart.map((v) => v + 6)]],
    ['position', joined]]);
  // Ours (a part node's meshes joined, our extras' layout): the same.
  const ours: TreeNode = { ...node('', []), extras: { unit: 'millimetre', up: 'z' }, children: [
    node('p', [square('e', apart), square('f', joined)], { part: 0, partName: 'p' })] };
  assert.deepEqual(classes(ours), [['topology', [...apart, ...joined.map((v) => v + 6)]]]);
});

test('anyone else\'s file: ids at the source\'s partition, its faces 1 to n, then one per lines primitive (each of '
  + 'its segments), then one per points primitive (each of its points)', () => {
  const tri = { key: 't', mode: 'triangles' as const, positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0),
    indices: Uint32Array.of(0, 1, 2), groups: [{ start: 0, count: 3 }] };
  const strip = { key: 'a', mode: 'lines' as const, positions: Float32Array.of(0, 0, 0, 1, 0, 0, 1, 1, 0),
    indices: Uint32Array.of(0, 1, 1, 2), groups: [] };
  const one = { key: 'b', mode: 'lines' as const, positions: Float32Array.of(0, 0, 1, 0, 0, 2), groups: [] };
  const dots = { key: 'c', mode: 'points' as const, positions: Float32Array.of(5, 5, 5, 6, 6, 6), groups: [] };
  const part: TreeNode = { name: 'p', matrix: identity(), visible: true, meshes: [tri, strip, one, dots],
    children: [] };
  const root: TreeNode = { name: '', matrix: identity(), visible: true, meshes: [], children: [part] };
  const { scene } = sceneFromTree(root, { frame: identity() });
  const m = scene.parts[0]!.meshesFromFile![0]!;
  assert.deepEqual([m.faces.map((f) => f.source), m.curves!.map((c) => [c.source, c.start, c.count]),
    m.pointSources, scene.parts[0]!.nextId], [[1], [[2, 0, 2], [2, 2, 2], [3, 4, 2]], [4, 4], 5]);
  // Lines alone: from 1.
  part.meshes = [strip, one];
  const lines = sceneFromTree(root, { frame: identity() }).scene.parts[0]!.meshesFromFile![0]!;
  assert.deepEqual(lines.curves!.map((c) => c.source), [1, 1, 2]);
});
