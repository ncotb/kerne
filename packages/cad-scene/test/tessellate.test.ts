import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { BrepBuilder, modelHash, writeAnalysis } from '@ncotb/cad-brep';
import { init } from '@ncotb/cad-geom';
import { tagged, tagOf } from './models.ts';
import { coded, dispatchOrder, failedPart, faceRecords, hasCode, tessellateScene, type Scene, type TessellationRequest,
  type Mesh, type TessellationResult, type Tessellator } from '../src/index.ts';
import { MeshJudgeError, NO_MESH_JUDGE, partRequest, setMeshJudge } from '../src/index.ts';

// (Outlines ask cad-geom for edges' parameters.)
await init();

// (No mesh judge on this thread: the faces a judge would take stay CHECK.unmeasured.)
setMeshJudge(NO_MESH_JUDGE);
/** A fake backend's note (a neutral code). */
const note = (text: string) => coded('info', 'occt.printed', { text, charsLeftOut: 0 });

// Five brep parts and a mesh part; the fake backend takes longer for earlier parts, so they
// finish in reverse order, and fails part 2.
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
  };
}

function fake() {
  const seen: TessellationRequest[] = [];
  let inFlight = 0;
  const t = {
    peak: 0, seen,
    info: { name: 'fake', version: '1', license: 'x', formats: ['cad-brep' as const], supportsFaceIds: true,
      supportsEdges: false, supportsCurves: false },
    async init() {},
    dispose() {},
    async tessellate(req: TessellationRequest): Promise<TessellationResult> {
      seen.push(req);
      t.peak = Math.max(t.peak, ++inFlight);
      const i = tagOf(req.data);
      await new Promise((r) => setTimeout(r, (5 - i) * 15));
      inFlight--;
      if (i === 2) throw new Error('boom');
      return { origin: req.origin!, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        indices: new Uint32Array([0, 1, 2]), faces: [], splitOfBy: 'position', diagnostics: [note(`part ${i}`)] };
    },
  };
  return t satisfies Tessellator;
}

for (const concurrency of [1, 3]) {
  test(`tessellateScene, concurrency ${concurrency}: requests per brep part, results in part order`, async () => {
    const t = fake();
    const finished: number[] = [];
    const r = await tessellateScene(scene(), t,
      { target: 'rendering', linearDeflection: 0.254, angularDeflection: 0.5, concurrency,
      onPart: (i, _m, done, total) => { finished.push(i); assert.equal(total, 5);
      assert.equal(done, finished.length); } });
    assert.equal(t.peak, concurrency);
    assert.deepEqual([...r.meshes.keys()], [0, 1, 4, 5]);
    assert.deepEqual(r.meshes.get(4)!.origin, [3, 0, 0]);
    assert.deepEqual(t.seen.map((q) => [100 + tagOf(q.data), q.linearDeflection]).sort(),
      [[100, 0.254], [101, 0.254], [102, 0.254], [103, 0.254], [104, 0.254]]);
    // (The fake's notes, and the part that threw, by their codes and data.)
    const said = (text: string) => ['occt.printed', { text, charsLeftOut: 0 }];
    assert.deepEqual(r.diagnostics.map((d) => [d.code, d.data, d.source?.id]),
      [[...said('part 0'), 100], [...said('part 1'), 101], ['tessellation.failed', { error: 'boom' }, 102],
        [...said('part 3'), 103], [...said('part 4'), 104]]);
    if (concurrency > 1) assert.notDeepEqual(finished, [0, 1, 2, 4, 5]);
  });
}

test('dispatchOrder: file order as it is; largest first by size, ties in file order', () => {
  assert.deepEqual(dispatchOrder([3, 1, 3, 2]), [0, 1, 2, 3]);
  assert.deepEqual(dispatchOrder([3, 1, 3, 2], 'file'), [0, 1, 2, 3]);
  assert.deepEqual(dispatchOrder([3, 1, 3, 2], 'largest'), [0, 2, 3, 1]);
  assert.deepEqual(dispatchOrder([1, 2, 3], 'largest'), [2, 1, 0]);
  assert.deepEqual(dispatchOrder([], 'largest'), []);
  // (Held first in file order, then the rest largest first; nothing held, largest first.)
  assert.deepEqual(dispatchOrder([3, 1, 3, 2, 5], 'cached', [false, true, false, true, false]), [1, 3, 4, 0, 2]);
  assert.deepEqual(dispatchOrder([3, 1, 3, 2], 'cached'), [0, 2, 3, 1]);
  assert.deepEqual(dispatchOrder([3, 1], 'cached', [true, true]), [0, 1]);
});

