import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FallbackTessellator, hasCode, PoolError, type PoolErrorCode, TARGETS, TessellationError,
  type TessellationProgress, type TessellationRequest } from '@ncotb/cad-scene';
import { NATIVE_BINDING } from './native-fault-backend.ts';
import { cpuReader, KernePool, type KernePoolOptions, type NodePoolOptions, PROCESS_MEMORY_LIMIT, spawnNodeWorker,
  spawnProcessWorker } from '../src/node.ts';

// The pool over child processes: what a crash in a worker does to the pool, which worker threads can't test (a
// worker thread's abort or segfault ends the test run).

const backend = { module: new URL('./fake-backend.ts', import.meta.url).href, export: 'FakeTessellator' };
const req = (...data: number[]): TessellationRequest => ({ target: TARGETS.rendering, format: 'step',
  data: new Uint8Array(data), rootId: 7, origin: [1, 2, 3], linearDeflection: 0.1, angularDeflection: 0.5 });
const pooled = (code: PoolErrorCode, and: (e: PoolError) => boolean = () => true) => (e: unknown) =>
  e instanceof PoolError && e.code === code && and(e);
const parts = (code: TessellationError['code']) => (e: unknown) => e instanceof TessellationError && e.code === code;

async function pool(opts: Pick<KernePoolOptions, 'workers' | 'timeoutMs' | 'cpuTimeoutMs' | 'cpuPollMs'> = {}) {
  let spawns = 0;
  const t = new KernePool({ ...opts, backend, spawn: () => { spawns++; return spawnProcessWorker(); } });
  await t.init();
  return { t, spawns: () => spawns };
}

test('a child process gives results whole, with their typed arrays, and the backend info', async () => {
  const { t } = await pool({ workers: 2 });
  try {
    assert.equal(t.info.name, 'fake');
    const rs = await Promise.all([1, 2, 3].map(() => t.tessellate(req(4, 5))));
    for (const r of rs) {
      assert.ok(r.positions instanceof Float32Array);
      assert.deepEqual([...r.positions], [0, 0, 0, 1, 0, 0, 0, 1, 0]);
      assert.ok(r.indices instanceof Uint32Array);
      assert.deepEqual([...r.indices], [0, 1, 2]);
      assert.deepEqual(r.origin, [1, 2, 3]);
      assert.deepEqual(r.faces, [{ entityId: 7, start: 0, count: 3 }]);
    }
  } finally {
    t.dispose();
  }
});

const crashes: [string, number, { signal?: string; exitCode?: number }][] = [['an abort', 11, { signal: 'SIGABRT' }],
  ['a segfault', 12, { signal: 'SIGSEGV' }], ['an exit', 5, { exitCode: 3 }]];
for (const [what, mode, exit] of crashes) {
  test(`${what} in a child fails its request as a lost worker, with its signal or exit code; the pool replaces the `
    + 'child and goes on', async () => {
    const { t, spawns } = await pool({ workers: 1 });
    try {
      const before = (await t.tessellate(req(0))).backend;
      await assert.rejects(t.tessellate(req(mode)), pooled('workerLost',
        (e) => e.signal === exit.signal && e.exitCode === exit.exitCode));
      const after = (await t.tessellate(req(0))).backend;
      assert.notEqual(after, before);
      assert.equal(spawns(), 2);
    } finally {
      t.dispose();
    }
  });
}

test('a trap in a child is the part\'s, as on a worker thread', async () => {
  const { t } = await pool({ workers: 1 });
  try {
    await assert.rejects(t.tessellate(req(2)), parts('trap'));
    assert.equal((await t.tessellate(req(0))).positions.length, 9);
  } finally {
    t.dispose();
  }
});

