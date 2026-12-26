import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tagged } from './models.ts';
import { exportView, identity, partExtras, pruneView, RECORDS_VERSION, type ExportNode, type Mat4, type Mesh,
  type Scene } from '../src/index.ts';

const translation = (x: number, y: number, z: number): Mat4 => {
  const m = identity();
  m[12] = x; m[13] = y; m[14] = z;
  return m;
};
const at = (m: Mat4) => [m[12], m[13], m[14]];
// A quarter turn about z: x to y.
const turn = (): Mat4 => Float64Array.of(0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);

// The plate: three faces of one triangle each, in the order face 8, face 7, an unknown face.
const plate = (): Mesh => ({
  origin: [1, 0, 0], positions: new Float32Array(27), indices: Uint32Array.from({ length: 9 }, (_, i) => i),
  faces: [{ source: 8, start: 0, count: 3 }, { source: 7, start: 3, count: 3 }, { source: null, start: 6, count: 3 }],
});
// The bolt: one face, and an edge.
const bolt = (): Mesh => ({
  origin: [0, 0, 0], positions: new Float32Array(9), indices: Uint32Array.of(0, 1, 2),
  faces: [{ source: 3, start: 0, count: 3 }],
  edgePositions: new Float32Array(6), edges: [{ source: 4, start: 0, count: 2, kind: 'free' }],
});

// An assembly (0) with two occurrences of a subassembly (1), each holding the plate in inches (part 0, green with
// face 7 blue), a part that failed to tessellate (part 3) and a bolt component (2) with the bolt (part 1) and a
// wireframe (part 2). Materials: 0 red, 1 green, 2 blue, 3 white.
function scene(): Scene {
  const occ = (component: number, t: Mat4, name?: string) => (
    { component, transform: t, sources: [], properties: {}, ...(name ? { name } : {}) });
  const brep = (name: string) => (
    { name, sources: [], properties: {}, origin: [0, 0, 0] as [number, number, number],
    brep: { model: tagged() } });
  return {
    unit: 'millimetre',
    components: [
      { name: 'asm', sources: [], properties: {}, parts: [],
        children: [occ(1, translation(100, 0, 0), 'left'), occ(1, translation(200, 0, 0))] },
      { name: 'sub', sources: [], properties: {},
        parts: [{ part: 0, transform: turn() }, { part: 3, transform: identity() }],
        children: [occ(2, translation(0, 10, 0))] },
      { name: 'bolt', sources: [], properties: {},
        parts: [{ part: 1, transform: identity() }, { part: 2, transform: identity() }], children: [] },
    ],
    roots: [occ(0, identity())],
    parts: [
      { ...brep('plate'), material: 1, faceMaterials: [{ face: 7, material: 2 }] },
      brep('bolt'),
      { name: 'wire', sources: [], properties: {}, origin: [5, 0, 0], meshForExport: {
        origin: [5, 0, 0], positions: new Float32Array(0), indices: new Uint32Array(0), faces: [],
        curvePositions: new Float32Array(6), curves: [{ source: 9, start: 0, count: 2 }] } },
      brep('failed'),
    ],
    materials: [0, 1, 2, 3].map(
      (i) => ({ color: [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 1]][i] as [number, number, number], opacity: 1,
      sources: [] })),
    layers: [],
    overrides: [],
    properties: {},
    diagnostics: [],
  };
}
const meshes = () => new Map([[0, plate()], [1, bolt()]]);
/** The export view of a copy of the scene with these meshes as its parts' export meshes. */
const viewOf = (s: Scene, m: ReadonlyMap<number, Mesh>, o?: Parameters<typeof exportView>[1]) => exportView({ ...s,
  parts: s.parts.map((p, i) => (m.has(i) ? { ...p, meshForExport: m.get(i)! } : p)) }, o);

const flat = (nodes: ExportNode[]): ExportNode[] => nodes.flatMap((n) => [n, ...flat(n.children)]);
const summary = (nodes: ExportNode[]) => flat(nodes).map(
  (n) => [n.path.join('/'), n.name, n.parts.map((p) => p.look), at(n.transform)]);

