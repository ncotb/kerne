// The part's memory budget for SMLib (budget.ts) on the expected counts a request carries (expectedTriangles): kept
// within it, coarsened once by the 1/d rule past it, refused where even the coarsest wouldn't fit, none where a face
// or surface item has no count; each face scaled by its surface's kind, read from the model (surfaceKinds); and
// through SmlibTessellator: the budget's source (request, init, default), the plan's deflection the one SMLib meshes
// at, and no budget for a request without counts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { SURFACE_KIND } from '@ncotb/cad-brep';
import { TARGETS, failedPart, hasCode, type TessellationRequest } from '@ncotb/cad-scene';
import { MODELS } from '../../cad-brep/test/models.ts';
import { BYTES_PER_TRIANGLE, COARSEST, DEFAULT_MEMORY_BUDGET, KIND_RATIO, planBudget, SmlibTessellator,
  surfaceKinds, UNMEASURED_RATIO } from '../src/index.ts';

const built = fs.existsSync(path.join(import.meta.dirname, '../dist/kerne_smlib.wasm'));
const skip = built ? false : 'kerne-smlib not built (run packages/kerne-smlib/build-smlib.sh, then build.sh)';

const cube = MODELS.cube().finish();
const ids = Array.from(cube.face.id);
/** Each of the cube's faces `n` expected triangles (or `counts`, by face), the part `partSize` across. */
const counted = (n: number, partSize = 100, counts: number[] = ids.map(() => n), entityId = ids) => ({
  entityId: new Uint32Array(entityId), expected: new Float64Array(counts), partSize });
const request = (lin: number, n?: number, memoryBudget?: number, partSize?: number): TessellationRequest => ({
  target: TARGETS.rendering, format: 'cad-brep', data: new Uint8Array(cube.buffer), linearDeflection: lin,
  angularDeflection: 0.5,
  ...(n !== undefined ? { expectedTriangles: counted(n, partSize) } : {}),
  ...(memoryBudget !== undefined ? { memoryBudget } : {}) });
/** The cube's faces as one kind KIND_RATIO leaves out (offset), so each counts UNMEASURED_RATIO. */
const offsets = new Map(ids.map((id) => [id, SURFACE_KIND.offset]));
/** The bytes of six faces of n expected triangles each, of a kind without a ratio of its own. */
const bytesOf = (n: number) => ids.length * n * UNMEASURED_RATIO * BYTES_PER_TRIANGLE;
/** a within a relative 1e-12 of b (sums in another order). */
const near = (a: number, b: number) => Math.abs(a - b) <= 1e-12 * Math.abs(b);

test('planBudget: no budget, no counts, or an estimate within the budget: the request\'s deflection, nothing said',
  () => {
    const asAsked = { linearDeflection: 0.1, estimate: 0 };
    assert.deepEqual(planBudget(request(0.1, 1e9), 0, offsets), asAsked);
    assert.deepEqual(planBudget(request(0.1), 1, offsets), asAsked);
    const p = planBudget(request(0.1, 100), bytesOf(100) * (1 + 1e-9), offsets);
    assert.equal(p.linearDeflection, 0.1);
    assert.ok(near(p.estimate, bytesOf(100)));
    assert.equal(p.diagnostic, undefined);
    // An estimate exactly at the budget fits (the six faces' expected triangles summed in their order, as bytes).
    let tris = 0;
    for (let i = 0; i < ids.length; i++) tris += 100 * UNMEASURED_RATIO;
    const exact = planBudget(request(0.1, 100), tris * BYTES_PER_TRIANGLE, offsets);
    assert.equal(exact.linearDeflection, 0.1);
    assert.equal(exact.diagnostic, undefined);
  });

test('planBudget: past the budget, the deflection coarsened once by the 1/d rule and 5 % more, a warning', () => {
  const budget = bytesOf(1000) / 8;
  const p = planBudget(request(0.1, 1000), budget, offsets);
  // (The 1/d rule fits at 0.8; 5 % coarser.)
  assert.ok(near(p.linearDeflection, 0.84), String(p.linearDeflection));
  assert.ok(near(p.estimate, bytesOf(1000) * 0.1 / 0.84), String(p.estimate));
  assert.ok(p.diagnostic && hasCode(p.diagnostic, 'smlib.memoryCoarsened'));
  assert.equal(p.diagnostic.severity, 'warning');
  assert.deepEqual(p.diagnostic.data, { budget, estimate: p.estimate, from: 0.1, to: p.linearDeflection });
  assert.equal(p.refused, undefined);
  // At the coarsest, where the margin would pass it: the coarsest, fitting.
  const q = planBudget(request(0.1, 1000, undefined, 0.8 / COARSEST), budget, offsets);
  assert.ok(near(q.linearDeflection, 0.8), String(q.linearDeflection));
  assert.ok(q.diagnostic && hasCode(q.diagnostic, 'smlib.memoryCoarsened'));
  assert.ok(near(q.estimate, budget));
});

