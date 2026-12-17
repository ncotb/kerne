// The triage records a worker measures with TessellationRequest.records: every face's, crit-longest-edge by
// cad-geom's partSize and crit-triangles by tess-kerne (loaded for a foreign backend; the backend's own where it's
// tess-kerne), the columns transferred; and tessellateScene's own, for a backend on its thread, the same.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Geometry } from '@ncotb/cad-geom';
import { AREA, CHECK, EXPECTED, hasCode, type Scene, TARGETS, tessellateScene } from '@ncotb/cad-scene';
import { type ExpectedCounts, KerneTessellator } from '@ncotb/tess-kerne';
import { cube, MODELS, seamCylinder } from '../../cad-brep/test/models.ts';
import { bsplineTrough, sectorWall } from '../../tess-kerne/native/test/models.ts';
import { KernePool, oracleHere, PooledTessellator } from '../src/node.ts';
import { QuadsTessellator } from './quads-backend.ts';

const skip = fs.existsSync(path.join(import.meta.dirname, '..', '..', 'tess-kerne', 'dist', 'tess_kerne.wasm')) ? false
  : 'tess-kerne\'s module not built';
const model = cube().finish();
const req = { format: 'cad-brep' as const, target: TARGETS.rendering, data: new Uint8Array(model.buffer),
  linearDeflection: 0.01,
  angularDeflection: 0.26, edges: true, measures: true };

test('a foreign backend\'s results: each face\'s record, its part size, and its expected count unmeasured, or with '
  + 'recordExpected tess-kerne\'s first meshing\'s', { skip }, async () => {
  const local = new KerneTessellator();
  await local.init();
  using g = await Geometry.open(req.data);
  const counts = local.expectedCounts(req), size = g.partSize();
  const pool = new PooledTessellator(new KernePool({
    backend: { module: new URL('./quads-backend.ts', import.meta.url).href,
      export: 'QuadsTessellator' }, workers: 1 }));
  await pool.init();
  try {
    assert.equal((await pool.tessellate(req)).records, undefined);
    const plain = (await pool.tessellate({ ...req, records: true })).records!;
    assert.equal(plain.partSize, size);
    assert.deepEqual([...plain.expected], [0, 1, 2, 3, 4, 5].map(() => NaN));
    assert.deepEqual([...plain.expectedSource], [0, 1, 2, 3, 4, 5].map(() => EXPECTED.none));
    for (let k = 0; k < 2; k++) {
      const r = await pool.tessellate({ ...req, records: true, recordExpected: true });
      const rec = r.records!;
      assert.deepEqual([...rec.entityId], [21, 22, 23, 24, 25, 26]);
      assert.ok(rec.entityId instanceof Uint32Array && rec.triangles instanceof Uint32Array);
      assert.equal(rec.partSize, size);
      assert.deepEqual([...rec.triangles], [2, 2, 2, 2, 2, 2]);
      assert.deepEqual([...rec.areaClass], [0, 1, 2, 3, 4, 5].map(() => AREA.pass));
      assert.deepEqual([...rec.expected], [...rec.entityId].map((id) => counts.get(id)));
      assert.deepEqual([...rec.expectedSource], [0, 1, 2, 3, 4, 5].map(() => EXPECTED.firstMeshing));
      assert.ok(!r.diagnostics.length, JSON.stringify(r.diagnostics));
    }
    // A curved face at two deflections: other counts (the worker's counts kept by request, not by payload alone).
    const cyl = { ...req, data: new Uint8Array(seamCylinder().finish().buffer) };
    for (const linearDeflection of [0.01, 1e-3]) {
      const counted = local.expectedCounts({ ...cyl, linearDeflection });
      const rec = (await pool.tessellate({ ...cyl, linearDeflection, records: true, recordExpected: true })).records!;
      assert.deepEqual([...rec.expected], [...rec.entityId].map((id) => counted.get(id)));
    }
    assert.notDeepEqual([...local.expectedCounts(cyl).values()],
      [...local.expectedCounts({ ...cyl, linearDeflection: 1e-3 }).values()]);
    // Likewise at the target's meshing limits, each counted as asked (the counts depend on them).
    for (const limits of [{}, { elementaryStretchCap: 4 }, { maxEdge: 0.02 }, {}]) {
      const counted = local.expectedCounts({ ...cyl, ...limits });
      const rec = (await pool.tessellate({ ...cyl, ...limits, records: true, recordExpected: true })).records!;
      assert.deepEqual([...rec.expected], [...rec.entityId].map((id) => counted.get(id)), JSON.stringify(limits));
    }
    for (const limits of [{ elementaryStretchCap: 4 }, { maxEdge: 0.02 }]) {
      assert.notDeepEqual([...local.expectedCounts(cyl).values()],
        [...local.expectedCounts({ ...cyl, ...limits }).values()], JSON.stringify(limits));
    }
    // (Each asked right after the one it differs from by a single option, so a key without it answers wrongly.)
    const trough = { ...req, data: new Uint8Array(bsplineTrough().finish().buffer) };
    const capped = { elementaryStretchCap: 1 };
    // (Not elementaryWidthSize: the counts don't see the width, measured at the first meshing, after them.)
    for (const [part, runs] of [[cyl, [capped, { ...capped, elementaryStretchBudget: 1 }]],
    [trough, [{}, { freeFormStretchCap: 1 }, { freeFormStretchCap: 1, freeFormStretchBudget: 1 }]]] as const) {
      let last: (number | undefined)[] | undefined;
      for (const limits of runs) {
        const map = local.expectedCounts({ ...part, ...limits });
        const rec = (await pool.tessellate({ ...part, ...limits, records: true, recordExpected: true })).records!;
        const counted = [...rec.entityId].map((id) => map.get(id));
        assert.deepEqual([...rec.expected], counted, JSON.stringify(limits));
        assert.notDeepEqual(counted, last, JSON.stringify(limits));
        last = counted;
      }
    }
  } finally {
    pool.dispose();
  }
});