test('exportView: the tree, shared looks, groups by material, origins', () => {
  const s = scene();
  const v = viewOf(s, meshes());
  // The failed part and (without `curves`) the wireframe have nothing to draw; both plates share look 0.
  assert.deepEqual(summary(v.roots), [
    ['0', 'asm', [], [0, 0, 0]],
    ['0/0', 'left', [0], [100, 0, 0]], ['0/0/0', 'bolt', [1], [0, 10, 0]],
    ['0/1', 'sub', [0], [200, 0, 0]], ['0/1/0', 'bolt', [1], [0, 10, 0]],
  ]);
  assert.equal(v.looks.length, 2);
  const [p, b] = v.looks;
  // Face 8 and the unknown face take the plate's green; face 7 its own blue. Reordered: green faces first.
  assert.equal(p!.material, 1);
  assert.deepEqual(p!.groups, [{ material: 1, start: 0, count: 6 }, { material: 2, start: 6, count: 3 }]);
  assert.deepEqual([...p!.indices], [0, 1, 2, 6, 7, 8, 3, 4, 5]);
  assert.deepEqual(p!.faces, [{ source: 8, start: 0, count: 3 }, { source: null, start: 3, count: 3 },
    { source: 7, start: 6, count: 3 }]);
  // The bolt is unstyled: one group with the viewer's default; its own indices; no edges without `edges`.
  assert.equal(b!.material, undefined);
  assert.deepEqual(b!.groups, [{ material: undefined, start: 0, count: 3 }]);
  assert.equal(b!.indices, b!.mesh.indices);
  assert.equal(b!.edges, false);
  // The plate's transform includes its origin, 1 along x, turned to y.
  const node = v.roots[0]!.children[0]!;
  assert.deepEqual(at(node.parts[0]!.transform), [0, 1, 0]);
  assert.equal(node.parts[0]!.transform[1], 1);
  assert.equal(node.parts[0]!.visible, true);
});

test('exportView: a look\'s indices as wide as its mesh\'s: a 16-bit mesh\'s regrouped in 16 bits, its one group '
  + 'its own array; a 32-bit mesh\'s in 32', () => {
  const narrow = (m: Mesh): Mesh => ({ ...m, indices: Uint16Array.from(m.indices) });
  const v = viewOf(scene(), new Map([[0, narrow(plate())], [1, narrow(bolt())]]));
  const [p, b] = v.looks;
  assert.ok(p!.indices instanceof Uint16Array);
  assert.deepEqual([...p!.indices], [0, 1, 2, 6, 7, 8, 3, 4, 5]);
  assert.ok(b!.indices instanceof Uint16Array);
  assert.equal(b!.indices, b!.mesh.indices);
  const wide = viewOf(scene(), meshes());
  assert.ok(wide.looks[0]!.indices instanceof Uint32Array);
});

test('exportView: overrides make new looks; hidden instances; a face material equal to the default', () => {
  const s = scene();
  s.overrides.push({ path: [0, 1], material: 3, sources: [] }, { path: [0, 1, 0], visible: false, sources: [] });
  let v = viewOf(s, meshes());
  assert.deepEqual(summary(v.roots).map((x) => x[2]), [[], [0], [1], [2], [3]]);
  // The overridden plate is white throughout, so one group and the mesh's own order.
  assert.deepEqual(v.looks[2]!.groups, [{ material: 3, start: 0, count: 9 }]);
  assert.equal(v.looks[2]!.indices, v.looks[2]!.mesh.indices);
  assert.equal(v.looks[2]!.faces, v.looks[2]!.mesh.faces);
  // Its bolt is white too (the override recolours the subtree) and hidden.
  assert.equal(v.looks[3]!.material, 3);
  assert.equal(v.roots[0]!.children[1]!.children[0]!.parts[0]!.visible, false);
  // The wireframe has no faces, so only its default material tells its two instances apart.
  const wires = flat(viewOf(s, meshes(), { curves: true }).roots).flatMap(
    (n) => n.parts.slice(1).map((p) => p.look));
  assert.equal(new Set(wires).size, 2);
  // Face 7 green like the rest: one group.
  s.overrides = [];
  s.parts[0]!.faceMaterials = [{ face: 7, material: 1 }];
  v = viewOf(s, meshes());
  assert.deepEqual(v.looks[0]!.groups, [{ material: 1, start: 0, count: 9 }]);
});

