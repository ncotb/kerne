// The browser check under a known load, to tell checks that pass or fail with the machine's load from those that don't
// (docs/plans/done/2026-12-13-load-independent-checks-plan.md; kerne-gui's dev notes): `load` threads spinning in this
// process while the browser check runs `runs` times, with ONLY= the checks named (else all), each run's results read
// from its RESULTS= file (whether each passed, as data: never its printed words); then per check its passes and
// failures, its median and slowest time, and the first failure's words.
//
//   node packages/kerne-gui/test/loaded.ts [--load <threads>] [--runs <k>] [--only <check>,...] [--build]
//
// --load defaults to the cores (os.availableParallelism()), 0 runs it idle (the control); --runs to 5; --build checks
// a build (BUILD=1). The browser check stops its own Chrome and server; an interrupt stops the run it's in.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { Worker } from 'node:worker_threads';
import { hostLine } from '../../../scripts/host.ts';

const { values: o } = parseArgs({ options: { load: { type: 'string' }, runs: { type: 'string' },
  only: { type: 'string' }, build: { type: 'boolean' } } });
const load = o.load === undefined ? os.availableParallelism() : Number(o.load);
const runs = o.runs === undefined ? 5 : Number(o.runs);
if (!(Number.isInteger(load) && load >= 0 && Number.isInteger(runs) && runs >= 1)) {
  throw new Error(`--load ${o.load} --runs ${o.runs}: whole numbers, --runs at least 1`);
}

const check = path.join(import.meta.dirname, 'browser-check.ts');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loaded-'));
type Result = { name: string; ok: boolean; ms: number; message?: string };
const tally = new Map<string, { pass: number; fail: number; ms: number[]; first?: string }>();

console.log(await hostLine());
console.log(`load ${load} threads, ${runs} runs${o.only ? `, only ${o.only}` : ''}${o.build ? ', a build' : ''}`);
// (Spinning from before the first run to after the last, so every run sees the same load.)
const spinners = Array.from({ length: load }, () => new Worker('for (;;) {}', { eval: true }));
let child: ReturnType<typeof spawn> | undefined;
process.on('SIGINT', () => { child?.kill('SIGINT'); });
try {
  for (let k = 0; k < runs; k++) {
    const file = path.join(dir, `run-${k}.json`);
    const env = { ...process.env, RESULTS: file, ...(o.only ? { ONLY: o.only } : {}), ...(o.build ? { BUILD: '1' }
      : {}) };
    const code = await new Promise<number | null>((resolve) => {
      child = spawn(process.execPath, [check], { env, stdio: ['ignore', 'ignore', 'inherit'] });
      child.on('exit', (c) => resolve(c));
    });
    if (!fs.existsSync(file)) {
      console.log(`run ${k + 1}: no results (exit ${code})`);
      continue;
    }
    const results = JSON.parse(fs.readFileSync(file, 'utf8')) as Result[];
    for (const r of results) {
      const t = tally.get(r.name) ?? { pass: 0, fail: 0, ms: [] };
      if (r.ok) t.pass++;
      else { t.fail++; t.first ??= r.message; }
      t.ms.push(r.ms);
      tally.set(r.name, t);
    }
    console.log(`run ${k + 1}: ${results.filter((r) => !r.ok).length} of ${results.length} failed`);
  }
} finally {
  await Promise.all(spinners.map((w) => w.terminate()));
  fs.rmSync(dir, { recursive: true, force: true });
}
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
for (const [name, t] of [...tally].sort(([, a], [, b]) => b.fail - a.fail)) {
  console.log(`${t.fail ? 'FLAKY' : 'ok   '} ${name}: ${t.pass} passed, ${t.fail} failed; median ${
    (median(t.ms) / 1000).toFixed(1)} s, slowest ${(Math.max(...t.ms) / 1000).toFixed(1)} s${t.first ? `; first: ${
    t.first.slice(0, 300)}` : ''}`);
}
