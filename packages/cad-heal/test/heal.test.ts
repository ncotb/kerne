import assert from 'node:assert/strict';
import test from 'node:test';
import { BrepBuilder, BrepFormatError, largestId, openBrep, validateBrep } from '../../cad-brep/src/index.ts';
import { box } from '../../cad-brep/test/models.ts';
import { fixesOn, HEAL_FIXES, type HealProgress, healPart, healScene, type HealSceneProgress, UnknownFixError }
  from '../src/index.ts';

test('fixesOn: every fix but the pcurveMissing ones, shortEdgeCollapse and cornerSplit by default, none with heal '
  + 'false, each one off by name, unknown names refused', () => {
  const byDefault = HEAL_FIXES.filter((f) => !f.startsWith('pcurveMissing') && f !== 'shortEdgeCollapse'
    && f !== 'cornerSplit');
  assert.deepEqual(fixesOn(), byDefault);
  assert.deepEqual(fixesOn({ heal: true }), byDefault);
  assert.deepEqual(fixesOn({ heal: false }), []);
  assert.deepEqual(fixesOn({ heal: false, fixes: { pcurveMissingOnFreeForm: true } }), []);
  for (const f of HEAL_FIXES) {
    const all = { pcurveMissingOnPlane: true, pcurveMissingOnElementary: true, pcurveMissingOnFreeForm: true,
      shortEdgeCollapse: true, sliverCollapse: true, cornerSplit: true };
    assert.deepEqual(fixesOn({ fixes: { ...all, [f]: false } }),
      HEAL_FIXES.filter((g) => g !== f), f);
  }
  assert.deepEqual(fixesOn({ fixes: { edgeTolerance: true } }), byDefault);
  assert.throws(() => fixesOn({ fixes: { noSuchFix: false } as never }),
    (e) => e instanceof UnknownFixError && e.fix === 'noSuchFix');
});

test('healPart gives a row without an id a fresh one, from firstFreshId where above: changed, though nothing else is',
  async () => {
  const geom = await (await import('@ncotb/cad-geom')).init();
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  box(b);
  const sound = b.finish();
  // (A control: the box itself needs nothing.)
  assert.equal((await healPart(sound, {}, geom)).changed, false);
  // Its first face's id cleared, as a model made otherwise than by the builder may have it.
  const d = openBrep(sound.buffer.slice(0));
  d.face.id[0] = 0;
  const r = await healPart(d, {}, geom);
  assert.equal(r.changed, true);
  assert.equal(r.model.face.id[0], largestId(d) + 1);
  assert.deepEqual(validateBrep(r.model).filter((x) => x.code === 'brep.noId'), []);
  assert.equal((await healPart(d, { firstFreshId: 5000 }, geom)).model.face.id[0], 5000);
});

test('healPart with heal false gives the model as it is', async () => {
  const b = new BrepBuilder();
  box(b);
  const d = b.finish();
  const r = await healPart(d, { heal: false });
  assert.equal(r.model, d);
  assert.equal(r.changed, false);
  assert.deepEqual(r.diagnostics, []);
});

test('progress: each part, each step, and every PROGRESS_EVERY coedges through the curves', async () => {
  const { PROGRESS_EVERY } = await import('../src/curves.ts');
  const { cylinderSide } = await import('./models.ts');
  const said: HealSceneProgress[] = [];
  const scene = { parts: [{ brep: { model: cylinderSide().finish() }, sources: [] }],
    diagnostics: [] } as unknown as import('@ncotb/cad-scene').Scene;
  await healScene(scene, { progress: (p) => said.push(p) }, await (await import('@ncotb/cad-geom')).init());
  const at: (HealProgress | undefined)[] = [undefined, { fix: 'strayPole' }, { fix: 'segmentJoin' },
    { fix: 'vertexSplit' }, { fix: 'looseSide' }, { fix: 'surfaceFace' }, { fix: 'edgeSew' }, { fix: 'poleClose' },
    { fix: 'poleEdgeDrop' },
    { fix: 'sliverCollapse' },
    { fix: 'finDrop' }, { fix: 'loopSense' }, { fix: 'lineOnVertices' },
    { fix: 'pcurveTight' }, { stage: 'ranges' }, { fix: 'coincidentEdges' }, { fix: 'trimOvershoot' },
    { fix: 'vertexOnEdge' }, { fix: 'flatPieceDrop' },
    { fix: 'loopSense', stage: 'faceBounds', flagged: false },
    { fix: 'orientShells' }, { fix: 'orientShells', stage: 'faces' },
    { fix: 'loopSense', stage: 'faceBounds', flagged: true }, { fix: 'orientShells', stage: 'shells' },
    { stage: 'judging' }, { stage: 'finishing' }];
  assert.deepEqual(said, at.map((a) => ({ part: 0, parts: 1, ...(a ? { at: a } : {}) })),
    `fewer than ${PROGRESS_EVERY} coedges: no coedge line`);
});

