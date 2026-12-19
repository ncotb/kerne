// crit-edge-distance: the edge records (records.ts' edgeRecords), how they're kept through the join, the fallback's
// composite, the fill, JSON and files, and how they class faces (targets.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type BrepData, openBrep } from '@ncotb/cad-brep';
import { cube, seamCylinder } from '../../cad-brep/test/models.ts';
import { quads, withPoint } from './meshes.ts';
import { CHECK, classify, classifyAll, composeRecords, type EdgeRecords, edgeRecords, edgesByFace,
  edgeUsers, faceRecords, type FaceRecords, hasCode, joinResult, type MeshJudge, MeshJudgeError, meshRecordsFromJson,
  meshRecordsJson, NO_MESH_JUDGE, openEdgesError, RECORDS_VERSION, recordEdgesAgain, recordFilled, recordsFromJson,
  recordsJson, type Scene,
  setMeshJudge, TARGETS, tessellateScene, type TessellationRequest, type TessellationResult, type Tessellator }
  from '../src/index.ts';
import { rewrittenEdges } from '../src/join.ts';
import './host-modules.ts';

setMeshJudge(NO_MESH_JUDGE);

const model = cube().finish();
const D = 0.01;
const EDGES = [9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];
// (The cube's part tolerance: its uncertainty, 1e-6.)
const PART = 1e-6;

/** A judge whose edges' deviations are `dev`'s (by id; absent: d / 10), its calls recorded in `asked`. */
function judge(dev: ReadonlyMap<number, number> = new Map(), asked: { ids: number[]; points: number[] }[] = []):
  MeshJudge {
  return { name: 'test', judge: (_m, x) => ({ entityId: x.faces.map((f) => f.entityId ?? 0),
    deviation: x.faces.map(() => 0), normalAngle: x.faces.map(() => 0) }),
  judgeEdges: (m, x, deflection) => {
    assert.equal(m.edge.id.length, 12);
    assert.equal(deflection, D);
    const ids: number[] = [];
    for (const e of x.edges!) if (!ids.includes(e.entityId!)) ids.push(e.entityId!);
    asked.push({ ids, points: x.edges!.map((e) => e.count) });
    return { entityId: ids, deviation: ids.map((id) => dev.get(id) ?? D / 10) };
  } };
}

/** `f` run with `j` as this thread's judge. */
function withJudge<T>(j: MeshJudge | typeof NO_MESH_JUDGE | undefined, f: () => T): T {
  setMeshJudge(j);
  try {
    return f();
  } finally {
    setMeshJudge(NO_MESH_JUDGE);
  }
}

/** Edge `id`'s row as [check, value, segments, tolerance]. */
function row(e: EdgeRecords, id: number): [number, number, number, number] {
  const k = e.entityId.indexOf(id);
  assert.ok(k >= 0, `edge ${id}`);
  return [e.edgeDeflectionCheck[k]!, e.maxEdgeDeflectionMillimeters[k]!, e.segments[k]!, e.tolerance[k]!];
}

/** A copy of the cube's model, `edit` applied to its columns. */
function edited(edit: (m: BrepData) => void): BrepData {
  const m = openBrep(new Uint8Array(model.buffer).slice());
  edit(m);
  return m;
}

test('edgeRecords: a row per edge the faces use, its faces, chords and tolerance; judged where the backend bounds '
  + 'none, bounded where it does, sampled, NaN unmeasurable', () => {
  const asked: { ids: number[]; points: number[] }[] = [];
  const r: TessellationResult = { ...quads(model), reportedEdges: { entityId: Uint32Array.of(10, 11, 99),
    bound: Float64Array.of(0.004, NaN, 1) } };
  const e = withJudge(judge(new Map([[9, 0.03], [12, NaN]]), asked), () => edgeRecords(model, r, D));
  assert.deepEqual([...e.entityId], EDGES);
  // Each edge's faces, as the model's loops use it.
  const users = edgeUsers(model);
  EDGES.forEach((id, k) => assert.deepEqual([...e.faceIds.subarray(e.faceStart[k]!, e.faceStart[k + 1]!)],
    users.get(id)));
  // 10 bounded by the backend; 11's bound NaN and 99 no edge of the model's: the judge's; the judge asked once for
  // every edge but 10.
  assert.deepEqual(row(e, 10), [CHECK.bounded, 0.004, 1, PART]);
  assert.deepEqual(row(e, 9), [CHECK.sampled, 0.03, 1, PART]);
  assert.deepEqual(row(e, 11), [CHECK.sampled, D / 10, 1, PART]);
  assert.deepEqual(row(e, 12), [CHECK.unmeasurable, NaN, 1, PART]);
  assert.deepEqual(asked.map((x) => x.ids), [EDGES.filter((id) => id !== 10)]);
  // Every edge bounded: the judge not asked.
  asked.length = 0;
  const all = withJudge(judge(new Map(), asked), () => edgeRecords(model, { ...r, reportedEdges: {
    entityId: Uint32Array.from(EDGES), bound: Float64Array.from(EDGES, () => 0.001) } }, D));
  assert.deepEqual([asked, [...all.edgeDeflectionCheck]], [[], EDGES.map(() => CHECK.bounded)]);
});

