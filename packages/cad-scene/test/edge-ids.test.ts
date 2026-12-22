import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openBrep } from '@ncotb/cad-brep';
import { cube } from '../../cad-brep/test/models.ts';
import { quads } from './meshes.ts';
import { FallbackTessellator, partCounter, partExtras, type Part, type Scene, TARGETS, tessellateScene, tidyHere,
  type TessellationRequest, type TessellationResult, type Tessellator, withEdgeIds } from '../src/index.ts';
import { NO_MESH_JUDGE, setMeshJudge } from '../src/index.ts';
import './geom-module.ts';

// Ids for a tessellated mesh's edges that no model row names: given in tessellateScene's own tidy, from the model's
// counter, in the order of the result's edges; never in FallbackTessellator's tidies before a composite is made.

setMeshJudge(NO_MESH_JUDGE);
const model = cube().finish();
/** The cube model's counter: every row's id is below it. */
const N = model.part.nextId[0]!;

/** The cube's result with the edges at `at` (indices into its edge list) left without ids. */
function withNulls(at: readonly number[]): TessellationResult {
  const r = quads(model);
  return { ...r, edges: r.edges!.map((e, k) => (at.includes(k) ? { ...e, entityId: null } : e)) };
}

test('withEdgeIds: edges without an id numbered from the model\'s counter, in their order; others kept', () => {
  const r = withNulls([1, 4, 7]);
  const before = r.edges!.map((e) => e.entityId);
  assert.ok(before.every((id) => id === null || id < N));
  const out = withEdgeIds(model, r).edges!.map((e) => e.entityId);
  assert.deepEqual(out, before.map((id, k) => id ?? (k === 1 ? N : k === 4 ? N + 1 : N + 2)));
  // (The polylines and kinds as they were.)
  assert.deepEqual(withEdgeIds(model, r).edges!.map((e) => [e.start, e.count, e.kind]),
    r.edges!.map((e) => [e.start, e.count, e.kind]));
  // An id the edges already hold at or above the counter (the mesh's own): the new ones above it.
  const held = { ...r, edges: r.edges!.map((e, k) => (k === 0 ? { ...e, entityId: N + 5 } : e)) };
  assert.deepEqual(withEdgeIds(model, held).edges!.filter((_, k) => [1, 4, 7].includes(k)).map((e) => e.entityId),
    [N + 6, N + 7, N + 8]);
  // Every edge with an id, or none: the same result.
  const whole = quads(model);
  assert.equal(withEdgeIds(model, whole), whole);
  const bare = { ...whole, edges: undefined, edgePositions: undefined };
  assert.equal(withEdgeIds(model, bare), bare);
  // Past 2^32 - 1, none given.
  const high = openBrep(model.buffer.slice(0));
  high.part.nextId[0] = 2 ** 32 - 1;
  assert.deepEqual(withEdgeIds(high, withNulls([2, 3])).edges!.filter((_, k) => k === 2 || k === 3)
    .map((e) => e.entityId), [2 ** 32 - 1, null]);
});

test('tidyHere: edge ids only where asked (edgeIds)', () => {
  const options = { deflection: 0.01, zip: false, join: false, fill: false, fillTolerance: true, orient: false };
  const req = { model: new Uint8Array(model.buffer), result: withNulls([0, 5]), options };
  assert.deepEqual(tidyHere(model, req).result.edges!.filter((e) => e.entityId === null).length, 2);
  const ids = tidyHere(model, { ...req, options: { ...options, edgeIds: true } }).result.edges!;
  assert.deepEqual([ids[0]!.entityId, ids[5]!.entityId], [N, N + 1]);
});

/** A fake backend giving each part the cube with `nulls`' edges without ids, later parts sooner. */
function fake(nulls: readonly number[]) {
  const t: Tessellator = {
    info: { name: 'fake', version: '1', license: 'x', formats: ['cad-brep'], supportsFaceIds: true,
      supportsEdges: true, supportsCurves: false },
    async init() {},
    dispose() {},
    async tessellate(req: TessellationRequest) {
      await new Promise((r) => setTimeout(r, (req.origin![0] === 0 ? 3 : 0) * 10));
      return { ...withNulls(nulls), origin: req.origin! };
    },
  };
  return t;
}

const scene = (parts: number): Scene => ({ unit: 'millimetre', components: [], roots: [], materials: [], layers: [],
  overrides: [], properties: {}, diagnostics: [], parts: Array.from({ length: parts }, (_, i) => ({ name: `p${i}`,
    sources: [{ format: 'step', id: 7 + i }], properties: {}, origin: [i, 0, 0] as [number, number, number],
    brep: { model } })) });

test('tessellateScene: every edge of the mesh with an id, the same whatever the concurrency and finishing order',
  async () => {
  const nulls = [2, 9];
  const expected = withNulls(nulls).edges!.map((e, k) => e.entityId ?? (k === 2 ? N : N + 1));
  for (const concurrency of [1, 3]) {
    const s = scene(3);
    await tessellateScene(s, fake(nulls), { target: 'rendering', edges: true, concurrency });
    for (const p of s.parts) {
      assert.deepEqual(p.meshForRendering!.edges!.map((e) => e.source), expected, `concurrency ${concurrency}`);
    }
  }
  // With nothing to join, fill or orient, the edges asked for still get ids, by the tidier where there is one.
  const s = scene(1);
  const asked: (boolean | undefined)[] = [];
  await tessellateScene(s, fake(nulls), { target: 'rendering', edges: true, join: false, fill: false,
    orient: false, tidier: async (req) => { asked.push(req.options.edgeIds); return tidyHere(model, req); } });
  assert.deepEqual(asked, [true]);
  assert.deepEqual(s.parts[0]!.meshForRendering!.edges!.map((e) => e.source), expected);
});

test('FallbackTessellator: its own tidies give no edge ids (a composite would take the same twice)', async () => {
  const t = new FallbackTessellator(fake([1]), fake([3]));
  await t.init();
  const r = await t.tessellate({ format: 'cad-brep', target: TARGETS.rendering, data: new Uint8Array(model.buffer),
    linearDeflection: 0.01, angularDeflection: 0.5, edges: true, origin: [0, 0, 0] });
  assert.equal(r.edges!.filter((e) => e.entityId === null).length, 1);
  assert.ok(r.edges!.every((e) => e.entityId === null || e.entityId < N));
});

test('partCounter: a B-rep part\'s model counter raised above its meshes\' ids; else Part.nextId', async () => {
  const s = scene(1);
  const part = s.parts[0]!;
  assert.equal(partCounter(part), N);
  await tessellateScene(s, fake([0, 3, 6]), { target: 'rendering', edges: true });
  assert.equal(partCounter(part), N + 3);
  assert.equal(partExtras(part).partNextId, N + 3);
  const meshOnly: Part = { name: 'm', sources: [], properties: {}, origin: [0, 0, 0], nextId: 12 };
  assert.equal(partCounter(meshOnly), 12);
  assert.equal(partCounter({ ...meshOnly, nextId: undefined }), undefined);
});
