import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TessellatorInfo } from '../src/tessellator.ts';
import { cube } from '../../cad-brep/test/models.ts';
import { quads, withPoint } from './meshes.ts';
import { areaOracle, coded, composeResults, failedError, FallbackTessellator, hasCode, judgeResult, type MeshProblem,
  openEdgesError, openEdgesMessage, oracleAreas, oracleMeasures, PoolError, type Scene, setAreaOracle,
  setDeviationJudge, tessellateScene, type TessellationRequest, type TessellationResult, type Tessellator,
  TS_AREA_ORACLE } from '../src/index.ts';
import { checkSplitOf, splitByPosition, topologyProblems } from '../src/split.ts';

/** The whole-part rules alone (the per-face fallback off). */
const whole = { perFace: false };

const model = cube().finish();
/** One face without triangles, meshed only in part, or over its area: a verdict's problem. */
const faces = (how: 'failed' | 'partly' | 'excess'): MeshProblem => ({ kind: 'faces', how, count: 1 });
const FACES = [21, 22, 23, 24, 25, 26];

/** The cube's sound result: each face 2 triangles, measured at its true area 1 and perimeter 4. */
function sound(): TessellationResult {
  return { ...quads(model), measures: FACES.map((entityId) => ({ entityId, area: 1, perimeter: 4, valid: true })),
    oracle: oracleMeasures(model) };
}

/** A result with face `id`'s triangles taken away. */
function withoutFace(r: TessellationResult, id: number): TessellationResult {
  return { ...r, faces: r.faces.map((f) => (f.entityId === id ? { ...f, count: 0 } : f)) };
}

const failedPart = (): TessellationResult => ({ origin: [0, 0, 0], positions: new Float32Array(),
  indices: new Uint32Array(), faces: [], splitOfBy: 'position', diagnostics: [
    coded('error', 'mesh.partFailed', { backend: 'OCCT', kind: 'readFailed', reason: 'it broke' })] });

/** A fake backend's note that it meshed (a neutral code). */
const meshed = (name: string) => coded('info', 'occt.printed', { text: `${name} meshed`, charsLeftOut: 0 });

/** A fake backend answering every request with `answer` (or throwing it), recording the requests. */
function fake(name: string, answer: () => TessellationResult | Error) {
  const seen: TessellationRequest[] = [];
  const inits: unknown[] = [];
  let disposed = 0;
  const t: Tessellator & { seen: TessellationRequest[]; inits: unknown[]; disposed: () => number } = {
    seen, inits, disposed: () => disposed,
    info: { name, version: '1', license: name === 'b' ? 'B' : 'A',
      formats: name === 'b' ? ['cad-brep', 'step'] : ['iges', 'cad-brep'], supportsFaceIds: true,
      supportsEdges: true, supportsCurves: name !== 'b' },
    timeoutMs: name === 'a' ? 1000 : 2000,
    init: async (opts) => { inits.push(opts); },
    tessellate: async (req) => {
      seen.push(req);
      const r = answer();
      if (r instanceof Error) throw r;
      return { ...r, diagnostics: [meshed(name), ...r.diagnostics] };
    },
    dispose: () => { disposed++; },
  };
  return t;
}

const request = (extra: Partial<TessellationRequest> = {}): TessellationRequest => ({ format: 'cad-brep',
  data: new Uint8Array(model.buffer), linearDeflection: 0.01, angularDeflection: 0.5, ...extra });

