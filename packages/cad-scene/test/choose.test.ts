// The choice of each face's mesh by a target (the package's README.md, choosing a mesh): FallbackTessellator's
// per-face choice with TessellationRequest.target, and tessellateScene's `target` (its limits asked, faces in error
// withheld, the level keyed by the target).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cube } from '../../cad-brep/test/models.ts';
import { quads } from './meshes.ts';
import { judgeByTarget } from '../src/tessellate.ts';
import { CHECK, chooseLod, coded, type Diagnostic, faceRecords, FallbackTessellator, hasCode, oracleMeasures,
  type Scene, TARGETS, tessellateScene, type TessellationRequest, type TessellationResult, type Tessellator,
  type TriageInput, triagePart } from '../src/index.ts';
import { NO_MESH_JUDGE, setMeshJudge } from '../src/index.ts';
import './host-modules.ts';

// (No mesh judge on this thread: the faces a judge would take stay CHECK.unmeasured.)
setMeshJudge(NO_MESH_JUDGE);

const model = cube().finish();
const FACES = [21, 22, 23, 24, 25, 26];

/**
 * A diagnostic in brief, by its code and data: a face's verdict (face, whose mesh, error or warning, the criteria
 * found, the fallback's mesh's criteria), a face without triangles (who didn't mesh it, the fallback's criteria), the
 * fallback's (faces, problems), or its code alone; a diagnostic without one, its words (a fake backend's).
 */
function brief(d: Diagnostic): unknown[] {
  if (hasCode(d, 'face.verdict')) {
    const x = d.data;
    return ['verdict', x.face, x.by, x.error ? 'error' : 'warning', x.findings.map((f) => f.criterion),
      ...(x.fallback ? [x.fallback.by, x.fallback.criteria] : [])];
  }
  if (hasCode(d, 'face.noTriangles')) {
    const x = d.data;
    return ['noTriangles', x.face, x.by, ...(x.fallback ? [x.fallback.by, x.fallback.criteria] : [])];
  }
  if (hasCode(d, 'fallback.faces')) return ['fallback.faces', d.data.target, d.data.faces, d.data.problems];
  if (hasCode(d, 'fallback.part')) return ['fallback.part', d.data.problems];
  if (hasCode(d, 'fallback.noBetter')) return ['fallback.noBetter', d.data.target, d.data.problems];
  if (hasCode(d, 'tessellation.failed')) return ['tessellation.failed', d.data.error];
  if (hasCode(d, 'fallback.failedToo')) return ['fallback.failedToo', d.data.error];
  return [d.code];
}

/** The cube's sound result: each face 2 triangles, measured at its true area. */
function sound(): TessellationResult {
  return { ...quads(model), measures: FACES.map((entityId) => ({ entityId, area: 1, perimeter: 4, valid: true })),
    oracle: oracleMeasures(model) };
}

const without = (r: TessellationResult, id: number): TessellationResult => ({ ...r, faces: r.faces.map((f) =>
  (f.entityId === id ? { ...f, count: 0 } : f)) });

/** `r` with face `id`'s first triangle alone: half its area, crit-area an error under rendering (past 25 %). */
const halved = (r: TessellationResult, id: number): TessellationResult => ({ ...r, faces: r.faces.map((f) =>
  (f.entityId === id ? { ...f, count: 3 } : f)) });

/**
 * `r` with a degenerate triangle (two corners one vertex) added to face `id`: crit-degenerate, a warning under every
 * target.
 */
function degenerate(r: TessellationResult, id: number): TessellationResult {
  const indices: number[] = [];
  const faces = r.faces.map((f) => {
    const start = indices.length;
    indices.push(...r.indices.subarray(f.start, f.start + f.count));
    if (f.entityId === id) indices.push(r.indices[f.start]!, r.indices[f.start]!, r.indices[f.start + 1]!);
    return { ...f, start, count: indices.length - start };
  });
  return { ...r, indices: Uint32Array.from(indices), faces };
}

/** `r` moved along x by `dx`, its edges too: sound in itself, its faces meeting no other result's. */
function moved(r: TessellationResult, dx: number): TessellationResult {
  const shift = (p: Float32Array) => p.map((x, i) => (i % 3 === 0 ? x + dx : x));
  return { ...r, positions: shift(r.positions), edgePositions: shift(r.edgePositions!) };
}

/**
 * A fake backend answering every request with `answer` (or throwing it), recording the requests; its result's records,
 * where asked and it has none, measured as a pool's worker would but without the part's size (crit-longest-edge
 * unverified, so the unit cube's quads don't fail the analysis target's longest edge on both sides); with `recorded`
 * false, none (measured by whoever calls it).
 */
function fake(name: string, answer: () => TessellationResult | Error, recorded = true) {
  const seen: TessellationRequest[] = [];
  const t: Tessellator & { seen: TessellationRequest[] } = {
    seen,
    info: { name, version: '1', license: 'A', formats: ['cad-brep'], supportsFaceIds: true, supportsEdges: true,
      supportsCurves: true },
    init: async () => {},
    tessellate: async (req) => {
      seen.push(req);
      const r = answer();
      if (r instanceof Error) throw r;
      return recorded && req.records && !r.records ? { ...r, records: faceRecords(req, r, model) } : r;
    },
    dispose: () => {},
  };
  return t;
}

