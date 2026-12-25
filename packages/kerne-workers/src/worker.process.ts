// The child process entry: the same worker as worker.node.ts's, over the IPC channel of a forked process
// (`serialization: 'advanced'`, so typed arrays cross as they are, copied: nothing is transferred between processes).
// A helper thread writes the process's CPU time to fd 3 every CPU_REPORT_MS, as a Float64 in milliseconds: the pool
// reads a child's CPU time from those (node.ts's spawnProcessWorker), and the helper answers while the main thread is
// inside a long native call, where the IPC channel, the main thread's, can't.

import { Worker } from 'node:worker_threads';
import { WORKER_PROCESS_MARK } from '@ncotb/cad-scene';
import { serve } from './serve.ts';

/** How often the helper reports: a reading the pool takes is at most this old. */
const CPU_REPORT_MS = 50;

const helper = new Worker(`
  const fs = require('node:fs');
  const b = new Float64Array(1);
  const report = () => {
    const u = process.cpuUsage();
    b[0] = (u.user + u.system) / 1000;
    try { fs.writeSync(3, new Uint8Array(b.buffer)); } catch { process.exit(0); }
  };
  report();
  setInterval(report, ${CPU_REPORT_MS});`, { eval: true });
helper.unref();

// (Marks the process as a worker's own, its main thread one request at a time and its only other thread the helper,
// which writes to fd 3 alone: a native backend may then capture its library's printing to standard output and error,
// a process-wide redirect, during a call (kerne-occt's binding).)
(globalThis as Record<symbol, unknown>)[WORKER_PROCESS_MARK] = true;
serve({ post: (msg) => void process.send!(msg), onMessage: (cb) => void process.on('message', cb) });