test('edgeRecords: unmeasured where nothing measures an edge (no polyline, a point, no judgeEdges, NO_MESH_JUDGE); '
  + 'none set, thrown; pieces summed; no 3D curve, not applicable; the tolerance the largest of edge, ends and part',
() => {
  const r = quads(model);
  // Edge 9 without a polyline, 10 a point; 11 in two pieces (its chord and a chord back).
  const p11 = r.edges!.find((x) => x.entityId === 11)!;
  const extra = Float32Array.from(r.edgePositions!.subarray(3 * p11.start, 3 * (p11.start + 2)));
  const at = r.edgePositions!.length / 3;
  const both = new Float32Array(r.edgePositions!.length + extra.length);
  both.set(r.edgePositions!), both.set(extra, r.edgePositions!.length);
  const pieces: TessellationResult = { ...r, edgePositions: both,
    edges: [...r.edges!.filter((x) => x.entityId !== 9).map((x) => (x.entityId === 10 ? { ...x, count: 1 } : x)),
      { ...p11, start: at, count: 2 }] };
  const asked: { ids: number[]; points: number[] }[] = [];
  // (10 bounded by the backend, but a point: no polyline to bound.)
  const e = withJudge(judge(new Map(), asked), () => edgeRecords(model, { ...pieces, reportedEdges: {
    entityId: Uint32Array.of(10), bound: Float64Array.of(0.001) } }, D));
  assert.deepEqual(row(e, 9), [CHECK.unmeasured, NaN, 0, PART]);
  assert.deepEqual(row(e, 10), [CHECK.unmeasured, NaN, 0, PART]);
  assert.deepEqual(row(e, 11), [CHECK.sampled, D / 10, 2, PART]);
  // (11's two pieces both given to the judge.)
  assert.equal(asked[0]!.ids.filter((id) => id === 11).length, 1);
  assert.equal(asked[0]!.points.length, 11);
  // A judge without judgeEdges, and NO_MESH_JUDGE: unmeasured. None set: thrown, as for faces.
  const faceOnly = { ...judge() };
  delete faceOnly.judgeEdges;
  for (const j of [faceOnly, NO_MESH_JUDGE]) {
    const x = withJudge(j, () => edgeRecords(model, r, D));
    assert.deepEqual([...x.edgeDeflectionCheck], EDGES.map(() => CHECK.unmeasured));
  }
  assert.throws(() => withJudge(undefined, () => edgeRecords(model, r, D)),
    (x) => x instanceof MeshJudgeError && x.code === 'noMeshJudge');
  // ... but not where nothing is left to judge: every edge bounded.
  withJudge(undefined, () => edgeRecords(model, { ...r, reportedEdges: { entityId: Uint32Array.from(EDGES),
    bound: Float64Array.from(EDGES, () => 0) } }, D));
  // Edge 13 (row 4) without a 3D curve: not applicable, its value 0, not judged even where bounded. Tolerances (the
  // cube's edges by row: 9 from vertex 0 to 2, 10 from 2 to 3, 15 from 7 to 6, 16 from 6 to 4): 9 its own, 15 its
  // start vertex's, 16 its end's where larger than its own, 10 its own where smaller than the part's.
  const m = edited((x) => {
    x.edge.curve[4] = -1;
    x.edge.tolerance[0] = 0.002;
    x.vertex.tolerance[7] = 0.003;
    x.edge.tolerance[7] = 0.001;
    x.vertex.tolerance[4] = 0.004;
    x.edge.tolerance[1] = 1e-8;
  });
  const asked2: { ids: number[]; points: number[] }[] = [];
  const t = withJudge(judge(new Map(), asked2), () => edgeRecords(m, { ...r, reportedEdges: {
    entityId: Uint32Array.of(13), bound: Float64Array.of(0.5) } }, D));
  // (13 from vertex 4: its tolerance 4's.)
  assert.deepEqual(row(t, 13), [CHECK.notApplicable, 0, 1, 0.004]);
  assert.ok(!asked2[0]!.ids.includes(13));
  assert.deepEqual([9, 15, 16, 10].map((id) => row(t, id)[3]), [0.002, 0.003, 0.004, PART]);
  // Records without the model: no edges (the mesh is the shape); faceRecords with it: edgeRecords'.
  assert.deepEqual([...faceRecords({ linearDeflection: D }, r, undefined).edges!.entityId], []);
  const rec = withJudge(judge(), () => faceRecords({ linearDeflection: D }, r, model));
  assert.deepEqual([...rec.edges!.edgeDeflectionCheck], EDGES.map(() => CHECK.sampled));
  assert.equal(faceRecords({ linearDeflection: D }, r, model, { edges: false }).edges, undefined);
});

