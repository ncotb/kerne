import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coded, type Diagnostic, PoolError, type Scene, type SourceId, workTimes } from '@ncotb/cad-scene';
import { HEAL_CPU_TIMEOUT_MS, HEAL_TIMEOUT_MS, type HealedPart, healScene, type PartHealer, poolHealer }
  from '../src/index.ts';
import { healTestScene } from './scene.ts';

/** The fake healers' note (a neutral code). */
const HEALED = coded('info', 'occt.printed', { text: 'healed', charsLeftOut: 0 });
/** A scene's diagnostics: a coded one's code, data and part, the fake healers' own by its part alone. */
const said = (s: Scene) => s.diagnostics.map((d) => (d.code !== HEALED.code ? [d.code, d.data, d.source?.id]
  : d.source?.id));

test('healScene: each part told ready once its model, analysis and time are set, in the order healed', async () => {
  const s = healTestScene(), ready: number[] = [];
  await healScene(s, { onReady: (i) => {
    const p = s.parts[i]!;
    assert.ok(p.brep!.analysis && p.work?.heal, `part ${i} told before it was healed`);
    ready.push(i);
  } });
  assert.deepEqual(ready, [0, 1, 2, 3]);
  // (Healed here: each part's time the call's, which holds healPart's own.)
  for (const p of s.parts) assert.ok(p.work!.heal!.ms >= p.brep!.healMs! - 1e-6);
});

test('healScene with healing off: every part told ready at once, healed before or not, none healed', async () => {
  const s = healTestScene(), ready: number[] = [];
  const healed = healTestScene();
  await healScene(healed);
  // (Part 1 healed before: it stays so, its model and analysis as they were.)
  const before = { ...healed.parts[1]!.brep! };
  s.parts[1]!.brep = { ...before };
  const models = s.parts.map((p) => p.brep?.model);
  await healScene(s, { heal: false, onReady: (i) => ready.push(i), progress: () => ready.push(-1) });
  assert.deepEqual(ready, [0, 1, 2, 3]);
  assert.deepEqual(s.parts.map((p) => p.brep?.model), models);
  assert.equal(s.parts[1]!.brep!.analysis, before.analysis);
});

test('healScene: a part whose healer elsewhere fails told ready too (as imported), its time kept', async () => {
  const s = healTestScene(), ready: number[] = [];
  const healer: PartHealer = async (req, _p, meter) => {
    meter?.add(100, 103);
    if (req.source?.id === 101) throw new Error('lost');
    return { model: req.model, changed: false, state: 'healed', diagnostics: [], ms: 3 };
  };
  await healScene(s, { healer, concurrency: 2, onReady: (i) => ready.push(i) });
  assert.deepEqual([...ready].sort(), [0, 1, 2, 3]);
  assert.deepEqual(s.parts[1]!.work!.heal, { startMs: 100, endMs: s.parts[1]!.work!.heal!.endMs, ms: 3 });
  assert.deepEqual(said(s), [['heal.failed', { error: 'lost', part: 1 }, 101]]);
});

test('healScene: each part\'s time its job\'s as its meter is told (not its wait), summed by workTimes', async (t) => {
  // (On a clock that moves only as the healers say: exact times, whatever the host's load.)
  let clock = 50;
  t.mock.method(performance, 'now', () => clock);
  const s = healTestScene();
  const healer: PartHealer = async (req, _p, meter) => {
    const k = req.source!.id - 100;
    clock += 15;
    meter!.add(5000 + 100 * k, 5000 + 100 * k + 7 * (k + 1));
    return { model: req.model, changed: false, state: 'healed', diagnostics: [], ms: 1 } satisfies HealedPart;
  };
  await healScene(s, { healer, concurrency: 1 });
  s.parts.forEach((p, k) => {
    assert.equal(p.work!.heal!.ms, 7 * (k + 1));
    assert.equal(p.work!.heal!.startMs, 5000 + 100 * k);
  });
  const w = workTimes(s, 0);
  assert.equal(w.healMs, 7 * (1 + 2 + 3 + 4));
  assert.equal(w.healed, 4);
  assert.equal(w.healShare, 1);
  // Healed again, its meter told nothing: this healing's times only, each the call's.
  clock = 1000;
  await healScene(s, { concurrency: 1, healer: async (req) => {
    clock += 4;
    return { model: req.model, changed: false, state: 'healed', diagnostics: [], ms: 1 };
  } });
  s.parts.forEach((p, k) => assert.deepEqual(p.work!.heal, { startMs: 1000 + 4 * k, endMs: 1004 + 4 * k, ms: 4 }));
});

