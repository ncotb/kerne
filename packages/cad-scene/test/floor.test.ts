// The rendering target's deflection floor (targets.ts's deflectionFor): a very large part's request asks for, and its
// mesh is judged at, a fraction of its size where that's coarser than asked; never under
// manufacturing or analysis, nor without a target or a B-rep. And their time limit (timeLimited): manufacturing's and
// analysis's raised by a part's expected triangles, never rendering's.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BrepBuilder } from '../../cad-brep/src/builder.ts';
import { box } from '../../cad-brep/test/models.ts';
import { quads } from './meshes.ts';
import { CHECK, deflectionFor, FallbackTessellator, hasCode, modelSize, oracleMeasures, type Scene,
  TARGETS, type TessellationRequest, type TessellationResult, type Tessellator, tessellateScene, timeLimited }
  from '../src/index.ts';
import { NO_MESH_JUDGE, setMeshJudge } from '../src/index.ts';
import './host-modules.ts';

// (No mesh judge on this thread: the faces a judge would take stay CHECK.unmeasured.)
setMeshJudge(NO_MESH_JUDGE);

type V3 = [number, number, number];

/** Equal to 1e-9 relative (1e-5 x 140000 is 1.4 to the last bit or so; the thin box's diagonal 140 m and 7e-6 mm). */
const near = (a: number | undefined, b: number) => a !== undefined && Math.abs(a - b) <= 1e-9 * Math.abs(b);

/** A box of the given size as a solid's B-rep model (box's face ids). */
function boxModel(size: V3) {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const shell = box(b, size);
  const solid = b.addBody({ kind: 'solid', members: [{ ref: shell, sense: true }], id: 100 });
  b.addItem({ kind: 'body', ref: solid, id: 101 });
  return b.finish();
}

// (Their diagonals by hand: 20000 x (2, 3, 6) mm is 140000 mm, 10 x (2, 3, 6) mm 70 mm.)
const BIG: V3 = [40_000, 60_000, 120_000], SMALL: V3 = [20, 30, 60];
const big = boxModel(BIG), small = boxModel(SMALL);

/** A sound mesh of a model (its faces' quads), with its measures (the oracle's: exact for planes). */
function sound(model: ReturnType<typeof boxModel>): TessellationResult {
  const oracle = oracleMeasures(model);
  return { ...quads(model), oracle, measures: oracle.map((o) => ({ entityId: o.entityId, area: o.area,
    perimeter: o.perimeter, valid: true })) };
}

/** A fake backend answering with `answer(request)`, recording the requests. */
function fake(answer: (req: TessellationRequest) => TessellationResult) {
  const seen: TessellationRequest[] = [];
  const t: Tessellator & { seen: TessellationRequest[] } = {
    seen,
    info: { name: 'fake', version: '1', license: 'A', formats: ['cad-brep'], supportsFaceIds: true,
      supportsEdges: true, supportsCurves: true },
    init: async () => {},
    tessellate: async (req) => { seen.push(req); return answer(req); },
    dispose: () => {},
  };
  return t;
}

const sceneOf = (model: ReturnType<typeof boxModel>): Scene => ({ roots: [], parts: [{ name: 'box',
  sources: [{ id: 7 }], origin: [0, 0, 0], brep: { model } }], diagnostics: [],
  materials: [] } as unknown as Scene);

test('modelSize: the diagonal of the B-rep vertices\' box; deflectionFor: rendering\'s floor, 1e-5 of it, where '
  + 'coarser than asked, and no other target\'s', () => {
  assert.equal(modelSize(big), 140_000);
  assert.equal(modelSize(small), 70);
  assert.equal(TARGETS.rendering.meshing.deflectionFloor, 1e-5);
  assert.ok(near(deflectionFor(TARGETS.rendering, 0.1, 140_000), 1.4));
  assert.equal(deflectionFor(TARGETS.rendering, 0.1, 70), 0.1);
  assert.equal(deflectionFor(TARGETS.rendering, 2, 140_000), 2);
  assert.equal(deflectionFor(TARGETS.manufacturing, 0.1, 140_000), 0.1);
  assert.equal(deflectionFor(TARGETS.analysis, 0.1, 140_000), 0.1);
  assert.equal(deflectionFor(undefined, 0.1, 140_000), 0.1);
  assert.equal(deflectionFor(TARGETS.rendering, 0.1, 0), 0.1);
  // (A model without vertices: no size, so no floor.)
  assert.equal(modelSize(new BrepBuilder().finish()), 0);
});

