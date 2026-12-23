import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { openBrep } from '@ncotb/cad-brep';
import { AreaOracleError, hasCode, FallbackTessellator, MeshJudgeError, openEdges, openEdgesError, poolTidier,
  type Scene, type TessellationResult, tessellateScene, type Tessellator, type TidyOptions, type TidyStep,
  tidyResult } from '../../cad-scene/src/index.ts';
import { cube } from '../../cad-brep/test/models.ts';
import { PoolError, type PoolErrorCode, KernePool, PooledTessellator } from '../src/node.ts';

const module = new URL('../../cad-scene/src/index.ts', import.meta.url).href;
const DATA = new URL('../../cad-scene/test/data/', import.meta.url);

test('poolTidier: tidyJob in a pool\'s workers gives what tidyResult gives here, byte for byte (LMP1\'s 172427, '
  + 'its face from SMLib zipped, then joined, filled, oriented)', async () => {
  const name = 'zip-lmp1-172427-raw';
  const bytes = new Uint8Array(fs.readFileSync(new URL(`${name}.cbr`, DATA)));
  const d = openBrep(bytes.slice());
  const j = JSON.parse(fs.readFileSync(new URL(`${name}.json`, DATA), 'utf8'));
  const arr = <T>(s: string, A: new (b: ArrayBuffer) => T) => {
    const x = Buffer.from(s, 'base64');
    return new A(x.buffer.slice(x.byteOffset, x.byteOffset + x.byteLength));
  };
  const r0: TessellationResult = { origin: j.origin, faces: j.faces, edges: j.edges,
    positions: arr(j.positions, Float32Array), normals: arr(j.normals, Float32Array),
    indices: arr(j.indices, Uint32Array), edgePositions: arr(j.edgePositions, Float32Array),
      splitOfBy: 'position', diagnostics: [] };
  const r = { ...r0, diagnostics: [openEdgesError(openEdges(d, r0).open)] };
  const options: TidyOptions = { deflection: 0.1, zip: true, join: true, fill: true, fillTolerance: true,
    orient: true, taken: j.taken, healed: { backend: 'tess-kerne' } };
  const here = tidyResult(d, r, options);
  assert.ok(here.diagnostics.some((x) => hasCode(x, 'mesh.zipped') && x.data.edges.length > 0),
    JSON.stringify(here.diagnostics));
  const pool = new KernePool({ workers: 2 });
  await pool.init();
  try {
    const tidy = poolTidier(pool, module);
    const there = await tidy({ model: bytes.slice(), result: r, options });
    assert.deepEqual(there.result, here);
    assert.equal(there.joined, undefined);
    // A job the workers haven't: the tidier rejects, naming the tidying (the part then fails).
    await assert.rejects(poolTidier({ run: (job, input) => pool.run({ ...job, export: 'noSuchJob' }, input) },
      module)({ model: bytes.slice(), result: r, options }), (e: unknown) => e instanceof PoolError
      && e.code === 'jobFailed' && e.job === 'noSuchJob'
      && JSON.stringify(e.tidySteps) === JSON.stringify(['zip', 'join', 'fill', 'orient']));
  } finally {
    pool.dispose();
  }
});

test('poolTidier under the pool\'s limits: a tidy that never ends stopped at its CPU limit, the part failed with an '
  + 'error naming the tidying (tessellateScene\'s own, and the fallback\'s), never tidied on this thread; the pool '
  + 'tidies the next', async () => {
  const d = cube().finish();
  const scene = (): Scene => ({ unit: 'millimetre', components: [], roots: [], materials: [], layers: [],
    overrides: [], properties: {}, diagnostics: [], parts: [{ name: 'p', sources: [{ format: 'step', id: 7 }],
      properties: {}, origin: [0, 0, 0], brep: { model: d } }] });
  const pool = new KernePool({ backend: { module: new URL('./quads-backend.ts', import.meta.url).href,
    export: 'QuadsTessellator' }, workers: 1, cpuTimeoutMs: 200, cpuPollMs: 50, timeoutMs: 20_000 });
  const tess = new PooledTessellator(pool);
  await pool.init();
  try {
    const slow = poolTidier(pool, new URL('./slow-tidy.ts', import.meta.url).href);
    const D = { target: 'rendering' as const, linearDeflection: 0.1 };
    const own = scene(), r = await tessellateScene(own, tess, { ...D, tidier: slow });
    // (The tidy's CPU limit, and its steps, as data: the message is made from them, never read. tessellateScene's
    // own tidy gives edges their ids; the fallback's, before a composite is made, doesn't.)
    const failed = (ds: typeof r.diagnostics) => ds.map(({ severity, code, source, data }) => {
      const { error: _, ...rest } = data as { error: string };
      return { severity, code, source, data: rest };
    });
    const timedOut = (tidySteps: TidyStep[]) => [{ severity: 'error', code: 'tessellation.failed',
      source: { format: 'step', id: 7 }, data: { errorCode: 'cpuTimeout', timeoutMs: 200, tidySteps } }];
    assert.deepEqual(failed(r.diagnostics), timedOut(['join', 'fill', 'orient', 'edgeIds']));
    assert.deepEqual([r.meshes.size, own.parts[0]!.meshForRendering], [0, undefined]);
    // (The fallback's tidy of the primary's result times out first: the part fails, the fallback not asked.)
    let asked = 0;
    const counted: Tessellator = { ...tess, info: tess.info, init: async () => {}, dispose: () => {},
      holds: async () => false, tessellate: (q, p) => { asked++; return tess.tessellate(q, p); } };
    const fb = scene();
    const f = await tessellateScene(fb, new FallbackTessellator(tess, counted, { tidier: slow }), D);
    assert.deepEqual(failed(f.diagnostics), timedOut(['join', 'fill', 'orient']));
    assert.deepEqual([f.meshes.size, fb.parts[0]!.meshForRendering, asked], [0, undefined, 0]);
    // The pool's next tidy, cad-scene's: the part meshed, as without a tidier.
    const ok = scene(), plain = scene();
    await tessellateScene(ok, tess, { ...D, tidier: poolTidier(pool, module) });
    await tessellateScene(plain, tess, D);
    assert.ok(plain.parts[0]!.meshForRendering);
    assert.deepEqual(ok.parts[0]!.meshForRendering, plain.parts[0]!.meshForRendering);
  } finally {
    pool.dispose();
  }
});

