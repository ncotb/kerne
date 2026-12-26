import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tagged, tagOf } from './models.ts';
import { coded, dispatchFirst, dispatchOrder, floatPositions, partFeed, type PartOrder, PoolError, type Scene,
  tessellateScene, type TessellationRequest, type TessellationResult, type Tessellator, workTimes }
  from '../src/index.ts';
import './geom-module.ts';

/** A fake backend's note (a neutral code). */
const note = (text: string) => coded('info', 'occt.printed', { text, charsLeftOut: 0 });

// Five brep parts (0, 1, 2, 4, 5; tags 0-4) and a mesh part (3).
function scene(): Scene {
  const brep = (i: number) => ({
    brep: { model: tagged(i) },
    name: `p${i}`, sources: [{ format: 'step', id: 100 + i }], properties: {},
    origin: [i, 0, 0] as [number, number, number],
  });
  return {
    unit: 'millimetre', components: [], roots: [], materials: [], layers: [], overrides: [], properties: {},
    diagnostics: [],
    parts: [brep(0), brep(1), brep(2),
      { name: 'm', sources: [], properties: {}, origin: [0, 0, 0] }, brep(3), brep(4)],
  } as unknown as Scene;
}
/** The scene's part index of a tag. */
const partOf = (tag: number) => (tag >= 3 ? tag + 1 : tag);

/** A backend taking `ms(tag)` a part, failing tag 2; `seen` the tags in the order asked; `check` run on each. */
function fake(ms: (tag: number) => number = () => 5, check?: (tag: number, req: TessellationRequest) => void) {
  const seen: number[] = [];
  const t = {
    seen,
    info: { name: 'fake', version: '1', license: 'x', formats: ['cad-brep' as const], supportsFaceIds: true,
      supportsEdges: false, supportsCurves: false },
    async init() {},
    dispose() {},
    holds: undefined as ((req: TessellationRequest) => Promise<boolean>) | undefined,
    async tessellate(req: TessellationRequest): Promise<TessellationResult> {
      const i = tagOf(req.data);
      seen.push(i);
      check?.(i, req);
      await new Promise((r) => setTimeout(r, ms(i)));
      if (i === 2) throw new Error('boom');
      return { origin: req.origin!, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        indices: new Uint32Array([0, 1, 2]), faces: [], splitOfBy: 'position', diagnostics: [note(`part ${i}`)] };
    },
  };
  return t satisfies Tessellator;
}
const D = { target: 'rendering' as const, linearDeflection: 0.254, angularDeflection: 0.5 };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
/** What a run left that must not depend on how the parts arrived. */
const outcome = (s: Scene, r: Awaited<ReturnType<typeof tessellateScene>>) => ({
  meshes: [...r.meshes.keys()], diagnostics: r.diagnostics,
  slots: s.parts.map((p) => (p.meshForRendering ? { ...p.meshForRendering,
    positions: [...floatPositions(p.meshForRendering)] } : undefined)) });

test('partFeed: the parts in the order pushed, then the end; a failure thrown to the reader; misuse throws',
  async () => {
  const f = partFeed();
  f.push(3);
  const got: number[] = [];
  const read = (async () => { for await (const i of f) got.push(i); })();
  await tick();
  f.push(1);
  f.push(3);
  f.end();
  await read;
  assert.deepEqual(got, [3, 1, 3]);
  assert.throws(() => f.push(2), TypeError);
  assert.throws(() => f.end(), TypeError);
  assert.throws(() => f[Symbol.asyncIterator](), TypeError);
  const g = partFeed();
  const seen: number[] = [];
  const reading = (async () => { for await (const i of g) seen.push(i); })();
  g.push(0);
  await tick();
  const broke = new Error('healing broke');
  g.fail(broke);
  await assert.rejects(reading, (e) => e === broke);
  assert.deepEqual(seen, [0]);
  // (A caller's bug.)
  assert.throws(() => g.fail(new Error('again')), TypeError);
});

test('dispatchFirst: taking the first of the parts waiting, again and again, is dispatchOrder', () => {
  let seed = 7;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  for (let n = 0; n < 200; n++) {
    const m = 1 + Math.floor(rand() * 9);
    const sizes = Array.from({ length: m }, () => Math.floor(rand() * 4));
    const held = Array.from({ length: m }, () => rand() < 0.4);
    for (const order of ['file', 'largest', 'cached'] as PartOrder[]) {
      const waiting = sizes.map((_, k) => k), taken: number[] = [];
      while (waiting.length) taken.push(waiting.splice(dispatchFirst(waiting, sizes, order, held), 1)[0]!);
      assert.deepEqual(taken, dispatchOrder(sizes, order, held), `${order} ${sizes} ${held}`);
    }
  }
});