for (const concurrency of [1, 3]) {
  test(`tessellateScene, concurrency ${concurrency}, order 'largest': the largest models first (ties in file order), `
    + 'the result the same as in file order', async () => {
    // Part k's model its tag and `extra[k]` more points: bigger with more.
    const extra = [1, 4, 0, 4, 2];
    const sized = () => {
      const sc = scene();
      let k = 0;
      for (const p of sc.parts) {
        if (!p.brep) continue;
        const b = new BrepBuilder();
        b.addItem({ kind: 'point', point: [k, 0, 0] });
        for (let j = 0; j < extra[k]!; j++) b.addItem({ kind: 'point', point: [k, j + 1, 0] });
        p.brep.model = b.finish();
        k++;
      }
      return sc;
    };
    const run = async (order?: 'file' | 'largest' | 'cached', more: { records?: boolean } = {}) => {
      const t = Object.assign(fake(), { asked: [] as TessellationRequest[],
        // (Parts 0 and 3 held, as a cache would say; asking about part 4 fails, which is not held.)
        async holds(q: TessellationRequest) {
          t.asked.push(q);
          if (tagOf(q.data) === 4) throw new Error('store');
          return [0, 3].includes(tagOf(q.data));
        } });
      const r = await tessellateScene(sized(), t, { target: 'rendering', linearDeflection: 0.254,
        angularDeflection: 0.5, concurrency,
        ...(order ? { order } : {}), ...more });
      return { r, seen: t.seen.map((q) => tagOf(q.data)), asked: t.asked.map((q) => tagOf(q.data)),
        // (But the dispatched one's meter, which isn't in the cache's key.)
        same: t.asked.every((q) => { const { meter, ...d } = t.seen.find((x) => tagOf(x.data) === tagOf(q.data))!;
          return !!meter && JSON.stringify({ ...q, data: [...q.data] }) === JSON.stringify({ ...d, data: [...d.data] });
        }) };
    };
    const file = await run(), largest = await run('largest');
    assert.deepEqual(file.seen.slice(0, concurrency), [0, 1, 2].slice(0, concurrency));
    // (Parts 1 and 3 the largest, 1 first; then 4, 0, 2.)
    assert.deepEqual(largest.seen.slice(0, concurrency), [1, 3, 4].slice(0, concurrency));
    if (concurrency === 1) assert.deepEqual(largest.seen, [1, 3, 4, 0, 2]);
    assert.deepEqual(largest.r, file.r);
    assert.deepEqual((await run('file')).r, file.r);
    // 'cached': every part asked about before any is dispatched (with the request it then gets), the held ones (0, 3)
    // first in file order, then the rest largest first; not asked for the other orders.
    const cached = await run('cached');
    assert.deepEqual([cached.asked, cached.same], [[0, 1, 2, 3, 4], true]);
    assert.deepEqual(cached.seen.slice(0, concurrency), [0, 3, 1].slice(0, concurrency));
    if (concurrency === 1) assert.deepEqual(cached.seen, [0, 3, 1, 4, 2]);
    assert.deepEqual(cached.r, file.r);
    assert.deepEqual([file.asked, largest.asked], [[], []]);
    // (With records asked for, the request asked about the same as the one sent.)
    assert.equal((await run('cached', { records: true })).same, true);
  });
}