test('tessellateScene: a 140 m part\'s request floored under rendering alone, a 70 mm part\'s as asked; the mesh '
  + 'keeps the deflection asked', async () => {
  const slot = { rendering: 'meshForRendering', manufacturing: 'meshForManufacturing',
    analysis: 'meshForAnalysis' } as const;
  const asked = { linearDeflection: 0.1, angularDeflection: 0.5 };
  const lin = async (model: ReturnType<typeof boxModel>, target: 'rendering' | 'manufacturing' | 'analysis') => {
    const t = fake(() => sound(model)), s = sceneOf(model);
    await tessellateScene(s, t, { ...asked, target });
    assert.equal(s.parts[0]![slot[target]]!.tessParams!.deflectionLimitMillimeters, 0.1);
    return t.seen[0]!.linearDeflection;
  };
  assert.ok(near(await lin(big, 'rendering'), 1.4));
  assert.equal(await lin(small, 'rendering'), 0.1);
  assert.equal(await lin(big, 'manufacturing'), 0.1);
  assert.equal(await lin(big, 'analysis'), 0.1);
});

test('tessellateScene: crit-distance judged against the floored deflection: 2 mm off on a 140 m part a warning '
  + 'under rendering (1.4 mm the limit), an error under manufacturing (0.1 mm)', async () => {
  const face = quads(big).faces[0]!.entityId!;
  const off = (): TessellationResult => ({ ...sound(big), reported: [{ entityId: face, deflectionCheck: CHECK.measured,
    maxSurfaceDeflectionMillimeters: 2, surfaceAngleCheck: CHECK.bounded, maxSurfaceAngleDeviationRadians: 0.01,
    expected: 2 }] });
  const judged = async (target: 'rendering' | 'manufacturing') => {
    const s = sceneOf(big);
    const out = await tessellateScene(s, fake(off), { target, linearDeflection: 0.1, angularDeflection: 0.5 });
    const verdict = out.diagnostics.find((d) => hasCode(d, 'face.verdict') && d.source?.id === face);
    const finding = verdict && hasCode(verdict, 'face.verdict')
      ? verdict.data.findings.find((f) => f.criterion === 'crit-distance') : undefined;
    const mesh = target === 'rendering' ? s.parts[0]!.meshForRendering : s.parts[0]!.meshForManufacturing;
    return { withheld: mesh!.withheldFaces ?? [], severity: verdict?.severity, limit: finding?.limit };
  };
  const r = await judged('rendering'), m = await judged('manufacturing');
  assert.deepEqual([r.withheld, r.severity], [[], 'warning']);
  assert.ok(near(r.limit, 1.4));
  assert.deepEqual(m, { withheld: [face], severity: 'error', limit: 0.1 });
});

test('tessellateScene: a sampled crit-distance or crit-angle (a lower bound) judged as a measured one, its verdict\'s '
  + 'finding said sampled; a measured one not', async () => {
  const face = quads(big).faces[0]!.entityId!;
  const findings = async (deflectionCheck: number, surfaceAngleCheck: number) => {
    const off = (): TessellationResult => ({ ...sound(big), reported: [{ entityId: face, deflectionCheck,
      maxSurfaceDeflectionMillimeters: 2, surfaceAngleCheck, maxSurfaceAngleDeviationRadians: 1.5, expected: 2 }] });
    const s = sceneOf(big);
    const out = await tessellateScene(s, fake(off), { target: 'manufacturing', linearDeflection: 0.1,
      angularDeflection: 0.5 });
    const verdict = out.diagnostics.find((d) => hasCode(d, 'face.verdict') && d.source?.id === face);
    return { withheld: s.parts[0]!.meshForManufacturing!.withheldFaces ?? [],
      findings: verdict && hasCode(verdict, 'face.verdict') ? verdict.data.findings
        .filter((f) => f.criterion === 'crit-distance' || f.criterion === 'crit-angle')
        .map((f) => [f.criterion, f.value, f.sampled]) : [] };
  };
  // (The angle reported in radians, judged and said in degrees.)
  const deg = 1.5 * 180 / Math.PI;
  assert.deepEqual(await findings(CHECK.sampled, CHECK.sampled), { withheld: [face],
    findings: [['crit-distance', 2, true], ['crit-angle', deg, true]] });
  assert.deepEqual(await findings(CHECK.measured, CHECK.bounded), { withheld: [face],
    findings: [['crit-distance', 2, undefined], ['crit-angle', deg, undefined]] });
});