test('tessellateScene with `ready`: no part before it\'s given, the rest at the end, duplicates and others ignored; '
  + 'the result as without it', async () => {
  const given = new Set<number>();
  let ended = false;
  const f = partFeed();
  const push = (i: number) => { given.add(i); f.push(i); };
  const t = fake(() => 5, (tag) => assert.ok(ended || given.has(partOf(tag)), `tag ${tag} before it was given`));
  const s = scene();
  const run = tessellateScene(s, t, { ...D, concurrency: 2, ready: f });
  await tick(10);
  assert.deepEqual(t.seen, []);
  push(5);
  await tick(10);
  push(3); // (a mesh part: not meshed)
  push(0);
  push(5);
  push(99);
  await tick(10);
  push(2);
  await tick(20);
  assert.deepEqual(t.seen, [4, 0, 2]);
  ended = true;
  f.end();
  const r = await run;
  assert.deepEqual(t.seen, [4, 0, 2, 1, 3]);
  const plain = scene();
  assert.deepEqual(outcome(s, r), outcome(plain, await tessellateScene(plain, fake(), { ...D, concurrency: 2 })));
});

for (const order of ['file', 'cached'] as PartOrder[]) {
  test(`tessellateScene with \`ready\`, order ${order}: the parts waiting go out in that order (held first)`,
    async () => {
    const t = fake((tag) => (tag === 0 ? 40 : 5));
    t.holds = async (req) => tagOf(req.data) === 3;
    const f = partFeed();
    const run = tessellateScene(scene(), t, { ...D, order, ready: f });
    f.push(0);
    await tick(10);
    for (const i of [1, 2, 4]) f.push(i);
    f.end();
    await run;
    assert.deepEqual(t.seen, order === 'cached' ? [0, 3, 1, 2, 4] : [0, 1, 2, 3, 4]);
  });
}

test('tessellateScene with `ready`: a feed that fails stops the dispatch, the part in flight finished, its error '
  + 'thrown, no level added', async () => {
  const t = fake(() => 30);
  const f = partFeed(), s = scene();
  const run = tessellateScene(s, t, { ...D, ready: f });
  f.push(0);
  f.push(1);
  await tick(5);
  const broke = new Error('healing broke');
  f.fail(broke);
  await assert.rejects(run, (e) => e === broke);
  assert.deepEqual(t.seen, [0]);
  assert.ok(s.parts.every((p) => !p.meshForRendering));
});

test('tessellateScene: a signal stops the dispatch, with or without `ready`; its reason thrown, no slot filled',
  async () => {
  for (const fed of [false, true]) {
    const t = fake(() => 10);
    const c = new AbortController(), s = scene(), f = partFeed(), stopped = new Error('stopped');
    const run = tessellateScene(s, t, { ...D, signal: c.signal, ...(fed ? { ready: f } : {}),
      onPart: () => c.abort(stopped) });
    if (fed) f.push(0);
    await assert.rejects(run, (e) => e === stopped);
    assert.deepEqual(t.seen, [0], `fed ${fed}`);
    assert.ok(s.parts.every((p) => !p.meshForRendering));
  }
  // A run stopped early leaves no time from an earlier one on the parts it didn't reach.
  const s = scene(), c2 = new AbortController();
  await tessellateScene(s, fake(), D);
  const x = new Error('x');
  await assert.rejects(tessellateScene(s, fake(), { ...D, signal: c2.signal, onPart: () => c2.abort(x) }),
    (e) => e === x);
  assert.deepEqual(s.parts.map((p) => !!p.work?.mesh), [true, false, false, false, false, false]);
  // (Aborted while waiting for the feed, nothing given.)
  const c = new AbortController(), t = fake();
  const run = tessellateScene(scene(), t, { ...D, signal: c.signal, ready: partFeed() });
  await tick(5);
  const stopped = new Error('stopped');
  c.abort(stopped);
  await assert.rejects(run, (e) => e === stopped);
  assert.deepEqual(t.seen, []);
});

