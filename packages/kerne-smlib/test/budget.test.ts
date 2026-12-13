// The part's memory budget for SMLib (budget.ts) on fake estimators whose expected triangles go as 1/d (or don't
// shrink at all), and through SmlibTessellator: the budget's source (request, init, default), the request's deflection
// kept below it, coarsened past it, the part refused where even the coarsest doesn't fit, a part the estimator can't
// estimate meshed as asked, and no budget without an estimator. (kerne-workers' estimate.test.ts: the worker's.)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { SURFACE_KIND } from '@ncotb/cad-brep';
import { TARGETS, failedPart, hasCode, type TessellationRequest, type TriangleEstimator } from '@ncotb/cad-scene';
import { MODELS } from '../../cad-brep/test/models.ts';
import { BYTES_PER_TRIANGLE, COARSEST, DEFAULT_MEMORY_BUDGET, KIND_RATIO, planBudget, SmlibTessellator,
  UNMEASURED_RATIO } from '../src/index.ts';

const built = fs.existsSync(path.join(import.meta.dirname, '../dist/kerne_smlib.wasm'));
const skip = built ? false : 'kerne-smlib not built (run packages/kerne-smlib/build-smlib.sh, then build.sh)';

const cube = MODELS.cube().finish();
const ids = Array.from(cube.face.id);
const request = (lin = 0.1, memoryBudget?: number): TessellationRequest => ({ target: TARGETS.rendering,
  format: 'cad-brep',
  data: new Uint8Array(cube.buffer), linearDeflection: lin, angularDeflection: 0.5,
  ...(memoryBudget !== undefined ? { memoryBudget } : {}) });

/**
 * Each face `per` expected triangles at 1 mm, as `per / d` at d (`flat`: the same at any d); its calls counted. Its
 * faces' kind one KIND_RATIO leaves out (offset), so they count UNMEASURED_RATIO each.
 */
function fake(per: number, size = 100, flat = false, surfaceKind: number = SURFACE_KIND.offset) {
  const asked: number[] = [];
  const est: TriangleEstimator = (req) => {
    asked.push(req.linearDeflection);
    return Promise.resolve({ faces: ids.map((face) => ({ face, expected: flat ? per : per / req.linearDeflection,
      surfaceKind })), partSize: size });
  };
  return { est, asked };
}
/** The bytes a fake estimates at d: six faces, of a kind without a ratio of its own. */
const bytesAt = (per: number, d: number) => ids.length * (per / d) * UNMEASURED_RATIO * BYTES_PER_TRIANGLE;
/** a within a relative 1e-12 of b (sums in another order). */
const near = (a: number, b: number) => Math.abs(a - b) <= 1e-12 * Math.abs(b);

test('planBudget: no budget, or an estimate within it, meshes at the request\'s deflection, without a diagnostic',
  async () => {
    const none = fake(1e6);
    assert.deepEqual(await planBudget(request(), 0, none.est), { linearDeflection: 0.1, estimate: 0 });
    assert.deepEqual(none.asked, [], 'no budget: nothing estimated');
    const within = fake(10);
    const p = await planBudget(request(0.1), bytesAt(10, 0.1) * (1 + 1e-9), within.est);
    assert.equal(p.linearDeflection, 0.1);
    assert.ok(near(p.estimate, bytesAt(10, 0.1)));
    assert.equal(p.diagnostic, undefined);
    assert.deepEqual(within.asked, [0.1]);
    // An estimate exactly at the budget fits (the six faces' expected triangles summed in their order, as bytes).
    let tris = 0;
    for (let i = 0; i < ids.length; i++) tris += 10 / 0.1 * UNMEASURED_RATIO;
    const exact = await planBudget(request(0.1), tris * BYTES_PER_TRIANGLE, fake(10).est);
    assert.equal(exact.linearDeflection, 0.1);
    assert.equal(exact.diagnostic, undefined);
  });

test('planBudget: past the budget, the deflection grows until the estimate fits, a warning saying from and to',
  async () => {
  const per = 1000, budget = bytesAt(per, 0.1) / 8, { est } = fake(per);
  const p = await planBudget(request(0.1), budget, est);
  // (The deflection that fits exactly, the expected triangles going as 1/d: 0.8.)
  assert.ok(p.linearDeflection >= 0.8 && p.linearDeflection <= 0.8 * 1.06, String(p.linearDeflection));
  assert.ok(near(p.estimate, bytesAt(per, p.linearDeflection)), String(p.estimate));
  assert.ok(p.estimate <= budget);
  assert.ok(p.diagnostic && hasCode(p.diagnostic, 'smlib.memoryCoarsened'));
  assert.equal(p.diagnostic.severity, 'warning');
  assert.deepEqual(p.diagnostic.data, { budget, estimate: p.estimate, from: 0.1, to: p.linearDeflection });
  assert.equal(p.refused, undefined);
  // Expected triangles going a little slower than 1/d: fitted in one round, not several, with the margin.
  const asked: number[] = [];
  const slower: TriangleEstimator = (req) => {
    asked.push(req.linearDeflection);
    return Promise.resolve({ faces: ids.map((face) => ({ face, expected: per * req.linearDeflection ** -0.98,
      surfaceKind: SURFACE_KIND.offset })), partSize: 100 });
  };
  const q = await planBudget(request(0.1), budget, slower);
  assert.ok(q.diagnostic && hasCode(q.diagnostic, 'smlib.memoryCoarsened'));
  assert.equal(asked.length, 2, String(asked));
});