test('healScene: a signal stops healing; the parts healed keep their models and diagnostics, its reason thrown',
  async () => {
  const s = healTestScene(), ready: number[] = [], c = new AbortController();
  const healer: PartHealer = async (req) => ({ model: req.model, changed: false, state: 'healed', ms: 1,
    diagnostics: [{ ...HEALED, source: req.source! }] });
  await assert.rejects(healScene(s, { healer, signal: c.signal, onReady: (i) => ready.push(i),
    onPart: () => c.abort(new Error('stopped')) }), /stopped/);
  assert.deepEqual(ready, [0]);
  assert.deepEqual(said(s), [100]);
  // (Healed before, stopped early again: no time left from the earlier healing on the parts it didn't reach.)
  const c2 = new AbortController(), reason = new Error('x');
  await healScene(s, { healer });
  await assert.rejects(healScene(s, { healer, signal: c2.signal, onPart: () => c2.abort(reason) }),
    (e) => e === reason);
  assert.deepEqual(s.parts.map((p) => !!p.work?.heal), [true, false, false, false]);
});

test('healScene: a pool disposed under healing (a PoolError \'disposed\') stops it, no part failed: with the signal '
  + 'aborted, its reason thrown; without, the pool\'s error. A time limit says itself and where healing was',
  async () => {
  const disposed = new PoolError('KernePool: disposed', 'disposed');
  const ok = (req: { model: HealedPart['model']; source?: SourceId }): HealedPart => ({ model: req.model,
    changed: false, state: 'healed', ms: 1, diagnostics: [{ ...HEALED, source: req.source! }] });
  for (const aborted of [true, false]) {
    const s = healTestScene(), c = new AbortController(), stopped = new Error('stopped');
    const healer: PartHealer = async (req) => {
      if (req.source!.id === 100) return ok(req);
      if (aborted) c.abort(stopped);
      throw disposed;
    };
    await assert.rejects(healScene(s, { healer, signal: c.signal }), (e) => e === (aborted ? stopped : disposed));
    assert.deepEqual(said(s), aborted ? [100] : []);
  }
  const s = healTestScene();
  await healScene(s, { healer: async (req) => {
    if (req.source!.id === 101) throw new PoolError('job healJob timed out after 9 ms of CPU time (last: step)',
      'cpuTimeout', { job: 'healJob', timeoutMs: 9, lastProgress: { message: 'step' } });
    if (req.source!.id === 102) throw new PoolError('job healJob timed out after 8 ms', 'timeout',
      { job: 'healJob', timeoutMs: 8 });
    return ok(req);
  } });
  assert.deepEqual(said(s), [100, ['heal.failed', { timeoutMs: 9, cpu: true, last: 'step', part: 1 }, 101],
    ['heal.failed', { timeoutMs: 8, cpu: false, part: 2 }, 102], 103]);
  // A job that threw: the pool's code, the job, and the code of what it threw where it had one.
  const t = healTestScene();
  await healScene(t, { healer: async (req) => {
    if (req.source!.id === 101) throw new PoolError('no module', 'jobFailed', { job: 'healJob',
      thrownCode: 'ERR_MODULE_NOT_FOUND' });
    if (req.source!.id === 102) throw new PoolError('lost', 'workerLost', { job: 'healJob' });
    return ok(req);
  } });
  assert.deepEqual(said(t), [100, ['heal.failed', { error: 'no module', pool: 'jobFailed', job: 'healJob',
    thrown: { code: 'ERR_MODULE_NOT_FOUND' }, part: 1 }, 101], ['heal.failed', { error: 'lost', pool: 'workerLost',
    job: 'healJob', part: 2 }, 102], 103]);
});