test('planBudget: refused, an error, where by the 1/d rule even a hundredth of the part\'s size doesn\'t fit', () => {
  // Needing 0.8 mm where the coarsest is 0.5 mm: refused, at the coarsest, its estimate there.
  const budget = bytesOf(1000) / 8;
  const p = planBudget(request(0.1, 1000, undefined, 50), budget, offsets);
  assert.equal(p.refused, true);
  assert.equal(p.linearDeflection, 0.1);
  assert.ok(p.diagnostic && hasCode(p.diagnostic, 'smlib.memoryRefused'));
  assert.equal(p.diagnostic.severity, 'error');
  assert.equal(p.diagnostic.data.budget, budget);
  assert.equal(p.diagnostic.data.linearDeflection, COARSEST * 50);
  assert.ok(near(p.diagnostic.data.estimate, bytesOf(1000) * 0.1 / 0.5));
  // A coarsest below the request's deflection, or the part's size unknown: refused at the request's, its estimate.
  for (const partSize of [1, NaN]) {
    const r = planBudget(request(0.1, 1000, undefined, partSize), budget, offsets);
    assert.equal(r.refused, true, String(partSize));
    assert.ok(r.diagnostic && hasCode(r.diagnostic, 'smlib.memoryRefused'));
    assert.deepEqual(r.diagnostic.data, { budget, estimate: bytesOf(1000), linearDeflection: 0.1 });
  }
});

test('planBudget: each face\'s expected triangles scaled by its surface kind\'s ratio', () => {
  assert.equal(KIND_RATIO[SURFACE_KIND.offset], undefined);
  try {
    KIND_RATIO[SURFACE_KIND.offset] = 3;
    const p = planBudget(request(0.1, 100), 1e30, offsets);
    assert.ok(near(p.estimate, 3 / UNMEASURED_RATIO * bytesOf(100)), String(p.estimate));
  } finally {
    delete KIND_RATIO[SURFACE_KIND.offset];
  }
  // A measured kind's ratio: plane faces by the table's.
  const plane = planBudget(request(0.1, 100), 1e30, new Map(ids.map((id) => [id, SURFACE_KIND.plane])));
  assert.ok(KIND_RATIO[SURFACE_KIND.plane]! > 1);
  assert.ok(near(plane.estimate, KIND_RATIO[SURFACE_KIND.plane]! / UNMEASURED_RATIO * bytesOf(100)),
    String(plane.estimate));
  // A kind the table hasn't, or none: the table's largest ratio, the sphere's.
  assert.equal(UNMEASURED_RATIO, KIND_RATIO[SURFACE_KIND.sphere]);
  for (const kind of Object.values(KIND_RATIO)) assert.ok(kind! <= UNMEASURED_RATIO);
  const none = planBudget(request(0.1, 100), 1e30, new Map(ids.map((id) => [id, undefined as unknown as number])));
  assert.ok(near(none.estimate, bytesOf(100)), String(none.estimate));
});

test('planBudget: no budget where a face or surface item has no count (missing, NaN, or no id); others\' ignored',
  () => {
    const asAsked = { linearDeflection: 0.1, estimate: 0 };
    const req = (counts: ReturnType<typeof counted>): TessellationRequest => ({ ...request(0.1),
      expectedTriangles: counts });
    const nan = ids.map((_, k) => k === 2 ? NaN : 1e6);
    assert.deepEqual(planBudget(req(counted(0, 100, nan)), 1, offsets), asAsked);
    assert.deepEqual(planBudget(req(counted(0, 100, ids.slice(1).map(() => 1e6), ids.slice(1))), 1, offsets),
      asAsked);
    // A surface item of the model's without a count; a row without an id, even with one.
    const item = new Map([...offsets, [999, SURFACE_KIND.sphere]]);
    assert.deepEqual(planBudget(req(counted(1e6)), 1, item), asAsked);
    const zero = counted(0, 100, [...ids.map(() => 1e6), 1e6], [...ids, 0]);
    assert.deepEqual(planBudget(req(zero), 1, new Map([...offsets, [0, SURFACE_KIND.plane]])), asAsked);
    // Its count given: counted, at the sphere's ratio. Counts of ids the model hasn't: not counted.
    const withItem = counted(0, 100, [...ids.map(() => 100), 50], [...ids, 999]);
    assert.ok(near(planBudget(req(withItem), 1e30, item).estimate,
      bytesOf(100) + 50 * KIND_RATIO[SURFACE_KIND.sphere]! * BYTES_PER_TRIANGLE));
    const extra = counted(0, 100, [...ids.map(() => 100), 1e9], [...ids, 12345]);
    assert.ok(near(planBudget(req(extra), 1e30, offsets).estimate, bytesOf(100)));
  });

test('surfaceKinds: each face\'s by its id, each surface item\'s by its own id, else its surface\'s', () => {
  const b = MODELS.cube();
  const sphere = b.addSurface({ kind: 'sphere', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0,
    0] }, radius: 2, id: 801 });
  const torus = b.addSurface({ kind: 'torus', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0,
    0] }, majorRadius: 5, minorRadius: 1, id: 802 });
  b.addItem({ kind: 'surface', ref: sphere, id: 901 });
  b.addItem({ kind: 'surface', ref: torus });
  const m = b.finish();
  const want = new Map<number, number>(Array.from(m.face.id, (id) => [id, SURFACE_KIND.plane]));
  want.set(901, SURFACE_KIND.sphere);
  want.set(802, SURFACE_KIND.torus);
  assert.deepEqual(surfaceKinds(m), want);
});