test('tessellateScene keeps results with only curves or only points, with their sources, and drops empty ones',
  async () => {
  const t = fake();
  t.tessellate = async (req: TessellationRequest): Promise<TessellationResult> => {
    const r: TessellationResult = { origin: req.origin!, positions: new Float32Array(), indices: new Uint32Array(),
      faces: [], splitOfBy: 'position', diagnostics: [] };
    const i = tagOf(req.data);
    if (i === 0) Object.assign(r,
      { curvePositions: new Float32Array([0, 0, 0, 1, 0, 0]), curves: [{ entityId: 7, start: 0, count: 2 }] });
    if (i === 1) Object.assign(r, { points: new Float32Array([1, 2, 3, 4, 5, 6]), pointIds: [8, null] });
    return r;
  };
  const r = await tessellateScene(scene(), t, { target: 'rendering', linearDeflection: 1, angularDeflection: 0.5,
    parts: [0, 1, 2] });
  assert.deepEqual([...r.meshes.keys()], [0, 1]);
  const [a, b] = [r.meshes.get(0)!, r.meshes.get(1)!];
  assert.deepEqual([a.curvePositions, a.curves, a.points],
    [new Float32Array([0, 0, 0, 1, 0, 0]), [{ source: 7, start: 0, count: 2 }], undefined]);
  assert.deepEqual([b.points, b.pointSources, b.curves], [new Float32Array([1, 2, 3, 4, 5, 6]), [8, null], undefined]);
});

test('tessellateScene: the meshing profile (default medium), its values replaced by any deflection given', async () => {
  const requests = async (opts: Parameters<typeof tessellateScene>[2]) => {
    const t = fake();
    await tessellateScene(scene(), t, opts);
    // (Models are millimetres, as the deflections are: passed as they are.)
    const p3 = t.seen.find((q) => tagOf(q.data) === 3)!;
    return [p3.linearDeflection, p3.angularDeflection];
  };
  const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]!) < 1e-12);
  assert.ok(near(await requests({ target: 'rendering' }), [0.1, Math.PI / 12]), 'default: medium');
  assert.ok(near(await requests({ target: 'rendering', profile: 'coarse' }), [0.2, Math.PI / 6]), 'coarse');
  assert.ok(near(await requests({ target: 'rendering', profile: 'fine' }), [0.05, Math.PI / 24]), 'fine');
  assert.ok(near(await requests({ target: 'rendering', profile: 'fine', linearDeflection: 0.03 }), [0.03,
    Math.PI / 24]), 'distance');
  assert.ok(near(await requests({ target: 'rendering', angularDeflection: 0.5 }), [0.1, 0.5]), 'angle');
});

test('tessellateScene: minAngle passed to each request and kept on its mesh where given; else the target\'s',
  async () => {
  // (Each target's: 10 degrees.)
  for (const [minAngle, want] of [[undefined, Math.PI / 18], [0.2, 0.2]] as const) {
    const t = fake(), s = scene();
    await tessellateScene(s, t, { target: 'rendering', ...(minAngle === undefined ? {} : { minAngle }) });
    const p3 = t.seen.find((q) => tagOf(q.data) === 3)!;
    assert.ok(Math.abs(p3.minAngle! - want) < 1e-15, `${p3.minAngle}`);
    const made = s.parts.flatMap((p) => (p.meshForRendering ? [p.meshForRendering] : []));
    assert.ok(made.length > 0);
    // (Kept in degrees, rounded to 12 significant digits.)
    for (const m of made) assert.ok(Math.abs(m.tessParams!.minTriCornerLimitDegrees - want * 180 / Math.PI) < 1e-9);
  }
});

test('tessellateScene: memoryBudget passed to each part\'s request where given; else none has one', async () => {
  for (const memoryBudget of [undefined, 2 ** 31, 0]) {
    const t = fake(), s = scene();
    await tessellateScene(s, t, { target: 'rendering', ...(memoryBudget === undefined ? {} : { memoryBudget }) });
    assert.ok(t.seen.length > 0);
    for (const q of t.seen) {
      assert.equal(q.memoryBudget, memoryBudget);
      assert.ok('memoryBudget' in q === (memoryBudget !== undefined));
    }
  }
});

test('tessellateScene: a part\'s analysis (healed) passed with its request, its bytes; a part without one none',
  async () => {
  const t = fake(), s = scene();
  const healed = s.parts.find((p) => p.brep && tagOf(new Uint8Array(p.brep.model.buffer)) === 3)!;
  const bytes = new Uint8Array([7, 6, 5, 4, 3, 2, 1, 0]);
  healed.brep!.analysis = { buffer: bytes.buffer } as never;
  await tessellateScene(s, t, { target: 'rendering' });
  const p3 = t.seen.find((q) => tagOf(q.data) === 3)!;
  assert.deepEqual(p3.analysis, bytes);
  for (const q of t.seen.filter((x) => tagOf(x.data) !== 3)) assert.ok(!('analysis' in q));
});