const request = (extra: Partial<TessellationRequest> = {}): TessellationRequest => ({ format: 'cad-brep',
  data: new Uint8Array(model.buffer), linearDeflection: 0.01, angularDeflection: 0.5,
  target: TARGETS.rendering, ...extra });

async function both(a: () => TessellationResult | Error, b: () => TessellationResult | Error) {
  const pa = fake('a', a), pb = fake('b', b);
  const t = new FallbackTessellator(pa, pb);
  await t.init();
  return { t, pa, pb };
}

test('by target: a part passing is the primary\'s, the fallback not asked; records asked for and kept', async () => {
  const { t, pa, pb } = await both(sound, sound);
  const r = await t.tessellate(request());
  assert.equal(pb.seen.length, 0);
  assert.equal(pa.seen[0]!.records, true);
  assert.equal(r.backend, 'a 1');
  assert.deepEqual([...r.records!.entityId], FACES);
  assert.deepEqual(r.diagnostics, []);
});

test('by target: a face in error the fallback\'s where it passes there, the rest the primary\'s, said', async () => {
  const { t, pb } = await both(() => without(sound(), 23), sound);
  const r = await t.tessellate(request());
  assert.equal(pb.seen.length, 1);
  assert.equal(r.backend, 'a 1, with 1 face by b 1');
  assert.deepEqual(r.diagnostics.map(brief), [['fallback.faces', 'rendering', [23], [{ kind: 'target', count: 1,
    on: 'error', target: 'rendering' }]]]);
  // Face 23's vertices after those the primary's other faces use (composeResults keeps only the vertices used).
  const src = sound(), primary = new Set<number>();
  for (const f of src.faces) if (f.entityId !== 23) for (let k = f.start; k < f.start + f.count; k++) {
    primary.add(src.indices[k]!);
  }
  const n = primary.size;
  for (const f of r.faces) {
    const vs = [...r.indices.subarray(f.start, f.start + f.count)];
    assert.ok(vs.length && vs.every((v) => (f.entityId === 23 ? v >= n : v < n)), `face ${f.entityId}`);
  }
  assert.ok(r.records!.triangles.every((x) => x > 0));
});

test('by target: warnings send the part to the fallback only where the target asks on them (analysis); a passing '
  + 'face of it taken over a warned one', async () => {
  for (const target of [TARGETS.rendering, TARGETS.manufacturing, TARGETS.analysis]) {
    const { t, pb } = await both(() => degenerate(sound(), 22), sound);
    const r = await t.tessellate(request({ target }));
    assert.equal(pb.seen.length, target.name === 'analysis' ? 1 : 0, target.name);
    assert.equal(r.backend, target.name === 'analysis' ? 'a 1, with 1 face by b 1' : 'a 1', target.name);
  }
});

test('by target: once asked, only the faces the target wants replaced taken: one in error under every target, one '
  + 'warned of only under analysis', async () => {
  for (const target of [TARGETS.rendering, TARGETS.manufacturing, TARGETS.analysis]) {
    const { t } = await both(() => degenerate(without(sound(), 23), 22), sound);
    const r = await t.tessellate(request({ target }));
    const n = target.name === 'analysis' ? 2 : 1;
    assert.equal(r.backend, `a 1, with ${n} face${n > 1 ? 's' : ''} by b 1`, target.name);
    assert.deepEqual(brief(r.diagnostics[0]!), ['fallback.faces', target.name, n > 1 ? [22, 23] : [23],
      [{ kind: 'target', count: n, on: n > 1 ? 'warn' : 'error', target: target.name }]], target.name);
  }
});

test('by target: both warned, the better by criteria, the primary\'s on a tie (said in a note)', async () => {
  // (Two degenerate triangles against one: crit-degenerate's count.)
  const { t } = await both(() => degenerate(degenerate(sound(), 22), 22), () => degenerate(sound(), 22));
  const r = await t.tessellate(request({ target: TARGETS.analysis }));
  assert.equal(r.backend, 'a 1, with 1 face by b 1');
  const tie = await both(() => degenerate(sound(), 22), () => degenerate(sound(), 22));
  const s = await tie.t.tessellate(request({ target: TARGETS.analysis }));
  assert.equal(s.backend, 'a 1');
  assert.deepEqual(brief(s.diagnostics[0]!), ['fallback.noBetter', 'analysis', [{ kind: 'target', count: 1,
    on: 'warn', target: 'analysis' }]]);
});

test('by target: both in error, the primary\'s kept (tessellateScene withholds it); a failed part the fallback\'s '
  + 'whole; the fallback failing too, the primary\'s', async () => {
  const e = await both(() => without(sound(), 23), () => without(sound(), 23));
  assert.equal((await e.t.tessellate(request())).backend, 'a 1');
  const broke = coded('error', 'mesh.partFailed', { backend: 'a', kind: 'readFailed', reason: 'it broke' });
  const failed = (): TessellationResult => ({ origin: [0, 0, 0], positions: new Float32Array(),
    indices: new Uint32Array(), faces: [], splitOfBy: 'position', diagnostics: [broke] });
  const f = await both(failed, sound);
  const r = await f.t.tessellate(request());
  assert.equal(r.backend, 'b 1');
  assert.deepEqual(brief(r.diagnostics[0]!), ['fallback.part', [{ kind: 'noTriangles' }]]);
  const thrown = await both(() => new Error('timeout'), sound);
  assert.equal((await thrown.t.tessellate(request())).backend, 'b 1');
  // (Both threw: a failed part with both errors, not an exception; the primary threw and the fallback has no
  // triangles: the fallback's result, its errors with it.)
  const none = await both(() => new Error('timeout'), () => new Error('also'));
  assert.deepEqual((await none.t.tessellate(request())).diagnostics.map(brief), [['tessellation.failed', 'timeout'],
    ['fallback.failedToo', 'also']]);
  const empty = await both(() => new Error('timeout'), failed);
  const e2 = await empty.t.tessellate(request());
  assert.equal(e2.backend, 'b 1');
  assert.deepEqual(e2.diagnostics.map(brief), [['fallback.part', [{ kind: 'threw', error: 'timeout' }]],
    ['mesh.partFailed']]);
  const neither = await both(failed, () => new Error('also'));
  assert.deepEqual((await neither.t.tessellate(request())).diagnostics.map(brief), [['mesh.partFailed']]);
});