test('healScene: each part\'s diagnostics told as its healing ends, before it\'s ready: its share of the scene\'s, '
  + 'the same ones in order, though two parts share a source and one has none', async () => {
  const s = healTestScene(), events: string[] = [], told = new Map<number, readonly Diagnostic[]>();
  s.parts[3]!.sources = s.parts[2]!.sources;
  s.parts[0]!.sources = [];
  const before = s.diagnostics.length;
  // (Each part found by its model: its source can't say.)
  const healer: PartHealer = async (req) => {
    if (s.parts.findIndex((p) => p.brep?.model === req.model) === 1) {
      throw new PoolError('lost', 'workerLost', { job: 'healJob' });
    }
    return { model: req.model, changed: false, state: 'healed', ms: 1,
      diagnostics: [{ ...HEALED, ...(req.source ? { source: req.source } : {}) }, { ...HEALED }] };
  };
  await healScene(s, { healer, concurrency: 2, onReady: (i) => events.push(`ready ${i}`), onDiagnostics: (i, d) => {
    assert.ok(!told.has(i), `${i}`);
    told.set(i, d);
    events.push(`said ${i}`);
  } });
  assert.deepEqual([...told.keys()].sort(), [0, 1, 2, 3]);
  for (const i of [0, 1, 2, 3]) {
    const at = events.indexOf(`said ${i}`);
    assert.ok(at >= 0 && at < events.indexOf(`ready ${i}`), `${i}`);
  }
  assert.deepEqual(told.get(1)!.map((d) => [d.code, d.data]), [['heal.failed', { error: 'lost', pool: 'workerLost',
    job: 'healJob', part: 1 }]]);
  assert.deepEqual([0, 2, 3].map((i) => told.get(i)!.length), [2, 2, 2]);
  // Every diagnostic added told for one part; each part's share of them, in the scene's order, what was told for it.
  const added = s.diagnostics.slice(before);
  const owners = added.map((d) => [...told].flatMap(([i, ds]) => (ds.includes(d) ? [i] : [])));
  assert.ok(owners.every((o) => o.length === 1));
  assert.equal(added.length, 7);
  for (const [i, ds] of told) {
    const share = added.filter((_, j) => owners[j]![0] === i);
    assert.equal(share.length, ds.length, `${i}`);
    share.forEach((d, j) => assert.equal(d, ds[j], `${i}`));
  }
  // Healing off: none told.
  await healScene(healTestScene(), { heal: false, onDiagnostics: () => assert.fail('told') });
});

test('poolHealer: each part\'s job run with its meter, limits and progress', async () => {
  const asked: unknown[] = [];
  const pool = { run: async <T>(job: unknown, input: unknown, opts?: unknown) => {
    asked.push({ job, opts });
    return input as T;
  } };
  const meter = { add: () => {} }, told: unknown[] = [];
  await poolHealer(pool, 'm')({ model: healTestScene().parts[0]!.brep!.model, options: {} }, (p) => told.push(p),
    meter);
  const { onProgress, ...opts } = (asked[0] as { opts: { onProgress: (m: string, d: unknown) => void } }).opts;
  assert.deepEqual(asked, [{ job: { module: 'm', export: 'healJob' }, opts: { onProgress, ...opts } }]);
  assert.deepEqual(opts, { timeoutMs: HEAL_TIMEOUT_MS, cpuTimeoutMs: HEAL_CPU_TIMEOUT_MS, meter });
  // The job's data passed on, its words not.
  onProgress('the words', { fix: 'looseSide' });
  assert.deepEqual(told, [{ fix: 'looseSide' }]);
});