test('judge: a sound result passes; each problem is counted, ranked and said', () => {
  const ok = judgeResult(sound(), model, 0.01);
  assert.deepEqual(ok, { ok: true, problems: [], rank: [0, 0, 0, 0, 0, 0, 0] });
  // A face without triangles (whether or not the backend said so: the model's face list tells).
  const gone = judgeResult(withoutFace(sound(), 23), model, 0.01);
  assert.deepEqual(gone, { ok: false, problems: [faces('failed')], rank: [0, 0, 1, 0, 0, 0, 0] });
  const left = { ...sound(), faces: sound().faces.filter((f) => f.entityId !== 23) };
  assert.deepEqual(judgeResult(left, model, 0.01), gone);
  // Wrong by its measures (without the oracle: an empty one): short (partly) and over (excess); unverified (no valid
  // measure) isn't counted.
  const measured = (area: number, valid = true) => ({ ...sound(), measures: sound().measures!.map((m) =>
    (m.entityId === 24 ? { ...m, area, valid } : m)) });
  const none = new Map();
  assert.deepEqual(judgeResult(measured(2), model, 0.01, none).problems, [faces('partly')]);
  assert.deepEqual(judgeResult(measured(0.5), model, 0.01, none).problems, [faces('excess')]);
  assert.ok(judgeResult(measured(0.5, false), model, 0.01, none).ok);
  // The oracle's areas (the cube's planes: 1 each) where it has them, over the measures: those wrong measures then
  // don't count, ...
  assert.deepEqual(oracleAreas(model), new Map(FACES.map((id) => [id, { area: 1, perimeter: 4, error: 0 }])));
  // Another area oracle set on this thread is what oracleAreas and oracleMeasures use (given the analysis), until
  // reset.
  const seen: (Uint8Array | undefined)[] = [];
  setAreaOracle({ name: 'other', areas: (_m, a) => (seen.push(a),
    new Map([[21, { area: 2, perimeter: 5, error: 0.1 }]])) });
  try {
    assert.equal(areaOracle().name, 'other');
    assert.deepEqual(oracleMeasures(model, new Uint8Array([7])), [{ entityId: 21, area: 2, perimeter: 5, error: 0.1 }]);
    assert.deepEqual(seen, [new Uint8Array([7])]);
  } finally {
    setAreaOracle(undefined);
  }
  assert.equal(areaOracle(), TS_AREA_ORACLE);
  assert.equal(oracleAreas(model).size, FACES.length);
  assert.ok(judgeResult(measured(2), model, 0.01).ok);
  // ... and a face meshed wrongly and measured as wrongly is told: face 24's first corner pulled out along the
  // diagonal to twice its distance from the opposite one makes its mesh's area 2, which its measure says too.
  const plain = quads(model), r24 = plain.faces.find((f) => f.entityId === 24)!;
  const corner = (j: number) => Array.from(plain.positions.subarray(3 * plain.indices[r24.start]! + 3 * j,
    3 * plain.indices[r24.start]! + 3 * j + 3));
  const [c0, , c2] = [0, 1, 2].map(corner);
  const by = [0, 1, 2].map((i) => c0![i]! - c2![i]!) as [number, number, number];
  const big = { ...quads(model, { face: 24, corner: 0, by }), measures: sound().measures!.map((m) =>
    (m.entityId === 24 ? { ...m, area: 2 } : m)) };
  // (Pulled out in face 24's mesh alone, the corner opens its two edges there, their copies in faces 21 and 25 left
  // as they were: not a closed manifold, told though the backend said nothing.)
  // (4 mesh edges open, used once, in faces 24, 21 and 25.)
  const gap = (ps: MeshProblem[]) => ps.map((x) => (x.kind === 'notManifold' ? [x.shells.open, x.shells.misoriented,
    x.shells.nonManifold, x.shells.vertices, x.shells.faces] : x));
  assert.deepEqual(gap(judgeResult(big, model, 0.01, none).problems), [[4, 0, 0, 0, [24, 21, 25]]]);
  assert.deepEqual(gap(judgeResult(big, model, 0.01).problems), [faces('excess'), [4, 0, 0, 0, [24, 21, 25]]]);
  // Open edges, from the backend's error, by its count; another error by its code, one each.
  const open = { ...sound(), diagnostics: [openEdgesError(3),
    coded('error', 'mesh.partFailed', { backend: 'b', kind: 'other', reason: 'something else' }),
    coded('warning', 'occt.printed', { text: 'a warning', charsLeftOut: 0 })] };
  assert.deepEqual(judgeResult(open, model, 0.01), { ok: false, problems: [{ kind: 'open', count: 3 },
    { kind: 'said', text: 'b: something else', code: 'mesh.partFailed',
      data: { backend: 'b', kind: 'other', reason: 'something else' } }],
    rank: [0, 0, 0, 0, 3, 0, 1] });
  // "Faces failed to mesh" is counted by the faces, not again as an error.
  const said = { ...withoutFace(sound(), 23), diagnostics: [failedError([])] };
  assert.deepEqual(judgeResult(said, model, 0.01).rank, [0, 0, 1, 0, 0, 0, 0]);
  // A failed part, and a request that threw: worse than any count, the throw worst.
  const failed = judgeResult(failedPart(), model, 0.01);
  assert.deepEqual(failed, { ok: false, problems: [{ kind: 'said', text: 'OCCT: it broke', code: 'mesh.partFailed',
    data: { backend: 'OCCT', kind: 'readFailed', reason: 'it broke' } }],
    rank: [0, 1, 0, 0, 0, 0, 0] });
  // (A coded error carried with its code and data.)
  const broke = coded('error', 'mesh.partFailed', { backend: 'b', kind: 'trap', reason: 'it broke' });
  assert.deepEqual(judgeResult({ ...failedPart(), diagnostics: [broke] }, model, 0.01).problems, [{ kind: 'said',
    text: broke.message, code: 'mesh.partFailed', data: { backend: 'b', kind: 'trap', reason: 'it broke' } }]);
  assert.deepEqual(judgeResult(new Error('timed out'), model, 0.01),
    { ok: false, problems: [{ kind: 'threw', error: 'timed out' }], rank: [1, 0, 0, 0, 0, 0, 0] });
  // (A pool's timeout: its code and limit in the problem's data.)
  assert.deepEqual(judgeResult(new PoolError('timed out', 'timeout', { timeoutMs: 200 }), model, 0.01).problems,
    [{ kind: 'threw', error: 'timed out', errorCode: 'timeout', timeoutMs: 200 }]);
  // Without measures or the oracle's, only faces without triangles; without the model, only the result's own faces.
  assert.ok(judgeResult({ ...sound(), measures: undefined, oracle: undefined }, model, 0.01, new Map()).ok);
  assert.ok(judgeResult({ ...left, measures: undefined, oracle: undefined }, undefined, 0.01).ok);
  // With the model, its face list tells of a face the result lacks, though nothing measures it.
  assert.deepEqual(judgeResult({ ...left, measures: undefined, oracle: undefined }, model, 0.01, new Map()).problems,
    [faces('failed')]);
  // (A measured face the result lacks fails, model or not; and one the oracle has.)
  assert.deepEqual(judgeResult({ ...left, measures: undefined }, undefined, 0.01).problems, [faces('failed')]);
  assert.deepEqual(judgeResult(left, undefined, 0.01).problems, [faces('failed')]);
});