test('by target: a face taken that the join leaves unsewn put back where that\'s an error (manufacturing), kept '
  + 'where a warning (rendering)', async () => {
  // (The fallback's mesh sound in itself, but moved: its face 23 meets none of the primary's.)
  const m = await both(() => without(sound(), 23), () => moved(sound(), 0.3));
  const r = await m.t.tessellate(request({ target: TARGETS.manufacturing }));
  assert.equal(r.backend, 'a 1');
  assert.equal(r.faces.find((f) => f.entityId === 23)!.count, 0);
  const g = await both(() => without(sound(), 23), () => moved(sound(), 0.3));
  assert.equal((await g.t.tessellate(request())).backend, 'a 1, with 1 face by b 1');
});

/**
 * `r` with face `id`'s quad (its corners in loop order) as an nu x nv grid: 2 nu nv triangles, its boundary's
 * 2 (nu + nv) edges unsewn to its neighbours' quads (a warning under rendering).
 */
function grid(r: TessellationResult, id: number, nu: number, nv: number): TessellationResult {
  const f = r.faces.find((x) => x.entityId === id)!;
  const c = [0, 1, 2, 3].map((k) => [...r.positions.subarray(3 * (r.indices[f.start]! + k),
    3 * (r.indices[f.start]! + k) + 3)]);
  const base = r.positions.length / 3, pos: number[] = [...r.positions], tri: number[] = [];
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
    const u = i / nu, v = j / nv;
    for (let q = 0; q < 3; q++) pos.push((1 - u) * (1 - v) * c[0]![q]! + u * (1 - v) * c[1]![q]! + u * v * c[2]![q]!
      + (1 - u) * v * c[3]![q]!);
  }
  const at = (i: number, j: number) => base + j * (nu + 1) + i;
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    tri.push(at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j), at(i + 1, j + 1), at(i, j + 1));
  }
  const indices: number[] = [];
  const faces = r.faces.map((x) => {
    const start = indices.length;
    for (const v of x.entityId === id ? tri : r.indices.subarray(x.start, x.start + x.count)) indices.push(v);
    return { ...x, start, count: indices.length - start };
  });
  return { ...r, positions: Float32Array.from(pos), indices: Uint32Array.from(indices), faces };
}

test('by target: each side\'s crit-triangles the other\'s backend cap where it has one: a face past its limit in error '
  + 'once the fallback\'s count is shared, the fallback\'s taken', async () => {
  // Face 21 both sides' grids, warned of for their unsewn boundaries crit-manifold: the primary's 320 x 320 (204,800
  // triangles, 1,280 unsewn), the fallback's 200 x 503 (201,200, 1,406). The fallback reports its cap's count, as
  // tess-kerne does: 3,157, so crit-triangles' limit is 64 x 3,157 = 202,048 on both once shared.
  const capped = (): TessellationResult => ({ ...grid(sound(), 21, 200, 503), reported: FACES.map((entityId) => ({
    entityId, deflectionCheck: CHECK.bounded, maxSurfaceDeflectionMillimeters: 0.001, surfaceAngleCheck: CHECK.bounded,
    maxSurfaceAngleDeviationRadians: 0.01, expected: 3157 })) });
  const { t } = await both(() => without(grid(sound(), 21, 320, 320), 23), capped);
  assert.equal((await t.tessellate(request())).backend, 'a 1, with 2 faces by b 1');
  // (Without a count, the primary's face 21 unverified by crit-triangles between the floor and the ceiling, and the
  // better by crit-manifold: kept.)
  const plain = await both(() => without(grid(sound(), 21, 320, 320), 23), () => grid(sound(), 21, 200, 503));
  assert.equal((await plain.t.tessellate(request())).backend, 'a 1, with 1 face by b 1');
});