test('tessellateScene outlines: faces with no triangles or no range outlined; a failed part all outlines', async () => {
  const s = scene();
  // Faces 10, 11, 12 of each brep part (models.ts: face f the unit square at x = 2f), the source's outlines their
  // four edges each.
  for (const i of [0, 1, 2, 4]) s.parts[i]!.brep = { model: tagged(i === 4 ? 3 : i, [10, 11, 12]) };
  const t = fake();
  const tessellate = t.tessellate.bind(t);
  // Face 10 meshed, 11 a range of none, 12 left out; part 0 all three meshed (11 split, one piece empty).
  t.tessellate = async (req) => {
    const r = await tessellate(req);
    r.faces = [{ entityId: 10, start: 0, count: 3 }, { entityId: 11, start: 3, count: 0 }];
    // (Part 0: a triangle of area 0.5 a face, face 11's second piece empty; no measures.)
    if (tagOf(req.data) === 0) {
      r.indices = Uint32Array.of(0, 1, 2, 0, 1, 2, 0, 1, 2);
      r.faces = [{ entityId: 10, start: 0, count: 3 }, { entityId: 11, start: 3, count: 3 },
        { entityId: 11, start: 6, count: 0 }, { entityId: 12, start: 6, count: 3 }];
    }
    // The backend's outlines: part 0's empty piece (dropped: the face meshed), part 1's face 11 (used instead of the
    // source's).
    if (tagOf(req.data) === 0 || tagOf(req.data) === 1) {
      r.outlinePositions = Float32Array.of(7, 7, 7, 8, 8, 8);
      r.outlines = [{ entityId: 11, start: 0, count: 2 }];
    }
    return r;
  };
  const r = await tessellateScene(s, t, { target: 'rendering', linearDeflection: 0.2, angularDeflection: 0.5,
    outlines: true });
  // Part 0: nothing failed (without measures, a face with triangles is whole), as it was.
  assert.equal(r.meshes.get(0)!.faceOutlines, undefined);
  assert.equal(r.meshes.get(0)!.faceOutlinePositions, undefined);
  // Part 1: 11 and 12 outlined (11 by the backend); 12 given a range of none at the end.
  const m1 = r.meshes.get(1)!;
  assert.deepEqual(m1.faceOutlines!.map((o) => o.source), [11, 12, 12, 12, 12]);
  // 11's the backend's polyline, 12's the source's after it: its square's edges, minus the origin (1, 0, 0).
  assert.deepEqual(Array.from(m1.faceOutlinePositions!), [7, 7, 7, 8, 8, 8,
    23, 0, 0, 24, 0, 0, 24, 0, 0, 24, 1, 0, 24, 1, 0, 23, 1, 0, 23, 1, 0, 23, 0, 0]);
  assert.deepEqual(m1.faceOutlines!.map((o) => [o.start, o.count]), [[0, 2], [2, 2], [4, 2], [6, 2], [8, 2]]);
  assert.deepEqual(m1.faces.map((f) => [f.source, f.count]), [[10, 3], [11, 0], [12, 0]]);
  assert.equal(m1.faces[2]!.start, m1.indices.length);
  // Part 2 failed: a mesh of its faces, no triangles, all outlined; the error still said.
  const m2 = r.meshes.get(2)!;
  assert.deepEqual([m2.indices.length, m2.faces.map((f) => [f.source, f.count])], [0, [[10, 0], [11, 0], [12, 0]]]);
  assert.deepEqual(m2.faceOutlines!.map((o) => o.source), [10, 10, 10, 10, 11, 11, 11, 11, 12, 12, 12, 12]);
  assert.deepEqual(m2.origin, [2, 0, 0]);
  assert.deepEqual(r.diagnostics.filter((d) => hasCode(d, 'tessellation.failed')).map((d) => [d.severity, d.data]),
    [['error', { error: 'boom' }]]);
  // A thinner out of time (as a part out of time is): the failed part's outlines kept, never asked of it (its mesh has
  // no vertices); the meshed parts fail.
  const thinned: number[] = [];
  const late = await tessellateScene(s, t, { target: 'rendering', linearDeflection: 0.2, angularDeflection: 0.5,
    outlines: true, thinner: async (req) => {
      thinned.push(req.mesh.indices.length);
      throw new Error('late');
    } });
  assert.deepEqual(late.meshes.get(2)!.faceOutlines!.map((o) => o.source), m2.faceOutlines!.map((o) => o.source));
  assert.ok(!late.meshes.has(0) && !late.meshes.has(1) && thinned.every((n) => n > 0));
  // Off by default: no outlines, failed parts absent.
  const plain = await tessellateScene(s, fake(), { target: 'rendering', linearDeflection: 0.2 });
  assert.ok(!plain.meshes.has(2) && [...plain.meshes.values()].every((m) => !m.faceOutlines));
  // A part without faces to outline: as before.
  s.parts[2]!.brep = { model: tagged(2) };
  assert.ok(!(await tessellateScene(s, fake(), { target: 'rendering', outlines: true })).meshes.has(2));
});