test('judge: the oracle\'s areas given first, then the result\'s own (`oracle`), then made from the model', () => {
  // The result's oracle saying face 24 is 2 (as a backend's adapter would, wrongly): short, though the model's 1.
  const said = { ...sound(), oracle: [{ entityId: 24, area: 2, perimeter: 6 }] };
  assert.deepEqual(judgeResult(said, model, 0.01).problems, [faces('partly')]);
  // Given, it wins over the result's.
  assert.ok(judgeResult(said, model, 0.01, oracleAreas(model)).ok);
  // From bytes or the model, the same.
  assert.deepEqual(oracleMeasures(new Uint8Array(model.buffer)), oracleMeasures(model));
  assert.deepEqual(oracleMeasures(model).map((o) => o.entityId), FACES);
});

test('judge: a face several shells use is judged against its measures times its uses', () => {
  // Face 21 meshed twice (in two shells) and measured once: sound if the model says two shells use it.
  const r = sound();
  const twice = { ...r, faces: [...r.faces, { ...r.faces[0]! }] };
  assert.deepEqual(judgeResult(twice, model, 0.01).problems[0], faces('excess'));
  const b = cube();
  const d = b.finish();
  const doubled = { ...d, faceUse: { ...d.faceUse, face: Int32Array.from([...d.faceUse.face, 0]) } };
  assert.ok(judgeResult(twice, doubled as typeof d, 0.01).ok);
});

test('fallback: a sound part is the primary\'s alone; the fallback isn\'t asked', async () => {
  const a = fake('a', sound), b = fake('b', sound);
  const t = new FallbackTessellator(a, b);
  await t.init({ glue: 'x' });
  // The init options are the primary's.
  assert.deepEqual([a.inits, b.inits], [[{ glue: 'x' }], [undefined]]);
  const r = await t.tessellate(request());
  assert.equal(b.seen.length, 0);
  assert.equal(r.backend, 'a 1');
  assert.deepEqual(r.diagnostics, [meshed('a')]);
  // Measured to be judged, the measures (and the oracle's) dropped as not asked for; kept when asked.
  assert.equal(a.seen[0]!.measures, true);
  assert.equal(r.measures, undefined);
  assert.equal(r.oracle, undefined);
  assert.equal((await t.tessellate(request({ measures: true }))).measures!.length, 6);
  // Edges asked for, to join and fill by, and dropped as not asked for; with both off, not asked for.
  assert.equal(a.seen[1]!.edges, true);
  assert.equal(r.edges, undefined);
  assert.equal(r.edgePositions, undefined);
  const plain = fake('a', sound), off = new FallbackTessellator(plain, fake('b', sound), { join: false, fill: false });
  await off.init();
  await off.tessellate(request());
  assert.equal(plain.seen[0]!.edges, undefined);
});

test('fallback: a part the primary fails is the fallback\'s where it has fewer problems, with a warning', async () => {
  const a = fake('a', () => withoutFace(sound(), 23)), b = fake('b', sound);
  const t = new FallbackTessellator(a, b, whole);
  await t.init();
  const r = await t.tessellate(request({ edges: true }));
  assert.equal(r.backend, 'b 1');
  assert.equal(b.seen.length, 1);
  assert.deepEqual(b.seen[0], { ...request({ edges: true }), measures: true });
  assert.deepEqual(r.diagnostics.map((d) => [d.severity, d.code, d.data]), [['warning', 'fallback.part',
    { primary: 'a', fallback: 'b', problems: [faces('failed')] }], ['info', 'occt.printed', meshed('b').data]]);
  assert.equal(r.faces.find((f) => f.entityId === 23)!.count, 6);
});

/** The sound cube with an error saying it's open along `n` edges. */
const opened = (n: number): TessellationResult => ({ ...sound(), diagnostics: [openEdgesError(n)] });
/** The sound cube but face 24 measured 0.5 by the oracle (meshed at 1: over). */
const over = (): TessellationResult => ({ ...sound(), oracle: [{ entityId: 24, area: 0.5, perimeter: 3 }] });
/** The sound cube but face 24 measured 2 by the backend and the oracle (meshed at 1: short). */
const short = (): TessellationResult => ({ ...sound(), oracle: [{ entityId: 24, area: 2, perimeter: 6 }] });

