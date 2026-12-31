// chooseFileMeshes (file-choice.ts): a part's slot filled with the coarsest of its file meshes that meets the target by
// its records; a B-rep part's only where the records cover every face of the model, measured, and its tessParams ask
// no looser; a part without a B-rep its best whatever, with a summary of what it fails.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BrepBuilder, type BrepData } from '@ncotb/cad-brep';
import { box } from '../../cad-brep/test/models.ts';
import { CHECK, chooseFileMeshes, coded, hasCode, judgeFileMeshes, type JudgeMeshRequest, type Mesh, type Part,
  type Scene, type TessellationParameters }
  from '../src/index.ts';
import { emptyRecords } from '../src/records.ts';
import { type Triage, type TriageInput, triagePart } from '../src/triage.ts';

/** A unit cube: faces 21 to 26. */
function cube(): BrepData {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const solid = b.addBody({ kind: 'solid', members: [{ ref: box(b, [1, 1, 1], [0, 0, 0], 0), sense: true }], id: 100 });
  b.addItem({ kind: 'body', ref: solid, id: 101 });
  return b.finish();
}
const FACES = [21, 22, 23, 24, 25, 26];

/**
 * A file mesh of `triangles` triangles with records of `ids`, each face meshed and measured within 0.01 mm and 2
 * degrees; `edit` changes its records.
 */
function fileMesh(triangles: number, ids = FACES, edit?: (r: ReturnType<typeof emptyRecords>) => void): Mesh {
  const r = emptyRecords(ids, 1.75);
  r.triangles.fill(2), r.area.fill(1);
  r.deflectionCheck.fill(CHECK.measured), r.maxSurfaceDeflectionMillimeters.fill(0.01);
  r.surfaceAngleCheck.fill(CHECK.measured), r.maxSurfaceAngleDeviationDegrees.fill(2);
  edit?.(r);
  return { origin: [0, 0, 0], provenance: 'file', positions: new Float32Array(9),
    indices: new Uint32Array(3 * triangles), faces: [], faceTriageRecords: r };
}

const part = (meshes: Mesh[], brep = true): Part => ({ name: 'p', sources: [{ format: 'step', id: 7 }],
  properties: {}, origin: [0, 0, 0], meshesFromFile: meshes, ...(brep ? { brep: { model: cube() } } : {}) });

const sceneOf = (parts: Part[]): Scene => ({ unit: 'millimetre', parts, components: [], roots: [], materials: [],
  layers: [], overrides: [], properties: {}, diagnostics: [] });

// 0.1 mm and 15 degrees.
const LIMITS = { linearDeflection: 0.1, angularDeflection: Math.PI / 12 };

const params = (deflection: number, angle: number): TessellationParameters => ({ primaryBackend: 'kerne',
  primaryBackendVersion: '1', target: 'rendering', deflectionLimitMillimeters: deflection,
  surfaceAngleLimitDegrees: angle, edgeAngleLimitDegrees: 10, minTriCornerLimitDegrees: 0, keepFailingFaces: false });

test('a B-rep part: the coarsest file mesh meeting the target fills its slot (and the export slot when asked), the '
  + 'file\'s order on a tie', async () => {
  const [fine, coarse, also] = [fileMesh(40), fileMesh(12), fileMesh(12)];
  const p = part([fine, coarse, also]);
  const r = await chooseFileMeshes(sceneOf([p]), { target: 'manufacturing', ...LIMITS, forExport: true });
  assert.equal(p.meshForManufacturing, coarse);
  assert.equal(p.meshForExport, coarse);
  assert.deepEqual([...r.chosen], [[0, coarse]]);
  assert.deepEqual(r.diagnostics, []);
  // Without forExport, the target's slot alone.
  const q = part([fine]);
  await chooseFileMeshes(sceneOf([q]), { target: 'rendering', ...LIMITS });
  assert.deepEqual([q.meshForRendering, q.meshForExport], [fine, undefined]);
});