test('exportView: edges and curves on request', () => {
  const s = scene();
  const v = viewOf(s, meshes(), { edges: true, curves: true });
  assert.deepEqual(summary(v.roots)[2]![2], [1, 2]);
  assert.equal(v.looks[1]!.edges, true);
  // The wireframe: a curves-only mesh, at its origin.
  const wire = v.looks[2]!;
  assert.deepEqual([wire.curves, wire.groups, wire.mesh.curves], [true, [], [{ source: 9, start: 0, count: 2 }]]);
  assert.deepEqual(at(v.roots[0]!.children[0]!.children[0]!.parts[1]!.transform), [5, 0, 0]);
  // A brep part with only curves is dropped without `curves`, kept with it.
  const m = meshes();
  m.set(1, { origin: [0, 0, 0], positions: new Float32Array(0), indices: new Uint32Array(0), faces: [],
    points: new Float32Array(3), pointSources: [11] });
  assert.deepEqual(summary(viewOf(s, m).roots)[2]![2], []);
  const pts = viewOf(s, m, { curves: true }).looks[1]!;
  assert.deepEqual([pts.part, pts.curves], [1, true]);
});

test('exportView: a mesh part without faces is one group; a component inside itself', () => {
  const s = scene();
  s.parts[1] = { name: 'bolt', sources: [], properties: {}, origin: [0, 0, 0], material: 0,
    meshForExport: { ...bolt(), faces: [] } };
  s.components[2]!.children.push({ component: 1, transform: identity(), sources: [], properties: {} }); // 1 -> 2 -> 1
  const v = viewOf(s, new Map([[0, plate()]]));
  assert.deepEqual(v.looks[1]!.groups, [{ material: 0, start: 0, count: 3 }]);
  assert.equal(flat(v.roots).length, 5);
});

test('exportView with bare: the placed parts with nothing to draw listed, each placed as its reference places it; '
  + 'pruneView keeps a node for them unless told not to', () => {
  const s = scene();
  // Without bare: none listed.
  const plain = viewOf(s, new Map([[0, plate()]]));
  assert.deepEqual([plain.bare, flat(plain.roots).map((n) => n.bare)], [undefined, [undefined, undefined, undefined,
    undefined, undefined]]);
  // With it: the failed part (3, the subassembly's second reference) in each subassembly, the bolt (1, without its
  // mesh) and the wire (2, without curves) in each bolt component; the plate drawn, so not listed.
  const v = viewOf(s, new Map([[0, plate()]]), { bare: true });
  const bares = (n: ExportNode) => n.bare?.map((b) => [b.part, b.index, b.visible, at(b.transform)]);
  assert.deepEqual(flat(v.roots).map((n) => [n.path.join('/'), bares(n)]), [
    ['0', undefined], ['0/0', [[3, 1, true, [0, 0, 0]]]], ['0/0/0', [[1, 0, true, [0, 0, 0]], [2, 1, true, [0, 0, 0]]]],
    ['0/1', [[3, 1, true, [0, 0, 0]]]], ['0/1/0', [[1, 0, true, [0, 0, 0]], [2, 1, true, [0, 0, 0]]]]]);
  // (Its reference's transform as it is, no origin: the part's own coordinates.)
  assert.equal(v.roots[0]!.children[0]!.bare![0]!.ref, s.components[1]!.parts[1]);
  // The drawn parts as without bare.
  assert.deepEqual(summary(v.roots), summary(plain.roots));
  // pruneView: the bolt components kept for their bare parts; dropped when those aren't to be kept.
  assert.deepEqual(summary(pruneView(v).roots).map((n) => n[0]), ['0', '0/0', '0/0/0', '0/1', '0/1/0']);
  assert.deepEqual(summary(pruneView(v, () => true, (b) => b.part !== 1 && b.part !== 2).roots).map((n) => n[0]),
    ['0', '0/0', '0/1']);
  assert.deepEqual(pruneView(v, () => false, () => false).roots, []);
  // A hidden instance's bare parts are listed hidden.
  s.overrides.push({ path: [0, 1], visible: false, sources: [] });
  const h = viewOf(s, new Map([[0, plate()]]), { bare: true });
  assert.deepEqual(flat(h.roots).map((n) => n.bare?.map((b) => b.visible)), [undefined, [true], [true, true],
    [false], [false, false]]);
  // Root parts: listed in the view's own bare.
  s.rootParts = [{ part: 3, transform: translation(1, 2, 3) }];
  const r = viewOf(s, new Map([[0, plate()]]), { bare: true });
  assert.deepEqual(r.bare?.map((b) => [b.part, b.index, at(b.transform)]), [[3, 0, [1, 2, 3]]]);
  assert.deepEqual(pruneView(r).bare, r.bare);
});

