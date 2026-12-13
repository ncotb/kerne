import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { PoolError, type PoolErrorCode, TARGETS, TessellationError, type TessellationRequest } from '@ncotb/cad-scene';
import { cpuReader, KernePool, type KernePoolOptions, spawnProcessWorker } from '../src/node.ts';

// The pool over child processes: what a crash in a worker does to the pool, which worker threads can't test (a
// worker thread's abort or segfault ends the test run).

const backend = { module: new URL('./fake-backend.ts', import.meta.url).href, export: 'FakeTessellator' };
const req = (...data: number[]): TessellationRequest => ({ target: TARGETS.rendering, format: 'step',
  data: new Uint8Array(data), rootId: 7, origin: [1, 2, 3], linearDeflection: 0.1, angularDeflection: 0.5 });
const pooled = (code: PoolErrorCode) => (e: unknown) => e instanceof PoolError && e.code === code;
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

for (const [what, mode] of [['an abort', 11], ['a segfault', 12], ['an exit', 5]] as const) {
  test(`${what} in a child fails its request as a lost worker; the pool replaces the child and goes on`, async () => {
    const { t, spawns } = await pool({ workers: 1 });
    try {
      const before = (await t.tessellate(req(0))).backend;
      await assert.rejects(t.tessellate(req(mode)), pooled('workerLost'));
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