/** One face's records (id 7, sound) with `edges`. */
function face(edges: EdgeRecords | undefined, triangles = 2): FaceRecords {
  const rec = faceRecords({ linearDeflection: D }, quads(model), undefined);
  const k = rec.entityId.indexOf(21);
  const one = Object.fromEntries(Object.entries(rec).map(([name, v]) => [name, ArrayBuffer.isView(v)
    ? (v as unknown as { slice(a: number, b: number): unknown }).slice(k, k + 1) : v])) as unknown as FaceRecords;
  one.triangles[0] = triangles;
  if (edges) one.edges = edges;
  else delete one.edges;
  return one;
}

/** Edge records of rows [id, check, value, tolerance], each used by face 21 and face 99. */
function edgesOf(rows: [number, number, number, number][]): EdgeRecords {
  return { entityId: Uint32Array.from(rows, (r) => r[0]), segments: Uint32Array.from(rows, () => 1),
    edgeDeflectionCheck: Uint8Array.from(rows, (r) => r[1]), maxEdgeDeflectionMillimeters: Float64Array.from(rows,
      (r) => r[2]), tolerance: Float64Array.from(rows, (r) => r[3]),
    faceStart: Uint32Array.from({ length: rows.length + 1 }, (_, k) => 2 * k),
    faceIds: Uint32Array.from(rows.flatMap(() => [21, 99])) };
}

test('crit-edge-distance: a face classed by its worst edge against max(d, the edge\'s tolerance), crit-distance\'s '
  + 'levels; unchecked where no edge has a value; passed where none applies', () => {
  const c = (edges: EdgeRecords | undefined, t: keyof typeof TARGETS = 'manufacturing', triangles = 2) =>
    classify(face(edges, triangles), 0, TARGETS[t], { linearDeflection: D, angularDeflection: 0.5 })
      .criteria['crit-edge-distance'];
  // 1.5 d past d: warned of; 3 d: an error under manufacturing and analysis, a warning under rendering (10 x).
  assert.deepEqual(c(edgesOf([[5, CHECK.sampled, 1.5 * D, PART]])), { class: 'warn', value: 1.5 * D, limit: D,
    ratio: 1.5, edge: 5, sampled: true });
  assert.deepEqual(['rendering', 'manufacturing', 'analysis'].map((t) => c(edgesOf([[5, CHECK.bounded, 3 * D, PART]]),
    t as keyof typeof TARGETS).class), ['warn', 'error', 'error']);
  assert.equal(c(edgesOf([[5, CHECK.bounded, 3 * D, PART]])).bounded, true);
  // The worst by ratio, not by value: 6's tolerance 4 d makes its 3 d within; 5's 1.5 d past d.
  assert.deepEqual(c(edgesOf([[6, CHECK.sampled, 3 * D, 4 * D], [5, CHECK.measured, 1.5 * D, PART]])),
    { class: 'warn', value: 1.5 * D, limit: D, ratio: 1.5, edge: 5 });
  assert.equal(c(edgesOf([[6, CHECK.sampled, 3 * D, 4 * D]])).class, 'pass');
  // Within: passed, with its value.
  assert.deepEqual(c(edgesOf([[5, CHECK.sampled, D / 2, PART]])), { class: 'pass', value: D / 2, limit: D,
    ratio: 0.5, edge: 5, sampled: true });
  // An unmeasured edge beside a measured one: the measured one's class; none with a value: unchecked.
  assert.equal(c(edgesOf([[5, CHECK.unmeasured, NaN, PART], [6, CHECK.sampled, 3 * D, PART]])).class, 'error');
  assert.deepEqual(c(edgesOf([[5, CHECK.unmeasured, NaN, PART], [6, CHECK.unmeasurable, NaN, PART]])),
    { class: 'unchecked' });
  // Not applicable (no 3D curve), no edges, or no triangles: passed as not applicable; no edge records: unchecked.
  assert.deepEqual(c(edgesOf([[5, CHECK.notApplicable, 0, PART]])), { class: 'pass', notApplicable: true });
  assert.deepEqual(c(edgesOf([])), { class: 'pass', notApplicable: true });
  assert.deepEqual(c(edgesOf([[5, CHECK.sampled, 3 * D, PART]]), 'manufacturing', 0),
    { class: 'pass', notApplicable: true });
  assert.deepEqual(c(undefined), { class: 'unchecked' });
  assert.deepEqual(c(undefined, 'manufacturing', 0), { class: 'pass', notApplicable: true });
  // The face's overall, and classifyAll's count.
  const f = face(edgesOf([[5, CHECK.sampled, 3 * D, PART]]));
  assert.equal(classify(f, 0, TARGETS.manufacturing, { linearDeflection: D, angularDeflection: 0.5 }).overall,
    'error');
  assert.deepEqual(classifyAll(f, TARGETS.manufacturing, { linearDeflection: D, angularDeflection: 0.5 })
    .counts['crit-edge-distance'], { pass: 0, warn: 0, error: 1, unchecked: 0, unverified: 0 });
  // edgesByFace: each face's rows.
  assert.deepEqual([...edgesByFace(face(edgesOf([[5, 0, 0, 0], [6, 0, 0, 0]])))!], [[21, [0, 1]], [99, [0, 1]]]);
  assert.equal(edgesByFace(face(undefined)), undefined);
});