test('tessellateScene measures: asked for (the records\' areas) and kept per part (who measured), a part\'s own not '
  + 'replaced; failures judged by them',
  async () => {
  // Part 0's faces: 10 a unit square (area 1, meshed whole), 11 the same square measured at 2 (half missing), 12
  // measured but not meshed, 13 invalid (unverified). The backend outlines 11 (its own edges), which a face that
  // failed only partly doesn't use: the source's whole outline instead.
  const s = scene();
  s.parts = [s.parts[0]!, s.parts[1]!];
  const asked: boolean[] = [];
  s.parts.forEach((p, i) => { p.brep = { model: tagged(i, [10, 11, 12, 13]) }; });
  const t = fake();
  t.tessellate = async (req) => {
    asked.push(!!req.measures);
    return { origin: req.origin!, positions: Float32Array.of(0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0),
      indices: Uint32Array.of(0, 1, 2, 0, 2, 3, 0, 1, 2, 0, 2, 3, 0, 1, 2, 0, 2, 3),
      faces: [{ entityId: 10, start: 0, count: 6 }, { entityId: 11, start: 6, count: 6 },
        { entityId: 13, start: 12, count: 6 }],
      outlinePositions: Float32Array.of(7, 7, 7, 8, 8, 8), outlines: [{ entityId: 11, start: 0, count: 2 }],
      splitOfBy: 'position', diagnostics: [],
      ...(req.measures ? { measures: [{ entityId: 10, area: 1, perimeter: 4, valid: true },
        { entityId: 11, area: 2, perimeter: 6, valid: true }, { entityId: 12, area: 1, perimeter: 4, valid: true },
        { entityId: 13, area: 1, perimeter: 4, valid: false }] } : {}) };
  };
  // Part 1 has measures already (read from a file, say): asked for all the same (the target's records need them),
  // its own kept.
  const theirs = { by: 'source', faces: new Map([[10, { area: 1, perimeter: 4, valid: true }]]) };
  s.parts[1]!.measures = theirs;
  // (The faces in error kept: what's judged here is the measures' failures, not the target's.)
  const r = await tessellateScene(s, t, { target: 'rendering', keepFailingFaces: true, linearDeflection: 0.01,
    angularDeflection: 0.5, outlines: true });
  assert.deepEqual(asked, [true, true]);
  assert.equal(s.parts[0]!.measures!.by, 'fake 1');
  assert.deepEqual([...s.parts[0]!.measures!.faces.keys()], [10, 11, 12, 13]);
  assert.equal(s.parts[1]!.measures, theirs);
  // 11 partly (whole outline from the source, not the backend's), 12 failed (the source's), 13 unverified.
  const m = r.meshes.get(0)!;
  assert.deepEqual([...new Set(m.faceOutlines!.map((o) => o.source))].sort(), [11, 12, 13]);
  assert.equal(m.faceOutlines!.length, 12);
  assert.ok(!Array.from(m.faceOutlinePositions!).includes(7), 'the backend\'s outline of a partly failed face');
  assert.deepEqual(m.faces.map((f) => [f.source, f.count]), [[10, 6], [11, 6], [13, 6], [12, 0]]);
  // Part 1 judged by its own measures: only face 10 measured, meshed whole; the rest by the no-triangles rule.
  assert.equal(r.meshes.get(1)!.faceOutlines!.map((o) => o.source).join(), '12,12,12,12');
  // Off: asked for all the same, not kept.
  asked.length = 0;
  const plain = scene();
  plain.parts = [plain.parts[0]!];
  await tessellateScene(plain, t, { target: 'rendering', linearDeflection: 0.01, measures: false });
  assert.deepEqual(asked, [true]);
  assert.equal(plain.parts[0]!.measures, undefined);
});