test('fallback: both with problems: the better kind by kind, a tie the primary\'s (said in a note)', async () => {
  const two = () => withoutFace(withoutFace(sound(), 23), 24);
  const cases: [() => TessellationResult | Error, () => TessellationResult | Error, string][] = [
    [two, () => withoutFace(sound(), 23), 'b 1'],
    [() => withoutFace(sound(), 23), two, 'a 1'],
    [() => withoutFace(sound(), 23), () => withoutFace(sound(), 25), 'a 1'],
    [failedPart, () => withoutFace(sound(), 23), 'b 1'],
    [() => new Error('timed out'), failedPart, 'b 1'],
    [() => withoutFace(sound(), 23), () => new Error('crashed'), 'a 1'],
    // Kind by kind: a face missing is worse than any number of faces off their area, and one off its area worse than
    // any number of edges open.
    [() => withoutFace(sound(), 23), () => opened(9), 'b 1'],
    [() => opened(9), () => withoutFace(sound(), 23), 'a 1'],
    [() => withoutFace(sound(), 23), () => short(), 'b 1'],
    [() => short(), () => opened(9), 'b 1'],
    [() => over(), () => opened(9), 'b 1'],
    [() => opened(9), () => opened(2), 'b 1'],
  ];
  for (const [ra, rb, want] of cases) {
    const t = new FallbackTessellator(fake('a', ra), fake('b', rb), whole);
    await t.init();
    const r = await t.tessellate(request());
    assert.equal(r.backend, want);
    assert.deepEqual([r.diagnostics[0]!.severity, r.diagnostics[0]!.code], want === 'a 1'
      ? ['info', 'fallback.noBetter'] : ['warning', 'fallback.part']);
  }
  // Both threw: a failed part (no triangles) with both errors, the primary's first; not an exception.
  const t = new FallbackTessellator(fake('a', () => new Error('first')), fake('b', () => new Error('second')));
  await t.init();
  const both = await t.tessellate(request());
  assert.equal(both.indices.length, 0);
  assert.equal(both.backend, 'a 1');
  assert.deepEqual(both.diagnostics.map((d) => [d.severity, d.code, d.data]), [['error', 'tessellation.failed',
    { error: 'first' }], ['error', 'fallback.failedToo', { fallback: 'b', error: 'second' }]]);
  // A pool's timeouts on both: each error's code and limit in its data.
  const timeout = (ms: number) => () => new PoolError(`timed out after ${ms} ms`, 'timeout', { timeoutMs: ms });
  const slow = new FallbackTessellator(fake('a', timeout(200)), fake('b', timeout(300)));
  await slow.init();
  assert.deepEqual((await slow.tessellate(request())).diagnostics.map((d) => d.data), [{ error: 'timed out after 200 '
    + 'ms', errorCode: 'timeout', timeoutMs: 200 }, { fallback: 'b', error: 'timed out after 300 ms',
    errorCode: 'timeout', timeoutMs: 300 }]);
});

test('fallback: info joins both; timeout the primary\'s; dispose both; tessellateScene names who meshed', async () => {
  const a = fake('a', () => withoutFace(sound(), 23)), b = fake('b', sound);
  const t = new FallbackTessellator(a, b, whole);
  await t.init();
  assert.deepEqual(t.info, { name: 'a+b', backends: { primary: 'a', fallback: 'b' }, version: '1; fallback b 1',
    license: 'A; B', formats: ['cad-brep'], supportsFaceIds: true, supportsEdges: true, supportsCurves: false });
  assert.equal(t.timeoutMs, 1000);
  assert.equal(new FallbackTessellator(fake('a', sound), fake('a', sound)).info.license, 'A');
  // (A memory budget an init gave: the primary's, else the fallback's, for a cache's key.)
  const budgeted = (name: string, memoryBudget?: number) => {
    const f = fake(name, sound);
    if (memoryBudget !== undefined) f.info.memoryBudget = memoryBudget;
    return f;
  };
  assert.equal(new FallbackTessellator(budgeted('a', 5), budgeted('b', 7)).info.memoryBudget, 5);
  assert.equal(new FallbackTessellator(budgeted('a'), budgeted('b', 7)).info.memoryBudget, 7);
  assert.equal(new FallbackTessellator(budgeted('a', 0), budgeted('b', 7)).info.memoryBudget, 0);
  assert.equal('memoryBudget' in new FallbackTessellator(budgeted('a'), budgeted('b')).info, false);
  // (Either's reading the analysis, and both's mesh options, the fallback's under 'fallback.': both mesh.)
  const opted = (name: string, extra: Partial<TessellatorInfo>) => {
    const f = fake(name, sound);
    Object.assign(f.info, extra);
    return f;
  };
  assert.equal(new FallbackTessellator(opted('a', { readsAnalysis: true }), opted('b', {})).info.readsAnalysis, true);
  assert.equal(new FallbackTessellator(opted('a', {}), opted('b', { readsAnalysis: true })).info.readsAnalysis, true);
  assert.equal('readsAnalysis' in new FallbackTessellator(opted('a', {}), opted('b', {})).info, false);
  assert.deepEqual(new FallbackTessellator(opted('a', { meshOptions: { develop: false } }),
    opted('b', { meshOptions: { develop: true, heal: 1 } })).info.meshOptions,
  { develop: false, 'fallback.develop': true, 'fallback.heal': 1 });
  assert.deepEqual(new FallbackTessellator(opted('a', {}), opted('b', { meshOptions: { x: 2 } })).info.meshOptions,
    { 'fallback.x': 2 });
  assert.equal('meshOptions' in new FallbackTessellator(opted('a', {}), opted('b', {})).info, false);
  const scene: Scene = { unit: 'millimetre', components: [], roots: [], materials: [], layers: [], overrides: [],
    properties: {}, diagnostics: [], parts: [{ name: 'p', sources: [{ format: 'step', id: 7 }], properties: {},
      origin: [0, 0, 0], lods: [], brep: { model } }] };
  const r = await tessellateScene(scene, t);
  assert.equal(scene.parts[0]!.lods[0]!.backend, 'b 1');
  // Whose triangles: every face the fallback's (its whole), on the level too.
  const all = [...new Set(sound().faces.filter((x) => x.count > 0).map((x) => x.entityId!))].sort((x, y) => x - y);
  assert.deepEqual(scene.parts[0]!.lods[0]!.meshedBy, { primary: 'a', fallback: 'b', faces: all, whole: true });
  assert.equal(scene.parts[0]!.measures!.by, 'b 1');
  assert.equal(r.diagnostics[0]!.severity, 'warning');
  t.dispose();
  assert.deepEqual([a.disposed(), b.disposed()], [1, 1]);
  // Nested: the inner one's result says which of its backends made it.
  const inner = new FallbackTessellator(fake('b', () => withoutFace(sound(), 23)), fake('c', sound), whole);
  const outer = new FallbackTessellator(fake('a', () => withoutFace(withoutFace(sound(), 23), 24)), inner, whole);
  await outer.init();
  const nested = await outer.tessellate(request());
  assert.equal(nested.backend, 'c 1');
  // (Whose by the outer one's backends: the inner one's meshedBy replaced.)
  assert.deepEqual(nested.meshedBy, { primary: 'a', fallback: 'b+c', faces: all, whole: true });
  // The primary's sound: none of its faces the fallback's.
  const own = await new FallbackTessellator(fake('a', sound), fake('b', sound), whole).tessellate(request());
  assert.deepEqual(own.meshedBy, { primary: 'a', fallback: 'b', faces: [] });
});