test('a B-rep part\'s file mesh qualifies only with a measured row with triangles for every face of the model',
  async () => {
  const cases: [string, Mesh][] = [
    ['a face without a row', fileMesh(1, FACES.slice(1))],
    ['a row without triangles', fileMesh(1, FACES, (r) => { r.triangles[2] = 0; })],
    ['a distance unmeasured', fileMesh(1, FACES, (r) => { r.deflectionCheck[3] = CHECK.unmeasured; })],
    ['an angle unmeasured', fileMesh(1, FACES, (r) => { r.surfaceAngleCheck[4] = CHECK.unmeasured; })],
    ['no records', { ...fileMesh(1), faceTriageRecords: undefined }],
    ['a face past the deflection', fileMesh(1, FACES, (r) => { r.maxSurfaceDeflectionMillimeters[0] = 5; })],
  ];
  for (const [what, bad] of cases) {
    const good = fileMesh(30);
    const p = part([bad, good]);
    await chooseFileMeshes(sceneOf([p]), { target: 'manufacturing', ...LIMITS });
    assert.equal(p.meshForManufacturing, good, what);
    // Alone: nothing chosen, the part left to be tessellated.
    const alone = part([bad]);
    const r = await chooseFileMeshes(sceneOf([alone]), { target: 'manufacturing', ...LIMITS });
    assert.deepEqual([alone.meshForManufacturing, r.chosen.size, r.diagnostics], [undefined, 0, []], what);
  }
  // A row for a face the model lacks too: still qualifies. An unmeasurable check (the judge tried): as triage says.
  for (const ok of [fileMesh(1, [...FACES, 99]), fileMesh(1, FACES, (r) => {
    r.deflectionCheck[0] = CHECK.unmeasurable; })]) {
    const p = part([ok]);
    await chooseFileMeshes(sceneOf([p]), { target: 'manufacturing', ...LIMITS });
    assert.equal(p.meshForManufacturing, ok);
  }
});

test('a file mesh\'s tessParams: no looser than the limits in effect (finer or equal qualify); without them the '
  + 'records alone decide', async () => {
  const degrees = 15;
  for (const [deflection, angle, ok] of [[0.1, degrees, true], [0.05, 5, true], [0.1000001, degrees, false],
    [0.1, degrees + 1e-6, false]] as const) {
    const m = { ...fileMesh(1), tessParams: params(deflection, angle) };
    const p = part([m]);
    await chooseFileMeshes(sceneOf([p]), { target: 'manufacturing', ...LIMITS });
    assert.equal(p.meshForManufacturing, ok ? m : undefined, `${deflection} ${angle}`);
  }
  // A part without a B-rep: tessParams don't refuse its one mesh.
  const m = { ...fileMesh(1), tessParams: params(1, 90) };
  const q = part([m], false);
  await chooseFileMeshes(sceneOf([q]), { target: 'manufacturing', ...LIMITS });
  assert.equal(q.meshForManufacturing, m);
});

test('a file mesh whose tessParams give a position grid\'s step fills the rendering slot alone; oct16 normals '
  + 'refuse no target', async () => {
  for (const brep of [true, false]) {
    for (const target of ['rendering', 'manufacturing', 'analysis'] as const) {
      const slot = ({ rendering: 'meshForRendering', manufacturing: 'meshForManufacturing',
        analysis: 'meshForAnalysis' } as const)[target];
      const grid = { ...fileMesh(1), tessParams: { ...params(0.1, 15), positionStep: 0.001 } };
      const p = part([grid], brep);
      await chooseFileMeshes(sceneOf([p]), { target, ...LIMITS });
      assert.equal(p[slot], target === 'rendering' ? grid : undefined, `${brep} ${target}`);
      // The finer mesh without a grid chosen over the coarser on one.
      const fine = { ...fileMesh(4), tessParams: { ...params(0.1, 15), octNormals: true } };
      const q = part([{ ...grid }, fine], brep);
      await chooseFileMeshes(sceneOf([q]), { target, ...LIMITS });
      assert.equal(q[slot], target === 'rendering' ? q.meshesFromFile![0] : fine, `${brep} ${target} both`);
    }
  }
});