/**
 * An SMLib backend with init's `memoryBudget`: the module's, whose default is DEFAULT_MEMORY_BUDGET (runas.test.ts has
 * the native build's).
 */
async function smlib(memoryBudget?: number) {
  const t = new SmlibTessellator();
  await t.init(memoryBudget !== undefined ? { memoryBudget, runAs: 'wasm' } : { runAs: 'wasm' });
  return t;
}

test('SmlibTessellator: the budget is the request\'s, else its init\'s, else the default; coarsened or refused',
  { skip }, async () => {
    // The cube's planes: an estimate just within a budget fits; just past it, coarsened. Which budget applied, by
    // which side of it.
    const at = ids.length * 1000 * KIND_RATIO[SURFACE_KIND.plane]! * BYTES_PER_TRIANGLE;
    const t = await smlib(at * (1 - 1e-9));
    const fromInit = await t.tessellate(request(0.1, 1000));
    assert.ok(fromInit.diagnostics.some((d) => hasCode(d, 'smlib.memoryCoarsened')
      && d.data.budget === at * (1 - 1e-9)));
    assert.ok(fromInit.indices.length > 0);
    const fromReq = await t.tessellate(request(0.1, 1000, at * (1 + 1e-9)));
    assert.ok(!fromReq.diagnostics.some((d) => hasCode(d, 'smlib.memoryCoarsened')), 'the request\'s budget wins');
    assert.equal('memoryBudget' in (await smlib()).info, false);
    // Its limits say the budget it meshes under where a request gives none: init's, else WebAssembly's 3.5 GiB; no
    // cap ceiling (SMLib has none).
    assert.deepEqual([t.info.limits, (await smlib()).info.limits, (await smlib(0)).info.limits],
      [{ memoryBudget: at * (1 - 1e-9) }, { memoryBudget: 3.5 * 2 ** 30 }, { memoryBudget: 0 }]);
    const v = await smlib();
    const big = DEFAULT_MEMORY_BUDGET / BYTES_PER_TRIANGLE / ids.length * 2;
    const byDefault = await v.tessellate(request(0.1, big));
    assert.ok(byDefault.diagnostics.some((x) => hasCode(x, 'smlib.memoryCoarsened')
      && x.data.budget === DEFAULT_MEMORY_BUDGET));
    const none = await v.tessellate(request(0.1, big, 0));
    assert.ok(!none.diagnostics.some((x) => hasCode(x, 'smlib.memoryCoarsened')), 'a budget of 0: none');
    // Refused: no triangles, the part failed, only the refusal said.
    const refused = await v.tessellate(request(0.1, 1000, 1, 5));
    assert.ok(failedPart(refused));
    assert.deepEqual(refused.diagnostics.map((x) => x.code), ['smlib.memoryRefused']);
    // A request without counts: meshed as asked, whatever its budget.
    const asAsked = await v.tessellate(request(0.1, undefined, 1));
    assert.ok(asAsked.indices.length > 0);
    assert.ok(!asAsked.diagnostics.some((y) => hasCode(y, 'smlib.memoryCoarsened')
      || hasCode(y, 'smlib.memoryRefused')));
  });

test('SmlibTessellator: the coarsened deflection is the one SMLib meshes at', { skip }, async () => {
  // A cylinder meshes to fewer triangles coarser: meshed at the plan's deflection, the counts match a plain request
  // at that deflection.
  const cyl = MODELS.seamCylinder().finish();
  const cylIds = Array.from(cyl.face.id);
  const req = (lin: number, memoryBudget: number, n?: number): TessellationRequest => ({ target: TARGETS.rendering,
    format: 'cad-brep',
    data: new Uint8Array(cyl.buffer), linearDeflection: lin, angularDeflection: 0.5, memoryBudget,
    ...(n !== undefined ? { expectedTriangles: { entityId: new Uint32Array(cylIds),
      expected: new Float64Array(cylIds.map(() => n)), partSize: 1e4 } } : {}) });
  const t = await smlib();
  const r = await t.tessellate(req(0.001, 1e6 * BYTES_PER_TRIANGLE, 3e6));
  const c = r.diagnostics.find((d) => hasCode(d, 'smlib.memoryCoarsened'));
  assert.ok(c && hasCode(c, 'smlib.memoryCoarsened'));
  assert.ok(c.data.to >= 0.004, String(c.data.to));
  const plain = await t.tessellate(req(c.data.to, 0));
  assert.deepEqual(r.indices, plain.indices);
  const fine = await t.tessellate(req(0.001, 0));
  assert.ok(fine.indices.length > r.indices.length, `${fine.indices.length} > ${r.indices.length}`);
});