// A box 140 m long and 1 mm across (its size 140 m, so 1.4 mm the floor), its first long face stated 30000 mm^2
// larger than its mesh: short by 17.6%, under rendering's 25% error, and past max(3% of A, d x P) at d = 0.1 mm
// (28000 mm^2, P 280002 mm) but within it at the floored 1.4 mm.
const thin = boxModel([140_000, 1, 1]);
const thinOracle = oracleMeasures(thin);
const long = thinOracle.find((o) => Math.abs(o.area - 140_000) < 1)!;
const stated = thinOracle.map((o) => (o === long ? { ...o, area: o.area + 30_000 } : o));
const thinResult = (): TessellationResult => ({ ...quads(thin), oracle: stated,
  measures: stated.map((o) => ({ entityId: o.entityId, area: o.area, perimeter: o.perimeter, valid: true })) });

test('tessellateScene under rendering: a large part\'s records, its area check against its measures, its outlines '
  + 'and its tidy all at the floored deflection', async () => {
  const run = async (target: 'rendering' | 'manufacturing', measured: boolean, keepFailingFaces = false) => {
    const s = sceneOf(thin);
    if (measured) {
      s.parts[0]!.measures = { by: 'source', faces: new Map(stated.map((o) => [o.entityId,
        { area: o.area, perimeter: o.perimeter, valid: true }])) };
    }
    const tidied: number[] = [];
    const out = await tessellateScene(s, fake(thinResult), { target, keepFailingFaces, linearDeflection: 0.1,
      angularDeflection: 0.5,
      join: false, fill: false, outlines: true,
      tidier: async (tr) => { tidied.push(tr.options.deflection); return { result: tr.result }; } });
    const verdict = out.diagnostics.find((d) => hasCode(d, 'face.verdict') && d.source?.id === long.entityId);
    const area = verdict && hasCode(verdict, 'face.verdict')
      ? verdict.data.findings.find((f) => f.criterion === 'crit-area') : undefined;
    const areaOff = out.diagnostics.find((d) => hasCode(d, 'mesh.areaOff'));
    const mesh = target === 'rendering' ? s.parts[0]!.meshForRendering : s.parts[0]!.meshForManufacturing;
    const outlined = (mesh!.faceOutlines ?? []).map((o) => o.source);
    return { tidied, area: !!area, areaOff: !!areaOff && hasCode(areaOff, 'mesh.areaOff') && areaOff.data.faces,
      outlined };
  };
  // The records judged at 1.4 mm (crit-area passed), the tidy given 1.4 mm.
  const r = await run('rendering', false), m = await run('manufacturing', false);
  assert.equal(r.tidied.length, 1);
  assert.ok(near(r.tidied[0], 1.4));
  assert.deepEqual(m.tidied, [0.1]);
  assert.equal(r.area, false);
  assert.equal(m.area, true);
  // Against the part's measures: the face short at 0.1 mm alone (mesh.areaOff), and outlined as failed there alone.
  // (The faces in error kept, so nothing is withheld: manufacturing withholds the face, 17.6% short past its 15%.)
  const rm = await run('rendering', true), mm = await run('manufacturing', true, true);
  assert.equal(rm.areaOff, false);
  assert.deepEqual(mm.areaOff, [long.entityId]);
  assert.ok(!rm.outlined.includes(long.entityId));
  assert.ok(mm.outlined.includes(long.entityId));
});