test('progress through a part of more than PROGRESS_EVERY coedges: a line every PROGRESS_EVERY, naming where',
  async () => {
  const { PROGRESS_EVERY } = await import('../src/curves.ts');
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  // Enough boxes for a few hundred coedges (24 each).
  for (let k = 0; k < Math.ceil(2.5 * PROGRESS_EVERY / 24); k++) box(b, [1, 2, 3], [3 * k, 0, 0], 100 * k);
  const said: HealProgress[] = [], d = b.finish(), nc = d.coedge.edge.length;
  await healPart(d, { progress: (p) => said.push(p) }, await (await import('@ncotb/cad-geom')).init());
  const lines = said.filter((p): p is Extract<HealProgress, { stage: 'curves' }> => p.stage === 'curves');
  assert.equal(lines.length, Math.floor(nc / PROGRESS_EVERY));
  // Each names a face (a row), one of its coedges (an id) and that coedge's edge (an id).
  const uses = (f: number) => {
    const out: [number, number][] = [];
    for (let l = d.face.firstLoop[f]!; l < d.face.firstLoop[f]! + d.face.loopCount[f]!; l++) {
      for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) {
        out.push([d.coedge.id[c]!, d.edge.id[d.coedge.edge[c]!]!]);
      }
    }
    return out;
  };
  lines.forEach((p, k) => {
    assert.deepEqual([p.done, p.total], [(k + 1) * PROGRESS_EVERY, nc]);
    assert.ok(uses(p.face).some(([c, e]) => c === p.coedge && e === p.edge), JSON.stringify(p));
  });
});

test('progress within the faces, shells and judging steps: at most every PROGRESS_MS, saying how far they are',
  async () => {
  const { PROGRESS_MS } = await import('../src/index.ts');
  const { cube } = await import('../../cad-brep/test/models.ts');
  const d = cube().finish(), said: HealProgress[] = [];
  const geom = await (await import('@ncotb/cad-geom')).init();
  // A clock that moves PROGRESS_MS at every reading: every face measured or asked for is past the last message.
  const real = performance.now;
  let t = 0;
  performance.now = () => (t += PROGRESS_MS);
  try {
    await healPart(d, { progress: (p) => said.push(p) }, geom);
  } finally {
    performance.now = real;
  }
  const within = (p: HealProgress) => 'done' in p && p.done !== undefined;
  const faces = said.filter((p) => p.stage === 'faces' && within(p));
  assert.deepEqual(faces, Array.from({ length: 6 }, (_, k) => ({ fix: 'orientShells', stage: 'faces', done: k,
    total: 6 })));
  const shells = said.filter((p) => p.stage === 'shells' && within(p));
  assert.ok(shells.length > 0);
  assert.deepEqual(shells[0], { fix: 'orientShells', stage: 'shells', done: 0 });
  // Each after its step's own, before the next step's.
  const at = (stage: string) => said.findIndex((p) => p.stage === stage && !within(p));
  assert.ok(at('faces') < said.indexOf(faces[0]!) && said.indexOf(faces[5]!) < at('shells'));
  assert.ok(at('shells') < said.indexOf(shells[0]!));
  // Judging the measures, a face at a time, after its own.
  const judging = said.filter((p) => p.stage === 'judging' && within(p));
  assert.deepEqual(judging, Array.from({ length: 6 }, (_, k) => ({ stage: 'judging', done: k, total: 6 })));
  assert.ok(at('judging') < said.indexOf(judging[0]!));
  // With the real clock a quick part sends none.
  const quick: HealProgress[] = [];
  await healPart(d, { progress: (p) => quick.push(p) }, geom);
  assert.deepEqual(quick.filter(within), []);
});