test('a face triage would send to the fallback disqualifies: under analysis a warning too, under rendering not',
  async () => {
  // 0.15 mm against 0.1: past the limit, short of the error level.
  const warned = () => fileMesh(1, FACES, (r) => { r.maxSurfaceDeflectionMillimeters[0] = 0.15; });
  for (const [target, chosen] of [['rendering', true], ['analysis', false]] as const) {
    const m = warned();
    const p = part([m]);
    await chooseFileMeshes(sceneOf([p]), { target, ...LIMITS });
    const slot = target === 'rendering' ? p.meshForRendering : p.meshForAnalysis;
    assert.equal(slot, chosen ? m : undefined, target);
    // Without a B-rep, kept under analysis with a summary, failing nothing: no face in error.
    const bare = part([warned()], false);
    const r = await chooseFileMeshes(sceneOf([bare]), { target, ...LIMITS });
    assert.deepEqual([r.chosen.size, r.failing, r.diagnostics.length], [1, [], target === 'analysis' ? 1 : 0], target);
  }
});

test('rendering judges a B-rep part\'s file mesh at the floored deflection (a fraction of the part\'s size)',
  async () => {
  // A deflection far below the floor: a face at 1e-6 mm passes only against the floor (1e-5 x the cube's size).
  const tiny = { linearDeflection: 1e-9, angularDeflection: LIMITS.angularDeflection };
  for (const [target, chosen] of [['rendering', true], ['manufacturing', false]] as const) {
    const m = fileMesh(1, FACES, (r) => r.maxSurfaceDeflectionMillimeters.fill(1e-6));
    const p = part([m]);
    await chooseFileMeshes(sceneOf([p]), { target, ...tiny });
    assert.equal(target === 'rendering' ? p.meshForRendering : p.meshForManufacturing, chosen ? m : undefined,
      target);
  }
});

test('a part without a B-rep: the coarsest passing; else the fewest faces failing, kept with a summary (failing where '
  + 'a face is in error); one without records as it is', async () => {
  const fail = (n: number, triangles: number) => fileMesh(triangles, FACES, (r) => {
    for (let k = 0; k < n; k++) r.maxSurfaceDeflectionMillimeters[k] = 5; });
  const passing = fileMesh(50);
  const a = part([fail(1, 1), passing], false);
  const b1 = fail(2, 3), b2 = fail(1, 9), b3 = fail(1, 8);
  const b = part([b1, b2, b3], false);
  const bare = [{ ...fileMesh(20), faceTriageRecords: undefined }, { ...fileMesh(10), faceTriageRecords: undefined }];
  const c = part(bare, false);
  const d: Part = { ...part([], false), meshesFromFile: undefined };
  const r = await chooseFileMeshes(sceneOf([a, b, c, d]), { target: 'manufacturing', ...LIMITS, forExport: true });
  assert.deepEqual([a.meshForExport, b.meshForExport, c.meshForExport, d.meshForExport], [passing, b3, bare[1],
    undefined]);
  assert.deepEqual([...r.chosen.keys()], [0, 1, 2]);
  assert.deepEqual(r.failing, [1]);
  // Only b's, its face 21 in error by distance, kept.
  assert.equal(r.diagnostics.length, 1);
  const s = r.diagnostics[0]!;
  assert.ok(hasCode(s, 'target.summary'));
  assert.deepEqual([s.severity, s.source, s.data.withheld, s.data.kept, s.data.errors],
    ['warning', { format: 'step', id: 7 }, [], [21], [{ criterion: 'crit-distance', faces: [21] }]]);
});

test('the triage given counts a B-rep part\'s faces with its model and the target\'s limits; a part without one is '
  + 'classed here', async () => {
  const asked: TriageInput[] = [];
  const triage: Triage = async (input) => (asked.push(input), triagePart(input));
  const p = part([fileMesh(1)]), q = part([fileMesh(1)], false);
  await chooseFileMeshes(sceneOf([p, q]), { target: 'manufacturing', ...LIMITS, triage });
  assert.equal(asked.length, 1);
  const req = asked[0]!.request;
  assert.deepEqual(new Uint8Array(req.data), new Uint8Array(p.brep!.model.buffer));
  assert.equal(req.linearDeflection, 0.1);
  assert.equal(req.angularDeflection, LIMITS.angularDeflection);
  assert.equal(asked[0]!.target.name, 'manufacturing');
  assert.ok(p.meshForManufacturing && q.meshForManufacturing);
});

