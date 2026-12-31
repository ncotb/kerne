// corpus_checks/log-args.ts and the checks' `logs`: every committed log is made by a check that says its arguments,
// the README's Log column says the same, each check takes them as its defaults, and logDefaults and logEnv fill in a
// run's arguments and environment from the chosen log without overriding what's given.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { type CheckLogs, chosenLog, LOG_VAR, logDefaults, logEnv, logLine, UnknownLogError }
  from '../corpus_checks/log-args.ts';
import { logOf } from '../corpus_checks/round.ts';
import { checkHeader, IDLE_MS_DEFAULT, idleLine, idleMs, listPath, repoDir } from '../corpus_checks/corpus.ts';
import { buildsLine } from '../corpus_checks/run_as.ts';

const dir = path.join(import.meta.dirname, '../corpus_checks');
const committed = fs.readdirSync(dir).filter((f) => f.endsWith('.log')).map((f) => f.slice(0, -4)).sort();

/** Every script's `logs`, by check name (none for the modules that aren't checks). */
async function allLogs(): Promise<Map<string, CheckLogs>> {
  const out = new Map<string, CheckLogs>();
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.ts') && x !== 'runner-child.ts').sort()) {
    const m = (await import(pathToFileURL(path.join(dir, f)).href)) as { logs?: CheckLogs };
    if (m.logs) out.set(f.slice(0, -3), m.logs);
  }
  return out;
}

/**
 * The README's Log column by script: a cell of `line` for the check's own log, or of `name`: `line` entries joined
 * by <br>, each log's arguments as logLine writes them; an empty cell for none.
 */
function readmeLogs(): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  const lines = fs.readFileSync(path.join(dir, 'README.md'), 'utf8').split('\n');
  const header = lines.find((l) => l.startsWith('| Script |'))!.split('|').map((c) => c.trim());
  const col = header.indexOf('Log');
  assert.ok(col > 0, 'the table has a Log column');
  for (const l of lines) {
    const m = /^\| `([\w-]+)\.ts` \|/.exec(l);
    if (!m) continue;
    // (Cells split at the pipes not escaped: a code span's \| is a pipe in it.)
    const cells = l.split(/(?<!\\)\|/).map((c) => c.trim());
    assert.equal(cells.length, header.length, `${m[1]}: a cell for each column`);
    const cell = cells[col]!, logs = new Map<string, string>();
    if (cell) {
      for (const e of cell.split('<br>')) {
        const named = /^`([\w-]+)`: `([^`]*)`$/.exec(e.trim()), own = /^`([^`]*)`$/.exec(e.trim());
        assert.ok(named || own, `${m[1]}: a Log entry \`line\` or \`name\`: \`line\`: ${e}`);
        if (named) logs.set(named[1]!, named[2]!);
        else logs.set(m[1]!, own![1]!);
      }
    }
    out.set(m[1]!, logs);
  }
  return out;
}

test('logs: each committed log made by a check saying its arguments, each said log committed, round.ts finding '
  + 'its check', async () => {
  const all = await allLogs();
  const said = [...all.values()].flatMap((l) => Object.keys(l)).sort();
  assert.deepEqual(said, committed);
  for (const [check, logs] of all) {
    assert.ok(logs[check], `${check}'s own log among its logs`);
    for (const [name, log] of Object.entries(logs)) {
      assert.ok(log.args.length > 0, `${name}: arguments said`);
      assert.deepEqual((await logOf(name, dir)).check, check);
    }
  }
});

test('logs: the README\'s Log column says each check\'s logs and their arguments, nothing for the others',
  async () => {
  const all = await allLogs(), readme = readmeLogs();
  for (const [check, cell] of readme) {
    const want = new Map(Object.entries(all.get(check) ?? {}).map(([name, log]) => [name, logLine(log)]));
    assert.deepEqual(cell, want, `${check}'s Log cell`);
  }
  for (const check of all.keys()) assert.ok(readme.has(check), `${check} has a README row`);
});

