import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TARGETS, type TessellationRequest, type TriageCounts, type TriageRequest }
  from '../packages/cad-scene/src/index.ts';
import { withExpected } from '../corpus_checks/corpus.ts';
import { SURFACE_KIND } from '../packages/cad-brep/src/index.ts';
import { MODELS } from '../packages/cad-brep/test/models.ts';
import { hasCode } from '../packages/cad-scene/src/index.ts';
import { BYTES_PER_TRIANGLE, KIND_RATIO, planBudget, surfaceKinds } from '../packages/kerne-smlib/src/index.ts';

// corpus.ts's withExpected: SMLib's request given tess-kerne's expected counts, or left as it was.

const req: TessellationRequest = { target: TARGETS.rendering, format: 'cad-brep', data: new Uint8Array([1, 2, 3]),
  origin: [4, 5, 6], linearDeflection: 0.1, angularDeflection: 0.5, edges: true, measures: true };

test('withExpected: the counter\'s counts as expectedTriangles (partSize NaN where cad-geom can\'t read the '
  + 'model), asked with the mesh\'s parameters '
  + 'only; a count that fails leaves the request as it was', async () => {
  const asked: TriageRequest[] = [];
  const counts: TriageCounts = { entityId: Float64Array.of(7, 9), count: Float64Array.of(120, 0) };
  const got = await withExpected({ countExpected: async (r) => { asked.push(r); return counts; } }, req);
  assert.deepEqual(asked, [{ data: req.data, linearDeflection: 0.1, angularDeflection: 0.5 }]);
  const { expectedTriangles, ...rest } = got;
  assert.deepEqual(rest, req);
  assert.deepEqual(expectedTriangles, { entityId: Float64Array.of(7, 9), expected: Float64Array.of(120, 0),
    partSize: NaN });
  assert.equal(req.expectedTriangles, undefined);
  const failed = await withExpected({ countExpected: async () => { throw new Error('no count'); } }, req);
  assert.equal(failed, req);
});

test('withExpected: the part\'s size with the counts, so SMLib\'s budget coarsens a part past it rather than '
  + 'refusing it (refused without the size)', async () => {
  // A unit cube: its size about its box's diagonal, sqrt(3) mm; coarsest a hundredth of that.
  const cube = MODELS.cube().finish();
  const ids = Float64Array.from(cube.face.id);
  const fine = { ...req, data: new Uint8Array(cube.buffer), linearDeflection: 0.001 };
  const got = await withExpected({ countExpected: async () => ({ entityId: ids, count: ids.map(() => 1e6) }) }, fine);
  const size = got.expectedTriangles!.partSize;
  assert.ok(Math.abs(size - Math.sqrt(3)) <= 1e-6 * Math.sqrt(3), String(size));
  // Six planes of a million expected triangles each, a quarter of it the budget: coarsened by the 1/d rule.
  const budget = 6e6 * KIND_RATIO[SURFACE_KIND.plane]! * BYTES_PER_TRIANGLE / 4;
  const kinds = surfaceKinds(cube);
  const plan = planBudget(got, budget, kinds);
  assert.ok(plan.diagnostic && hasCode(plan.diagnostic, 'smlib.memoryCoarsened'), JSON.stringify(plan));
  assert.ok(Math.abs(plan.linearDeflection - 0.001 * 4 * 1.05) <= 1e-12, String(plan.linearDeflection));
  assert.notEqual(plan.refused, true);
  // (The same counts without the size: nothing coarser is known, so the part is refused.)
  const blind = { ...got, expectedTriangles: { ...got.expectedTriangles!, partSize: NaN } };
  const refused = planBudget(blind, budget, kinds);
  assert.ok(refused.diagnostic && hasCode(refused.diagnostic, 'smlib.memoryRefused'));
  assert.equal(refused.refused, true);
});
