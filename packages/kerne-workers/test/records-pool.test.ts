// The triage records a worker measures with TessellationRequest.records: every face's, crit-longest-edge by
// cad-geom's partSize (crit-triangles' expected counts are triage's), the columns transferred; and tessellateScene's
// own, for a backend on its thread, the same.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Geometry } from '@ncotb/cad-geom';
import { AREA, CHECK, hasCode, type Scene, TARGETS, tessellateScene } from '@ncotb/cad-scene';
import { type ExpectedCounts, KerneTessellator } from '@ncotb/tess-kerne';
import { cube, MODELS } from '../../cad-brep/test/models.ts';
import { sectorWall } from '../../tess-kerne/native/test/models.ts';
import { KernePool, oracleHere, PooledTessellator } from '../src/node.ts';
import { QuadsTessellator } from './quads-backend.ts';

const skip = fs.existsSync(path.join(import.meta.dirname, '..', '..', 'tess-kerne', 'dist', 'tess_kerne.wasm')) ? false
  : 'tess-kerne\'s module not built';
const model = cube().finish();
const req = { format: 'cad-brep' as const, target: TARGETS.rendering, data: new Uint8Array(model.buffer),
  linearDeflection: 0.01,
  angularDeflection: 0.26, edges: true, measures: true };

test('a foreign backend\'s results: each face\'s record and its part size, cad-geom\'s (the expected counts are '
  + 'triage\'s, not the records\')', { skip }, async () => {
  using g = await Geometry.open(req.data);
  const size = g.partSize();
  const pool = new PooledTessellator(new KernePool({
    backend: { module: new URL('./quads-backend.ts', import.meta.url).href,
      export: 'QuadsTessellator' }, workers: 1 }));
  await pool.init();
  try {
    assert.equal((await pool.tessellate(req)).records, undefined);
    for (let k = 0; k < 2; k++) {
      const r = await pool.tessellate({ ...req, records: true });
      const rec = r.records!;
      assert.deepEqual([...rec.entityId], [21, 22, 23, 24, 25, 26]);
      assert.ok(rec.entityId instanceof Uint32Array && rec.triangles instanceof Uint32Array);
      assert.equal(rec.partSize, size);
      assert.deepEqual([...rec.triangles], [2, 2, 2, 2, 2, 2]);
      assert.deepEqual([...rec.areaClass], [0, 1, 2, 3, 4, 5].map(() => AREA.pass));
      assert.ok(!('expected' in rec) && !('expectedSource' in rec));
      assert.ok(!r.diagnostics.length, JSON.stringify(r.diagnostics));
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
  + 'whose size tess-kerne\'s own module may give otherwise in its last bits', { skip }, async (t) => {
  const data = new Uint8Array(sectorWall().finish().buffer);
  const local = new KerneTessellator();
  await local.init();
  using g = await Geometry.open(data);
  const size = g.partSize();
  // (tess-kerne's own size differs from cad-geom's in its last bits on some hosts, not all: modules aren't
  // bit-identical across platforms, so that's said where it holds, not asserted.)
  assert.ok(Math.abs(local.partSize(data) - size) <= 1e-12 * size);
  if (local.partSize(data) !== size) t.diagnostic('tess-kerne\'s own part size differs from cad-geom\'s on this host');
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

test('tess-kerne\'s results: the counts it capped by reported (for triage), not in the records',
  { skip }, async () => {
  const pool = new PooledTessellator(new KernePool({
    backend: { module: '@ncotb/tess-kerne', export: 'KerneTessellator' }, workers: 1 }));
  await pool.init();
  try {
    const r = await pool.tessellate({ ...req, records: true });
    const rec = r.records!;
    assert.deepEqual(r.reported!.map((x) => x.entityId).sort((a, b) => a - b), [...rec.entityId]
      .sort((a, b) => a - b));
    assert.ok(r.reported!.every((x) => x.expected > 0));
    assert.ok(!('expected' in rec));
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
    const ra = here.parts[0]!.meshForRendering!.faceTriageRecords!;
    const rb = there.parts[0]!.meshForRendering!.faceTriageRecords!;
    assert.equal(ra.partSize, g.partSize());
    assert.deepEqual(ra, rb);
    assert.ok(!a.diagnostics.some((d) => hasCode(d, 'pool.recordInputsFailed')), JSON.stringify(a.diagnostics));
    assert.ok(!b.diagnostics.some((d) => hasCode(d, 'pool.recordInputsFailed')), JSON.stringify(b.diagnostics));
  } finally {
    pool.dispose();
  }
});