test('planBudget: refused, an error, where even a hundredth of the part\'s size doesn\'t fit; never past it',
  async () => {
  // Expected triangles that don't shrink with the deflection.
  const flat = fake(1000, 50, true), budget = bytesAt(1000, 1) / 2;
  const p = await planBudget(request(0.1), budget, flat.est);
  assert.equal(p.refused, true);
  assert.ok(p.diagnostic && hasCode(p.diagnostic, 'smlib.memoryRefused'));
  assert.equal(p.diagnostic.severity, 'error');
  assert.deepEqual(p.diagnostic.data, { budget, estimate: bytesAt(1000, 1), linearDeflection: COARSEST * 50 });
  assert.ok(flat.asked.every((d) => d <= COARSEST * 50), String(flat.asked));
  assert.equal(flat.asked.at(-1), COARSEST * 50);
  // Shrinking as 1/d but needing 1 mm where the coarsest is 0.5 mm: refused too, at the coarsest.
  const far = fake(1000, 50), q = await planBudget(request(0.1), bytesAt(1000, 1), far.est);
  assert.equal(q.refused, true);
  assert.ok(q.diagnostic && hasCode(q.diagnostic, 'smlib.memoryRefused'));
  assert.equal(q.diagnostic.data.linearDeflection, 0.5);
  assert.ok(near(q.diagnostic.data.estimate, bytesAt(1000, 0.5)));
  // A coarsest below the request's deflection: none coarser than asked tried, refused at the request's.
  const small = fake(1000, 1), r = await planBudget(request(0.1), bytesAt(1000, 0.1) / 2, small.est);
  assert.equal(r.refused, true);
  assert.deepEqual(small.asked, [0.1]);
});

test('planBudget: each face\'s expected triangles scaled by its surface kind\'s ratio', async () => {
  const { est } = fake(10);
  assert.equal(KIND_RATIO[SURFACE_KIND.offset], undefined);
  try {
    KIND_RATIO[SURFACE_KIND.offset] = 3;
    const p = await planBudget(request(0.1), 1e30, est);
    assert.ok(near(p.estimate, 3 / UNMEASURED_RATIO * bytesAt(10, 0.1)), String(p.estimate));
  } finally {
    delete KIND_RATIO[SURFACE_KIND.offset];
  }
  // A measured kind's ratio: plane faces as many again by the table's.
  const plane = await planBudget(request(0.1), 1e30, fake(10, 100, false, SURFACE_KIND.plane).est);
  assert.ok(KIND_RATIO[SURFACE_KIND.plane]! > 1);
  assert.ok(near(plane.estimate, KIND_RATIO[SURFACE_KIND.plane]! / UNMEASURED_RATIO * bytesAt(10, 0.1)),
    String(plane.estimate));
  // A kind the table hasn't, or none (a face the model doesn't list): the table's largest ratio, the sphere's.
  assert.equal(UNMEASURED_RATIO, KIND_RATIO[SURFACE_KIND.sphere]);
  for (const kind of Object.values(KIND_RATIO)) assert.ok(kind! <= UNMEASURED_RATIO);
  const none = await planBudget(request(0.1), 1e30, fake(10, 100, false, undefined as unknown as number).est);
  assert.ok(near(none.estimate, bytesAt(10, 0.1)), String(none.estimate));
});

test('planBudget: a part the estimator can\'t estimate, at first or in a later round, meshed as asked', async () => {
  const never: TriangleEstimator = () => Promise.resolve(undefined);
  assert.deepEqual(await planBudget(request(0.1), 1, never), { linearDeflection: 0.1, estimate: 0 });
  let calls = 0;
  const once: TriangleEstimator = (req) => calls++ ? Promise.resolve(undefined) : fake(1000).est(req);
  assert.deepEqual(await planBudget(request(0.1), 1, once), { linearDeflection: 0.1, estimate: 0 });
  assert.equal(calls, 2);
});