test('healScene with parts healing at once: diagnostics in the parts\' order however they finish, each part its own '
  + 'result, at most `concurrency` at a time', async () => {
  const { healTestScene } = await import('./scene.ts');
  const serial = healTestScene(), parallel = healTestScene();
  await healScene(serial);
  let running = 0, most = 0;
  await healScene(parallel, { concurrency: 3, healer: async (req, progress) => {
    most = Math.max(most, ++running);
    // The first part last.
    await new Promise((r) => setTimeout(r, req.source!.id === 100 ? 60 : 10));
    const r = await healPart(req.model, { ...req.options, progress }, undefined, req.source);
    running--;
    return r;
  } });
  assert.equal(most, 3);
  assert.deepEqual(parallel.diagnostics, serial.diagnostics);
  assert.ok(serial.diagnostics.length >= 3);
  for (const [i, p] of parallel.parts.entries()) {
    assert.deepEqual(new Uint8Array(p.brep!.model.buffer), new Uint8Array(serial.parts[i]!.brep!.model.buffer));
  }
});

for (const concurrency of [1, 3]) {
  test(`healScene, concurrency ${concurrency}, order 'largest': the parts healed largest model first (ties in file `
    + 'order), every model, analysis and diagnostic the same as in file order', async () => {
    const { healTestScene } = await import('./scene.ts');
    const file = healTestScene(), largest = healTestScene();
    const sizes = largest.parts.map((p) => p.brep!.model.buffer.byteLength);
    assert.ok(new Set(sizes).size > 1, `${sizes}`);
    const started: number[] = [];
    await healScene(file, { concurrency });
    await healScene(largest, { concurrency, order: 'largest', healer: async (req, progress) => {
      started.push(req.source!.id - 100);
      return healPart(req.model, { ...req.options, progress }, undefined, req.source);
    } });
    // (Each started no smaller than the one before, an equal one after it in file order.)
    assert.equal(started.length, sizes.length);
    for (let j = 1; j < started.length; j++) {
      const a = started[j - 1]!, b = started[j]!;
      assert.ok(sizes[a]! > sizes[b]! || (sizes[a] === sizes[b] && a < b), `${started} by ${sizes}`);
    }
    assert.notDeepEqual(started, sizes.map((_, k) => k));
    assert.deepEqual(largest.diagnostics, file.diagnostics);
    for (const [i, p] of largest.parts.entries()) {
      const q = file.parts[i]!.brep!;
      assert.deepEqual(new Uint8Array(p.brep!.model.buffer), new Uint8Array(q.model.buffer));
      assert.deepEqual(p.brep!.analysis && new Uint8Array(p.brep!.analysis.buffer),
        q.analysis && new Uint8Array(q.analysis.buffer));
    }
  });
}

test('healScene: a throw healing here propagates (a caller bug or a trap), unlike a healer elsewhere', async () => {
  const { healTestScene } = await import('./scene.ts');
  const scene = healTestScene();
  scene.parts[1]!.brep!.model = { ...scene.parts[1]!.brep!.model, buffer: new ArrayBuffer(3) };
  // (A buffer of 3 bytes, under any header: cad-geom's refusal.)
  await assert.rejects(healScene(scene), 
    (e) => e instanceof BrepFormatError && e.code === 'refused');
});