test('a child that hangs is killed at the time limit, even handling SIGTERM, and the pool goes on', async () => {
  const { t, spawns } = await pool({ workers: 1, timeoutMs: 300 });
  let pid = 0;
  try {
    await assert.rejects(t.tessellate(req(1)), parts('timeout'));
    // (13 handles SIGTERM, as a backend may: only SIGKILL stops it. Its process must be gone, not only dropped.)
    await assert.rejects(t.tessellate(req(13), (p) => { pid = p.faceId ?? 0; }), parts('timeout'));
    assert.ok(pid > 0);
    assert.equal((await t.tessellate(req(0))).positions.length, 9);
    assert.equal(spawns(), 3);
    let alive = true;
    for (let i = 0; i < 100 && alive; i++) {
      try { process.kill(pid, 0); await new Promise((r) => setTimeout(r, 20)); } catch { alive = false; }
    }
    assert.equal(alive, false);
  } finally {
    t.dispose();
    try { if (pid) process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
  }
});

test("idle children don't keep Node running when the pool isn't disposed, with a file or with node -e", () => {
  const script = `
    import { KernePool, spawnProcessWorker } from ${JSON.stringify(new URL('../src/node.ts', import.meta.url).href)};
    const t = new KernePool({ backend: ${JSON.stringify(backend)}, workers: 2, spawn: spawnProcessWorker });
    await t.init();
    const req = { format: 'step', data: new Uint8Array([0]), linearDeflection: 0.1, angularDeflection: 0.5 };
    await Promise.all([t.tessellate(req), t.tessellate(req)]);
    console.log('done');`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerne-workers-'));
  const file = path.join(dir, 'undisposed.mjs');
  fs.writeFileSync(file, script);
  try {
    for (const args of [['--no-deprecation', file], ['--no-deprecation', '--input-type=module', '-e', script]]) {
      const out = execFileSync(process.execPath, args, { timeout: 20_000, encoding: 'utf8' });
      assert.equal(out.trim(), 'done', args[1]);
    }
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('a child busy without reporting progress is killed at its CPU limit, read from its helper thread', async () => {
  // (The wall-time limit only a backstop: past it, the code is 'timeout', not 'cpuTimeout'.)
  const { t, spawns } = await pool({ workers: 1, timeoutMs: 5000, cpuTimeoutMs: 300, cpuPollMs: 50 });
  try {
    // (Mode 1 spins and never reports, so only the poll can stop it; mode 10 waits 600 ms on little CPU.)
    await assert.rejects(t.tessellate(req(1)), (e) => parts('cpuTimeout')(e)
      && (e as TessellationError).timeoutMs === 300);
    assert.equal((await t.tessellate(req(10, 60))).positions.length, 9);
    assert.equal(spawns(), 2);
  } finally {
    t.dispose();
  }
});

test('cpuReader: the latest whole reading of each chunk, a reading split across chunks joined', () => {
  const bytes = new Uint8Array(new Float64Array([1.5, 2.5, 3.5, 4.5]).buffer);
  const read = cpuReader();
  // (Two readings and half: the second; the rest of the third and the fourth: the fourth; then a lone byte.)
  assert.equal(read(bytes.subarray(0, 20)), 2.5);
  assert.equal(read(bytes.subarray(20, 22)), undefined);
  assert.equal(read(bytes.subarray(22, 32)), 4.5);
  assert.equal(read(new Uint8Array([0])), undefined);
});

test('a crash in a child fails the part with the signal in its data, and the fallback meshes it',
  async () => {
    const { t: a } = await pool({ workers: 1 });
    // (A fallback in this thread: the fake's crash modes would end the test run on a worker thread.)
    const meshed = { origin: [0, 0, 0] as [number, number, number], positions: new Float32Array(9),
      indices: new Uint32Array([0, 1, 2]), faces: [{ entityId: 7, start: 0, count: 3 }], diagnostics: [],
      splitOfBy: 'position' as const };
    const b = { info: { ...a.info, name: 'second' }, init: async () => {}, dispose: () => {},
      tessellate: async () => structuredClone(meshed) };
    try {
      const r = await new FallbackTessellator(a, b).tessellate(req(12));
      assert.equal(r.indices.length, 3);
      const [d] = r.diagnostics;
      assert.ok(r.diagnostics.length === 1 && hasCode(d!, 'fallback.part'), JSON.stringify(r.diagnostics));
      assert.deepEqual(d.data.problems?.map((p) => p.kind === 'threw' ? [p.errorCode, p.signal, p.exitCode] : p.kind),
        [['workerLost', 'SIGSEGV', undefined]]);
    } finally {
      a.dispose();
    }
  });

const nativeBackend = { module: new URL('./native-fault-backend.ts', import.meta.url).href,
  export: 'NativeFaultTessellator' };
const notBuilt = 'tess-kerne\'s native binding not built (run packages/tess-kerne/build.sh native)';
/** Whether process `pid` is gone, waiting up to 2 s for it. */
async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 100; i++) {
    try { process.kill(pid, 0); } catch { return true; }
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
}

test('real native faults in a child: a segfault and an abort fail the request with their signals; a spin in native '
  + 'code is stopped at the time limit and at the CPU limit, its process gone', async (t) => {
  if (!fs.existsSync(NATIVE_BINDING)) return t.skip(notBuilt);
  const p = new KernePool({ backend: nativeBackend, workers: 1, spawn: spawnProcessWorker, timeoutMs: 400 });
  const q = new KernePool({ backend: nativeBackend, workers: 1, spawn: spawnProcessWorker, timeoutMs: 20_000,
    cpuTimeoutMs: 400, cpuPollMs: 50 });
  const pids: number[] = [];
  const pidOf = (r: TessellationProgress) => { if (r.faceId) pids.push(r.faceId); };
  try {
    await p.init();
    await q.init();
    await assert.rejects(p.tessellate(req(0), pidOf), pooled('workerLost', (e) => e.signal === 'SIGSEGV'));
    await assert.rejects(p.tessellate(req(1), pidOf), pooled('workerLost', (e) => e.signal === 'SIGABRT'));
    // (50 x 100 ms of native spinning, far past either limit.)
    await assert.rejects(p.tessellate(req(2, 50), pidOf), parts('timeout'));
    await assert.rejects(q.tessellate(req(2, 50), pidOf), parts('cpuTimeout'));
    assert.equal(pids.length, 4);
    for (const pid of pids) assert.ok(await gone(pid), `process ${pid}`);
  } finally {
    p.dispose();
    q.dispose();
    for (const pid of pids) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
  }
});

test("isolation: 'auto' asks the backend's module, 'thread' and 'process' are as said, a caller's spawn is its own",
  async () => {
    const segfaults = async (t: KernePool) => {
      await assert.rejects(t.tessellate(req(12)), pooled('workerLost', (e) => e.signal === 'SIGSEGV'));
    };
    const made: KernePool[] = [];
    const start = async (o: NodePoolOptions) => {
      const t = new KernePool({ workers: 1, ...o });
      made.push(t);
      assert.equal(t.isolation, o.spawn || (o.isolation ?? 'auto') === 'auto' ? undefined : o.isolation);
      await t.init();
      return t;
    };
    try {
      const asked = await start({ backend: { ...backend, options: { isolate: 'process' } } });
      assert.equal(asked.isolation, 'process');
      // (A child's crash fails its request; on a thread it would end this test run.)
      await segfaults(asked);
      assert.equal((await start({ backend })).isolation, 'thread');
      assert.equal((await start({ backend: { ...backend, options: { isolate: 'process' } }, isolation: 'thread' }))
        .isolation, 'thread');
      await segfaults(await start({ backend, isolation: 'process' }));
      assert.equal((await start({ backend: { ...backend, options: { isolate: 'process' } },
        spawn: spawnNodeWorker })).isolation, undefined);
      // (No backend: a pool for jobs, on threads.)
      assert.equal((await start({})).isolation, 'thread');
    } finally {
      for (const t of made) t.dispose();
    }
  });

test('a worker process past its memory limit is recycled after a job too, and after a failed part whatever its '
  + 'memory; under the limit a job keeps it', async () => {
  const job = { module: backend.module, export: 'fakeJob' };
  const rss = { ...backend, options: { rss: true } };
  // (Each job's output names its worker's instance of the job module, each result its backend's: new, a new worker.)
  const jobs = async (limit: number) => {
    const t = new KernePool({ workers: 1, backend: rss, isolation: 'process', maxProcessMemoryBytes: limit });
    try {
      await t.init();
      const out: string[] = [];
      for (let k = 0; k < 3; k++) out.push((await t.run(job, { mode: 'echo' }) as { instance: string }).instance);
      return new Set(out).size;
    } finally {
      t.dispose();
    }
  };
  // A process's resident memory is past 1 byte after every job: a new worker each time; under 1 TiB, one throughout.
  assert.equal(await jobs(1), 3);
  assert.equal(await jobs(2 ** 40), 1);
  // A part that fails (its own time limit, mode 7) replaces the worker though its memory is far under the limit.
  const t = new KernePool({ workers: 1, backend: rss, isolation: 'process', maxProcessMemoryBytes: 2 ** 40 });
  try {
    await t.init();
    const a = (await t.tessellate(req(0))).backend;
    await assert.rejects(t.tessellate(req(7)), parts('timeout'));
    const b = (await t.tessellate(req(0))).backend, c = (await t.tessellate(req(0))).backend;
    assert.notEqual(a, b);
    assert.equal(b, c);
  } finally {
    t.dispose();
  }
});

test('a worker process is recycled once its backend reports more than maxProcessMemoryBytes (its resident memory, '
  + 'natively), not by maxMemoryBytes; on a thread the same backend reports none', async () => {
  const rss = { ...backend, options: { rss: true } };
  // (Each result names its backend instance: a new one, a new worker.)
  const instances = async (o: NodePoolOptions) => {
    const t = new KernePool({ workers: 1, ...o });
    try {
      await t.init();
      const out: string[] = [];
      for (let k = 0; k < 3; k++) out.push((await t.tessellate(req(0))).backend!);
      return new Set(out).size;
    } finally {
      t.dispose();
    }
  };
  // A process's memory is past 1 byte after every part: a new worker each time.
  assert.equal(await instances({ backend: rss, isolation: 'process', maxProcessMemoryBytes: 1 }), 3);
  // Past maxMemoryBytes but under the process limit: kept.
  assert.equal(await instances({ backend: rss, isolation: 'process', maxMemoryBytes: 1,
    maxProcessMemoryBytes: 2 ** 40 }), 1);
  // The default, 1 GiB: a worker process said to hold 255 MiB more after each part (its resident memory well under
  // 250 MiB) is kept after three, replaced after the fourth.
  assert.equal(PROCESS_MEMORY_LIMIT, 2 ** 30);
  const t4 = new KernePool({ workers: 1, backend: rss, isolation: 'process', maxMemoryBytes: 1 });
  try {
    await t4.init();
    const seen: string[] = [];
    for (let k = 0; k < 5; k++) seen.push((await t4.tessellate(req(3, 255))).backend!);
    assert.deepEqual(seen.map((s) => seen.indexOf(s)), [0, 0, 0, 0, 4]);
  } finally {
    t4.dispose();
  }
  // On a thread, workerProcessRss is 0, so even maxMemoryBytes 1 keeps it; the process limit isn't a thread's.
  assert.equal(await instances({ backend: rss, isolation: 'thread', maxMemoryBytes: 1, maxProcessMemoryBytes: 1 }), 1);
  // The fake's own memory on a thread still recycles by maxMemoryBytes.
  const t = new KernePool({ workers: 1, backend, isolation: 'thread', maxMemoryBytes: 2 ** 20 });
  try {
    await t.init();
    const a = (await t.tessellate(req(3, 2))).backend, b = (await t.tessellate(req(0))).backend;
    assert.notEqual(a, b);
  } finally {
    t.dispose();
  }
});
