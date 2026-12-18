import assert from 'node:assert/strict';
import { test } from 'node:test';
import { init } from '@ncotb/cad-geom';
import { seamCylinder } from '../../cad-brep/test/models.ts';
import { tagged } from './models.ts';
import { dropSourceDegenerate, exportView, faceOutlines, identity, tessellateScene, type Mesh, type Part,
  type Scene } from '../src/index.ts';

// (Outlines ask cad-geom for edges' parameters.)
await init();

const mesh = (n: number): Mesh => ({ origin: [0, 0, 0], positions: new Float32Array(9 * n),
  indices: Uint32Array.from({ length: 3 * n }, (_, i) => i), faces: [] });
const part = (): Part => ({ name: 'p', sources: [], properties: {}, origin: [0, 0, 0], lods: [] });
const triangles = (m: Mesh | undefined) => (m ? m.indices.length / 3 : 0);

test('exportView draws each part\'s export mesh, none of its other meshes; a part without one draws nothing', () => {
  const scene: Scene = {
    unit: 'millimetre', materials: [], layers: [], overrides: [], properties: {}, diagnostics: [],
    components: [{ name: 'c', sources: [], properties: {}, parts: [{ part: 0, transform: identity() },
      { part: 1, transform: identity() }], children: [] }],
    roots: [{ component: 0, transform: identity(), sources: [], properties: {} }],
    parts: [{ ...part(), meshForExport: mesh(2), meshForRendering: mesh(5), meshesFromFile: [mesh(4)] },
      { ...part(), name: 'q', meshForRendering: mesh(6), meshForAnalysis: mesh(7), meshesFromFile: [mesh(8)] }],
  };
  const v = exportView(scene);
  assert.deepEqual(v.looks.map((l) => [l.part, l.indices.length / 3]), [[0, 2]]);
  assert.equal(v.looks[0]!.mesh, scene.parts[0]!.meshForExport);
  assert.deepEqual(exportView(scene, { bare: true }).roots[0]!.bare!.map((b) => b.part), [1]);
});

test('dropSourceDegenerate: file meshes lose triangles with two corners at one position, others keep theirs; a '
  + 'diagnostic per part', () => {
  // Faces 7 and 8, the second's triangle with its second corner where vertex 1 is (another vertex).
  const flat = (): Mesh => ({ origin: [0, 0, 0], positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0),
    indices: Uint32Array.of(0, 1, 2, 1, 3, 2), faces: [{ source: 7, start: 0, count: 3 }, { source: 8, start: 3,
      count: 3 }] });
  const shared = flat();
  const parts: Part[] = [0, 1, 2, 3].map((k) => ({ ...part(), name: `p${k}`, sources: [{ format: 'f', id: k }] }));
  // Parts 0 and 1 share a file mesh, part 1 has a second of its own; part 2's mesh is a slot's, not a file's.
  const own = flat(), slot = flat();
  parts[0]!.meshesFromFile = [shared], parts[1]!.meshesFromFile = [shared, own];
  parts[2]!.meshForRendering = slot;
  parts[3]!.meshesFromFile = [mesh(1)];
  parts[3]!.meshesFromFile[0]!.positions.set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const scene: Scene = { unit: 'millimetre', materials: [], layers: [], overrides: [], properties: {},
    diagnostics: [], components: [], roots: [], parts };
  assert.equal(dropSourceDegenerate(scene), 2);
  for (const m of [parts[0]!.meshesFromFile![0]!, ...parts[1]!.meshesFromFile!]) {
    assert.deepEqual(Array.from(m.indices), [0, 1, 2]);
    assert.deepEqual(m.faces, [{ source: 7, start: 0, count: 3 }, { source: 8, start: 3, count: 0 }]);
  }
  // The shared mesh repaired once, for both; part 1's own its own.
  assert.equal(parts[0]!.meshesFromFile![0], parts[1]!.meshesFromFile![0]);
  assert.notEqual(parts[1]!.meshesFromFile![1], parts[1]!.meshesFromFile![0]);
  assert.equal(parts[2]!.meshForRendering, slot);
  assert.equal(triangles(slot), 2);
  assert.equal(triangles(parts[3]!.meshesFromFile[0]), 1);
  // (Part 0's shared one; part 1's its own, the shared one counted at part 0.)
  assert.deepEqual(scene.diagnostics.map((d) => [d.code, d.data, d.source]), [0, 1].map((id) => ['mesh.degenerate',
    { count: 1 }, { format: 'f', id }]));
  assert.equal(dropSourceDegenerate(scene), 0);
  // Counted per part: a part's two dropped, one diagnostic counting both.
  const two: Part = { ...part(), name: 'two', sources: [{ format: 'f', id: 9 }], meshesFromFile: [mesh(2)] };
  const s2: Scene = { ...scene, diagnostics: [], parts: [two] };
  assert.equal(dropSourceDegenerate(s2), 2);
  assert.deepEqual(s2.diagnostics.map((d) => [d.code, d.data]), [['mesh.degenerate', { count: 2 }]]);
});

