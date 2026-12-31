import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { inWorkerProcess, WORKER_PROCESS_MARK, workerProcessRss } from '../src/index.ts';

// Whether code runs in a kerne-workers worker process: its mark on the main thread only.

test('the mark on the main thread: a worker process, its memory the process\'s resident memory; without it, none',
  () => {
    const g = globalThis as Record<symbol, unknown>;
    assert.equal(WORKER_PROCESS_MARK, Symbol.for('@ncotb/kerne-workers process'));
    assert.deepEqual([inWorkerProcess(), workerProcessRss()], [false, 0]);
    g[WORKER_PROCESS_MARK] = true;
    try {
      assert.equal(inWorkerProcess(), true);
      const m = workerProcessRss(), rss = process.memoryUsage.rss();
      assert.ok(m > 0 && Math.abs(m - rss) < 2 ** 26, `${m} against ${rss}`);
      // (Only true counts.)
      g[WORKER_PROCESS_MARK] = 'yes';
      assert.deepEqual([inWorkerProcess(), workerProcessRss()], [false, 0]);
    } finally {
      delete g[WORKER_PROCESS_MARK];
    }
  });

test('a worker thread with the mark on its own global isn\'t a worker process: another thread shares the process',
  async () => {
    const url = new URL('../src/worker-process.ts', import.meta.url).href;
    const w = new Worker(`import { inWorkerProcess, WORKER_PROCESS_MARK, workerProcessRss } from '${url}';
      import { parentPort } from 'node:worker_threads';
      globalThis[WORKER_PROCESS_MARK] = true;
      parentPort.postMessage([inWorkerProcess(), workerProcessRss()]);`, { eval: true, type: 'module' } as never);
    const got = await new Promise((resolve, reject) => { w.once('message', resolve); w.once('error', reject); });
    await w.terminate();
    assert.deepEqual(got, [false, 0]);
  });