test('poolTidier: each tidy run with the pool\'s limits and the meter; the pool\'s errors named by the tidying\'s '
  + 'steps', async () => {
  const asked: unknown[] = [];
  let fail: Error | undefined;
  const runner = (limits: { timeoutMs?: number; cpuTimeoutMs?: number }) => ({ ...limits,
    run: async <T>(job: unknown, _input: unknown, opts?: unknown) => {
      asked.push({ job, opts });
      if (fail) throw fail;
      return { result: 'r' } as T;
    } });
  const meter = { add: () => {} };
  const options: TidyOptions = { deflection: 0.1, zip: true, join: true, fill: false, fillTolerance: true,
    orient: true };
  const req = { model: new Uint8Array(0), result: {} as TessellationResult, options };
  await poolTidier(runner({ timeoutMs: 600_000, cpuTimeoutMs: 900_000 }), 'm')(req, meter);
  await poolTidier(runner({ timeoutMs: 0, cpuTimeoutMs: 0 }), 'm')(req);
  assert.deepEqual(asked, [{ job: { module: 'm', export: 'tidyJob' }, opts: { meter, timeoutMs: 600_000,
    cpuTimeoutMs: 900_000 } }, { job: { module: 'm', export: 'tidyJob' }, opts: {} }]);
  // The pool's errors: their code and fields kept, their messages naming the tidying's steps; anything else thrown
  // a 'jobFailed'.
  const t = poolTidier(runner({}), 'm');
  // (poolTidier builds these messages: its own test pins their words; the steps are data too.)
  const is = (code: PoolErrorCode, message: string, timeoutMs?: number,
    steps: TidyStep[] = ['join', 'orient']) => (e: unknown) => {
    assert.ok(e instanceof PoolError);
    assert.deepEqual([e.code, e.message, e.timeoutMs, e.lastProgress, e.tidySteps], [code, message, timeoutMs,
      timeoutMs === undefined ? undefined : { message: 'x' }, steps]);
    return true;
  };
  const at = { job: 'tidyJob', lastProgress: { message: 'x' } };
  fail = new PoolError('job tidyJob timed out after 5 ms (last: x)', 'timeout', { ...at, timeoutMs: 5 });
  await assert.rejects(t(req), is('timeout', 'tidying (join, orient) timed out after 5 ms (last: x)', 5));
  fail = new PoolError('job tidyJob timed out after 7 ms of CPU time (last: x)', 'cpuTimeout', { ...at, timeoutMs: 7 });
  await assert.rejects(t(req), is('cpuTimeout', 'tidying (join, orient) timed out after 7 ms of CPU time (last: x)',
    7));
  fail = new PoolError('KernePool: disposed', 'disposed');
  await assert.rejects(t(req), is('disposed', 'tidying (join, orient) failed: KernePool: disposed'));
  fail = new PoolError('worker failed: gone', 'workerLost');
  await assert.rejects(t({ ...req, options: { ...options, taken: [3], report: true },
    compose: { with: req.result, faces: [3] } }),
  is('workerLost', 'tidying (compose, zip, join, orient, report) failed: worker failed: gone', undefined,
    ['compose', 'zip', 'join', 'orient', 'report']));
  fail = new Error('not the pool\'s');
  await assert.rejects(t(req), is('jobFailed', 'tidying (join, orient) failed: not the pool\'s'));
  // A thrown code kept; a MeshJudgeError or AreaOracleError (the pool's rethrown) passed on as itself.
  fail = new PoolError('x', 'jobFailed', { job: 'tidyJob', thrownCode: 'someCode' });
  await assert.rejects(t(req), (e: unknown) => e instanceof PoolError && e.code === 'jobFailed'
    && e.thrownCode === 'someCode');
  for (const thrown of [new MeshJudgeError('noMeshJudge'), new AreaOracleError('noAreaOracle')]) {
    fail = thrown;
    await assert.rejects(t(req), (e: unknown) => e === thrown);
  }
});