test('tessellateScene asks for and keeps the profile\'s edges\' angle, an angle given alone leaving it', async () => {
  for (const [opts, edge] of [[{ profile: 'coarse' }, Math.PI / 12], [{ angularDeflection: 0.4 }, Math.PI / 24],
    [{ angularDeflection: 0.4, edgeAngularDeflection: 0.3 }, 0.3]] as const) {
    const scene: Scene = {
      unit: 'millimetre', materials: [], layers: [], overrides: [], properties: {}, diagnostics: [],
      components: [{ name: 'c', sources: [], properties: {}, parts: [{ part: 0, transform: identity() }],
        children: [] }],
      roots: [{ component: 0, transform: identity(), sources: [], properties: {} }],
      parts: [{ ...part(), brep: { model: tagged() } }],
    };
    const seen: number[] = [];
    const t = { info: { name: 'fake', version: '1', license: 'x', formats: ['cad-brep' as const],
      supportsFaceIds: true, supportsEdges: false, supportsCurves: false }, async init() {}, dispose() {},
    async tessellate(req: { origin?: [number, number, number]; edgeAngularDeflection?: number }) {
      seen.push(req.edgeAngularDeflection!);
      return { origin: req.origin ?? [0, 0, 0] as [number, number, number],
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]), faces: [],
        splitOfBy: 'position' as const, diagnostics: [] };
    } };
    await tessellateScene(scene, t, { ...opts, target: 'rendering', orient: false, join: false, fill: false,
      manifold: false });
    assert.ok(seen.length > 0);
    for (const e of seen) assert.ok(Math.abs(e - edge) < 1e-12, `${JSON.stringify(opts)}: ${e}`);
    // (Kept in degrees, from radians rounded to 12 significant digits.)
    const kept = scene.parts[0]!.meshForRendering!.tessParams!.edgeAngleLimitDegrees;
    assert.ok(Math.abs(kept - edge * 180 / Math.PI) < 1e-9, `${JSON.stringify(opts)}: ${kept}`);
  }
});

test('tessellateScene outlines at the edges\' angle; a part failing loses its slot\'s mesh made at another',
  async () => {
  // (A cylinder's side, face 9: its circles' outlines stepped by the angle; the backend meshes no face, so it's
  // outlined.)
  const model = seamCylinder().finish();
  const scene: Scene = {
    unit: 'millimetre', materials: [], layers: [], overrides: [], properties: {}, diagnostics: [],
    components: [{ name: 'c', sources: [], properties: {}, parts: [{ part: 0, transform: identity() }],
      children: [] }],
    roots: [{ component: 0, transform: identity(), sources: [], properties: {} }],
    parts: [{ ...part(), brep: { model } }],
  };
  const t = { info: { name: 'fake', version: '1', license: 'x', formats: ['cad-brep' as const],
    supportsFaceIds: true, supportsEdges: false, supportsCurves: false }, async init() {}, dispose() {},
  async tessellate(req: { origin?: [number, number, number] }) {
    return { origin: req.origin ?? [0, 0, 0] as [number, number, number],
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]), faces: [],
      splitOfBy: 'position' as const, diagnostics: [] };
  } };
  const o = { linearDeflection: 0.1, angularDeflection: 0.4, orient: false, join: false, fill: false,
    manifold: false };
  const r = await tessellateScene(scene, t, { target: 'rendering', ...o, edgeAngularDeflection: 0.3, outlines: true });
  const at = (angularDeflection: number) => Array.from(faceOutlines(model, [0, 0, 0],
    { linearDeflection: 0.1, angularDeflection }).positions);
  assert.notDeepEqual(at(0.3), at(0.4));
  assert.deepEqual(Array.from(r.meshes.get(0)!.faceOutlinePositions!), at(0.3));
  assert.equal(scene.parts[0]!.meshForRendering, r.meshes.get(0));
  t.tessellate = async () => { throw new Error('boom'); };
  await tessellateScene(scene, t, { target: 'rendering', ...o, edgeAngularDeflection: 0.1 });
  assert.equal(scene.parts[0]!.meshForRendering, undefined);
});