test('a foreign backend\'s results: crit-distance and crit-angle by cad-oracle\'s judge (sampled), measures asked '
  + 'or not; tess-kerne\'s its own', { skip }, async () => {
  const pool = new PooledTessellator(new KernePool({
    backend: { module: new URL('./quads-backend.ts', import.meta.url).href,
      export: 'QuadsTessellator' }, workers: 1 }));
  await pool.init();
  try {
    for (const measures of [false, true]) {
      const rec = (await pool.tessellate({ ...req, measures, records: true })).records!;
      // (The cube's quads lie on its planes, wound outward.)
      assert.deepEqual([...rec.deflectionCheck], [0, 1, 2, 3, 4, 5].map(() => CHECK.sampled),
        `measures ${measures}`);
      assert.deepEqual([...rec.surfaceAngleCheck], [0, 1, 2, 3, 4, 5].map(() => CHECK.sampled));
      assert.ok(rec.maxSurfaceDeflectionMillimeters.every((d) => d < 1e-6)
        && rec.maxSurfaceAngleDeviationDegrees.every((a) => a < 1e-4),
      `${[...rec.maxSurfaceDeflectionMillimeters]} ${[...rec.maxSurfaceAngleDeviationDegrees]}`);
    }
  } finally {
    pool.dispose();
  }
  const own = new PooledTessellator(new KernePool({
    backend: { module: '@ncotb/tess-kerne', export: 'KerneTessellator' }, workers: 1 }));
  await own.init();
  try {
    const r = await own.tessellate({ ...req, records: true });
    assert.deepEqual([...r.records!.deflectionCheck], [...r.records!.entityId].map((id) => r.reported!
      .find((x) => x.entityId === id)!.deflectionCheck));
  } finally {
    own.dispose();
  }
});

