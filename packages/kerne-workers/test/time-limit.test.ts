// A request's own limits (KernePoolBase.tessellate's), and PooledTessellator raising its pool's to a request's
// timeLimit (raisedLimits), saying so: a huge part under manufacturing or analysis given time by its expected
// triangles.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { hasCode, MS_PER_EXPECTED_TRIANGLE, TARGETS, TessellationError, type TessellationRequest }
  from '@ncotb/cad-scene';
import { EXPECTED_COUNTS_JOB } from '@ncotb/tess-kerne';
import { cube } from '../../cad-brep/test/models.ts';
import { KernePool, PooledTessellator, poolCounter, raisedLimits } from '../src/node.ts';

const backend = { module: new URL('./fake-backend.ts', import.meta.url).href, export: 'FakeTessellator' };
// (Mode 9: spin until the worker thread has used data[1] x 10 ms of CPU, reporting progress every 5 ms.)
const spin = (tens: number): TessellationRequest => ({ target: TARGETS.manufacturing, format: 'step',
  data: new Uint8Array([9, tens]), rootId: 7, linearDeflection: 0.1, angularDeflection: 0.5 });
const cpuTimeout = (limit: number) => (e: unknown) => e instanceof TessellationError && e.code === 'cpuTimeout'
  && e.timeoutMs === limit;

test('raisedLimits: the CPU limit where the pool has one, else the wall limit, to the floor where that\'s more, the '
  + 'other by the same factor; nothing where the floor is lower, absent, or the pool has no limit', () => {
  const floor = (atLeastMs: number) => ({ atLeastMs, expected: atLeastMs / 0.125, msPerTriangle: 0.125 });
  // A CPU limit with a wall backstop at 4 x it: both raised 10 x.
  assert.deepEqual(raisedLimits({ cpuTimeoutMs: 120_000, timeoutMs: 480_000 }, floor(1_200_000)), {
    limits: { cpuTimeoutMs: 1_200_000, timeoutMs: 4_800_000 },
    raised: { fromMs: 120_000, toMs: 1_200_000, cpu: true } });
  // A CPU limit and no wall limit: the wall limit stays none.
  assert.deepEqual(raisedLimits({ cpuTimeoutMs: 1000, timeoutMs: 0 }, floor(3000)),
    { limits: { cpuTimeoutMs: 3000, timeoutMs: 0 }, raised: { fromMs: 1000, toMs: 3000, cpu: true } });
  // A wall limit alone.
  assert.deepEqual(raisedLimits({ cpuTimeoutMs: 0, timeoutMs: 120_000 }, floor(300_000.5)),
    { limits: { timeoutMs: 300_001 }, raised: { fromMs: 120_000, toMs: 300_001, cpu: false } });
  // Not raised: a floor at or under the limit, none, or a pool without limits (0 is none, more than any).
  for (const [pool, f] of [[{ cpuTimeoutMs: 1000, timeoutMs: 4000 }, floor(1000)],
    [{ cpuTimeoutMs: 0, timeoutMs: 4000 }, floor(3999)], [{ cpuTimeoutMs: 1000, timeoutMs: 4000 }, undefined],
    [{ cpuTimeoutMs: 0, timeoutMs: 0 }, floor(1e9)]] as const) {
    assert.deepEqual(raisedLimits(pool, f), { limits: {} }, JSON.stringify([pool, f]));
  }
});

test('the raised limit grows with the work a part is expected to take, not with its size: a part whose time is '
  + 'linear in its triangles finishes at every size, one quadratic in them doesn\'t (a faked clock)', () => {
  // (The slowest seen, 33 us a triangle, on a core twice as slow: each part's time in ms, counted, never measured.)
  const msEach = 2 * 0.033;
  const pool = { cpuTimeoutMs: 120_000, timeoutMs: 480_000 };
  const limitOf = (expected: number) => {
    const { limits } = raisedLimits(pool, { atLeastMs: expected * MS_PER_EXPECTED_TRIANGLE, expected,
      msPerTriangle: MS_PER_EXPECTED_TRIANGLE });
    return limits.cpuTimeoutMs ?? pool.cpuTimeoutMs;
  };
  let raisedFrom = 0, quadraticStopped = 0;
  for (let k = 0; k <= 28; k++) {
    const n = Math.round(10 ** (k / 4));
    const limit = limitOf(n);
    assert.ok(limit >= pool.cpuTimeoutMs, `${n}`);
    assert.ok(msEach * n <= limit, `${n} triangles: ${msEach * n} ms past ${limit}`);
    if (limit > pool.cpuTimeoutMs && !raisedFrom) raisedFrom = n;
    if (msEach * n * (n / 1e5) > limit && !quadraticStopped) quadraticStopped = n;
  }
  // Raised only past 120 s / 0.3125 ms = 384,000 triangles; work quadratic in them stopped well before 10^7.
  assert.ok(raisedFrom > 384_000 && raisedFrom <= 720_000, `${raisedFrom}`);
  assert.ok(quadraticStopped > 0 && quadraticStopped < 1e7, `${quadraticStopped}`);
});