test('by target: the fallback given the expected counts the primary\'s triage had (expectedTriangles), the primary '
  + 'none; not where the primary failed the part or nothing counted', async () => {
  const counts = [100, 101, 102, 103, 104, 105];
  const reported = (r: TessellationResult): TessellationResult => ({ ...r, reported: FACES.map((entityId, k) => ({
    entityId, deflectionCheck: CHECK.bounded, maxSurfaceDeflectionMillimeters: 0.001, surfaceAngleCheck: CHECK.bounded,
    maxSurfaceAngleDeviationRadians: 0.01, expected: counts[k]! })) });
  // (Face 26 not reported: no count, left out.)
  const partly = (r: TessellationResult): TessellationResult => ({ ...r, reported: r.reported!.slice(0, 5) });
  const { t, pa, pb } = await both(() => partly(reported(without(sound(), 23))), sound);
  await t.tessellate(request());
  assert.equal(pa.seen[0]!.expectedTriangles, undefined);
  const given = pb.seen[0]!.expectedTriangles!;
  assert.deepEqual([...given.entityId], FACES.slice(0, 5));
  assert.deepEqual([...given.expected], counts.slice(0, 5));
  // (The part's size the primary's records': none measured by this fake.)
  assert.ok(Number.isNaN(given.partSize));
  // A primary whose records carry the part's size: given with the counts.
  const sized = await both(() => {
    const r = partly(reported(without(sound(), 23)));
    return { ...r, records: faceRecords({ linearDeflection: 0.01 }, r, model, { partSize: 42 }) };
  }, sound);
  await sized.t.tessellate(request());
  assert.equal(sized.pb.seen[0]!.expectedTriangles!.partSize, 42);
  // A primary reporting none, triaged here without a count: none given.
  const silent = await both(() => without(sound(), 23), sound);
  await silent.t.tessellate(request());
  assert.equal(silent.pb.seen[0]!.expectedTriangles, undefined);
  const broke = coded('error', 'mesh.partFailed', { backend: 'a', kind: 'readFailed', reason: 'it broke' });
  const failed = (): TessellationResult => ({ ...reported({ origin: [0, 0, 0], positions: new Float32Array(),
    indices: new Uint32Array(), faces: [], splitOfBy: 'position', diagnostics: [broke] }) });
  for (const primary of [failed, () => new Error('timeout')]) {
    const f = await both(primary, sound);
    await f.t.tessellate(request());
    assert.equal(f.pb.seen.length, 1);
    assert.equal(f.pb.seen[0]!.expectedTriangles, undefined);
  }
});

const scene = (): Scene => ({ roots: [], parts: [{ name: 'cube', sources: [{ id: 7 }], origin: [0, 0, 0], lods: [],
  brep: { model } }], diagnostics: [], materials: [] } as unknown as Scene);

test('tessellateScene\'s target: a face withheld that the fallback meshed too names its mesh\'s criteria as well: '
  + 'both in error, or put back in error once composed', async () => {
  const faceErrors = async (a: () => TessellationResult, b: () => TessellationResult, target: 'rendering'
    | 'manufacturing') => {
    const t = new FallbackTessellator(fake('a', a), fake('b', b));
    await t.init();
    const out = await tessellateScene(scene(), t, { target, linearDeflection: 0.01, angularDeflection: 0.5 });
    return out.diagnostics.filter((d) => d.severity === 'error' && d.code?.startsWith('face.')).map(brief);
  };
  // Both without it: crit-complete on each side, that alone said (its area follows).
  assert.deepEqual(await faceErrors(() => without(sound(), 23), () => without(sound(), 23), 'rendering'),
    [['noTriangles', 23, ['a', 'b']]]);
  // One face taken from the fallback, another without triangles on both: the composed result says it too.
  assert.deepEqual(await faceErrors(() => without(without(sound(), 23), 24), () => without(sound(), 24), 'rendering'),
    [['noTriangles', 24, ['a', 'b']]]);
  // The fallback's sound in itself but meeting none of the primary's faces: taken, unsewn once composed, an error
  // under manufacturing, so put back; the primary's has none.
  assert.deepEqual(await faceErrors(() => without(sound(), 23), () => moved(sound(), 0.3), 'manufacturing'),
    [['noTriangles', 23, ['a'], 'b', ['crit-manifold']]]);
  // The fallback's mesh of it half its area: meshed, so not named as not meshing it; its area error said.
  assert.deepEqual(await faceErrors(() => without(sound(), 23), () => halved(sound(), 23), 'rendering'),
    [['noTriangles', 23, ['a'], 'b', ['crit-area']]]);
  // Only the primary's to judge (the fallback's passing elsewhere, no part asked): its criteria alone; outside a
  // FallbackTessellator, the tessellator's name.
  const one = fake('a', () => without(sound(), 23));
  const alone = await tessellateScene(scene(), one, { target: 'rendering', linearDeflection: 0.01,
    angularDeflection: 0.5 });
  assert.deepEqual(alone.diagnostics.filter((d) => d.severity === 'error').map(brief), [['noTriangles', 23, ['a']]]);
});

