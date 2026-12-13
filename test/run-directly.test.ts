// Every corpus check, imported (as round.ts and test/log-args.test.ts import them to read `logs`), does no work: its
// main runs only when it's run directly (`import.meta.main`). Each is imported in a child process that traps what a
// main does first (writes to stdout or stderr, reading a corpus list, starting workers or children, exiting) and
// reports what was trapped; a check that writes its header when run directly is the corpus smoke run's to show.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const dir = path.join(import.meta.dirname, '../corpus_checks');
/** The modules that aren't checks: shared code and the runner's child, which serves its parent when imported. */
const notChecks = new Set(['corpus.ts', 'log-args.ts', 'mesh-cache.ts', 'runner-child.ts']);
const scripts = fs.readdirSync(dir).filter((f) => f.endsWith('.ts') && !notChecks.has(f)).sort();

/** What importing `file` did that a main does, each as `<kind>: <what>`, run in a child with those traps set. */
function sideEffectsOf(file: string): string[] {
  const child = `
    import fs from 'node:fs';
    import cp from 'node:child_process';
    import wt from 'node:worker_threads';
    import { syncBuiltinESMExports } from 'node:module';
    const seen = [], out = fs.writeSync.bind(fs, 1);
    const trap = (kind, what) => { seen.push(kind + ': ' + String(what).slice(0, 120)); };
    const refuse = (kind) => (...a) => { trap(kind, a[0]); throw new Error('trapped ' + kind); };
    process.stdout.write = (s) => { trap('stdout', s); return true; };
    process.stderr.write = (s) => { trap('stderr', s); return true; };
    process.exit = (c) => { trap('exit', c); throw new Error('trapped exit'); };
    for (const k of ['fork', 'spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync']) cp[k] = refuse(k);
    wt.Worker = class { constructor(f) { refuse('Worker')(f); } };
    const read = fs.readFileSync;
    fs.readFileSync = (p, ...a) => {
      if (/test_corpus|\\.txt$/.test(String(p))) refuse('readFileSync')(p);
      return read(p, ...a);
    };
    syncBuiltinESMExports();
    // (A trap's own throw is already seen.)
    const thrown = (kind) => (e) => { if (!String(e?.message).startsWith('trapped ')) trap(kind, e?.message ?? e); };
    process.on('unhandledRejection', thrown('rejection'));
    try { await import(${JSON.stringify(pathToFileURL(file).href)}); } catch (e) { thrown('throw')(e); }
    await new Promise((r) => setTimeout(r, 200));
    out(JSON.stringify(seen));
    process.reallyExit(0);
  `;
  const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', child],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60_000 });
  return JSON.parse(stdout) as string[];
}

test('every corpus check imported runs nothing of its main (import.meta.main)', () => {
  assert.ok(scripts.length > 40, 'the checks are found');
  const ran = scripts.map((f) => [f, sideEffectsOf(path.join(dir, f))] as const).filter(([, s]) => s.length);
  assert.deepEqual(ran, []);
});

test('the traps see a main that runs on import', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'run-directly-'));
  try {
    const cases: [string, string, string][] = [
      ['prints.ts', 'console.log("header");', 'stdout'],
      ['lists.ts', 'import fs from "node:fs"; fs.readFileSync("test_corpus/third_party.txt", "utf8");', 'readFileSync'],
      ['forks.ts', 'import { fork } from "node:child_process"; fork("x.ts");', 'fork'],
      ['workers.ts', 'import { Worker } from "node:worker_threads"; new Worker("x.ts");', 'Worker'],
      ['later.ts', 'setTimeout(() => process.stderr.write("progress"), 10);', 'stderr'],
      ['quiet.ts', 'if (import.meta.main) console.log("header");', ''],
    ];
    for (const [name, src, kind] of cases) {
      fs.writeFileSync(path.join(tmp, name), src + '\n');
      const kinds = sideEffectsOf(path.join(tmp, name)).map((s) => s.split(':')[0]);
      assert.deepEqual(kinds, kind ? [kind] : [], name);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