test('timeLimited: under manufacturing and analysis a part\'s request carries a time limit of its expected triangles '
  + '(each face\'s at most the ceiling) at the target\'s ms per triangle; none under rendering, where nothing counts, '
  + 'the count fails or is none', async () => {
  const req = (target: 'rendering' | 'manufacturing' | 'analysis'): TessellationRequest => ({ format: 'cad-brep',
    data: new Uint8Array(big.buffer), linearDeflection: 0.1, angularDeflection: 0.5, target: TARGETS[target] });
  const asked: unknown[] = [];
  const counts = (count: number[]) => async (r: unknown) => {
    asked.push(r);
    return { entityId: Float64Array.from(count, (_, i) => i + 1), count: Float64Array.from(count) };
  };
  // Faces of 3 M, 20 M (the ceiling 10 M), NaN and 0: 13 M at 0.3125 ms, 4062.5 s.
  const four = counts([3e6, 20e6, NaN, 0]);
  for (const t of ['manufacturing', 'analysis'] as const) {
    assert.deepEqual((await timeLimited(req(t), TARGETS[t], four)).timeLimit,
      { atLeastMs: 13e6 * 0.3125, expected: 13e6, msPerTriangle: 0.3125 }, t);
  }
  // (Counted at the request's parameters, its model and deflections.)
  const one = asked[0] as TessellationRequest;
  assert.deepEqual([one.linearDeflection, one.angularDeflection, one.data.length],
    [0.1, 0.5, big.buffer.byteLength]);
  asked.length = 0;
  assert.equal((await timeLimited(req('rendering'), TARGETS.rendering, four)).timeLimit, undefined);
  assert.equal(asked.length, 0);
  assert.equal((await timeLimited(req('manufacturing'), TARGETS.manufacturing)).timeLimit, undefined);
  assert.equal((await timeLimited(req('manufacturing'), TARGETS.manufacturing, async () => {
    throw new Error('timed out');
  })).timeLimit, undefined);
  assert.equal((await timeLimited(req('manufacturing'), TARGETS.manufacturing, counts([0, NaN]))).timeLimit,
    undefined);
});

test('tessellateScene: its countExpected counted before each part is posted, the request carrying the time limit '
  + 'under manufacturing, not under rendering', async () => {
  const posted = async (target: 'rendering' | 'manufacturing') => {
    const t = fake(() => sound(small));
    let counted = 0;
    await tessellateScene(sceneOf(small), t, { target, linearDeflection: 0.1, angularDeflection: 0.5,
      countExpected: async () => (counted++, { entityId: Float64Array.of(1, 2), count: Float64Array.of(4e6, 6e6) }) });
    return { timeLimit: t.seen[0]!.timeLimit, counted };
  };
  assert.deepEqual(await posted('manufacturing'), { timeLimit: { atLeastMs: 3.125e6, expected: 1e7,
    msPerTriangle: 0.3125 }, counted: 1 });
  assert.deepEqual(await posted('rendering'), { timeLimit: undefined, counted: 0 });
});

test('tessellateScene counts by default with the tessellator\'s own countExpected (a pool\'s), passed on by '
  + 'FallbackTessellator; countExpected false never; a part the tessellator holds isn\'t counted', async () => {
  const counting = (holds = false) => {
    const t = fake(() => sound(small));
    let counted = 0;
    return Object.assign(t, {
      countExpected: async () => (counted++, { entityId: Float64Array.of(1), count: Float64Array.of(1e7) }),
      holds: async () => holds, counted: () => counted });
  };
  const run = async (t: Tessellator, extra: { countExpected?: false } = {}) =>
    tessellateScene(sceneOf(small), t, { target: 'manufacturing', linearDeflection: 0.1, angularDeflection: 0.5,
      ...extra });
  const limit = { atLeastMs: 3.125e6, expected: 1e7, msPerTriangle: 0.3125 };
  const a = counting();
  await run(a);
  assert.deepEqual([a.counted(), a.seen[0]!.timeLimit], [1, limit]);
  const b = counting();
  await run(b, { countExpected: false });
  assert.deepEqual([b.counted(), b.seen[0]!.timeLimit], [0, undefined]);
  const c = counting(true);
  await run(c);
  assert.deepEqual([c.counted(), c.seen[0]!.timeLimit], [0, undefined]);
  // FallbackTessellator: the primary's, else the fallback's, else none.
  const p = counting(), f = counting(), plain = fake(() => sound(small));
  await new FallbackTessellator(p, f).countExpected!({ data: new Uint8Array(1), linearDeflection: 1,
    angularDeflection: 1 });
  assert.deepEqual([p.counted(), f.counted()], [1, 0]);
  await new FallbackTessellator(plain, f).countExpected!({ data: new Uint8Array(1), linearDeflection: 1,
    angularDeflection: 1 });
  assert.equal(f.counted(), 1);
  assert.equal(new FallbackTessellator(plain, fake(() => sound(small))).countExpected, undefined);
  // (A backend on this thread, without one: nothing counted, no limit.)
  const d = fake(() => sound(small));
  await run(d);
  assert.equal(d.seen[0]!.timeLimit, undefined);
});