test('a request\'s own limits in place of the pool\'s; PooledTessellator raises the pool\'s to the request\'s '
  + 'timeLimit and says so, and leaves them where the timeLimit is lower', async () => {
  const pool = new KernePool({ backend, workers: 1, cpuTimeoutMs: 150, timeoutMs: 20_000, cpuPollMs: 20 });
  const t = new PooledTessellator(pool);
  await t.init();
  try {
    // 400 ms of CPU: past the pool's 150 ms; under a request's own 2 s; past a request's own 100 ms where the spin
    // is shorter than the pool's.
    await assert.rejects(t.tessellate(spin(40)), cpuTimeout(150));
    assert.equal((await pool.tessellate(spin(40), undefined, { cpuTimeoutMs: 2000 })).indices.length, 3);
    await assert.rejects(pool.tessellate(spin(12), undefined, { cpuTimeoutMs: 100 }), cpuTimeout(100));
    // The timeLimit: 16,000 expected triangles at 0.125 ms, 2 s: the spin finishes, said as raised (not sent).
    const timeLimit = { atLeastMs: 2000, expected: 16_000, msPerTriangle: 0.125 };
    const r = await t.tessellate({ ...spin(40), timeLimit });
    const said = r.diagnostics.filter((d) => hasCode(d, 'mesh.timeLimitRaised'));
    assert.deepEqual(said.map((d) => [d.severity, d.data]), [['info', { backend: 'fake', fromMs: 150, toMs: 2000,
      cpu: true, expected: 16_000, msPerTriangle: 0.125 }]]);
    // A timeLimit under the pool's: the pool's, nothing said.
    const low = { atLeastMs: 100, expected: 800, msPerTriangle: 0.125 };
    const q = await t.tessellate({ ...spin(5), timeLimit: low });
    assert.equal(q.diagnostics.filter((d) => hasCode(d, 'mesh.timeLimitRaised')).length, 0);
    await assert.rejects(t.tessellate({ ...spin(40), timeLimit: low }), cpuTimeout(150));
  } finally {
    t.dispose();
  }
});

test('poolCounter: tess-kerne\'s expected-counts job run on the pool under the pool\'s own limits, not raised',
  async () => {
  const ran: unknown[][] = [];
  const runner = { timeoutMs: 5000, cpuTimeoutMs: 700, run: async <T>(...a: unknown[]) => (ran.push(a),
    { entityId: Float64Array.of(1), count: Float64Array.of(2) }) as T };
  const req = { data: new Uint8Array(1), linearDeflection: 0.1, angularDeflection: 0.5 };
  assert.deepEqual(await poolCounter(runner)(req), { entityId: Float64Array.of(1), count: Float64Array.of(2) });
  assert.deepEqual(ran, [[EXPECTED_COUNTS_JOB, req, { timeoutMs: 5000, cpuTimeoutMs: 700 }]]);
  // A pool without limits: none.
  ran.length = 0;
  await poolCounter({ ...runner, timeoutMs: 0, cpuTimeoutMs: 0 })(req);
  assert.deepEqual(ran[0]![2], {});
});

const kerneBuilt = fs.existsSync(path.join(import.meta.dirname, '..', '..', 'tess-kerne', 'dist', 'tess_kerne.wasm'))
  ? false : 'tess-kerne\'s module not built';

test('PooledTessellator.countExpected: each face\'s expected triangles counted in the pool\'s workers, whatever its '
  + 'backend, by tess-kerne\'s job', { skip: kerneBuilt }, async () => {
  const t = new PooledTessellator(new KernePool({ backend, workers: 1 }));
  await t.init();
  try {
    const model = cube().finish();
    const faces = [...model.face.id].filter((id) => id > 0).sort((a, b) => a - b);
    assert.equal(faces.length, 6);
    const c = await t.countExpected({ data: new Uint8Array(model.buffer), linearDeflection: 0.1,
      angularDeflection: 0.5 });
    assert.deepEqual([...c.entityId].sort((a, b) => a - b), faces);
    assert.ok([...c.count].every((n) => n > 0), String([...c.count]));
  } finally {
    t.dispose();
  }
});