test('per face: a face the primary leaves out is the fallback\'s alone, the rest the primary\'s', async () => {
  const a = fake('a', () => withoutFace(sound(), 23)), b = fake('b', sound);
  const t = new FallbackTessellator(a, b);
  await t.init();
  const r = await t.tessellate(request());
  assert.equal(r.backend, 'a 1, with 1 face by b 1');
  assert.deepEqual(r.meshedBy, { primary: 'a', fallback: 'b', faces: [23] });
  assert.deepEqual(r.diagnostics.map((d) => [d.severity, d.code, d.data]), [['warning', 'fallback.face',
    { face: 23, primary: 'a', fallback: 'b', problems: [faces('failed')] }],
    ['info', 'occt.printed', meshed('a').data]]);
  assert.ok(judgeResult(r, model, 0.01).ok);
  // Two faces: a warning each, naming it.
  const two = await new FallbackTessellator(fake('a', () => withoutFace(withoutFace(sound(), 23), 25)),
    fake('b', sound)).tessellate(request());
  assert.equal(two.backend, 'a 1, with 2 faces by b 1');
  const warned = (r: TessellationResult) => r.diagnostics.filter((d) => d.severity === 'warning')
    .map((d) => [d.code, d.data]);
  assert.deepEqual(warned(two), [23, 25].map((face) => ['fallback.face', { face, primary: 'a', fallback: 'b',
    problems: [{ kind: 'faces', how: 'failed', count: 2 }] }]));
  // Every face the fallback's (the model has no curves or points): one warning, for the part.
  let none = sound();
  for (const x of [21, 22, 23, 24, 25, 26]) none = withoutFace(none, x);
  const all = await new FallbackTessellator(fake('a', () => none), fake('b', sound)).tessellate(request());
  assert.deepEqual(warned(all), [['fallback.part', { primary: 'a', fallback: 'b',
    problems: [{ kind: 'faces', how: 'failed', count: 6 }] }]]);
  // Face 23's triangles the fallback's, the others the primary's (each face's corners by their coordinates); its
  // vertices after the primary's; and only the vertices a triangle uses: the primary's kept faces' and face 23's of
  // the fallback's.
  const corners = (m: TessellationResult, id: number) => {
    const out: string[] = [];
    for (const f of m.faces) if (f.entityId === id) for (let k = f.start; k < f.start + f.count; k++) {
      const v = m.indices[k]!;
      out.push([...m.positions.subarray(3 * v, 3 * v + 3)].join(','));
    }
    return out.sort();
  };
  const src = sound(), fromA = new Set<number>(), fromB = new Set<number>();
  for (const f of src.faces) for (let k = f.start; k < f.start + f.count; k++) {
    (f.entityId === 23 ? fromB : fromA).add(src.indices[k]!);
  }
  for (const f of r.faces) {
    assert.deepEqual(corners(r, f.entityId!), corners(src, f.entityId!), `face ${f.entityId}`);
    const vs = [...r.indices.subarray(f.start, f.start + f.count)];
    assert.ok(vs.length && vs.every((v) => (f.entityId === 23 ? v >= fromA.size : v < fromA.size)),
      `face ${f.entityId}`);
  }
  assert.equal(r.positions.length / 3, fromA.size + fromB.size, 'no vertex unused');
  // Off: the fallback's whole mesh.
  const w = new FallbackTessellator(fake('a', () => withoutFace(sound(), 23)), fake('b', sound), whole);
  await w.init();
  assert.equal((await w.tessellate(request())).backend, 'b 1');
});