test('the records\' part size is cad-geom\'s to the bit, a foreign backend\'s and tess-kerne\'s alike, on a part '
  + 'whose size tess-kerne\'s module gives otherwise in its last bits', { skip }, async () => {
  const data = new Uint8Array(sectorWall().finish().buffer);
  const local = new KerneTessellator();
  await local.init();
  using g = await Geometry.open(data);
  const size = g.partSize();
  assert.notEqual(local.partSize(data), size);
  assert.ok(Math.abs(local.partSize(data) - size) <= 1e-12 * size);
  for (const backend of [{ module: new URL('./quads-backend.ts', import.meta.url).href, export: 'QuadsTessellator' },
    { module: '@ncotb/tess-kerne', export: 'KerneTessellator' }]) {
    const pool = new PooledTessellator(new KernePool({ backend, workers: 1 }));
    await pool.init();
    try {
      const r = await pool.tessellate({ ...req, data, records: true });
      assert.equal(r.records!.partSize, size, backend.export);
    } finally {
      pool.dispose();
    }
  }
});

test('tess-kerne\'s results: its own checks and the counts it capped by', { skip }, async () => {
  const pool = new PooledTessellator(new KernePool({
    backend: { module: '@ncotb/tess-kerne', export: 'KerneTessellator' }, workers: 1 }));
  await pool.init();
  try {
    const r = await pool.tessellate({ ...req, records: true });
    const rec = r.records!;
    assert.deepEqual([...rec.expectedSource], [0, 1, 2, 3, 4, 5].map(() => EXPECTED.backend));
    assert.deepEqual([...rec.expected], [...rec.entityId].map((id) => r.reported!.find((x) => x.entityId === id)!
      .expected));
    assert.ok(rec.partSize > 0);
  } finally {
    pool.dispose();
  }
});

test('tess-kerne\'s expectedCountsJob in a pool\'s worker gives what its tessellator counts in this thread, asked '
  + 'three times (the answers after the first the kept one\'s copies: the pool transfers each answer\'s buffers)',
async () => {
  const req = { data: new Uint8Array(MODELS.spheres().finish().buffer), linearDeflection: 0.01,
    angularDeflection: 0.26 };
  const here = new KerneTessellator();
  await here.init();
  const want = here.expectedCounts(req);
  assert.ok(want.size === 2 && [...want.values()].every((n) => n > 0));
  const job = { module: new URL('../../tess-kerne/src/index.ts', import.meta.url).href, export: 'expectedCountsJob' };
  const pool = new KernePool({ workers: 1 });
  await pool.init();
  try {
    for (let k = 0; k < 3; k++) {
      const got = await pool.run<ExpectedCounts>(job, req);
      assert.deepEqual(new Map([...got.entityId].map((id, i) => [id, got.count[i]!])), want);
    }
  } finally {
    pool.dispose();
  }
});

test('tessellateScene\'s records for a backend on this thread (no pool) are a pool\'s, the part\'s size cad-geom\'s to '
  + 'the bit', async () => {
  const sceneOf = () => ({ roots: [], parts: [{ name: 'p', sources: [{ id: 5 }], origin: [0, 0, 0], lods: [],
    brep: { model: cube().finish() } }], diagnostics: [], materials: [] }) as unknown as Scene;
  const opts = { target: 'rendering' as const, records: true, join: false, fill: false, orient: false };
  using g = await Geometry.open(req.data);
  // (The area oracle a host that records on its thread sets, as a worker does.)
  await oracleHere();
  const pool = new PooledTessellator(new KernePool({
    backend: { module: new URL('./quads-backend.ts', import.meta.url).href, export: 'QuadsTessellator' },
    workers: 1 }));
  await pool.init();
  try {
    const here = sceneOf(), there = sceneOf();
    const a = await tessellateScene(here, new QuadsTessellator(), opts);
    const b = await tessellateScene(there, pool, opts);
    const ra = here.parts[0]!.lods[0]!.records!, rb = there.parts[0]!.lods[0]!.records!;
    assert.equal(ra.partSize, g.partSize());
    assert.deepEqual(ra, rb);
    assert.ok(!a.diagnostics.some((d) => hasCode(d, 'pool.recordInputsFailed')), JSON.stringify(a.diagnostics));
    assert.ok(!b.diagnostics.some((d) => hasCode(d, 'pool.recordInputsFailed')), JSON.stringify(b.diagnostics));
  } finally {
    pool.dispose();
  }
});