test('pruneView: nodes with nothing kept beneath them left out; kept nodes keep all their parts', () => {
  const s = scene();
  // Without the bolt's mesh, the bolt components have nothing to draw.
  const view = viewOf(s, new Map([[0, plate()]]));
  const before = JSON.stringify(summary(view.roots));
  const pruned = pruneView(view);
  assert.equal(pruned.looks, view.looks);
  assert.deepEqual(summary(pruned.roots),
    summary(view.roots).filter((n) => !['0/0/0', '0/1/0'].includes(n[0] as string)));
  assert.equal(JSON.stringify(summary(view.roots)), before);
  // By a predicate: keep only the second instance's parts; the first's node goes, the second keeps its parts.
  const second = new Set(flat(view.roots).find((n) => n.path.join('/') === '0/1')!.parts);
  assert.deepEqual(summary(pruneView(view, (p) => second.has(p)).roots).map((n) => n[0]), ['0', '0/1']);
  assert.deepEqual(pruneView(view, () => false).roots, []);
  // Everything with something to draw: unchanged.
  assert.deepEqual(summary(pruneView(viewOf(s, meshes())).roots), summary(viewOf(s, meshes()).roots));
});

test('exportView: a part\'s meshForExport over its other meshes; an empty one draws nothing, whatever its others',
  () => {
  const s = scene();
  // Plate: a rendering mesh and an export mesh of one triangle, on face 7; bolt: a file mesh and an empty export
  // mesh.
  const one: Mesh = { origin: [2, 0, 0], positions: new Float32Array(9), indices: Uint32Array.of(0, 1, 2),
    faces: [{ source: 7, start: 0, count: 3 }] };
  const empty: Mesh = { origin: [0, 0, 0], positions: new Float32Array(0), indices: new Uint32Array(0), faces: [] };
  s.parts[0] = { ...s.parts[0]!, meshForRendering: plate(), meshForExport: one };
  s.parts[1] = { ...s.parts[1]!, meshesFromFile: [bolt()], meshForExport: empty };
  const v = exportView(s, { bare: true });
  assert.equal(v.looks.length, 1);
  assert.equal(v.looks[0]!.mesh, one);
  assert.deepEqual(v.looks[0]!.groups, [{ material: 2, start: 0, count: 3 }]);
  // (Its origin, turned with the part: x to y.)
  assert.deepEqual(at(flat(v.roots)[1]!.parts[0]!.transform), [0, 2, 0]);
  assert.ok(flat(v.roots).filter((n) => n.name === 'bolt').every((n) => n.parts.length === 0
    && n.bare?.some((b) => b.part === 1)));
});

test('partExtras: records only where asked, for the part\'s meshForExport, and only where it has some', () => {
  const slot: Mesh = { ...plate(), withheldFaces: [7] };
  const part = { ...scene().parts[0]!, meshForExport: slot };
  assert.deepEqual(partExtras(part, { mesh: slot, records: true }).mesh,
    { recordsVersion: RECORDS_VERSION, withheldFaces: [7] });
  // Not asked: none.
  assert.equal(partExtras(part, { mesh: slot }).mesh, undefined);
  assert.equal(partExtras(part, { mesh: slot, records: false }).mesh, undefined);
  // Another mesh written (an equal one that isn't the slot's, or none): none.
  assert.equal(partExtras(part, { mesh: { ...slot }, records: true }).mesh, undefined);
  assert.equal(partExtras(part, { records: true }).mesh, undefined);
  // An export mesh without records: none.
  const bare = { ...part, meshForExport: plate() };
  assert.equal(partExtras(bare, { mesh: bare.meshForExport, records: true }).mesh, undefined);
});