test('per face: a face meshed over its area, its edges open, the fallback\'s; not where the fallback\'s is as bad',
  async () => {
  // Face 23's first corner pulled out by 0.5: over its area, the two edges at the corner open beyond any join.
  const pulled = () => ({ ...quads(model, { face: 23, corner: 0, by: [0.5, 0.5, 0.5] }), measures: sound().measures,
    oracle: sound().oracle });
  const t = new FallbackTessellator(fake('a', pulled), fake('b', sound));
  await t.init();
  const r = await t.tessellate(request());
  assert.equal(r.backend, 'a 1, with 1 face by b 1');
  assert.ok(judgeResult(r, model, 0.01).ok, JSON.stringify(judgeResult(r, model, 0.01)));
  // The fallback as bad on that face: no face of it taken; the whole-part rules (a tie: the primary's).
  const u = new FallbackTessellator(fake('a', pulled), fake('b', pulled));
  await u.init();
  const k = await u.tessellate(request());
  assert.equal(k.backend, 'a 1');
  // The fallback's face not meeting the primary's (its whole mesh elsewhere): its whole mesh, better than the mix.
  const away = () => { const s = sound(); return { ...s, positions: s.positions.map((x) => x + 0.05) }; };
  const v = new FallbackTessellator(fake('a', pulled), fake('b', away));
  await v.init();
  assert.equal((await v.tessellate(request())).backend, 'b 1');
});

/** Each edge id's faces, by id, from the model's loops. */
function edgeFaces(): Map<number, number[]> {
  const users = new Map<number, number[]>();
  for (const f of FACES) {
    const row = [...model.face.id].indexOf(f);
    for (let k = model.face.firstLoop[row]!; k < model.face.firstLoop[row]! + model.face.loopCount[row]!; k++) {
      for (let j = model.loop.first[k]!; j < model.loop.first[k]! + model.loop.count[k]!; j++) {
        const e = model.edge.id[model.coedge.edge[j]!]!;
        users.set(e, [...(users.get(e) ?? []), f]);
      }
    }
  }
  return users;
}
const sharesEdge = (f: number, g: number) => [...edgeFaces().values()].some((us) => us.includes(f) && us.includes(g));

test('composeResults: the faces\' triangles, measures and edges the second\'s; failed faces and open edges told again',
  async () => {
  const { composeResults } = await import('../src/index.ts');
  const a = { ...withoutFace(sound(), 24), normals: new Float32Array(sound().positions.length),
    diagnostics: [failedError([24]),
      openEdgesError(4), coded('warning', 'occt.printed', { text: 'x', charsLeftOut: 0 })] };
  const s = sound();
  const b = { ...s, measures: s.measures!.map((m) => ({ ...m, area: 7 })), edges: s.edges!.map((e) => ({ ...e,
    kind: 'seam' as const })), diagnostics: [coded('warning', 'occt.printed', { text: 'y', charsLeftOut: 0 })] };
  // (Faces 21 and the face across its first edge: that edge only they use.)
  const across = [...model.face.id].find((f) => f !== 21 && sharesEdge(21, f))!;
  const c = composeResults(model, a, b, new Set([21, across]));
  assert.deepEqual(c.measures!.filter((m) => m.area === 7).map((m) => m.entityId).sort(), [21, across].sort());
  assert.equal(c.measures!.filter((m) => m.entityId === 21).length, 1);
  // The edge only those two faces use the second's polyline; every other edge the first's.
  const users = edgeFaces();
  for (const e of c.edges!) {
    const us = users.get(e.entityId!)!;
    assert.equal(e.kind, us.every((f) => f === 21 || f === across) ? 'seam' : 'shared', `edge ${e.entityId}`);
  }
  assert.ok(c.edges!.some((e) => e.kind === 'seam'));
  assert.equal(c.edges!.length, 12);
  // Normals only where both have them; diagnostics the first's, its failed faces and open edges counted again.
  assert.equal(c.normals, undefined);
  assert.deepEqual(c.diagnostics.map((d) => [d.severity, d.code, d.data]),
    [['warning', 'occt.printed', { text: 'x', charsLeftOut: 0 }],
    ['error', 'mesh.facesFailed', { count: 1, faces: [24] }]]);
  assert.equal(c.faces.reduce((n, f) => n + f.count, 0), c.indices.length);
  // Classes: both by topology, each side's kept (renumbered; the seam between them the join's); else by position.
  const topo = (r: TessellationResult): TessellationResult => ({ ...r, ...splitByPosition(r.positions),
    splitOfBy: 'topology' });
  const ct = composeResults(model, topo(a), topo(b), new Set([21, across]));
  assert.deepEqual([ct.splitOfBy, checkSplitOf(ct)], ['topology', []]);
  const seam = topologyProblems(ct).problems;
  assert.ok(seam.length === 1 && seam[0]!.kind === 'boundary', JSON.stringify(seam));
  const cp = composeResults(model, topo(a), b, new Set([21, across]));
  assert.deepEqual([cp.splitOfBy, cp.splitOf], ['position', splitByPosition(cp.positions).splitOf]);
  // The second's coarsening (smlib.memoryCoarsened: its whole part meshed coarser) kept where its faces are taken,
  // after the first's; none taken, not.
  const coarsened = coded('warning', 'smlib.memoryCoarsened', { budget: 1, estimate: 1, from: 0.1, to: 0.2 });
  const bc = { ...b, diagnostics: [...b.diagnostics, coarsened] };
  assert.deepEqual(composeResults(model, a, bc, new Set([21])).diagnostics.map((d) => d.code),
    ['occt.printed', 'smlib.memoryCoarsened', 'mesh.facesFailed']);
  assert.deepEqual(composeResults(model, a, bc, new Set()).diagnostics.map((d) => d.code),
    ['occt.printed', 'mesh.facesFailed']);
  // Only the vertices a kept triangle uses (the fixture's faces have 4 each): the first's 6 faces less 24 (none),
  // 21 and the face across, and those two of the second's.
  assert.equal(c.positions.length / 3, 4 * (6 - 3) + 4 * 2);
  // With normals on both, each vertex's own: each source's normal coding its source (sign) and vertex (value - 1).
  const withNormals = (r: TessellationResult, sign: number) => {
    const normals = new Float32Array(r.positions.length);
    for (let v = 0; v < normals.length / 3; v++) normals[3 * v] = sign * (v + 1);
    return { ...r, normals };
  };
  const cn = composeResults(model, withNormals(a, 1), withNormals(b, -1), new Set([21, across]));
  assert.equal(cn.positions.length / 3, 20);
  for (const f of cn.faces) for (let k = f.start; k < f.start + f.count; k++) {
    const v = cn.indices[k]!, x = cn.normals![3 * v]!, from = x > 0 ? a : b, i = Math.abs(x) - 1;
    assert.equal(x > 0, f.entityId !== 21 && f.entityId !== across, `face ${f.entityId}'s vertex's source`);
    assert.deepEqual([...cn.positions.subarray(3 * v, 3 * v + 3)], [...from.positions.subarray(3 * i, 3 * i + 3)]);
    assert.ok(i >= from.faces.find((g) => g.entityId === f.entityId)!.start / 6 * 4, `face ${f.entityId}`);
  }
});