test('logs: each check takes its log\'s arguments as its defaults (logDefaults first in its main)', async () => {
  for (const check of (await allLogs()).keys()) {
    const src = fs.readFileSync(path.join(dir, `${check}.ts`), 'utf8');
    const main = src.indexOf('if (import.meta.main) {\n');
    assert.ok(main > 0, `${check} runs its main only when run directly`);
    assert.ok(src.startsWith('  const argv = logDefaults(import.meta.filename, logs);\n', main + 24),
      `${check}: logDefaults first in its main`);
    assert.ok(!src.includes('process.argv'), `${check} reads its arguments through logDefaults`);
  }
});

const LOGS: CheckLogs = {
  c: { args: ['list.txt', '1000'], env: { A: '1', B: '2' } },
  c_more: { args: ['other.txt'], env: { C: '3' } },
};

test('logDefaults: the log\'s arguments past those given, its environment where unset; CORPUS_LOG chooses',
  () => {
  const env: NodeJS.ProcessEnv = { B: 'given' };
  assert.deepEqual(logDefaults('/x/c.ts', LOGS, ['node', 'c.ts'], env), ['list.txt', '1000']);
  assert.deepEqual(env, { A: '1', B: 'given' });
  assert.deepEqual(logDefaults('/x/c.ts', LOGS, ['node', 'c.ts', 'mine.txt'], {}), ['mine.txt', '1000']);
  assert.deepEqual(logDefaults('/x/c.ts', LOGS, ['node', 'c.ts', 'a', 'b', 'c'], {}), ['a', 'b', 'c']);
  const more: NodeJS.ProcessEnv = { [LOG_VAR]: 'c_more' };
  assert.deepEqual(logDefaults('/x/c.ts', LOGS, ['node', 'c.ts'], more), ['other.txt']);
  assert.deepEqual(more, { [LOG_VAR]: 'c_more', C: '3' });
});

test('logEnv: the environment\'s value, else the chosen log\'s, changing nothing', () => {
  const env: NodeJS.ProcessEnv = { B: 'given' };
  const get = logEnv('/x/c.ts', LOGS, env);
  assert.deepEqual([get('A'), get('B'), get('C')], ['1', 'given', undefined]);
  assert.deepEqual(env, { B: 'given' });
  assert.equal(logEnv('/x/c.ts', LOGS, { [LOG_VAR]: 'c_more' })('C'), '3');
});

test('chosenLog: a log the check doesn\'t make throws UnknownLogError with the check, the log and those it makes',
  () => {
  assert.deepEqual(chosenLog('/x/c.ts', LOGS, {}), ['c', LOGS.c]);
  assert.throws(() => chosenLog('/x/c.ts', LOGS, { [LOG_VAR]: 'c_less' }), (e) => e instanceof UnknownLogError
    && e.code === 'unknownLog' && e.check === 'c' && e.log === 'c_less' && e.known.join() === 'c,c_more');
  assert.throws(() => chosenLog('/x/d.ts', LOGS, {}), (e) => e instanceof UnknownLogError && e.log === 'd');
});

test('logLine: the environment, then the arguments', () => {
  assert.equal(logLine(LOGS.c!), 'A=1 B=2 list.txt 1000');
  assert.equal(logLine({ args: ['x'] }), 'x');
});

test('listPath: a list from the working directory where it is there, else from the repository\'s root', () => {
  const cwd = process.cwd();
  try {
    process.chdir(path.join(repoDir, 'corpus_checks'));
    assert.equal(listPath('README.md'), 'README.md');
    assert.equal(listPath('test_corpus/third_party.txt'), path.join(repoDir, 'test_corpus/third_party.txt'));
    assert.equal(listPath('/abs/list.txt'), '/abs/list.txt');
  } finally {
    process.chdir(cwd);
  }
});