test('poolHealer: healJob in the pool by the module given, its progress passed, within HEAL_CPU_TIMEOUT_MS of CPU '
  + 'and HEAL_TIMEOUT_MS of wall time', async () => {
  const { HEAL_CPU_TIMEOUT_MS, HEAL_TIMEOUT_MS, poolHealer } = await import('../src/index.ts');
  const calls: unknown[][] = [];
  const said: HealProgress[] = [];
  const pool = { run: async <T>(...a: unknown[]) => {
    calls.push(a);
    (a[2] as { onProgress: (m: string, d: unknown) => void }).onProgress('the words', { fix: 'strayPole' });
    return 'healed' as T;
  } };
  const req = { model: {} as never, options: {} };
  assert.equal(await poolHealer(pool, 'the-module')(req, (m) => said.push(m)), 'healed');
  assert.deepEqual(calls[0]!.slice(0, 2), [{ module: 'the-module', export: 'healJob' }, req]);
  const opts = calls[0]![2] as { timeoutMs: number; cpuTimeoutMs: number };
  assert.deepEqual([opts.timeoutMs, opts.cpuTimeoutMs], [HEAL_TIMEOUT_MS, HEAL_CPU_TIMEOUT_MS]);
  assert.ok(HEAL_TIMEOUT_MS > HEAL_CPU_TIMEOUT_MS);
  assert.deepEqual(said, [{ fix: 'strayPole' }]);
});

test('healing time: healPart\'s wall ms, set on each part healScene heals (healMs), kept where its healing fails',
  async () => {
  const geom = await (await import('@ncotb/cad-geom')).init();
  const { cylinderSide } = await import('./models.ts');
  const t0 = performance.now(), r = await healPart(cylinderSide().finish(), {}, geom), t1 = performance.now();
  assert.ok(r.ms > 0 && r.ms <= t1 - t0, `${r.ms} within ${t1 - t0}`);
  // (Its early returns timed too: healing off.)
  assert.ok((await healPart(cylinderSide().finish(), { heal: false })).ms >= 0);
  const part = () => ({ brep: { model: cylinderSide().finish(), healMs: 7 }, sources: [] });
  const scene = { parts: [part(), part(), { sources: [] }], diagnostics: [] } as unknown as
    import('@ncotb/cad-scene').Scene;
  let n = 0;
  await healScene(scene, { healer: async (req) => {
    if (n++ === 1) throw new Error('worker died');
    return { model: req.model, changed: false, state: 'healed', diagnostics: [], ms: 42 };
  } });
  assert.deepEqual(scene.parts.map((p) => p.brep?.healMs), [42, 7, undefined]);
  // Healed here, healScene's own healPart: its time.
  const here = { parts: [part()], diagnostics: [] } as unknown as import('@ncotb/cad-scene').Scene;
  await healScene(here, {}, geom);
  assert.ok(here.parts[0]!.brep!.healMs! > 0 && here.parts[0]!.brep!.healMs !== 7);
});

test('healScene with parts: only the parts named heal and are told ready, the rest left as they are, healing on or off',
  async () => {
  const { healTestScene } = await import('./scene.ts');
  for (const heal of [true, false]) {
    const s = healTestScene();
    assert.ok(s.parts.length >= 3);
    const before = s.parts.map((p) => p.brep);
    const asked: number[] = [], ready: number[] = [];
    await healScene(s, { heal, parts: [2, 0], onReady: (i) => ready.push(i), healer: async (req, progress) => {
      asked.push(req.source!.id - 100);
      return healPart(req.model, { ...req.options, progress }, undefined, req.source);
    } });
    assert.deepEqual(asked.sort(), heal ? [0, 2] : [], `heal ${heal}`);
    assert.deepEqual(ready.sort(), [0, 2], `heal ${heal}`);
    for (let i = 1; i < s.parts.length; i++) {
      if (i !== 2) assert.deepEqual([s.parts[i]!.brep, s.parts[i]!.brep!.analysis], [before[i], undefined]);
    }
    if (heal) assert.ok(s.parts[0]!.brep!.analysis && s.parts[2]!.brep!.analysis);
  }
});