test('judgeFileMeshes: each file mesh without records judged, at its own deflections else those in effect (the '
  + 'linear floored for a B-rep part), against its model; records and defect faces set; in the parts\' order',
async () => {
  const asked: JudgeMeshRequest[] = [];
  const recs = fileMesh(1).faceTriageRecords!;
  // Later meshes answer first.
  const judge = async (req: JudgeMeshRequest) => {
    asked.push(req);
    const k = asked.length;
    await new Promise((res) => setTimeout(res, 30 - 10 * k));
    return { records: recs, defectFaces: k === 1 ? [22] : [], diagnostics: [{ ...coded('warning',
      'pool.recordInputsFailed', { error: `${k}` }) }], ...(req.model ? { sourceBrepHash: `h${k}` } : {}) };
  };
  const bare = (triangles: number) => ({ ...fileMesh(triangles), faceTriageRecords: undefined });
  const own = { ...bare(2), tessParams: params(0.03, 10) }, judged = fileMesh(3), plain = bare(4), loose = bare(5);
  const p = part([own, judged, plain]), q = part([loose], false);
  q.sources = [{ format: 'gltf', id: 9 }];
  // (Its analysis passed beside its model: a stand-in buffer.)
  p.brep!.analysis = { buffer: new ArrayBuffer(4) } as never;
  const said = await judgeFileMeshes(sceneOf([p, q]), { judge, target: 'rendering', linearDeflection: 1e-9,
    angularDeflection: 0.2, concurrency: 3 });
  // The judged mesh not asked again; the others in order, each with its deflection and model.
  assert.equal(asked.length, 3);
  assert.deepEqual(asked.map((x) => x.mesh), [own, plain, loose]);
  const floor = 1e-5 * Math.sqrt(3);
  assert.equal(asked[0]!.deflection, 0.03);
  assert.ok(Math.abs(asked[1]!.deflection - floor) < 1e-15, `${asked[1]!.deflection}`);
  assert.equal(asked[2]!.deflection, 1e-9);
  // (The angle: its own, 10 degrees, in radians; else the one in effect.)
  assert.deepEqual(asked.map((x) => x.angularDeflection), [10 * Math.PI / 180, 0.2, 0.2]);
  assert.deepEqual(asked[0]!.model, new Uint8Array(p.brep!.model.buffer));
  assert.equal(asked[2]!.model, undefined);
  assert.deepEqual([asked[0]!.analysis?.length, asked[2]!.analysis], [4, undefined]);
  for (const m of [own, plain, loose]) assert.equal(m.faceTriageRecords, recs);
  assert.deepEqual([own.defectFaces, plain.defectFaces, loose.defectFaces], [[22], undefined, undefined]);
  assert.deepEqual([own.sourceBrepHash, plain.sourceBrepHash, loose.sourceBrepHash], ['h1', 'h2', undefined]);
  // The judges' diagnostics in the meshes' order, each given its part's source.
  assert.deepEqual(said.map((d) => [hasCode(d, 'pool.recordInputsFailed') && d.data.error, d.source]),
    [['1', { format: 'step', id: 7 }], ['2', { format: 'step', id: 7 }], ['3', { format: 'gltf', id: 9 }]]);
  // None in effect: a mesh without its own judged without one.
  asked.length = 0;
  const again = bare(6);
  await judgeFileMeshes(sceneOf([part([again, { ...bare(7), tessParams: params(0.03, 20) }])]), { judge,
    target: 'rendering', linearDeflection: 1e-9 });
  assert.deepEqual(asked.map((x) => x.angularDeflection), [undefined, 20 * Math.PI / 180]);
});

test('judgeFileMeshes: a judging that fails leaves the mesh without records, a pool.judgeFailed warning; the choice '
  + 'then passes a B-rep part by', async () => {
  const m = { ...fileMesh(1), faceTriageRecords: undefined };
  const p = part([m]);
  const s = sceneOf([p]);
  const said = await judgeFileMeshes(s, { judge: async () => { throw new Error('lost'); }, target: 'manufacturing',
    linearDeflection: 0.1 });
  assert.deepEqual(said.map((d) => [d.severity, d.code, d.data, d.source]), [['warning', 'pool.judgeFailed',
    { error: 'lost' }, { format: 'step', id: 7 }]]);
  assert.equal(m.faceTriageRecords, undefined);
  assert.equal((await chooseFileMeshes(s, { target: 'manufacturing', ...LIMITS })).chosen.size, 0);
});