test('tessellateScene measures: a face several shells use counted (its uses), so its copies aren\'t excess',
  async () => {
  // A unit square (face 10) in two shells, as AP209's solids share faces; the backend meshes it once in each, the same
  // way round, as both shells use it.
  const b = new BrepBuilder();
  const corners = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]];
  const vs = corners.map((point) => b.addVertex({ point }));
  const coedges = corners.map((p, k) => {
    const q = corners[(k + 1) % 4]!, direction = q.map((x, j) => x - p[j]!);
    const line = b.addCurve({ kind: 'line', point: p, direction, magnitude: 1 });
    const edge = b.addEdge({ curve: line, start: vs[k]!, end: vs[(k + 1) % 4]!, sameSense: true });
    return { edge, orientation: 'forward' as const };
  });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const face = b.addFace({ surface: plane, sameSense: true, id: 10,
    loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges }] });
  // (Both the same way round: a face used both ways is two faces, the builder copying it.)
  for (let k = 0; k < 2; k++) {
    const shell = b.addShell({ kind: 'open', faces: [{ face, sense: true }] });
    b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: shell, sense: true }] }) });
  }
  const s = scene();
  s.parts = [{ ...s.parts[0]!, brep: { model: b.finish() } }];
  const t = fake();
  t.tessellate = async (req) => ({ origin: req.origin!, positions: Float32Array.of(0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0),
    indices: Uint32Array.of(0, 1, 2, 0, 2, 3, 0, 1, 2, 0, 2, 3),
    faces: [{ entityId: 10, start: 0, count: 6 }, { entityId: 10, start: 6, count: 6 }], splitOfBy: 'position',
    diagnostics: [],
    ...(req.measures ? { measures: [{ entityId: 10, area: 1, perimeter: 4, valid: true }] } : {}) });
  const r = await tessellateScene(s, t, { target: 'rendering', linearDeflection: 0.01, angularDeflection: 0.5,
    outlines: true });
  assert.deepEqual(s.parts[0]!.measures!.faces.get(10), { area: 1, perimeter: 4, valid: true, uses: 2 });
  assert.equal(r.meshes.get(0)!.faceOutlines, undefined);
});

test('a backend that takes no B-rep models: nothing meshed, an error saying so', async () => {
  const t = fake();
  const r = await tessellateScene(scene(), { ...t, info: { ...t.info, formats: ['step'] } },
    { target: 'rendering', linearDeflection: 0.2, angularDeflection: 0.5 });
  assert.equal(r.meshes.size, 0);
  assert.equal(t.seen.length, 0);
  assert.deepEqual(r.diagnostics, [coded('error', 'tessellation.brepRefused',
    { count: 5, backend: 'fake 1', formats: ['step'] })]);
  // A scene without B-rep parts: nothing to say.
  const none = await tessellateScene({ ...scene(), parts: [scene().parts[3]!] }, { ...t, info: { ...t.info,
    formats: ['step'] } }, { target: 'rendering' });
  assert.deepEqual(none.diagnostics, []);
});

test('a failed part: an error and no triangles; faces that failed beside triangles, or no triangles without an error, '
  + 'are not', () => {
  const error = { ...note('m'), severity: 'error' as const }, warning = { ...note('m'), severity: 'warning' as const };
  const none = new Uint32Array(), some = new Uint32Array([0, 1, 2]);
  assert.equal(failedPart({ indices: none, diagnostics: [warning, error] }), true);
  assert.equal(failedPart({ indices: some, diagnostics: [error] }), false);
  assert.equal(failedPart({ indices: none, diagnostics: [warning] }), false);
  assert.equal(failedPart({ indices: none, diagnostics: [] }), false);
});