test('tessellateScene\'s target: a face the primary finds unsound with no oracle area (lightarm #91480\'s case) sends '
  + 'the part to the fallback, which mends it; with no fallback, withheld as unmeasurable; a warned face taken from '
  + 'the fallback says so', async () => {
  const unsound = (): TessellationResult => ({ ...sound(), oracle: sound().oracle!.filter((o) => o.entityId !== 23),
    measures: [{ entityId: 23, area: 1, perimeter: 4, valid: false }] });
  const want = { linearDeflection: 0.01, angularDeflection: 0.5 };
  const t = new FallbackTessellator(fake('a', unsound), fake('b', sound));
  await t.init();
  const s = scene();
  const out = await tessellateScene(s, t, { target: 'rendering', ...want });
  assert.deepEqual(s.parts[0]!.lods[0]!.withheld ?? [], []);
  assert.ok(!out.diagnostics.some((d) => d.severity === 'error'));
  assert.deepEqual(out.diagnostics.filter((d) => d.code?.startsWith('fallback.')).map(brief), [['fallback.faces',
    'rendering', [23], [{ kind: 'target', count: 1, on: 'error', target: 'rendering' }]]]);
  // Alone: the face withheld, saying why, whose mesh, and as its source the face.
  const alone = await tessellateScene(scene(), fake('a', unsound), { target: 'rendering', ...want });
  const e = alone.diagnostics.filter((d) => d.severity === 'error');
  assert.deepEqual(e.map((d) => [brief(d), d.source]), [[['verdict', 23, 'a', 'error', ['crit-area']],
    { format: 'step', id: 23 }]]);
  // (Its area unmeasured: the backend finds its geometry unsound.)
  assert.deepEqual(hasCode(e[0]!, 'face.verdict') && e[0]!.data.findings.map((f) => f.unmeasured), [true]);
  // The fallback's mesh of a face taken warned of (a degenerate triangle): its warning names the fallback's mesh.
  const w = new FallbackTessellator(fake('a', () => without(sound(), 23)), fake('b', () => degenerate(sound(), 23)));
  await w.init();
  const ws = await tessellateScene(scene(), w, { target: 'rendering', ...want });
  assert.deepEqual(ws.diagnostics.filter((d) => d.source?.id === 23).map(brief), [['verdict', 23, 'b', 'warning',
    ['crit-degenerate']]]);
  // A part the primary failed (it threw), the fallback's whole: its faces' warnings name the fallback's mesh.
  const whole = new FallbackTessellator(fake('a', () => new Error('no')), fake('b', () => degenerate(sound(), 22)));
  await whole.init();
  const wh = await tessellateScene(scene(), whole, { target: 'rendering', ...want });
  assert.deepEqual(wh.diagnostics.filter((d) => d.source?.id === 22).map(brief), [['verdict', 22, 'b', 'warning',
    ['crit-degenerate']]]);
});

test('judgeByTarget: crit-smallest-angle and crit-longest-edge counted in the part\'s summary alone, a face warned of '
  + 'by them alone no warning of its own, one warned of by another criterion too naming that one alone', () => {
  const r = without(degenerate(sound(), 22), 23);
  const records = faceRecords({ linearDeflection: 0.01 }, r, model, { partSize: 1000 });
  const at = (id: number) => records.entityId.indexOf(id);
  // Face 22 a degenerate triangle crit-degenerate and a 7-degree angle crit-smallest-angle, 24 an 8-degree angle
  // crit-smallest-angle, 25 an edge 1.2 x analysis's 5 % of the part's size crit-longest-edge: warnings under analysis
  // too; 23 no triangles (k and b in error); 26 a 4-degree angle, a warning under manufacturing, an error under
  // analysis (named, as every error is); rendering judges no angle.
  records.minAngle[at(22)] = 7 * Math.PI / 180;
  records.minAngle[at(24)] = 8 * Math.PI / 180;
  records.longestEdge[at(25)] = 60;
  records.minAngle[at(26)] = 4 * Math.PI / 180;
  const ctx = { linearDeflection: 0.01, angularDeflection: 0.5, backend: 'a' };
  for (const [t, g] of [['manufacturing', false], ['analysis', true]] as const) {
    const { diagnostics } = judgeByTarget({ ...r, records }, TARGETS[t], ctx);
    const own = diagnostics.filter((d) => d.code?.startsWith('face.'));
    const ids = own.map((d) => d.source!.id);
    assert.deepEqual(ids, g ? [22, 23, 26] : [22, 23], t);
    assert.equal(own.filter((d) => d.severity === 'error').length, g ? 2 : 1);
    assert.deepEqual(own.map(brief), [['verdict', 22, 'a', 'warning', ['crit-degenerate']], ['noTriangles', 23, ['a']],
      ...(g ? [['verdict', 26, 'a', 'error', ['crit-smallest-angle']]] : [])], t);
    // (Face 26's angle: 4 degrees against the target's 10.)
    const angle = TARGETS.analysis.meshing.minAngle!;
    const small = { criterion: 'crit-smallest-angle', value: 4 * Math.PI / 180, limit: angle,
      ratio: angle / (4 * Math.PI / 180) };
    assert.deepEqual(own.map((d) => hasCode(d, 'face.verdict') && d.data.findings),
      [[{ criterion: 'crit-degenerate', value: 1 }], false, ...(g ? [[small]] : [])], t);
    const summary = diagnostics.filter((d) => !d.code?.startsWith('face.'));
    assert.equal(summary.length, 1);
    const data = hasCode(summary[0]!, 'target.summary') ? summary[0].data : undefined;
    assert.deepEqual([data?.withheld, data?.warned], g ? [[23, 26], [22, 24, 25]] : [[23], [22, 24, 26]]);
    // (By id whatever the records' order: every column reversed.)
    const n = records.entityId.length, rev = Object.fromEntries(Object.entries(records).map(([k, v]) => [k,
      ArrayBuffer.isView(v) && (v as unknown as ArrayLike<number>).length === n ? (v as Float64Array).slice()
        .reverse() : v])) as typeof records;
    const back = judgeByTarget({ ...r, records: rev }, TARGETS[t], ctx).diagnostics
      .find((d) => d.code === 'target.summary');
    assert.deepEqual(back?.data, data);
    // Each criterion with its faces: no triangles (crit-complete) and the area (crit-area) face 23's; the angle
    // (crit-smallest-angle) 22, 24 and 26, 26 an error under analysis; the edge (crit-longest-edge) 25's, under
    // analysis alone; the degenerate triangle (crit-degenerate) 22's.
    const cf = (criterion: string, faces: number[]) => ({ criterion, faces });
    assert.deepEqual([data?.errors, data?.warnings], g
      ? [[cf('crit-complete', [23]), cf('crit-area', [23]), cf('crit-smallest-angle', [26])],
        [cf('crit-smallest-angle', [22, 24]), cf('crit-longest-edge', [25]), cf('crit-degenerate', [22])]]
      : [[cf('crit-complete', [23]), cf('crit-area', [23])],
        [cf('crit-smallest-angle', [22, 24, 26]), cf('crit-degenerate', [22])]], t);
  }
  // Rendering: no angle judged, so only the degenerate triangle warned of.
  const rd = judgeByTarget({ ...r, records }, TARGETS.rendering, ctx).diagnostics;
  assert.deepEqual(rd.filter((d) => d.code?.startsWith('face.')).map((d) => d.source!.id), [22, 23]);
  const rs = rd.find((d) => d.code === 'target.summary')!;
  assert.deepEqual(hasCode(rs, 'target.summary') && [rs.data.warned, rs.data.warnings], [[22],
    [{ criterion: 'crit-degenerate', faces: [22] }]]);
});