test('composeRecords: an edge only the taken faces use the fallback\'s record, one none of them uses the primary\'s, '
  + 'one used by both the worse; no edges on either side, none', () => {
  const r = quads(model);
  const users = edgeUsers(model);
  const make = (dev: Map<number, number>) => withJudge(judge(dev), () => faceRecords({ linearDeflection: D }, r,
    model));
  // a: every edge 0.001, 9 and 17 unmeasurable; b: every edge 0.002, 13 0.0005.
  const a = make(new Map([...EDGES.map((id) => [id, 0.001] as [number, number]), [9, NaN], [17, NaN]]));
  const b = make(new Map([...EDGES.map((id) => [id, 0.002] as [number, number]), [13, 0.0005]]));
  // Faces 22 and 23 taken: 13 is theirs alone (b's, smaller); 12, 14 and so on shared (the worse: b's 0.002); 9, 11,
  // 19 and 20 neither's (a's); 17 shared, a's without a value (b's).
  const taken = new Set([22, 23]);
  const out = composeRecords(a, b, taken).edges!;
  for (const id of EDGES) {
    const us = users.get(id)!, theirs = us.filter((f) => taken.has(f)).length;
    const want = theirs === us.length ? (id === 13 ? 0.0005 : 0.002) : theirs === 0 ? (id === 9 ? NaN : 0.001)
      : 0.002;
    assert.deepEqual(row(out, id)[1], want, `edge ${id}`);
  }
  assert.deepEqual(row(out, 13)[0], CHECK.sampled);
  assert.deepEqual(row(out, 9)[0], CHECK.unmeasurable);
  // Shared, b's without a value, a's with one: a's kept.
  const bNaN = make(new Map(EDGES.map((id) => [id, NaN])));
  assert.equal(row(composeRecords(a, bNaN, taken).edges!, 12)[1], 0.001);
  // The inputs untouched; without edges on either side, none.
  assert.equal(row(a.edges!, 13)[1], 0.001);
  const { edges: _, ...bare } = b;
  assert.equal(composeRecords(a, bare as FaceRecords, taken).edges, undefined);
  assert.equal(composeRecords(bare as FaceRecords, a, taken).edges, undefined);
});