test('tessellateScene outlines: a part whose outlining throws keeps its mesh, with a warning from the part',
  async () => {
  const s = scene();
  // (A model whose edges can't be read: outlining it throws; meshing it doesn't, the fake backend reading its tag.)
  const model = Object.create(tagged(0, [10]), { edge: { get() { throw new RangeError('lost'); } } });
  s.parts = [{ ...s.parts[0]!, brep: { model } }];
  // (Its records made where the backend ran, as a pool's worker makes them, from a readable copy of the model: made
  // on this thread, they'd read the edges too.)
  const t = fake(), base = t.tessellate;
  t.tessellate = async (req) => {
    const r = await base(req);
    return { ...r, records: faceRecords(req, r, tagged(0, [10])) };
  };
  // (Its face kept, though the fake's triangle is in none of its faces: the outlining is what's tested.)
  const r = await tessellateScene(s, t, { target: 'rendering', keepFailingFaces: true, linearDeflection: 0.01,
    angularDeflection: 0.5, outlines: true });
  assert.ok(r.meshes.get(0)?.indices.length, 'its mesh kept');
  assert.deepEqual(r.diagnostics.flatMap((d) => (hasCode(d, 'mesh.outlineFailed') ? [[d.severity, d.data.error,
    d.source]] : [])), [['warning', 'lost', { format: 'step', id: 100 }]]);
});

test('tessellateScene: a MeshJudgeError (a thread recording results with no mesh judge) stops the run, thrown, '
  + 'never one part\'s failure', async () => {
  const t = fake();
  const inner = t.tessellate;
  t.tessellate = async (req) => {
    if (tagOf(req.data) === 1) throw new MeshJudgeError('noMeshJudge');
    return inner(req);
  };
  await assert.rejects(tessellateScene(scene(), t, { target: 'rendering', linearDeflection: 0.254,
    angularDeflection: 0.5 }), (e) => e instanceof MeshJudgeError && e.code === 'noMeshJudge');
});

test('tessellateScene with parts: the parts not named are left as they are, fed or not', async () => {
  for (const feed of [false, true]) {
    const s = scene();
    // Part 2 (the fake fails it) and part 4 hold meshes from before; only parts 0 and 1 are named.
    const old = { positions: new Float32Array(3), indices: new Uint32Array(), faces: [] } as unknown as Mesh;
    const files = [old];
    for (const i of [2, 5]) Object.assign(s.parts[i]!, { meshForExport: old, meshForManufacturing: old,
      meshesFromFile: files });
    const t = fake();
    const ready = async function* () { for (const i of [5, 0, 2, 1]) yield i; };
    const r = await tessellateScene(s, t, { target: 'manufacturing', linearDeflection: 1, angularDeflection: 0.5,
      forExport: true, parts: [0, 1], ...(feed ? { ready: ready() } : {}) });
    assert.deepEqual(t.seen.map((q) => tagOf(q.data)).sort(), [0, 1], `feed ${feed}`);
    assert.deepEqual([...r.meshes.keys()], [0, 1]);
    for (const i of [2, 5]) {
      const p = s.parts[i]!;
      assert.equal(p.meshForExport, old);
      assert.equal(p.meshForManufacturing, old);
      assert.deepEqual([p.meshesFromFile, p.meshesFromFile![0]], [files, old]);
    }
    for (const i of [0, 1]) assert.equal(s.parts[i]!.meshForExport, r.meshes.get(i));
    assert.equal(s.parts[4]!.meshForExport, undefined);
  }
});

