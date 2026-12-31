// Shells touching at a point (cad-brep's cornerCubes: two cubes sharing a corner, as two shells and as one pinched
// shell): no producer here joins the point's two fans in one class. The backend's result is quads()', its classes by
// position (a backend's own: split.ts's splitByPosition) or the same by topology (each cube's corner one class, the
// two cubes' apart, as tess-kerne's are to be); one cube's copy of the corner in one face moved within the join's
// snap distance, so the join moves it back and makes it one with the points there.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './host-modules.ts';
import { cornerCubes } from '../../cad-brep/test/models.ts';
import { checkSplitOf, composeResults, fansOf, fillFaces, JOIN_SNAP, joinEdges, mergedIndices, NO_MESH_JUDGE,
  setMeshJudge, splitAfterTouch, splitByPosition, tessellateScene, topologyProblems, weld, zipFaces, type Scene,
  type SplitOfBy, type TessellationResult, type Tessellator } from '../src/index.ts';
import { fatMesh } from '../src/index.ts';
import { quads } from './meshes.ts';

setMeshJudge(NO_MESH_JUDGE);

const D = 0.1;
const multiFan = (r: { positions: Float32Array; indices: Uint32Array; splitOf?: Uint32Array }) =>
  fansOf(mergedIndices(r), r.positions.length / 3).multiFan.length;

/**
 * The first cube's copy of the corner (1, 1, 1) in face 22 (its top, corner 2) moved within the join's snap distance:
 * the join moves it back onto the corner, where the second cube's fan is too.
 */
function moved(d: ReturnType<ReturnType<typeof cornerCubes>['finish']>, by: SplitOfBy): TessellationResult {
  const r = quads(d, { face: 22, corner: 2, by: [0, 0, 0.9 * JOIN_SNAP * D] });
  return { ...r, ...splitByPosition(r.positions, r.indices), splitOfBy: by };
}

for (const pinched of [false, true]) {
  const name = pinched ? 'one pinched shell' : 'two shells';
  const d = cornerCubes(pinched).finish();

  test(`fans (${name}): classes by position keep the corner's two fans apart, which a plain weld joins`, () => {
    const r = quads(d);
    // (A plain weld: every vertex at the corner one class.)
    const { remap } = weld(r.positions), first = new Int32Array(remap.length).fill(-1);
    const all = Uint32Array.from(remap, (w, v) => (first[w] === -1 ? (first[w] = v) : first[w]!));
    assert.equal(multiFan({ ...r, splitOf: all }), 1);
    const p = { ...r, ...splitByPosition(r.positions, r.indices) };
    assert.equal(multiFan(p), 0);
    assert.deepEqual([checkSplitOf(p), topologyProblems(p).problems], [[], []]);
  });

  test(`fans (${name}): the join moves the corner back and keeps the cubes' fans apart`, () => {
    for (const by of ['topology', 'position'] as const) {
      const r = moved(d, by);
      const j = joinEdges(d, r, D);
      assert.notEqual(j.joined.length, 0);
      assert.equal(j.result.splitOfBy, by);
      assert.equal(multiFan(j.result), 0);
      assert.deepEqual([checkSplitOf(j.result), topologyProblems(j.result).problems], [[], []]);
      // The zip and the fill after it: nothing more to repair, the classes as the join left them.
      for (const out of [zipFaces(d, j.result, D, new Set([22, 121])).result, fillFaces(d, j.result, D).result]) {
        assert.equal(multiFan(out), 0);
      }
    }
  });

  test(`fans (${name}): the fallback's composite keeps them apart, by topology and by position`, () => {
    for (const by of ['topology', 'position'] as const) {
      const q = quads(d), a = { ...q, ...splitByPosition(q.positions, q.indices), splitOfBy: 'topology' as const };
      const out = composeResults(d, a, { ...a, splitOfBy: by }, new Set([121, 22]));
      assert.equal(out.splitOfBy, by);
      assert.equal(multiFan(out), 0);
    }
  });

  test(`fans (${name}): tessellateScene's part mesh has the corner's fans apart`, async () => {
    const t: Tessellator = { info: { name: 'quads', version: '1', license: 'x', formats: ['cad-brep'],
      supportsFaceIds: true, supportsEdges: true, supportsCurves: false }, init: async () => {}, dispose: () => {},
    tessellate: async () => moved(d, 'position') };
    const scene: Scene = { unit: 'millimetre', components: [], roots: [], materials: [], layers: [], overrides: [],
      properties: {}, diagnostics: [], parts: [{ name: 'p', sources: [{ format: 'step', id: 7 }], properties: {},
        origin: [0, 0, 0], brep: { model: d } }] };
    await tessellateScene(scene, t, { target: 'rendering', linearDeflection: D });
    const mesh = scene.parts[0]!.meshForRendering!;
    assert.equal(mesh.splitOfBy, 'position');
    assert.equal(multiFan(fatMesh(mesh)), 0);
  });
}

test('splitAfterTouch: faces that share a model edge but meet at a point in two fans stay apart there', () => {
  // Faces 1 and 2 neighbours (they share an edge elsewhere); their triangles here meet only at the origin, vertex 3
  // (face 2's, moved there) at vertex 0's position. Without the split per fan the move would join 3 to 0.
  const r = { positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, -1, 0),
    indices: Uint32Array.of(0, 1, 2, 3, 4, 5),
    faces: [{ entityId: 1, start: 0, count: 3 }, { entityId: 2, start: 3, count: 3 }] };
  const near = (a: number | null, b: number | null) => a !== null && b !== null;
  assert.deepEqual(splitAfterTouch({ splitOfBy: 'topology' }, 6, r, [3], near), { splitOfBy: 'topology' });
  // One face's two triangles meeting at a point: kept one, for the checks to report.
  const one = { ...r, faces: [{ entityId: 1, start: 0, count: 6 }] };
  assert.deepEqual(Array.from(splitAfterTouch({ splitOfBy: 'topology' }, 6, one, [3], near).splitOf!),
    [0, 1, 2, 0, 4, 5]);
});