test('the join: the edges whose polylines it made again judged again (sampled, a backend\'s bound gone), the rest '
  + 'kept; recordFilled keeps the edges; JSON and our files\' records round trip them', () => {
  const [side] = edgesOf21();
  const r = withPoint(quads(model), 21, 0);
  const asked: { ids: number[]; points: number[] }[] = [];
  const rec = withJudge(judge(), () => faceRecords({ linearDeflection: D }, { ...r, reportedEdges: {
    entityId: Uint32Array.from(EDGES), bound: Float64Array.from(EDGES, () => 0.0001) } }, model));
  assert.deepEqual(row(rec.edges!, side!), [CHECK.bounded, 0.0001, 1, PART]);
  const open = { ...r, records: rec, diagnostics: [openEdgesError([side!])] };
  const joined = withJudge(judge(new Map([[side!, 0.007]]), asked), () => joinResult(model, open, D));
  // (The side's polyline its three points now: two chords.)
  assert.deepEqual(asked.map((x) => [x.ids, x.points]), [[[side], [3]]]);
  assert.deepEqual(row(joined.records!.edges!, side!), [CHECK.sampled, 0.007, 2, PART]);
  for (const id of EDGES) if (id !== side) assert.deepEqual(row(joined.records!.edges!, id), row(rec.edges!, id));
  // With NO_MESH_JUDGE: the joined edge unmeasured (its bound no longer holds).
  const none = joinResult(model, open, D);
  assert.deepEqual(row(none.records!.edges!, side!), [CHECK.unmeasured, NaN, 2, PART]);
  // Nothing to join: kept as it is.
  const kept = joinResult(model, { ...quads(model), records: rec }, D);
  assert.equal(kept.records!.edges, rec.edges);
  // recordEdgesAgain on an edge without a 3D curve, or an id it doesn't have: unchanged.
  const flat = { ...rec.edges!, edgeDeflectionCheck: rec.edges!.edgeDeflectionCheck.map(() => CHECK.notApplicable) };
  assert.deepEqual(recordEdgesAgain(flat, model, joined, [side!, 99], D), flat);
  // rewrittenEdges: joined, and joined but still open, in order.
  assert.deepEqual(rewrittenEdges({ joined: [14, 9], skipped: new Map([[12, 'stillOpen'], [11, 'splitFlips']]) }),
    [9, 12, 14]);
  // recordFilled: the edges kept as they were, the judge not asked for them.
  asked.length = 0;
  const failed = { ...quads(model) };
  failed.faces = failed.faces.map((f) => (f.entityId === 23 ? { ...f, count: 0 } : f));
  const before = withJudge(judge(), () => faceRecords({ linearDeflection: D }, failed, model));
  const filled = withJudge(judge(new Map(), asked), () => recordFilled(before, quads(model), model, D));
  assert.equal(filled.edges, before.edges);
  assert.deepEqual(asked, []);
  // JSON: the edges back as they were (NaN included); the face columns too; a broken edges object refused.
  const back = recordsFromJson(JSON.parse(JSON.stringify(recordsJson(joined.records!))))!;
  assert.deepEqual(back.edges, joined.records!.edges);
  const withNaN = { ...rec, edges: { ...rec.edges!, maxEdgeDeflectionMillimeters: rec.edges!
    .maxEdgeDeflectionMillimeters.map((x, k) => (k === 0 ? NaN : x)) } };
  assert.deepEqual(recordsFromJson(JSON.parse(JSON.stringify(recordsJson(withNaN))))!.edges, withNaN.edges);
  const j = JSON.parse(JSON.stringify(recordsJson(rec)));
  assert.equal(recordsFromJson({ ...j, edges: { ...j.edges, faceStart: j.edges.faceStart.slice(1) } }), undefined);
  assert.equal(recordsFromJson({ ...j, edges: { ...j.edges, segments: j.edges.segments.slice(1) } }), undefined);
  assert.equal(recordsFromJson({ ...j, edges: { ...j.edges, tolerance: ['x'] } }), undefined);
  assert.equal(recordsFromJson({ ...j, edges: 7 }), undefined);
  const { edges: _e, ...faceOnly } = j;
  assert.equal(recordsFromJson(faceOnly)!.edges, undefined);
  // Our files' records (glTF and 3MF extras): the same.
  const mesh = { faceTriageRecords: rec } as Parameters<typeof meshRecordsJson>[0];
  const file = meshRecordsFromJson(JSON.parse(JSON.stringify(meshRecordsJson(mesh))))!;
  assert.deepEqual(file.faceTriageRecords!.edges, rec.edges);
  const broken = JSON.parse(JSON.stringify(meshRecordsJson(mesh)));
  broken.records.edges.faceIds = [];
  assert.equal(meshRecordsFromJson(broken)!.faceTriageRecords, undefined);
});

