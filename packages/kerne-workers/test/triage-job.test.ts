// The triage job (triage-job.ts) in a pool's worker through poolTriage (triage.ts): crit-triangles' expected counts
// tess-kerne's where the backend reported none, the backend's where it did; the caller's records kept.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { classifyAll, TARGETS, type TriageInput } from '@ncotb/cad-scene';
import { KerneTessellator } from '@ncotb/tess-kerne';
import { cube, seamCylinder } from '../../cad-brep/test/models.ts';
import { bsplineTrough } from '../../tess-kerne/native/test/models.ts';
import { KernePool, PooledTessellator, poolTriage, TRIAGE_JOB_EXPORT, type TriageRunner } from '../src/node.ts';

const skip = fs.existsSync(path.join(import.meta.dirname, '..', '..', 'tess-kerne', 'dist', 'tess_kerne.wasm')) ? false
  : 'tess-kerne\'s module not built';
const JOB_MODULE = import.meta.resolve('@ncotb/kerne-workers/triage-job');

/** A part's request, its mesh's records (a pool's worker measures them), and tess-kerne's counts on this thread. */
async function meshed(data: Uint8Array) {
  const req = { format: 'cad-brep' as const, data, linearDeflection: 0.01, angularDeflection: 0.3 };
  const pool = new PooledTessellator(new KernePool({
    backend: { module: '@ncotb/tess-kerne', export: 'KerneTessellator' }, workers: 1 }));
  await pool.init();
  try {
    const r = await pool.tessellate({ ...req, target: TARGETS.manufacturing, records: true });
    const local = new KerneTessellator();
    await local.init();
    const counts = local.expectedCounts(req);
    local.dispose();
    return { req, records: r.records!, counts };
  } finally {
    pool.dispose();
  }
}

test('the triage job counts in its worker where nothing was reported, and classes the faces by those counts',
  { skip }, async () => {
    const pool = new KernePool({ workers: 1 });
    await pool.init();
    try {
      const triage = poolTriage(pool, JOB_MODULE);
      // (At 0.01 mm the deflection, not the angle, sets the curved faces' counts: counted under others, they differ.)
      for (const model of [cube().finish(), bsplineTrough().finish(), seamCylinder().finish()]) {
        const { req, records, counts } = await meshed(new Uint8Array(model.buffer));
        assert.ok(counts.size > 0);
        const context = { linearDeflection: req.linearDeflection, angularDeflection: req.angularDeflection };
        const input: TriageInput = { request: req, records, target: TARGETS.manufacturing, context };
        const before = [...records.entityId];
        const out = await triage(input);
        // tess-kerne's counts, each face's as counted here.
        assert.deepEqual(new Map([...out.expected!.entityId].map((id, k) => [id, out.expected!.count[k]!])), counts);
        const want = classifyAll(records, TARGETS.manufacturing, { ...context, expected: counts });
        assert.deepEqual(out.faces, want.faces);
        assert.deepEqual(out.counts, want.counts);
        // The caller's records are its own still (copied to the worker, not transferred).
        assert.deepEqual([...records.entityId], before);
        // The backend's reported counts, where given, are taken as they are: nothing counted.
        const reported = { entityId: Float64Array.from(counts.keys()), count: new Float64Array(counts.size).fill(1e7) };
        const taken = await triage({ ...input, reported });
        assert.deepEqual(taken.expected, reported);
        assert.deepEqual(taken.faces, classifyAll(records, TARGETS.manufacturing, { ...context,
          expected: new Map([...counts.keys()].map((id) => [id, 1e7])) }).faces);
      }
    } finally {
      pool.dispose();
    }
  });

test('poolTriage runs the job named by its module under the pool\'s limits', async () => {
  const runs: unknown[] = [];
  const runner = (timeoutMs?: number, cpuTimeoutMs?: number): TriageRunner => ({
    ...(timeoutMs !== undefined ? { timeoutMs } : {}), ...(cpuTimeoutMs !== undefined ? { cpuTimeoutMs } : {}),
    run: <T>(job: unknown, input: unknown, opts: unknown) => {
      runs.push([job, input, opts]);
      return Promise.resolve({} as T);
    } });
  const input = { marker: 1 } as unknown as TriageInput;
  await poolTriage(runner(5, 7), 'm')(input);
  await poolTriage(runner(0), 'n')(input);
  assert.deepEqual(runs, [[{ module: 'm', export: 'triageJob' }, input, { timeoutMs: 5, cpuTimeoutMs: 7 }],
    [{ module: 'n', export: 'triageJob' }, input, {}]]);
  assert.equal(TRIAGE_JOB_EXPORT, 'triageJob');
});