test('tessellateScene names each mesh\'s model: a result\'s own sourceBrepHash (a pool\'s worker\'s), else hashed '
  + 'here over the model and analysis as given', async () => {
  const sha = (...xs: Uint8Array[]) => {
    const h = createHash('sha256');
    for (const x of xs) h.update(x);
    return h.digest();
  };
  const s = scene();
  s.parts = [s.parts[0]!, s.parts[1]!];
  const model = s.parts[1]!.brep!.model;
  s.parts[1]!.brep!.analysis = writeAnalysis({ analysis: { model: [...await modelHash(model)], uncertainty: [1e-6],
    measureRelTol: [NaN], measureProject: [0] } });
  const analysis = new Uint8Array(s.parts[1]!.brep!.analysis.buffer);
  const t = fake();
  const inner = t.tessellate.bind(t);
  t.tessellate = async (req) => ({ ...await inner(req),
    ...(tagOf(req.data) === 0 ? { sourceBrepHash: 'given' } : {}) });
  const r = await tessellateScene(s, t, { target: 'rendering', linearDeflection: 0.254, angularDeflection: 0.5 });
  assert.equal(r.meshes.get(0)!.sourceBrepHash, 'given');
  const m = new Uint8Array(model.buffer);
  assert.equal(r.meshes.get(1)!.sourceBrepHash, sha(sha(m), sha(analysis)).toString('hex'));
});

test('partRequest: tessellateScene\'s request for each part, under each target and option set', async () => {
  const deg = (d: number) => (d * Math.PI) / 180;
  // (A part whose vertices span 10 km in x, so rendering's floor raises its deflection; a part with an analysis.)
  const s = scene();
  s.parts[0]!.brep = { model: tagged(0, [1, 5_000_000]) };
  s.parts[1]!.brep!.analysis = { buffer: new Uint8Array([7, 8, 9]).buffer } as never;
  const sets = [
    { target: 'rendering' as const },
    { target: 'rendering' as const, profile: 'coarse' as const, join: false, fill: false },
    { target: 'manufacturing' as const, linearDeflection: 0.03, minAngle: deg(5), memoryBudget: 1e8, join: false,
      fill: false, edges: true },
    { target: 'analysis' as const, profile: 'fine' as const, angularDeflection: 0.2 },
  ];
  for (const o of sets) {
    const seen: TessellationRequest[] = [];
    const t: Tessellator = { info: { name: 'rec', version: '1', license: 'x', formats: ['cad-brep'],
      supportsFaceIds: true, supportsEdges: false, supportsCurves: false }, async init() {}, dispose() {},
    async tessellate(req) {
      seen.push(req);
      return { origin: req.origin!, positions: new Float32Array(0), indices: new Uint32Array(0), faces: [],
        splitOfBy: 'position', diagnostics: [] };
    } };
    await tessellateScene(s, t, { ...o, countExpected: false });
    assert.equal(seen.length, 5);
    for (const q of seen) {
      const part = s.parts.find((p) => p.brep && p.brep.model.buffer.byteLength === q.data.byteLength
        && Buffer.from(p.brep.model.buffer as ArrayBuffer).equals(Buffer.from(q.data)))!;
      // (Less the work meter tessellateScene adds to what it sends: work.ts's, not part of the request it makes.)
      const { meter: _, ...sent } = q;
      assert.deepEqual(partRequest(part as never, o), sent, `${JSON.stringify(o)}: part ${part.name}`);
    }
  }
  // What it holds, written out: the floored part at 1e-5 of its 10 km diagonal, the others at the profile's.
  const far = partRequest(s.parts[0] as never, { target: 'rendering' });
  assert.ok(Math.abs(far.linearDeflection! - 1e-5 * Math.hypot(1e7 - 1, 1)) < 1e-9, `${far.linearDeflection}`);
  const r = partRequest(s.parts[1] as never, { target: 'rendering', profile: 'coarse' });
  assert.deepEqual({ ...r, data: undefined, analysis: [...r.analysis!], target: r.target!.name },
    { format: 'cad-brep', data: undefined, origin: [1, 0, 0], linearDeflection: 0.2, angularDeflection: deg(30),
      edgeAngularDeflection: deg(15), minAngle: deg(10), thinTilt: 0, target: 'rendering', analysis: [7, 8, 9],
      edges: true, measures: true, records: true });
  const m = partRequest(s.parts[2] as never, { target: 'manufacturing', minAngle: deg(5), memoryBudget: 1e8,
    join: false, fill: false });
  assert.deepEqual([m.minAngle, m.elementaryStretchCap, m.thinTilt, m.memoryBudget, m.edges, 'analysis' in m],
    [deg(5), 16, 2, 1e8, undefined, false]);
});