/** Face 21's edges, as its loop uses them. */
function edgesOf21(): number[] {
  return [...edgeUsers(model)].filter(([, f]) => f.includes(21)).map(([id]) => id);
}

test('tessellateScene: an edge past its limit withholds the faces using it under manufacturing, warns under '
  + 'rendering', async () => {
  const backend = (): Tessellator => ({
    info: { name: 'a', version: '1', license: 'A', formats: ['cad-brep'], supportsFaceIds: true, supportsEdges: true,
      supportsCurves: false },
    init: async () => {}, dispose: () => {},
    tessellate: async (q: TessellationRequest) => {
      const r = quads(model);
      return q.records ? { ...r, records: faceRecords(q, r, model) } : r;
    } });
  const scene = (): Scene => ({ roots: [], parts: [{ name: 'cube', sources: [{ id: 7 }], origin: [0, 0, 0],
    brep: { model } }], diagnostics: [], materials: [] } as unknown as Scene);
  // Edge 9 (faces 21 and 25) 3 d off its curve.
  await withJudgeAsync(judge(new Map([[9, 3 * D]])), async () => {
    for (const [target, withheld] of [['manufacturing', [21, 25]], ['rendering', []]] as const) {
      const s = scene();
      const out = await tessellateScene(s, backend(), { target, linearDeflection: D, angularDeflection: 0.5 });
      const mesh = target === 'rendering' ? s.parts[0]!.meshForRendering : s.parts[0]!.meshForManufacturing;
      assert.deepEqual([...(mesh!.withheldFaces ?? [])].sort((x, y) => x - y), withheld, target);
      // Each such face's verdict names the edge, its value and limit.
      const said = out.diagnostics.filter((x) => hasCode(x, 'face.verdict')).map((x) => x.data as { face: number;
        error: boolean; findings: { criterion: string; edge?: number; value?: number; limit?: number }[] })
        .filter((x) => x.findings.some((f) => f.criterion === 'crit-edge-distance'));
      assert.deepEqual(said.map((x) => [x.face, x.error, x.findings.find((f) => f.criterion === 'crit-edge-distance')]),
        [21, 25].map((f) => [f, target === 'manufacturing', { criterion: 'crit-edge-distance', value: 3 * D, limit: D,
          ratio: 3, sampled: true, edge: 9 }]), target);
    }
  });
});

/** `f` awaited with `j` as this thread's judge. */
async function withJudgeAsync(j: MeshJudge, f: () => Promise<void>): Promise<void> {
  setMeshJudge(j);
  try {
    await f();
  } finally {
    setMeshJudge(NO_MESH_JUDGE);
  }
}

test('edgeRecords: a seam its face uses twice names the face once; the records\' columns as RECORDS_VERSION has them',
  () => {
  const m = seamCylinder().finish();
  const e = edgeRecords(m, { origin: [0, 0, 0], positions: new Float32Array(0), indices: new Uint32Array(0), faces: [],
    splitOfBy: 'position', diagnostics: [] }, D);
  // Three edges (two circles and the seam), each of the one face.
  assert.equal(e.entityId.length, 3);
  assert.deepEqual([...e.faceStart], [0, 1, 2, 3]);
  assert.equal(new Set(e.faceIds).size, 1);
  // A change to the columns changes what a cache or a file holds: RECORDS_VERSION with it (this pins both).
  const rec = faceRecords({ linearDeflection: D }, quads(model), model);
  assert.deepEqual([RECORDS_VERSION, Object.keys(rec).sort(), Object.keys(rec.edges!).sort()], [14,
    ['angleExcludedTriangles', 'area', 'areaClass', 'deflectionCheck', 'degenerate', 'edges', 'entityId', 'filled',
      'foldArea', 'folds', 'holeEdges', 'longestEdge', 'maxSurfaceAngleDeviationDegrees',
      'maxSurfaceDeflectionMillimeters', 'minAngle', 'misorientedAcrossEdges', 'misorientedEdges',
      'nonManifoldVertices',
      'openEdges', 'oracleArea', 'orientation', 'overusedEdges', 'partSize', 'pinchedVertices', 'surfaceAngleCheck',
      'tolerance', 'triangles', 'turned', 'unsewnEdges'],
    ['edgeDeflectionCheck', 'entityId', 'faceIds', 'faceStart', 'maxEdgeDeflectionMillimeters', 'segments',
      'tolerance']]);
});