test('idleMs and idleLine: the watchdog said whatever its value, unset told from set, a non-number refused', () => {
  assert.equal(idleMs({}), 5 * 60_000);
  assert.equal(IDLE_MS_DEFAULT, 5 * 60_000);
  assert.equal(idleMs({ IDLE_MS: '' }), 5 * 60_000);
  assert.equal(idleMs({ IDLE_MS: '0' }), 0);
  assert.equal(idleMs({ IDLE_MS: '1500' }), 1500);
  assert.throws(() => idleMs({ IDLE_MS: 'off' }));
  // (The builder's own test: its words.)
  assert.equal(idleLine({}), 'runner: IDLE_MS unset, the default 300000, a child silent 300 s on a file killed');
  assert.equal(idleLine({ IDLE_MS: '' }), idleLine({}));
  assert.equal(idleLine({ IDLE_MS: '300000' }), 'runner: IDLE_MS=300000, a child silent 300 s on a file killed');
  assert.equal(idleLine({ IDLE_MS: '0' }), 'runner: IDLE_MS=0, the watchdog off');
  assert.equal(idleLine({ IDLE_MS: '-1' }), 'runner: IDLE_MS=-1, the watchdog off');
  assert.equal(idleLine({ IDLE_MS: '1500' }), 'runner: IDLE_MS=1500, a child silent 1.5 s on a file killed');
});

test('checkHeader: the watchdog\'s line after the host\'s (none where the check has no runner), then the builds\' '
  + '(run_as.ts\'s, with the backends given), then extra', async () => {
  const saved = { idle: process.env.IDLE_MS, speed: process.env.HOST_SPEED, plant: process.env.PLANT };
  try {
    process.env.HOST_SPEED = '0';
    delete process.env.PLANT;
    delete process.env.IDLE_MS;
    const builds = await buildsLine(), kerne = await buildsLine(['tess-kerne']);
    assert.deepEqual((await checkHeader()).split('\n').slice(1), [idleLine({}), builds]);
    assert.deepEqual((await checkHeader('x')).split('\n').slice(1), [idleLine({}), builds, 'x']);
    assert.deepEqual((await checkHeader('x', { runner: false })).split('\n').slice(1), [builds, 'x']);
    assert.deepEqual((await checkHeader(undefined, { runner: false, backends: ['tess-kerne'] })).split('\n')
      .slice(1), [kerne]);
    process.env.IDLE_MS = '0';
    assert.deepEqual((await checkHeader('x')).split('\n').slice(1), [idleLine({ IDLE_MS: '0' }), builds, 'x']);
  } finally {
    for (const [k, v] of [['IDLE_MS', saved.idle], ['HOST_SPEED', saved.speed], ['PLANT', saved.plant]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('logs: a log whose entry sets IDLE_MS gets it from logDefaults, so its header says so; the others the default',
  async () => {
  const all = await allLogs();
  let off = 0;
  for (const [check, logs] of all) {
    for (const [name, log] of Object.entries(logs)) {
      const env: NodeJS.ProcessEnv = { [LOG_VAR]: name };
      logDefaults(path.join(dir, `${check}.ts`), logs, ['node', 'x'], env);
      const want = log.env?.IDLE_MS;
      assert.equal(idleLine(env), idleLine(want === undefined ? {} : { IDLE_MS: want }), `${check}: ${name}`);
      if (idleMs(env) === 0) off++;
    }
  }
  // (The logs made with the watchdog off: heal_again, named, heal_effect's two, oracle, classify, coverage's three,
  // manufacturing, smlib_occt, thin_survey, join_flips, kerne_models.)
  assert.equal(off, 14);
});

test('logs: a variable a check\'s log sets is read through logEnv, never process.env (a read at the module\'s top '
  + 'comes before main\'s logDefaults, so the log\'s value would be missed there)', async () => {
  let vars = 0;
  for (const [check, logs] of await allLogs()) {
    const src = fs.readFileSync(path.join(dir, `${check}.ts`), 'utf8');
    for (const v of new Set(Object.values(logs).flatMap((l) => Object.keys(l.env ?? {})))) {
      vars++;
      const read = new RegExp(`process\\.env(\\.${v}\\b|\\[['"]${v}['"]\\])`);
      assert.ok(!read.test(src), `${check}: ${v} read from process.env`);
    }
  }
  assert.ok(vars > 0);
});

test('logs: no log\'s environment holds an absolute path (the log would name the checkout it was made in)',
  async () => {
  for (const [check, logs] of await allLogs()) {
    for (const [name, log] of Object.entries(logs)) {
      for (const [k, v] of Object.entries(log.env ?? {})) {
        assert.ok(!path.isAbsolute(v), `${check}: ${name}'s ${k}`);
      }
    }
  }
});