test('tessellateScene: a pool disposed under it (a PoolError \'disposed\') stops it, not as a part\'s failure: with '
  + 'the signal aborted, its reason thrown, the part not told; without, the pool\'s error thrown', async () => {
  const disposed = new PoolError('KernePool: disposed', 'disposed'), stopped = new Error('stopped');
  for (const aborted of [true, false]) {
    const t = fake(), c = new AbortController(), told: number[] = [];
    const tessellate = t.tessellate.bind(t);
    t.tessellate = async (req) => {
      if (tagOf(req.data) !== 1) return tessellate(req);
      if (aborted) c.abort(stopped);
      throw disposed;
    };
    await assert.rejects(tessellateScene(scene(), t, { ...D, signal: c.signal, onPart: (i) => told.push(i) }),
      (e) => e === (aborted ? stopped : disposed));
    assert.deepEqual(told, [0], `aborted ${aborted}`);
  }
});

test('tessellateScene: each part\'s meshing time (Part.work.mesh), its jobs\' as its meter is told, else the call\'s; '
  + 'workTimes sums them', async (t) => {
  // (On a clock that moves only as the backends and tidier say: exact times, whatever the host's load. One part at a
  // time, so no part's span holds another's moves.)
  let clock = 50;
  t.mock.method(performance, 'now', () => clock);
  const here = scene();
  await tessellateScene(here, fake(() => 0, (tag) => { clock += 10 * (tag + 1); }), { ...D, concurrency: 1 });
  for (const tag of [0, 1, 3, 4]) {
    const w = here.parts[partOf(tag)]!.work!.mesh!;
    assert.equal(w.ms, 10 * (tag + 1), `${tag}`);
    assert.ok(w.startMs >= 50 && w.endMs === w.startMs + w.ms, `${tag}: ${JSON.stringify(w)}`);
  }
  // A backend elsewhere: its jobs told to the request's meter, waiting for them (30) not counted; this thread's time
  // on the result (the tidier's 2, told no meter) counted.
  const s = scene();
  await tessellateScene(s, fake(() => 0, (tag, req) => {
    assert.ok(req.meter);
    clock += 30;
    req.meter.add(1000 * (tag + 1), 1000 * (tag + 1) + 2);
    req.meter.add(1000 * (tag + 1) + 5, 1000 * (tag + 1) + 6);
  }), { ...D, concurrency: 1, tidier: async (tr) => { clock += 2; return { result: tr.result }; } });
  for (const tag of [0, 1, 3, 4]) {
    const w = s.parts[partOf(tag)]!.work!.mesh!;
    assert.equal(w.startMs, 1000 * (tag + 1));
    assert.equal(w.ms, 3 + 2, `${tag}`);
  }
  const w = workTimes(s, 0);
  assert.equal(w.meshed, 5);
  assert.equal(w.healed, 0);
  assert.equal(w.healShare, 0);
  assert.equal(w.meshMs, s.parts.reduce((n, p) => n + (p.work?.mesh?.ms ?? 0), 0));
  // Meshed again: the part's time this run's (a failed part's kept as one: its time was spent).
  assert.ok(s.parts[2]!.work!.mesh);
  clock = 9000;
  await tessellateScene(s, fake(() => 0, () => { clock += 7; }), { ...D, parts: [0] });
  assert.deepEqual(s.parts[0]!.work!.mesh, { startMs: 9000, endMs: 9007, ms: 7 });
  assert.equal(s.parts[1]!.work!.mesh!.startMs, 2000);
});

test('workTimes: the phases\' sums by part, healing\'s share, the wall time to the last end', () => {
  const s = scene();
  s.parts[0]!.work = { heal: { startMs: 10, endMs: 40, ms: 30 }, mesh: { startMs: 45, endMs: 55, ms: 10 } };
  s.parts[1]!.work = { heal: { startMs: 12, endMs: 72, ms: 60 } };
  s.parts[2]!.work = { mesh: { startMs: 60, endMs: 90, ms: 20 } };
  assert.deepEqual(workTimes(s, 5), { wallMs: 85, healMs: 90, meshMs: 30, healShare: 0.75, healed: 2, meshed: 2 });
  assert.deepEqual(workTimes(s, 5, [1]), { wallMs: 67, healMs: 60, meshMs: 0, healShare: 1, healed: 1, meshed: 0 });
  assert.deepEqual(workTimes(scene(), 5), { wallMs: 0, healMs: 0, meshMs: 0, healShare: 0, healed: 0, meshed: 0 });
});
