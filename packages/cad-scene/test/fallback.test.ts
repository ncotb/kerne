import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TessellatorInfo } from '../src/tessellator.ts';
import { cube } from '../../cad-brep/test/models.ts';
import { quads, withPoint } from './meshes.ts';
import { areaOracle, coded, composeResults, failedError, FallbackTessellator, hasCode, judgeResult, type MeshProblem,
  openEdgesError, openEdgesMessage, oracleAreas, oracleMeasures, PoolError, type Scene, setAreaOracle, TARGETS,
  tessellateScene, type TessellationRequest, type TessellationResult, type Tessellator } from '../src/index.ts';
import { areaOracle as cadOracle, init as initOracle } from '@ncotb/cad-oracle';
import { checkSplitOf, splitByPosition, topologyProblems } from '../src/split.ts';
import { NO_AREA_ORACLE, NO_MESH_JUDGE, setMeshJudge } from '../src/index.ts';
import './geom-module.ts';

// (No mesh judge on this thread: the faces a judge would take stay CHECK.unmeasured.)
setMeshJudge(NO_MESH_JUDGE);
// cad-oracle as this thread's area oracle, as every host that judges sets it (cad-scene has none of its own).
const ORACLE = cadOracle(await initOracle());
setAreaOracle(ORACLE);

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
  target: TARGETS.rendering, data: new Uint8Array(model.buffer), linearDeflection: 0.01, angularDeflection: 0.5,
    ...extra });

test('judge: a sound result passes; each problem is counted and said', () => {
  const ok = judgeResult(sound(), model, 0.01);
  assert.deepEqual(ok, { ok: true, problems: [] });
  // A face without triangles (whether or not the backend said so: the model's face list tells).
  const gone = judgeResult(withoutFace(sound(), 23), model, 0.01);
  assert.deepEqual(gone, { ok: false, problems: [faces('failed')] });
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
  assert.deepEqual([...oracleAreas(model)].map(([id, a]) => [id, Math.round(a.area * 1e9) / 1e9,
    Math.round(a.perimeter * 1e9) / 1e9]), FACES.map((id) => [id, 1, 4]));
  // Another area oracle set on this thread is what oracleAreas and oracleMeasures use (given the analysis), until
  // set back.
  const seen: (Uint8Array | undefined)[] = [];
  setAreaOracle({ name: 'other', areas: (_m, a) => (seen.push(a),
    new Map([[21, { area: 2, perimeter: 5, error: 0.1 }]])) });
  try {
    assert.equal(areaOracle().name, 'other');
    assert.deepEqual(oracleMeasures(model, new Uint8Array([7])), [{ entityId: 21, area: 2, perimeter: 5, error: 0.1 }]);
    assert.deepEqual(seen, [new Uint8Array([7])]);
  } finally {
    setAreaOracle(ORACLE);
  }
  assert.equal(areaOracle(), ORACLE);
  // None set: asking throws AreaOracleError (noAreaOracle), there being no fallback; NO_AREA_ORACLE, no areas.
  setAreaOracle(undefined);
  try {
    assert.throws(() => oracleAreas(model), { name: 'AreaOracleError', code: 'noAreaOracle' });
    setAreaOracle(NO_AREA_ORACLE);
    assert.equal(oracleAreas(model).size, 0);
  } finally {
    setAreaOracle(ORACLE);
  }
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
      data: { backend: 'b', kind: 'other', reason: 'something else' } }] });
  // "Faces failed to mesh" is counted by the faces, not again as an error.
  const said = { ...withoutFace(sound(), 23), diagnostics: [failedError([])] };
  assert.deepEqual(judgeResult(said, model, 0.01).problems, [faces('failed')]);
  // A failed part, and a request that threw.
  const failed = judgeResult(failedPart(), model, 0.01);
  assert.deepEqual(failed, { ok: false, problems: [{ kind: 'said', text: 'OCCT: it broke', code: 'mesh.partFailed',
    data: { backend: 'OCCT', kind: 'readFailed', reason: 'it broke' } }] });
  // (A coded error carried with its code and data.)
  const broke = coded('error', 'mesh.partFailed', { backend: 'b', kind: 'trap', reason: 'it broke' });
  assert.deepEqual(judgeResult({ ...failedPart(), diagnostics: [broke] }, model, 0.01).problems, [{ kind: 'said',
    text: broke.message, code: 'mesh.partFailed', data: { backend: 'b', kind: 'trap', reason: 'it broke' } }]);
  assert.deepEqual(judgeResult(new Error('timed out'), model, 0.01),
    { ok: false, problems: [{ kind: 'threw', error: 'timed out' }] });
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