test('judgeByTarget: the backend\'s errors that faces failed to mesh leave out the faces judged, dropped where '
  + 'nothing is left, the rest counted and named; other diagnostics as they were', () => {
  const ctx = { linearDeflection: 0.01, angularDeflection: 0.5, backend: 'a' };
  const ten = Array.from({ length: 10 }, (_, i) => 101 + i);
  const failed = (count: number, faces: number[]) => coded('error', 'mesh.facesFailed', { count, faces });
  const given: Diagnostic[] = [failed(1, [23]), failed(2, [23, 99]),
    // (Counted, not named: #23 among the 11, the records' face without triangles.)
    failed(3, []), failed(11, ten),
    coded('info', 'mesh.causes', { causes: [{ face: 23, status: 'invalidModel', cause: 'x' }] }),
    // (Not one: its words under another code, and a warning.)
    { ...coded('error', 'occt.printed', { text: 'x', charsLeftOut: 0 }), message: '1 faces failed to mesh: #23' },
    { ...failed(1, [23]), severity: 'warning' }];
  const r = without(sound(), 23);
  const records = faceRecords({ linearDeflection: 0.01 }, r, model, { partSize: 1000 });
  const { result, withheld } = judgeByTarget({ ...r, records, diagnostics: given }, TARGETS.rendering, ctx);
  assert.deepEqual(withheld, [23]);
  assert.deepEqual(result.diagnostics, [failed(1, [99]), failed(2, []), failed(10, ten), ...given.slice(4)]);
  // Nothing withheld: a face warned of (22, a degenerate triangle) has a diagnostic of its own, so it's left out too;
  // one the judge says nothing of stays named.
  const s = degenerate(sound(), 22), sr = faceRecords({ linearDeflection: 0.01 }, s, model, { partSize: 1000 });
  const kept = judgeByTarget({ ...s, records: sr, diagnostics: [failed(2, [22, 99])] }, TARGETS.rendering, ctx);
  assert.deepEqual(kept.withheld, []);
  assert.deepEqual(kept.result.diagnostics, [failed(1, [99])]);
});