/** An SMLib backend with `estimate` and init's `memoryBudget`; the estimator's starts counted. */
async function smlib(estimate?: TriangleEstimator, memoryBudget?: number) {
  const t = new SmlibTessellator();
  await t.init({ ...(estimate ? { estimate } : {}), ...(memoryBudget !== undefined ? { memoryBudget } : {}) });
  return t;
}

test('SmlibTessellator: the budget is the request\'s, else its init\'s, else the default; coarsened or refused',
  { skip }, async () => {
    const per = 1000;
    // An estimate just within a budget: fits; just past it: coarsened. Which budget applied, by which side of it.
    const at = bytesAt(per, 0.1);
    const t = await smlib(fake(per).est, at * (1 - 1e-9));
    assert.equal(t.info.memoryBudget, at * (1 - 1e-9));
    assert.equal(t.info.takesEstimator, true);
    assert.ok(!t.info.version.includes('unbudgeted'), t.info.version);
    const fromInit = await t.tessellate(request(0.1));
    assert.ok(fromInit.diagnostics.some((d) => hasCode(d, 'smlib.memoryCoarsened')
      && d.data.budget === at * (1 - 1e-9)));
    assert.ok(fromInit.indices.length > 0);
    const fromReq = await t.tessellate(request(0.1, at * (1 + 1e-9)));
    assert.ok(!fromReq.diagnostics.some((d) => hasCode(d, 'smlib.memoryCoarsened')), 'the request\'s budget wins');
    assert.equal('memoryBudget' in (await smlib(fake(per).est)).info, false);
    const big = fake(DEFAULT_MEMORY_BUDGET / BYTES_PER_TRIANGLE / ids.length * 0.1 * 2), v = await smlib(big.est);
    const byDefault = await v.tessellate(request(0.1));
    assert.ok(byDefault.diagnostics.some((x) => hasCode(x, 'smlib.memoryCoarsened')
      && x.data.budget === DEFAULT_MEMORY_BUDGET));
    const asked = big.asked.length, none = await v.tessellate(request(0.1, 0));
    assert.ok(!none.diagnostics.some((x) => hasCode(x, 'smlib.memoryCoarsened')), 'a budget of 0: none');
    assert.equal(big.asked.length, asked, 'a budget of 0: nothing estimated');
    // Refused: no triangles, the part failed, only the refusal said.
    const refused = await (await smlib(fake(per, 50, true).est)).tessellate(request(0.1, 1));
    assert.ok(failedPart(refused));
    assert.deepEqual(refused.diagnostics.map((x) => x.code), ['smlib.memoryRefused']);
    // A part the estimator can't estimate: meshed as asked.
    const asAsked = await (await smlib(() => Promise.resolve(undefined))).tessellate(request(0.1, 1));
    assert.ok(asAsked.indices.length > 0);
    assert.ok(!asAsked.diagnostics.some((y) => y.severity === 'error'));
  });

test('SmlibTessellator: without an estimator, no budget, its version saying so', { skip }, async () => {
  const t = await smlib(undefined, 1);
  assert.ok(t.info.version.endsWith(', unbudgeted'), t.info.version);
  assert.equal('memoryBudget' in t.info, false);
  const r = await t.tessellate(request(0.1, 1));
  assert.ok(r.indices.length > 0);
  assert.ok(!r.diagnostics.some((d) => hasCode(d, 'smlib.memoryCoarsened') || hasCode(d, 'smlib.memoryRefused')));
});

test('SmlibTessellator: the coarsened deflection is the one SMLib meshes at', { skip }, async () => {
  // A cylinder meshes to fewer triangles coarser: meshed at the plan's deflection, the counts match a plain request
  // at that deflection.
  const cyl = MODELS.seamCylinder().finish();
  const cylIds = Array.from(cyl.face.id);
  const est: TriangleEstimator = (r) => Promise.resolve({ faces: cylIds.map((face) => ({ face,
    expected: 1000 / r.linearDeflection, surfaceKind: SURFACE_KIND.cylinder })), partSize: 1e4 });
  const req = (lin: number, memoryBudget: number): TessellationRequest => ({ target: TARGETS.rendering,
    format: 'cad-brep',
    data: new Uint8Array(cyl.buffer), linearDeflection: lin, angularDeflection: 0.5, memoryBudget });
  const t = await smlib(est);
  const budget = cylIds.length * (1000 / 0.004) * BYTES_PER_TRIANGLE;
  const r = await t.tessellate(req(0.001, budget));
  const c = r.diagnostics.find((d) => hasCode(d, 'smlib.memoryCoarsened'));
  assert.ok(c && hasCode(c, 'smlib.memoryCoarsened'));
  const plain = await t.tessellate(req(c.data.to, 0));
  assert.deepEqual(r.indices, plain.indices);
  const fine = await t.tessellate(req(0.001, 0));
  assert.ok(fine.indices.length > r.indices.length, `${fine.indices.length} > ${r.indices.length}`);
});