/** The sound cube with an error saying it's open along `n` edges. */
const opened = (n: number): TessellationResult => ({ ...sound(), diagnostics: [openEdgesError(n)] });
/** The sound cube but face 24 measured 0.5 by the oracle (meshed at 1: over). */
const over = (): TessellationResult => ({ ...sound(), oracle: [{ entityId: 24, area: 0.5, perimeter: 3 }] });
/** The sound cube but face 24 measured 2 by the backend and the oracle (meshed at 1: short). */
const short = (): TessellationResult => ({ ...sound(), oracle: [{ entityId: 24, area: 2, perimeter: 6 }] });

test('fallback: info joins both; timeout the primary\'s; dispose both; tessellateScene names who meshed', async () => {
  const a = fake('a', failedPart), b = fake('b', sound);
  const t = new FallbackTessellator(a, b);
  await t.init();
  assert.deepEqual(t.info, { name: 'a+b', backends: { primary: 'a', fallback: 'b',
    primaryVersion: '1', fallbackVersion: '1' }, version: '1; fallback b 1',
    license: 'A; B', formats: ['cad-brep'], supportsFaceIds: true, supportsEdges: true, supportsCurves: false });
  assert.equal(t.timeoutMs, 1000);
  assert.equal(new FallbackTessellator(fake('a', sound), fake('a', sound)).info.license, 'A');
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
  assert.deepEqual(new FallbackTessellator(opted('a', { builds: { a: 'native', 'cad-oracle': 'wasm' } }),
    opted('b', { builds: { b: 'wasm', 'cad-oracle': 'native' } })).info.builds,
  { a: 'native', 'cad-oracle': 'wasm', 'fallback.b': 'wasm', 'fallback.cad-oracle': 'native' });
  assert.deepEqual(new FallbackTessellator(opted('a', {}), opted('b', { builds: { b: 'wasm' } })).info.builds,
    { 'fallback.b': 'wasm' });
  assert.equal('builds' in new FallbackTessellator(opted('a', {}), opted('b', {})).info, false);
  const scene: Scene = { unit: 'millimetre', components: [], roots: [], materials: [], layers: [], overrides: [],
    properties: {}, diagnostics: [], parts: [{ name: 'p', sources: [{ format: 'step', id: 7 }], properties: {},
      origin: [0, 0, 0], brep: { model } }] };
  const r = await tessellateScene(scene, t, { target: 'rendering' });
  // The part the primary failed: every face's triangles the fallback's (its whole), on the mesh too.
  const m = scene.parts[0]!.meshForRendering!;
  assert.deepEqual([m.tessParams!.primaryBackend, m.tessParams!.fallbackBackend, m.facesFromFallback],
    ['a', 'b', 'all']);
  assert.equal(scene.parts[0]!.measures!.by, 'b 1');
  assert.equal(r.diagnostics[0]!.severity, 'warning');
  t.dispose();
  assert.deepEqual([a.disposed(), b.disposed()], [1, 1]);
  // Nested: the inner one's result says which of its backends made it.
  const inner = new FallbackTessellator(fake('b', failedPart), fake('c', sound));
  const outer = new FallbackTessellator(fake('a', failedPart), inner);
  await outer.init();
  const nested = await outer.tessellate(request());
  assert.equal(nested.backend, 'c 1');
  // (Whose by the outer one's backends: the inner one's meshedBy replaced.)
  const all = [...new Set(sound().faces.filter((x) => x.count > 0).map((x) => x.entityId!))].sort((x, y) => x - y);
  assert.deepEqual(nested.meshedBy, { primary: 'a', fallback: 'b+c', faces: all, whole: true });
  // The primary's sound: none of its faces the fallback's.
  const own = await new FallbackTessellator(fake('a', sound), fake('b', sound)).tessellate(request());
  assert.deepEqual(own.meshedBy, { primary: 'a', fallback: 'b', faces: [] });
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
  // (The primary's model named on the composite: both are of the one request.)
  assert.equal(composeResults(model, { ...a, sourceBrepHash: 'p' }, b, new Set([21])).sourceBrepHash, 'p');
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
  const topo = (r: TessellationResult): TessellationResult => ({ ...r, ...splitByPosition(r.positions, r.indices),
    splitOfBy: 'topology' });
  const ct = composeResults(model, topo(a), topo(b), new Set([21, across]));
  assert.deepEqual([ct.splitOfBy, checkSplitOf(ct)], ['topology', []]);
  const seam = topologyProblems(ct).problems;
  assert.ok(seam.length === 1 && seam[0]!.kind === 'boundary', JSON.stringify(seam));
  const cp = composeResults(model, topo(a), b, new Set([21, across]));
  assert.deepEqual([cp.splitOfBy, cp.splitOf], ['position', splitByPosition(cp.positions, cp.indices).splitOf]);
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
  assert.deepEqual(judgeResult(withoutFace(sound(), 23), model, 2).problems, [faces('failed')]);
  // A face the result has no range for at all: the same.
  const left = { ...sound(), faces: sound().faces.filter((f) => f.entityId !== 23) };
  assert.deepEqual(judgeResult(left, model, 2).problems, [faces('failed')]);
});