test('tessellateScene\'s target: its limits in each request, faces in error withheld with an error, warnings '
  + 'counted, the level keyed by the target', async () => {
  const b = fake('a', () => degenerate(without(sound(), 23), 22), false);
  const s = scene();
  const out = await tessellateScene(s, b, { target: 'analysis', linearDeflection: 0.01, angularDeflection: 0.5 });
  const req = b.seen[0]!;
  assert.equal(req.minAngle, TARGETS.analysis.meshing.minAngle);
  assert.equal(req.maxEdge, 0.05);
  assert.equal(req.elementaryStretchCap, 1);
  assert.equal(req.elementaryWidthSize, 1);
  assert.equal(req.freeFormStretchCap, 1);
  assert.equal(req.elementaryStretchBudget, 200_000);
  assert.equal(req.freeFormStretchBudget, 200_000);
  assert.equal(req.flipShape, true);
  assert.equal(req.thinTilt, 2);
  assert.equal(req.target, TARGETS.analysis);
  assert.equal(req.records, true);
  const lod = s.parts[0]!.lods[0]!;
  assert.equal(lod.target, 'analysis');
  // The records measured here carry the part's size (the unit cube's diagonal, sqrt 3), so analysis's longest edge
  // (0.05 of it, an error past 1.5 x) holds each meshed face's two triangles, their diagonal sqrt 2, in error too.
  assert.equal(lod.records!.partSize, Math.sqrt(3));
  assert.deepEqual(lod.withheld, [21, 22, 23, 24, 25, 26]);
  const longest = out.diagnostics.filter((d) => hasCode(d, 'face.verdict') && d.data.error);
  assert.deepEqual(longest.map((d) => d.source?.id), [21, 22, 24, 25, 26]);
  for (const d of longest) {
    assert.ok(hasCode(d, 'face.verdict'));
    assert.deepEqual(d.data.findings.map((f) => f.criterion), ['crit-longest-edge']);
    assert.ok(Math.abs(d.data.findings[0]!.ratio! - Math.SQRT2 / (0.05 * Math.sqrt(3))) < 1e-12);
  }
  const all = out.diagnostics.find((d) => hasCode(d, 'target.summary'))!;
  assert.deepEqual(hasCode(all, 'target.summary') && all.data.errors, [{ criterion: 'crit-complete', faces: [23] },
    { criterion: 'crit-area', faces: [23] }, { criterion: 'crit-longest-edge', faces: [21, 22, 24, 25, 26] }]);
  // Under rendering (no longest edge asked): an error of the face's own, its source the face; a warning of each
  // face's warned of, the degenerate triangle's face's among them; the part's summary, its source the part.
  const r = scene(), rb = fake('a', () => degenerate(without(sound(), 23), 22));
  const ro = await tessellateScene(r, rb, { target: 'rendering', linearDeflection: 0.01, angularDeflection: 0.5 });
  const rl = r.parts[0]!.lods[0]!;
  assert.deepEqual(rl.withheld, [23]);
  const errors = ro.diagnostics.filter((d) => d.severity === 'error');
  assert.equal(errors.length, 1);
  assert.deepEqual(brief(errors[0]!), ['noTriangles', 23, ['a']]);
  assert.deepEqual(errors[0]!.source, { format: 'step', id: 23 });
  const w22 = ro.diagnostics.find((d) => d.severity === 'warning' && d.source?.id === 22)!;
  assert.deepEqual(brief(w22).slice(0, 4), ['verdict', 22, 'a', 'warning']);
  assert.ok(hasCode(w22, 'face.verdict')
    && w22.data.findings.some((f) => f.criterion === 'crit-degenerate' && f.value === 1));
  const summary = ro.diagnostics.filter((d) => d.code === 'target.summary');
  assert.equal(summary.length, 1);
  assert.deepEqual(hasCode(summary[0]!, 'target.summary') && [summary[0].data.withheld, summary[0].data.errors,
    summary[0].data.warnings], [[23], [{ criterion: 'crit-complete', faces: [23] },
    { criterion: 'crit-area', faces: [23] }], [{ criterion: 'crit-degenerate', faces: [22] }]]);
  assert.deepEqual(summary[0]!.source, { id: 7 });
  // (Face 22's degenerate triangle dropped by tessellateScene after: 2 a face.)
  assert.equal(rl.mesh.indices.length / 3, 10);
  // A minAngle given: its own; another target: its own level beside it; chooseLod by target.
  const c = fake('a', () => degenerate(sound(), 22));
  await tessellateScene(s, c, { target: 'rendering', minAngle: 0.1, linearDeflection: 0.01, angularDeflection: 0.5 });
  assert.equal(c.seen[0]!.minAngle, 0.1);
  assert.equal(c.seen[0]!.maxEdge, undefined);
  assert.equal(c.seen[0]!.elementaryStretchCap, undefined);
  assert.equal(c.seen[0]!.flipShape, undefined);
  // (Rendering asks no thin tilt bound, as a number: 0, not absent, so a backend's own default can't bound it.)
  assert.equal(c.seen[0]!.thinTilt, 0);
  assert.deepEqual(s.parts[0]!.lods.map((l) => l.target), ['analysis', 'rendering']);
  const want = { linearDeflection: 0.01, angularDeflection: 0.5 };
  assert.equal(chooseLod(s.parts[0]!, { ...want, minAngle: 0.1, target: 'rendering' })!.target, 'rendering');
  assert.equal(chooseLod(s.parts[0]!, { ...want, minAngle: TARGETS.analysis.meshing.minAngle, target: 'analysis' })!
    .target, 'analysis');
  // Two targets at one minAngle: a level each, each chosen by its target.
  const two = scene();
  for (const target of ['rendering', 'manufacturing'] as const) {
    await tessellateScene(two, fake('a', sound), { target, minAngle: 0.1, ...want });
  }
  assert.deepEqual(two.parts[0]!.lods.map((l) => l.target), ['rendering', 'manufacturing']);
  for (const target of ['rendering', 'manufacturing']) {
    assert.equal(chooseLod(two.parts[0]!, { ...want, minAngle: 0.1, target })!.target, target);
  }
  // A face with triangles in error (meshed at twice its area, past rendering's 25 %): its triangles left out.
  const over = scene();
  await tessellateScene(over, fake('a', () => ({ ...sound(), oracle: sound().oracle!.map((o) => (o.entityId === 24
    ? { ...o, area: 0.5 } : o)) })), { target: 'rendering', ...want, oracle: false });
  const ol = over.parts[0]!.lods[0]!;
  assert.deepEqual(ol.withheld, [24]);
  assert.equal(ol.mesh.faces.find((f) => f.source === 24)!.count, 0);
  assert.equal(ol.mesh.indices.length / 3, 10);
  // keepFailingFaces: the face in error kept in the mesh and on the level, said as an error kept, the summary naming
  // it as kept and none withheld.
  const kept = scene();
  const k = await tessellateScene(kept, fake('a', () => ({ ...sound(), oracle: sound().oracle!.map((o) =>
    (o.entityId === 24 ? { ...o, area: 0.5 } : o)) })), { target: 'rendering', ...want, oracle: false,
    keepFailingFaces: true });
  const kl = kept.parts[0]!.lods[0]!;
  assert.equal(kl.withheld, undefined);
  assert.equal(kl.mesh.faces.find((f) => f.source === 24)!.count, 6);
  assert.equal(kl.mesh.indices.length / 3, 12);
  const v24 = k.diagnostics.find((x) => hasCode(x, 'face.verdict') && x.data.face === 24)!;
  assert.deepEqual([v24.severity, hasCode(v24, 'face.verdict') && v24.data.kept], ['error', true]);
  const sum = k.diagnostics.find((x) => hasCode(x, 'target.summary'))!;
  assert.ok(hasCode(sum, 'target.summary'));
  assert.deepEqual([sum.data.withheld, sum.data.kept], [[], [24]]);
});