test('per face: the face a join can\'t close an edge for, the fallback\'s; its faces joined to the primary\'s',
  async () => {
  // Face 23's corner 0.05 off the edge's end, with the deflection 0.04: too little off its area to judge it, too far
  // to join.
  const req = request({ linearDeflection: 0.04 });
  const off = () => ({ ...sound(), ...quads(model, { face: 23, corner: 0, by: [0, 0, 0.05] }),
    measures: sound().measures, diagnostics: [openEdgesError(2)] });
  assert.deepEqual(judgeResult(off(), model, 0.04).rank, [0, 0, 0, 0, 2, 0, 0]);
  const t = new FallbackTessellator(fake('a', off), fake('b', sound));
  await t.init();
  assert.equal((await t.tessellate(req)).backend, 'a 1, with 1 face by b 1');
  // The fallback's face 23 with a point of its own on a side (a T-junction with the primary's neighbour there):
  // the composite joined, then sound.
  const tj = () => ({ ...sound(), ...withPoint(quads(model), 23, 0) });
  const u = new FallbackTessellator(fake('a', () => withoutFace(sound(), 23)), fake('b', tj));
  await u.init();
  const r = await u.tessellate(request());
  assert.equal(r.backend, 'a 1, with 1 face by b 1');
  assert.ok(judgeResult(r, model, 0.01).ok);
});

test('per face: not a face the fallback meshes wrongly too; not a mix worse than the primary\'s mesh', async () => {
  // The primary without face 23, the fallback with it over its area (and so open at its corner): the fallback's whole
  // mesh, not the mix (as good, but with the fallback's bad face).
  const pulled = () => ({ ...sound(), ...quads(model, { face: 23, corner: 0, by: [0.5, 0.5, 0.5] }),
    measures: sound().measures, diagnostics: [openEdgesError(2)] });
  const t = new FallbackTessellator(fake('a', () => withoutFace(sound(), 23)), fake('b', pulled));
  await t.init();
  assert.equal((await t.tessellate(request())).backend, 'b 1');
  // The primary open at face 23's corner (0.05 off, the deflection 0.04); the fallback without faces 25 and 26 and
  // everywhere 0.05 away, so its face 23 meets the primary's faces nowhere: the mix (more edges open) worse than the
  // primary's, the fallback's worse still: the primary's kept.
  const req = request({ linearDeflection: 0.04 });
  const off = () => ({ ...sound(), ...quads(model, { face: 23, corner: 0, by: [0, 0, 0.05] }),
    measures: sound().measures, diagnostics: [openEdgesError(2)] });
  const away = () => { const s = withoutFace(withoutFace(sound(), 25), 26);
    return { ...s, positions: s.positions.map((x) => x + 0.05) }; };
  const u = new FallbackTessellator(fake('a', off), fake('b', away));
  await u.init();
  assert.equal((await u.tessellate(req)).backend, 'a 1');
});