test('tessellateScene\'s target judges a face\'s normals crit-angle against the faces\' angle, not the edges\'',
  async () => {
  // (Face 22's normals 0.3 apart: within the faces' 0.5, past the edges' 0.25.)
  const angled = (): TessellationResult => {
    const r = sound();
    const records = faceRecords({ linearDeflection: 0.01 }, r, model);
    const k = Array.from(records.entityId).indexOf(22);
    records.surfaceAngleCheck[k] = CHECK.measured;
    records.maxSurfaceAngleDeviationDegrees[k] = 0.3 * 180 / Math.PI;
    return { ...r, records };
  };
  const s = scene();
  const out = await tessellateScene(s, fake('a', angled), { target: 'rendering', linearDeflection: 0.01,
    angularDeflection: 0.5, edgeAngularDeflection: 0.25 });
  assert.equal(out.diagnostics.filter((d) => d.source?.id === 22).length, 0, JSON.stringify(out.diagnostics));
  // At a faces' angle of 0.25, warned of.
  const tight = await tessellateScene(scene(), fake('a', angled), { target: 'rendering', linearDeflection: 0.01,
    angularDeflection: 0.25, edgeAngularDeflection: 0.25 });
  assert.deepEqual(tight.diagnostics.filter((d) => d.source?.id === 22).map(brief), [['verdict', 22, 'a', 'warning',
    ['crit-angle']]]);
});

test('triage: tessellateScene and FallbackTessellator class faces by their `triage` (a pool\'s job), given the '
  + 'part\'s request and the primary\'s reported counts', async () => {
  // A triage that finds face 22 in error by crit-triangles, whatever its record; the rest as triagePart classes them.
  const seen: TriageInput[] = [];
  const triage = async (input: TriageInput) => {
    seen.push(input);
    const out = await triagePart(input);
    return { ...out, faces: out.faces.map((f) => (f.entityId !== 22 ? f : { ...f, overall: 'error' as const,
      criteria: { ...f.criteria, 'crit-triangles': { class: 'error' as const, value: 2 } } })) };
  };
  const reported = (): TessellationResult => ({ ...sound(), reported: [{ entityId: 22, deflectionCheck: CHECK.bounded,
    maxSurfaceDeflectionMillimeters: 0.001, surfaceAngleCheck: CHECK.bounded, maxSurfaceAngleDeviationRadians: 0.01,
    expected: 5 }] });
  // tessellateScene: face 22 withheld by it, the request the part's.
  const one = fake('a', reported), s1 = scene();
  const out = await tessellateScene(s1, one, { target: 'rendering', linearDeflection: 0.01,
    angularDeflection: 0.5, triage });
  // The level and the mesh say where its counts came from: the backend's reported counts here; counted by a triage
  // that counts (as a pool's job does where the backend reports none); none where neither.
  assert.equal(s1.parts[0]!.lods[0]!.expectedFrom, 'reported');
  assert.equal(s1.parts[0]!.meshForRendering!.expectedFrom, 'reported');
  const counts = { entityId: Float64Array.of(22), count: Float64Array.of(5) };
  for (const [t, from] of [[(x: TriageInput) => triagePart(x, async () => counts), 'counted'],
    [undefined, 'none']] as const) {
    const s2 = scene();
    await tessellateScene(s2, fake('a', sound), { target: 'rendering', linearDeflection: 0.01, angularDeflection: 0.5,
      ...(t ? { triage: t } : {}) });
    assert.equal(s2.parts[0]!.lods[0]!.expectedFrom, from);
    assert.equal(s2.parts[0]!.meshForRendering!.expectedFrom, from);
  }
  const summary = out.diagnostics.find((d) => hasCode(d, 'target.summary'));
  assert.ok(summary && hasCode(summary, 'target.summary'));
  assert.deepEqual(summary.data.withheld, [22]);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0]!.request.data, one.seen[0]!.data);
  assert.equal(seen[0]!.request.linearDeflection, one.seen[0]!.linearDeflection);
  assert.deepEqual([...seen[0]!.reported!.entityId], [22]);
  assert.deepEqual([...seen[0]!.reported!.count], [5]);
  assert.equal(seen[0]!.target.name, 'rendering');
  // FallbackTessellator: face 22 sent to the fallback by it, the fallback's mesh and the composite triaged by the
  // primary's counts too (the fallback reports none).
  seen.length = 0;
  const pa = fake('a', reported), pb = fake('b', sound);
  const t = new FallbackTessellator(pa, pb, { triage });
  await t.init();
  await t.tessellate(request());
  assert.equal(pb.seen.length, 1);
  assert.ok(seen.length >= 2);
  for (const x of seen) assert.deepEqual([...x.reported!.entityId], [22]);
  // Without one, triagePart here: face 22 passes, the fallback not asked.
  const pc = fake('b', sound);
  const plain = new FallbackTessellator(fake('a', reported), pc);
  await plain.init();
  await plain.tessellate(request());
  assert.equal(pc.seen.length, 0);
});