test('per face: a face the primary kept past its limits the fallback\'s where matched at its edges, and with '
  + 'judgeDeviation within d by the judge (off by default: trusted); else the primary\'s, its defect kept; a manifold '
  + 'defect after edges open', async () => {
  const D = 0.01;
  const kept = (pastLimits = true) => ({ ...sound(),
    defects: [{ entityId: 23, pastLimits, what: '20 triangles turned' }] });
  const v = judgeResult(kept(), model, D);
  assert.deepEqual(v.rank, [0, 0, 0, 0, 0, 1, 0]);
  assert.deepEqual(v.problems, [{ kind: 'pastLimits', count: 1 }]);
  // Within its limits: no problem, the fallback not asked.
  assert.ok(judgeResult(kept(false), model, D).ok);
  const run = async (b: () => TessellationResult, pastLimits = true, judgeDeviation = true) => {
    const fb = fake('b', b);
    const t = new FallbackTessellator(fake('a', () => kept(pastLimits)), fb, { judgeDeviation });
    await t.init();
    return { r: await t.tessellate(request()), asked: fb.seen.length };
  };
  try {
    // No judge: the fallback's face by area alone, said.
    setDeviationJudge(undefined);
    const none = (await run(sound)).r;
    assert.equal(none.backend, 'a 1, with 1 face by b 1');
    const face = (r: TessellationResult) => r.diagnostics.slice(0, 1).map((d) => hasCode(d, 'fallback.face')
      && [d.data.face, d.data.problems.map((x) => x.kind), d.data.unjudged]);
    assert.deepEqual(face(none), [[23, ['pastLimits'], true]]);
    assert.equal(none.defects, undefined);
    // The judge puts the fallback's face within d: taken, nothing more said.
    const seen: number[] = [];
    setDeviationJudge({ name: 'test', worst: (_m, _r, face) => { seen.push(face); return 0.5 * D; } });
    const near = (await run(sound)).r;
    assert.equal(near.backend, 'a 1, with 1 face by b 1');
    assert.deepEqual(face(near), [[23, ['pastLimits'], undefined]]);
    assert.deepEqual(seen, [23]);
    // Past d: the primary's kept, its defect said in `defects`; not the fallback's whole mesh either (a tie).
    setDeviationJudge({ name: 'test', worst: () => 2 * D });
    const far = (await run(sound)).r;
    assert.equal(far.backend, 'a 1');
    assert.deepEqual(far.defects, [{ entityId: 23, pastLimits: true, what: '20 triangles turned' }]);
    // (Said: the fallback's mesh no better, its face 23 past d where a kept it past its limits.)
    assert.deepEqual(far.diagnostics.flatMap((d) => (hasCode(d, 'fallback.noBetter') ? d.data.problems : [])),
      [{ kind: 'pastDeflection', count: 1, primary: 'a' }]);
    // judgeDeviation off (the default): the judge not asked, the fallback's face taken, nothing said of it.
    seen.length = 0;
    setDeviationJudge({ name: 'test', worst: (_m, _r, face) => { seen.push(face); return 2 * D; } });
    const trusted = (await run(sound, true, false)).r;
    assert.equal(trusted.backend, 'a 1, with 1 face by b 1');
    assert.deepEqual(face(trusted), [[23, ['pastLimits'], undefined]]);
    assert.deepEqual(seen, []);
    // Within d but not matched: the fallback's face 23 lifted 0.05 off its plane whole (its area the same), so no
    // join closes its edges: put back; the fallback's whole mesh, open there, worse than a manifold defect.
    setDeviationJudge({ name: 'test', worst: () => 0 });
    const lifted = () => {
      const s = sound(), f = s.faces.find((x) => x.entityId === 23)!, positions = s.positions.slice();
      for (let k = f.start; k < f.start + f.count; k++) positions[3 * s.indices[k]! + 2]! += 0.05;
      return { ...s, positions }; };
    const off = (await run(lifted)).r;
    assert.equal(off.backend, 'a 1');
    assert.deepEqual(off.defects?.map((x) => x.entityId), [23]);
    // The primary also without face 22: the fallback's 22 taken, its unmatched 23 put back (the mix with both, 22 no
    // longer missing, would beat the primary's mesh by its count of faces missing).
    const both = new FallbackTessellator(fake('a', () => ({ ...withoutFace(kept(), 22) })), fake('b', lifted),
      { judgeDeviation: true });
    await both.init();
    const mix = await both.tessellate(request());
    assert.equal(mix.backend, 'a 1, with 1 face by b 1');
    assert.deepEqual(face(mix).map((x) => x && x[0]), [22]);
    assert.deepEqual(mix.defects?.map((x) => x.entityId), [23]);
    // Kept within its limits: the primary's alone, the fallback not asked.
    const within = await run(sound, false);
    assert.equal(within.r.backend, 'a 1');
    assert.equal(within.asked, 0);
  } finally {
    setDeviationJudge(undefined);
  }
});

test('composeResults: the defects the first\'s on its faces, the second\'s on the faces taken from it', () => {
  const a = { ...sound(), defects: [{ entityId: 23, pastLimits: true, what: 'x' }, { entityId: 24, pastLimits: false,
    what: 'y' }] };
  const b = { ...sound(), defects: [{ entityId: 23, pastLimits: false, what: 'z' }, { entityId: 25, pastLimits: true,
    what: 'w' }] };
  assert.deepEqual(composeResults(model, a, b, new Set([23])).defects, [{ entityId: 24, pastLimits: false, what: 'y' },
    { entityId: 23, pastLimits: false, what: 'z' }]);
  assert.equal(composeResults(model, { ...a, defects: [a.defects[0]!] }, sound(), new Set([23])).defects, undefined);
});

test('judge: a face without triangles is failed however small (faceFailures doesn\'t judge faces under d^2)', () => {
  // Face 23 (area 1) left out, judged at a deflection of 2: under the deflection squared, failed all the same.
  assert.deepEqual(judgeResult(withoutFace(sound(), 23), model, 2).rank, [0, 0, 1, 0, 0, 0, 0]);
  // A face the result has no range for at all: the same.
  const left = { ...sound(), faces: sound().faces.filter((f) => f.entityId !== 23) };
  assert.deepEqual(judgeResult(left, model, 2).rank, [0, 0, 1, 0, 0, 0, 0]);
});
