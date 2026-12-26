import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BrepBuilder } from '@ncotb/cad-brep';
import { init as initGeom } from '@ncotb/cad-geom';
import { cube } from '../../cad-brep/test/models.ts';
import { quads } from './meshes.ts';
import { TARGETS, AREA, CHECK, composeRecords, edgeUsers, FallbackTessellator, faceRecords, joinResult,
  oracleMeasures, ORIENTATION, orientResult, recordsFromJson, recordSewn, recordsJson,
  type FaceRecords, MeshJudgeError, NO_MESH_JUDGE, setMeshJudge, type TessellationRequest, type TessellationResult,
  type Scene, type Tessellator, classify, recordAcross, tessellateScene, triagePart, tidyResult, failedError,
  judgeMeshHere, type MeshJudgement } from '../src/index.ts';
import { wideIndices } from '../src/index.ts';

import { plate, plateMesh, R } from './plate.ts';
import './host-modules.ts';

// (No mesh judge on this thread but where a test sets one: the faces a judge would take stay CHECK.unmeasured.)
setMeshJudge(NO_MESH_JUDGE);

const model = cube().finish();
const FACES = [21, 22, 23, 24, 25, 26];
const D = 0.01;
const req = { linearDeflection: D };

/** The cube's quads with each vertex's normal its face's (from its winding), and the area oracle's areas. */
function sound(): TessellationResult {
  const r = quads(model);
  const normals = new Float32Array(r.positions.length);
  for (const f of r.faces) {
    const [a, b, c] = [0, 1, 2].map((k) => r.indices[f.start + k]!);
    const p = (i: number) => Array.from(r.positions.subarray(3 * i, 3 * i + 3));
    const u = p(b!).map((x, i) => x - p(a!)[i]!), v = p(c!).map((x, i) => x - p(a!)[i]!);
    const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
    for (let k = f.start; k < f.start + f.count; k++) normals.set(n, 3 * r.indices[k]!);
  }
  return { ...r, normals, oracle: oracleMeasures(model) };
}

const row = (rec: FaceRecords, id: number) => rec.entityId.indexOf(id);
/** Face `id`'s row as a plain object, the part's size left out. */
function of(rec: FaceRecords, id: number): Record<string, number> {
  const k = row(rec, id);
  return Object.fromEntries(Object.entries(rec).filter(([, v]) => ArrayBuffer.isView(v))
    .map(([name, v]) => [name, (v as unknown as ArrayLike<number>)[k]!]));
}

test('a sound mesh: every face its two triangles, manifold within it, its area the oracle\'s, nothing turned', () => {
  const rec = faceRecords(req, sound(), model, { partSize: 1.7 });
  assert.deepEqual([...rec.entityId], FACES);
  assert.ok(rec.entityId instanceof Uint32Array);
  assert.equal(rec.partSize, 1.7);
  for (const id of FACES) {
    const x = of(rec, id);
    assert.deepEqual({ ...x, minAngle: Math.round(x.minAngle! * 1e9) / 1e9, longestEdge: Math.round(
      x.longestEdge! * 1e6) / 1e6 }, { entityId: id, triangles: 2, degenerate: 0, overusedEdges: 0, misorientedEdges: 0,
      openEdges: 4, holeEdges: 0, nonManifoldVertices: 0, pinchedVertices: 0, tolerance: 1e-6, area: 1, oracleArea: 1,
      areaClass: AREA.pass, maxSurfaceDeflectionMillimeters: NaN, deflectionCheck: CHECK.unmeasured,
      maxSurfaceAngleDeviationDegrees: NaN, surfaceAngleCheck: CHECK.unmeasured, angleExcludedTriangles: 0, turned: 0,
      folds: 0, foldArea: 0,
      minAngle: Math.round(Math.PI / 4 * 1e9) / 1e9, longestEdge: Math.round(Math.SQRT2 * 1e6) / 1e6,
      unsewnEdges: -1, misorientedAcrossEdges: -1, orientation: ORIENTATION.asShipped, filled: 0 },
      `#${id}`);
  }
  // Without normals: crit-turned unchecked; without edge polylines: holes unknown; without the model: only the meshed
  // faces.
  const bare = { ...sound(), faces: sound().faces.filter((f) => f.entityId !== 26) };
  delete bare.normals;
  delete bare.edges;
  const r2 = faceRecords(req, bare, undefined);
  assert.deepEqual([...r2.entityId], FACES.slice(0, 5));
  assert.deepEqual([...r2.turned], [-1, -1, -1, -1, -1]);
  assert.deepEqual([...r2.holeEdges], [-1, -1, -1, -1, -1]);
});

test('crit-distance and crit-angle by the thread\'s mesh judge: the faces the backend doesn\'t report, sampled, a '
  + 'face in pieces its pieces\' worst, degrees, NaN unmeasurable; NO_MESH_JUDGE, unmeasured; none set, thrown', () => {
  const base = sound();
  const f22 = base.faces.find((f) => f.entityId === 22)!;
  // Face 22 in two pieces (a triangle each); 21 reported by the backend; 23's values NaN.
  const faces = [...base.faces.filter((f) => f.entityId !== 22), { ...f22, count: 3 },
    { ...f22, start: f22.start + 3, count: 3 }];
  const r: TessellationResult = { ...base, faces, reported: [{ entityId: 21, deflectionCheck: CHECK.measured,
    maxSurfaceDeflectionMillimeters: 0.002, surfaceAngleCheck: CHECK.bounded,
    maxSurfaceAngleDeviationRadians: Math.PI / 36,
    expected: 2, angleExcluded: 7 }] };
  const asked: { ids: (number | null)[]; deflection: number }[] = [];
  setMeshJudge({ name: 'test', judge: (m, x, deflection) => {
    assert.equal(m, model);
    asked.push({ ids: x.faces.map((f) => f.entityId), deflection });
    const v = x.faces.map((f, i) => f.entityId === 23 ? NaN : f.entityId === 22 ? [0.003, 0.001][i - 4]! : 0.0005);
    // (Its excluded counts: 22's pieces 2 and 3, 24's 1, the rest none.)
    const angleExcluded = x.faces.map((f, i) => f.entityId === 22 ? [2, 3][i - 4]! : f.entityId === 24 ? 1 : 0);
    return { entityId: x.faces.map((f) => f.entityId ?? 0), deviation: v, normalAngle: v.map((d) => 10 * d),
      angleExcluded };
  } });
  try {
    const rec = faceRecords(req, r, model);
    assert.deepEqual(asked, [{ ids: [23, 24, 25, 26, 22, 22], deflection: D }]);
    const at = (id: number) => [of(rec, id).deflectionCheck, of(rec, id).maxSurfaceDeflectionMillimeters,
      of(rec, id).surfaceAngleCheck, of(rec, id).maxSurfaceAngleDeviationDegrees];
    // (The judge's and the backend's angles radians, the records' degrees: pi / 36 is 5 degrees.)
    const near = (x: (number | undefined)[], y: number[]) => assert.ok(x.every((v, i) => Object.is(v, y[i])
      || Math.abs(v! - y[i]!) < 1e-12), `${x} ${y}`);
    near(at(21), [CHECK.measured, 0.002, CHECK.bounded, 5]);
    near(at(22), [CHECK.sampled, 0.003, CHECK.sampled, 0.03 * 180 / Math.PI]);
    assert.deepEqual(at(23), [CHECK.unmeasurable, NaN, CHECK.unmeasurable, NaN]);
    near(at(24), [CHECK.sampled, 0.0005, CHECK.sampled, 0.005 * 180 / Math.PI]);
    // The triangles the angle leaves out: the backend's for the face it reports, the judge's for the rest (a face in
    // pieces, its pieces' summed).
    assert.deepEqual([21, 22, 23, 24, 25].map((id) => of(rec, id).angleExcludedTriangles), [7, 5, 0, 1, 0]);
    // Every face reported: the judge not asked.
    asked.length = 0;
    const all = faceRecords(req, { ...base, reported: FACES.map((entityId) => ({ entityId,
      deflectionCheck: CHECK.bounded,
      maxSurfaceDeflectionMillimeters: 0.001, surfaceAngleCheck: CHECK.bounded, maxSurfaceAngleDeviationRadians: 0.01,
      expected: 2 })) }, model);
    assert.deepEqual(asked, []);
    // (A backend's row without a count: none.)
    assert.deepEqual([...all.angleExcludedTriangles], FACES.map(() => 0));
  } finally {
    setMeshJudge(NO_MESH_JUDGE);
  }
  // NO_MESH_JUDGE: the faces a judge would take unmeasured, the reported one as reported.
  const none = faceRecords(req, r, model);
  assert.deepEqual([of(none, 22).deflectionCheck, of(none, 24).surfaceAngleCheck, of(none, 21).deflectionCheck],
    [CHECK.unmeasured, CHECK.unmeasured, CHECK.measured]);
  // None set: a host's wiring bug, thrown; not where every face is reported (nothing to judge) and the result has no
  // edges' polylines to judge.
  setMeshJudge(undefined);
  try {
    assert.throws(() => faceRecords(req, r, model), (e) => e instanceof MeshJudgeError && e.code === 'noMeshJudge');
    const { edges: _e, edgePositions: _p, ...noEdges } = base;
    faceRecords(req, { ...noEdges, reported: FACES.map((entityId) => ({ entityId, deflectionCheck: CHECK.bounded,
      maxSurfaceDeflectionMillimeters: 0.001, surfaceAngleCheck: CHECK.bounded, maxSurfaceAngleDeviationRadians: 0.01,
      expected: 2 })) }, model);
  } finally {
    setMeshJudge(NO_MESH_JUDGE);
  }
});

test('crit-complete and crit-area: a face without triangles, short of its area; over, short and unverified by the '
  + 'oracle', () => {
  const r = sound();
  r.faces = r.faces.map((f) => (f.entityId === 23 ? { ...f, count: 0 } : f));
  r.oracle = r.oracle!.filter((o) => o.entityId !== 24).map((o) => (o.entityId === 21 ? { ...o, area: 0.5 }
    : o.entityId === 22 ? { ...o, area: 2 } : o));
  const rec = faceRecords(req, r, model);
  assert.deepEqual([of(rec, 23).triangles, of(rec, 23).area, of(rec, 23).areaClass], [0, 0, AREA.short]);
  assert.equal(of(rec, 21).areaClass, AREA.over);
  assert.equal(of(rec, 22).areaClass, AREA.short);
  assert.deepEqual([of(rec, 24).areaClass, of(rec, 24).oracleArea], [AREA.unverified, NaN]);
  assert.equal(of(rec, 25).areaClass, AREA.pass);
  // Within the boundary's slack (d x P): 1 against 1.035 is short by 3.4 %, under max(3 % of A, 0.01 x 4).
  r.oracle = r.oracle.map((o) => (o.entityId === 25 ? { ...o, area: 1.035 } : o));
  assert.equal(of(faceRecords(req, r, model), 25).areaClass, AREA.pass);
  r.oracle = r.oracle.map((o) => (o.entityId === 25 ? { ...o, area: 1.05 } : o));
  assert.equal(of(faceRecords(req, r, model), 25).areaClass, AREA.short);
  // A face under d x d has nothing to mesh: no triangles pass (its slack, 2e-5, short of its area).
  r.oracle = r.oracle.map((o) => (o.entityId === 23 ? { ...o, area: 5e-5, perimeter: 0.002 } : o));
  assert.equal(of(faceRecords(req, r, model), 23).areaClass, AREA.pass);
  // A face of the model the result leaves out has its row, without triangles.
  const left = faceRecords(req, { ...sound(), faces: sound().faces.filter((f) => f.entityId !== 26) }, model);
  assert.deepEqual([...left.entityId], FACES);
  assert.equal(of(left, 26).triangles, 0);
});

test('crit-area unmeasurable: where the oracle trusts no area and the backend finds the face unsound; with an oracle '
  + 'area, judged by it', () => {
  const r = sound();
  r.oracle = r.oracle!.filter((o) => o.entityId !== 24 && o.entityId !== 26);
  r.measures = [21, 24, 25, 26].map((entityId) => ({ entityId, area: 1, perimeter: 4, valid: entityId === 26 }));
  const rec = faceRecords(req, r, model);
  assert.equal(of(rec, 24).areaClass, AREA.unmeasurable);
  assert.equal(of(rec, 26).areaClass, AREA.unverified);
  assert.equal(of(rec, 25).areaClass, AREA.pass);
  assert.equal(of(rec, 22).areaClass, AREA.pass);
});

test('crit-folds: a fold, its facets wound consistently and more than 90 degrees apart, counted with the smaller '
  + 'triangle\'s area; a turn of 55 degrees isn\'t one, nor two uses wound the same way', () => {
  // Each face: triangle (0,0,0) (1,0,0) (0,1,0), and one across its edge (1,0,0)-(0,1,0) to q.
  // (Face 4: across the edge, flat but wound the same way, an orientation flip rather than a fold.)
  const faces: [number, number[], boolean][] = [[1, [0.2, 0.2, 0.1], true], [2, [1, 1, 0.5], true],
    [3, [0.2, 0.2, 0.1], false], [4, [1, 1, 0], false]];
  const positions: number[] = [], indices: number[] = [], ranges: TessellationResult['faces'] = [];
  for (const [id, q, consistent] of faces) {
    const v = positions.length / 3;
    positions.push(0, 0, 0, 1, 0, 0, 0, 1, 0, ...q);
    ranges.push({ entityId: id, start: indices.length, count: 6 });
    indices.push(v, v + 1, v + 2, ...(consistent ? [v + 2, v + 1, v + 3] : [v + 1, v + 2, v + 3]));
  }
  const r: TessellationResult = { origin: [0, 0, 0], positions: Float32Array.from(positions),
    indices: Uint32Array.from(indices), faces: ranges, splitOfBy: 'position', diagnostics: [] };
  const rec = faceRecords(req, r, undefined);
  assert.deepEqual([1, 2, 3, 4].map((id) => of(rec, id).folds), [1, 0, 0, 0]);
  // The folded triangle's area: |(1,-1,0) x (0.2,-0.8,0.1)| / 2, the smaller.
  assert.ok(Math.abs(of(rec, 1).foldArea! - Math.hypot(0.1, 0.1, 0.6) / 2) < 1e-6);
  assert.deepEqual([of(rec, 2).foldArea, of(rec, 3).foldArea], [0, 0]);
  // (Its two triangles wound against each other: their shared edge used twice one way, not three times.)
  assert.deepEqual([of(rec, 3).misorientedEdges, of(rec, 3).overusedEdges], [1, 0]);
  // The folded (smaller) one first: still its area.
  const swapped = Uint32Array.from(indices);
  swapped.set(indices.slice(3, 6), 0), swapped.set(indices.slice(0, 3), 3);
  const back = of(faceRecords(req, { ...r, indices: swapped }, undefined), 1);
  assert.equal(back.folds, 1);
  assert.ok(Math.abs(back.foldArea! - Math.hypot(0.1, 0.1, 0.6) / 2) < 1e-6);
  // Two folds, across two of the triangle's edges: both areas.
  const two: TessellationResult = { origin: [0, 0, 0], positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 0.2, 0.2,
    0.1, 0.2, 0.3, 0.1), indices: Uint32Array.of(0, 1, 2, 2, 1, 3, 0, 2, 4), faces: [{ entityId: 9, start: 0,
    count: 9 }], splitOfBy: 'position', diagnostics: [] };
  const t = of(faceRecords(req, two, undefined), 9);
  assert.equal(t.folds, 2);
  assert.ok(Math.abs(t.foldArea! - Math.hypot(0.1, 0.1, 0.6) / 2 - Math.hypot(0.1, 0, 0.2) / 2) < 1e-6);
});

test('crit-area: a face two shells use is meshed in each, judged against twice its area', () => {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const corners = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]];
  const vs = corners.map((point) => b.addVertex({ point }));
  const edges = corners.map((p, k) => {
    const q = corners[(k + 1) % 4]!;
    return b.addEdge({ curve: b.addCurve({ kind: 'line', point: p, direction: [q[0]! - p[0]!, q[1]! - p[1]!, 0],
      magnitude: 1 }), start: vs[k]!, end: vs[(k + 1) % 4]!, sameSense: true, range: [0, 1] });
  });
  const face = b.addFace({ surface: b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1],
    xDir: [1, 0, 0] } }), sameSense: true, id: 5, loops: [{ kind: 'edge', bound: 'outer', sense: true,
    coedges: edges.map((edge) => ({ edge, orientation: 'forward' as const })) }] });
  const shells = [0, 1].map(() => b.addShell({ kind: 'open', faces: [{ face, sense: true }] }));
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: shells.map((ref) => ({ ref, sense: true })) }) });
  const twice = b.finish();
  const square = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0];
  const r: TessellationResult = { origin: [0, 0, 0], positions: new Float32Array([...square, ...square]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]), faces: [{ entityId: 5, start: 0, count: 6 },
      { entityId: 5, start: 6, count: 6 }], oracle: [{ entityId: 5, area: 1, perimeter: 4 }],
        splitOfBy: 'position', diagnostics: [] };
  const rec = faceRecords(req, r, twice);
  assert.deepEqual([rec.area[0], rec.oracleArea[0], rec.areaClass[0]], [2, 2, AREA.pass]);
});

test('crit-degenerate and crit-manifold (within the face): a degenerate triangle counted and left out of the edges; a '
  + 'triangle twice; a hole', () => {
  const r = sound();
  const f21 = r.faces.find((f) => f.entityId === 21)!, f22 = r.faces.find((f) => f.entityId === 22)!;
  const ix = Array.from(r.indices);
  // Face 21: a triangle with two corners at one position (a copy of its first vertex, at another index).
  const copy = r.positions.length / 3, a = ix[f21.start]!;
  const positions = new Float32Array(r.positions.length + 3);
  positions.set(r.positions);
  positions.set(r.positions.subarray(3 * a, 3 * a + 3), 3 * copy);
  const normals = new Float32Array(positions.length);
  normals.set(r.normals!);
  normals.set(r.normals!.subarray(3 * a, 3 * a + 3), 3 * copy);
  // Face 22: its first triangle again, wound the same way (its three edges then used too often or twice one way).
  const extra21 = [a, copy, ix[f21.start + 1]!], extra22 = ix.slice(f22.start, f22.start + 3);
  const indices: number[] = [];
  const faces = r.faces.map((f) => {
    const start = indices.length;
    indices.push(...ix.slice(f.start, f.start + f.count));
    if (f.entityId === 21) indices.push(...extra21);
    if (f.entityId === 22) indices.push(...extra22);
    return { ...f, start, count: indices.length - start };
  });
  const rec = faceRecords(req, { ...r, positions, normals, indices: Uint32Array.from(indices), faces }, model);
  assert.deepEqual([of(rec, 21).triangles, of(rec, 21).degenerate, of(rec, 21).overusedEdges,
    of(rec, 21).misorientedEdges, of(rec, 21).openEdges], [3, 1, 0, 0, 4]);
  // (Its diagonal then used three times, its two sides twice the same way.)
  assert.deepEqual([of(rec, 22).triangles, of(rec, 22).degenerate, of(rec, 22).overusedEdges,
    of(rec, 22).misorientedEdges], [3, 0, 1, 2]);
  // A hole: an edge of the face's mesh used once that's on no edge's polyline (edge 9's taken away).
  const holed = { ...sound(), edges: sound().edges!.filter((e) => e.entityId !== 9) };
  const h = faceRecords(req, holed, model);
  const users = edgeUsers(model).get(9)!;
  for (const id of FACES) assert.equal(of(h, id).holeEdges, users.includes(id) ? 1 : 0, `#${id}`);
});

test('crit-turned, crit-smallest-angle and crit-longest-edge: turned facets against their shipped normals; the '
  + 'smallest angle, under minAngle; the longest edge', () => {
  const r = sound();
  const f25 = r.faces.find((f) => f.entityId === 25)!;
  const normals = Float32Array.from(r.normals!);
  for (let k = f25.start; k < f25.start + f25.count; k++) for (let c = 0; c < 3; c++) {
    normals[3 * r.indices[k]! + c] = -r.normals![3 * r.indices[k]! + c]!;
  }
  assert.equal(of(faceRecords(req, { ...r, normals }, model), 25).turned, 2);
  // A needle: corners (0, 0, 0), (10, 0, 0), (0, 1, 0), its smallest angle atan(0.1) (5.7 degrees).
  const needle: TessellationResult = { origin: [0, 0, 0], positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]), faces: [{ entityId: 7, start: 0, count: 3 }],
      splitOfBy: 'position', diagnostics: [] };
  const n = faceRecords(req, needle, undefined);
  assert.ok(Math.abs(n.minAngle[0]! - Math.atan(0.1)) < 1e-7);
  assert.ok(Math.abs(n.longestEdge[0]! - Math.hypot(10, 1)) < 1e-6);
  // Its corners in each order: the longest edge whichever side it is.
  for (const ix of [[1, 2, 0], [2, 0, 1], [0, 2, 1]]) assert.ok(Math.abs(faceRecords(req, { ...needle,
    indices: new Uint32Array(ix) }, undefined).longestEdge[0]! - Math.hypot(10, 1)) < 1e-6, String(ix));
  // A face split into pieces (two ranges of one id): its record is theirs together.
  const split = { ...sound(), faces: sound().faces.flatMap((f) => (f.entityId === 26
    ? [{ ...f, count: 3 }, { ...f, start: f.start + 3, count: 3 }] : [f])) };
  assert.deepEqual(of(faceRecords(req, split, model), 26), of(faceRecords(req, sound(), model), 26));
});

test('crit-distance and crit-angle: the backend\'s own checks where it reports them; its expected counts not the '
  + 'records\' (triage\'s)',
  () => {
    const r = { ...sound(), reported: [{ entityId: 21, deflectionCheck: CHECK.sampled,
      maxSurfaceDeflectionMillimeters: 0.3, surfaceAngleCheck: CHECK.unmeasured, maxSurfaceAngleDeviationRadians: NaN,
      expected: 12 },
    { entityId: 22, deflectionCheck: CHECK.bounded, maxSurfaceDeflectionMillimeters: 0.001,
      surfaceAngleCheck: CHECK.measured, maxSurfaceAngleDeviationRadians: Math.PI / 2, expected: 0 }] };
    const rec = faceRecords(req, r, model);
    assert.deepEqual([of(rec, 21).deflectionCheck, of(rec, 21).maxSurfaceDeflectionMillimeters,
      of(rec, 21).surfaceAngleCheck, of(rec, 21).maxSurfaceAngleDeviationDegrees], [CHECK.sampled, 0.3,
      CHECK.unmeasured, NaN]);
    assert.ok(!('expected' in rec) && !('expectedSource' in rec));
    assert.deepEqual([of(rec, 22).deflectionCheck, of(rec, 22).maxSurfaceDeflectionMillimeters,
      of(rec, 22).surfaceAngleCheck, of(rec, 22).maxSurfaceAngleDeviationDegrees], [CHECK.bounded, 0.001,
      CHECK.measured, 90]);
    assert.equal(of(rec, 24).deflectionCheck, CHECK.unmeasured);  // (no judge on this thread)
  });

test('crit-manifold (sewn) and crit-oriented: written by joinResult and orientResult where the result has records',
  () => {
  const rec = faceRecords(req, sound(), model);
  // Joined with nothing open: every face 0; without edge polylines, unknown.
  const joined = joinResult(model, { ...sound(), records: rec }, D);
  assert.deepEqual([...joined.records!.unsewnEdges], [0, 0, 0, 0, 0, 0]);
  const bare = { ...sound(), records: rec };
  delete bare.edges;
  assert.deepEqual([...joinResult(model, bare, D).records!.unsewnEdges], [-1, -1, -1, -1, -1, -1]);
  // Edges left open: each face using one counts it.
  const users = edgeUsers(model);
  const s = recordSewn(rec, model, [9, 10], true, sound());
  for (const id of FACES) assert.equal(of(s, id).unsewnEdges,
    Number(users.get(9)!.includes(id)) + Number(users.get(10)!.includes(id)), `#${id}`);
  // A solid's shell meshed inside out: orientResult turns it, every face said turned; a sound one, none.
  const r = sound();
  const ix = Uint32Array.from(r.indices);
  for (let t = 0; t < ix.length; t += 3) [ix[t + 1], ix[t + 2]] = [ix[t + 2]!, ix[t + 1]!];
  const inside = { ...r, indices: ix, records: rec };
  assert.deepEqual([...orientResult(model, inside, D).records!.orientation], FACES.map(() => ORIENTATION.turned));
  assert.deepEqual([...orientResult(model, { ...sound(), records: rec }, D).records!.orientation],
    FACES.map(() => ORIENTATION.asShipped));
  assert.equal(orientResult(model, sound(), D).records, undefined);
});

test('records compose as their meshes do, and survive JSON (NaN as null)', () => {
  const a = faceRecords(req, sound(), model, { partSize: 2 });
  const r = sound();
  r.faces = r.faces.map((f) => (f.entityId === 23 ? { ...f, count: 0 } : f));
  const b = faceRecords(req, r, model, { partSize: 3 });
  const c = composeRecords(b, a, new Set([23]));
  assert.equal(of(c, 23).triangles, 2);
  assert.equal(c.partSize, 3);
  assert.deepEqual(of(c, 24), of(b, 24));
  assert.equal(of(b, 23).triangles, 0, 'b unchanged');
  const back = recordsFromJson(JSON.parse(JSON.stringify(recordsJson(a))));
  assert.deepEqual(back, a);
  assert.ok(back?.entityId instanceof Uint32Array);
  assert.equal(recordsFromJson({ entityId: [1], triangles: [] }), undefined);
});

test('FallbackTessellator triages both meshes by the primary\'s reported counts (those its mesh was capped by), else '
  + 'by the fallback\'s where only it reports them; the records carry none', async () => {
  const reported = (expected: number) => FACES.map((entityId) => ({ entityId, deflectionCheck: CHECK.bounded,
    maxSurfaceDeflectionMillimeters: 0.001, surfaceAngleCheck: CHECK.bounded, maxSurfaceAngleDeviationRadians: 0.01,
    expected }));
  const backend = (name: string, answer: () => TessellationResult): Tessellator => ({
    info: { name, version: '1', license: 'A', formats: ['cad-brep'], supportsFaceIds: true, supportsEdges: true,
      supportsCurves: false },
    init: async () => {}, dispose: () => {},
    tessellate: async (q: TessellationRequest) => {
      const r = answer();
      return q.records ? { ...r, records: faceRecords(q, r, model) } : r;
    } });
  // Face 23 without triangles in the primary's mesh: the fallback asked, its mesh of 23 taken.
  const holed = (r: TessellationResult) => ({ ...r, faces: r.faces.map((f) => (f.entityId === 23 ? { ...f, count: 0 }
    : f)) });
  // Each triage's counts: the reported ones it was given, by face (none: undefined).
  const run = async (a: () => TessellationResult, b: () => TessellationResult) => {
    const seen: (number[] | undefined)[] = [];
    const t = new FallbackTessellator(backend('a', a), backend('b', b), { triage: async (input) => {
      seen.push(input.reported && FACES.map((id) => input.reported!.count[[...input.reported!.entityId].indexOf(id)]!));
      return triagePart(input);
    } });
    await t.init();
    const r = await t.tessellate({ target: TARGETS.rendering, format: 'cad-brep', data: new Uint8Array(model.buffer),
      linearDeflection: D, angularDeflection: 0.5, records: true });
    assert.match(r.backend!, /with 1 face by b/);
    assert.equal(of(r.records!, 23).triangles, 2);
    assert.ok(!('expected' in r.records!));
    return seen;
  };
  const sevens = FACES.map(() => 7), fives = FACES.map(() => 5);
  // The primary's (7) for its mesh, the fallback's and the composite's, though the fallback reports its own (5).
  assert.deepEqual(await run(() => ({ ...holed(sound()), reported: reported(7) }), () => ({ ...sound(),
    reported: reported(5) })), [sevens, sevens, sevens]);
  // A primary reporting none: its mesh triaged without, then again with the fallback's, as the fallback's and the
  // composite's.
  assert.deepEqual(await run(() => holed(sound()), () => ({ ...sound(), reported: reported(5) })),
    [undefined, fives, fives, fives]);
  // Neither reporting: none.
  assert.deepEqual(await run(() => holed(sound()), sound), [undefined, undefined, undefined]);
});

/** `r` with face `id`'s triangles wound the other way (each triangle's last two corners swapped). */
function flipped(r: TessellationResult, id: number): TessellationResult {
  const indices = r.indices.slice();
  for (const f of r.faces) if (f.entityId === id) {
    for (let t = f.start; t + 2 < f.start + f.count; t += 3) [indices[t + 1], indices[t + 2]] = [indices[t + 2]!,
      indices[t + 1]!];
  }
  return { ...r, indices };
}

test('crit-manifold across faces: a face wound against its neighbours (a closed shell\'s face meshed the wrong way '
  + 'round), its edges counted on it and on each neighbour, once tidied; an error under manufacturing and analysis',
() => {
  const tidy = (r: TessellationResult) => tidyResult(model, { ...r, records: faceRecords(req, r, model) },
    { deflection: D, zip: false, join: false, fill: false, fillTolerance: false, orient: true }).records!;
  assert.deepEqual([...tidy(sound()).misorientedAcrossEdges], FACES.map(() => 0));
  // Face 21 flipped: its four boundary edges (one mesh edge each, the quads' diagonals inside) wound as its
  // neighbours' are, each counted on 21 and on the neighbour across it; the face opposite 21, sharing no edge, none.
  const users = edgeUsers(model);
  const neighbours = new Set<number>();
  for (const faces of users.values()) if (faces.includes(21)) for (const f of faces) if (f !== 21) neighbours.add(f);
  assert.equal(neighbours.size, 4);
  const rec = tidy(flipped(sound(), 21));
  assert.deepEqual(FACES.map((id) => of(rec, id).misorientedAcrossEdges), FACES.map((id) => (id === 21 ? 4
    : neighbours.has(id) ? 1 : 0)));
  // (Inside one face it's not across faces: misorientedEdges's.)
  assert.equal(of(rec, 21).misorientedEdges, 0);
  // One of 21's two triangles flipped: the diagonal between them used twice the same way inside 21
  // (misorientedEdges', not counted across), the flipped triangle's two sides against the neighbours across them.
  const half = sound();
  const f21 = half.faces.find((f) => f.entityId === 21)!;
  const ix = half.indices.slice();
  [ix[f21.start + 1], ix[f21.start + 2]] = [ix[f21.start + 2]!, ix[f21.start + 1]!];
  const h = tidy({ ...half, indices: ix });
  assert.equal(of(h, 21).misorientedEdges, 1);
  assert.equal(of(h, 21).misorientedAcrossEdges, 2);
  assert.equal(FACES.reduce((n, id) => n + of(h, id).misorientedAcrossEdges!, 0), 4);
  // A triangle of 21's copied into 22 (wound alike): its edges used three times across faces (non-manifold, the
  // over-used kind), not wound against each other: none across.
  const s0 = sound();
  const t21 = s0.faces.find((f) => f.entityId === 21)!.start;
  const more = Uint32Array.from([...s0.indices, s0.indices[t21]!, s0.indices[t21 + 1]!, s0.indices[t21 + 2]!]);
  const extra = tidy({ ...s0, indices: more, faces: [...s0.faces, { entityId: 22, start: s0.indices.length,
    count: 3 }] });
  assert.deepEqual([...extra.misorientedAcrossEdges], FACES.map(() => 0));
  // Not tidied: not measured.
  assert.deepEqual([...faceRecords(req, flipped(sound(), 21), model).misorientedAcrossEdges], FACES.map(() => -1));
  // recordAcross on a result whose faces the records lack a row for: those left out, the rest counted.
  const few = { ...rec, entityId: Uint32Array.of(21) } as FaceRecords;
  for (const [name, v] of Object.entries(rec)) if (ArrayBuffer.isView(v) && name !== 'entityId')
    (few as unknown as Record<string, unknown>)[name] = (v as Float64Array).slice(row(rec, 21), row(rec, 21) + 1);
  assert.deepEqual([...recordAcross(few, model, flipped(sound(), 21)).misorientedAcrossEdges], [4]);
  // (Not joined: the rest unverified, their sewing unknown.)
  const ctx = { linearDeflection: D, angularDeflection: 0.5 };
  for (const id of FACES) {
    const want = id === 21 || neighbours.has(id) ? 'error' : 'unverified';
    for (const t of [TARGETS.manufacturing, TARGETS.analysis]) {
      assert.equal(classify(rec, row(rec, id), t, ctx).criteria['crit-manifold'].class, want, `#${id} ${t.name}`);
    }
    assert.equal(classify(rec, row(rec, id), TARGETS.rendering, ctx).criteria['crit-manifold'].class, 'unverified');
  }
});

test('FallbackTessellator under manufacturing: the faces wound against each other the fallback\'s, per face, where '
  + 'its mesh of them is sound', async () => {
  const backend = (name: string, answer: () => TessellationResult): Tessellator => ({
    info: { name, version: '1', license: 'A', formats: ['cad-brep'], supportsFaceIds: true, supportsEdges: true,
      supportsCurves: false },
    init: async () => {}, dispose: () => {},
    tessellate: async (q: TessellationRequest) => {
      const r = answer();
      return q.records ? { ...r, records: faceRecords(q, r, model) } : r;
    } });
  const t = new FallbackTessellator(backend('a', () => flipped(sound(), 21)), backend('b', sound));
  await t.init();
  const r = await t.tessellate({ target: TARGETS.manufacturing, format: 'cad-brep', data: new Uint8Array(model.buffer),
    linearDeflection: D, angularDeflection: 0.5, records: true });
  assert.match(r.backend!, /with 5 faces by b/);
  assert.deepEqual([...r.records!.misorientedAcrossEdges], FACES.map(() => 0));
});

test('tessellateScene under manufacturing withholds the faces wound against each other (a part-level error no more '
  + 'their only sign); under rendering keeps them', async () => {
  const one = (): Tessellator => ({
    info: { name: 'a', version: '1', license: 'A', formats: ['cad-brep'], supportsFaceIds: true, supportsEdges: true,
      supportsCurves: false },
    init: async () => {}, dispose: () => {},
    tessellate: async (q: TessellationRequest) => {
      const r = flipped(sound(), 21);
      return q.records ? { ...r, records: faceRecords(q, r, model) } : r;
    } });
  const scene = (): Scene => ({ roots: [], parts: [{ name: 'cube', sources: [{ id: 7 }], origin: [0, 0, 0],
    brep: { model } }], diagnostics: [], materials: [] } as unknown as Scene);
  const neighbours = new Set<number>();
  for (const faces of edgeUsers(model).values()) if (faces.includes(21)) for (const f of faces) neighbours.add(f);
  for (const [target, want] of [['manufacturing', [...neighbours].sort((x, y) => x - y)], ['rendering', []]] as const) {
    const s = scene();
    await tessellateScene(s, one(), { target, linearDeflection: D, angularDeflection: 0.5 });
    const mesh = target === 'rendering' ? s.parts[0]!.meshForRendering : s.parts[0]!.meshForManufacturing;
    assert.deepEqual([...(mesh!.withheldFaces ?? [])].sort((x, y) => x - y), want, target);
  }
});

test('FallbackTessellator records a result without records on this thread: with no mesh judge set, a MeshJudgeError '
  + 'thrown, never read as the backend\'s failure (the fallback not asked)', async () => {
  let asked = 0;
  const fake = (name: string): Tessellator => ({
    info: { name, version: '1', license: 'A', formats: ['cad-brep'], supportsFaceIds: true, supportsEdges: true,
      supportsCurves: false },
    init: async () => {}, dispose: () => {},
    tessellate: async () => { asked++; return sound(); } });
  const t = new FallbackTessellator(fake('a'), fake('b'));
  await t.init();
  setMeshJudge(undefined);
  try {
    await assert.rejects(t.tessellate({ target: TARGETS.rendering, format: 'cad-brep', data: new Uint8Array(
      model.buffer), linearDeflection: D, angularDeflection: 0.5, records: true }),
    (e) => e instanceof MeshJudgeError && e.code === 'noMeshJudge');
    assert.equal(asked, 1);
  } finally {
    setMeshJudge(NO_MESH_JUDGE);
  }
});

test('crit-distance\'s tolerance: the part\'s (its uncertainty), widened by the face\'s own where larger', () => {
  const m = cube().finish();
  const row = [...m.face.id].indexOf(22);
  m.face.tolerance[row] = 0.5;
  m.face.tolerance[[...m.face.id].indexOf(23)] = 1e-7;
  const rec = faceRecords(req, sound(), m);
  assert.equal(of(rec, 22).tolerance, 0.5);
  assert.equal(of(rec, 23).tolerance, 1e-6);
  assert.equal(of(rec, 21).tolerance, 1e-6);
  // Without an uncertainty, 1e-5; without the model, none.
  m.part.uncertainty[0] = NaN;
  assert.equal(of(faceRecords(req, sound(), m), 21).tolerance, 1e-5);
  assert.ok(Number.isNaN(faceRecords(req, sound(), undefined).tolerance[0]!));
});

test('crit-area over judged by the boundary chords\' bulge where the model lets it be measured, as the fallback\'s '
  + 'judge',
  async () => {
  await initGeom();  // (The bulge's searches are cad-geom's.)
  const rec = (radius: number, n: number, d: number, lift = 0, withModel = true, uses = 1) => {
    const m = plateMesh([0, 0, 0], 10, n, radius);
    // (Used by several shells: meshed once in each.)
    const indices = Uint32Array.from({ length: uses * m.indices.length }, (_, i) => m.indices[i % m.indices.length]!);
    const r: TessellationResult = { origin: m.origin, indices, splitOfBy: 'position', diagnostics: [],
      positions: Float32Array.from(m.positions!, (x, i) => (lift && i % 6 === 5 ? lift : x)),
      faces: Array.from({ length: uses }, (_, k) => ({ entityId: 10, start: k * m.indices.length,
        count: m.indices.length })),
      oracle: [{ entityId: 10, area: 400 - Math.PI * radius * radius, perimeter: 80 + 2 * Math.PI * radius }] };
    return faceRecords({ linearDeflection: d }, r, withModel ? plate(radius, uses) : undefined).areaClass[0];
  };
  // a9's plate, its square's ring lifted 3.5: 18 % over, within d x P at d = 1 (111 mm^2) but past 1.5 x its bulge
  // (2 mm^2); without the model, d x P judges it.
  assert.equal(rec(R, 16, 1, 3.5), AREA.over);
  assert.equal(rec(R, 16, 1, 3.5, false), AREA.pass);
  assert.equal(rec(R, 16, 1), AREA.pass);
  // An octagon in a hole of radius 9: 17.5 % over (25.4 mm^2), all of it the chords' bulge: passed within d x P;
  // past d x P (at 0.01, 1.4 mm^2) over, the bulge not asked.
  assert.equal(rec(9, 8, 1), AREA.pass);
  assert.equal(rec(9, 8, 1, 0, false), AREA.pass);
  assert.equal(rec(9, 8, 0.01), AREA.over);
  // Its outer ring lifted 1.25: 2.1 x its bulge over, past 1.5 x.
  assert.equal(rec(9, 8, 1, 1.25), AREA.over);
  // A face two shells use: d x P (twice) as before, its bulge not asked (its copies weld into no boundary).
  assert.equal(rec(9, 8, 1, 1.25, true, 2), AREA.pass);
  // The backend's own measure alone (a healed B-spline's can be short by half): not the oracle's, so crit-area is
  // unverified with the model too, the bulge not asked.
  const m = plateMesh([0, 0, 0], 10, 16, R);
  const own: TessellationResult = { origin: m.origin, indices: wideIndices(m), splitOfBy: 'position', diagnostics: [],
    positions: Float32Array.from(m.positions!, (x, i) => (i % 6 === 5 ? 3.5 : x)),
    faces: [{ entityId: 10, start: 0, count: m.indices.length }],
    measures: [{ entityId: 10, area: 400 - Math.PI * R * R, perimeter: 80 + 2 * Math.PI * R, valid: true }] };
  assert.equal(faceRecords({ linearDeflection: 1 }, own, plate(R)).areaClass[0], AREA.unverified);
});

test('the mesh judge is given the angular deflection the mesh was made for: by faceRecords, the sliver fill\'s '
  + 'records, orientResult\'s turned faces, judgeMeshHere, tessellateScene and FallbackTessellator', async () => {
  const angles: (number | undefined)[] = [];
  setMeshJudge({ name: 'spy', judge: (_m, x, _d, angle): MeshJudgement => {
    angles.push(angle);
    const z = x.faces.map(() => 0);
    return { entityId: x.faces.map((f) => f.entityId ?? 0), deviation: z, normalAngle: z };
  } });
  const took = async (f: () => unknown) => { angles.length = 0; await f(); return [...new Set(angles)]; };
  try {
    // faceRecords: the request's, absent where it has none.
    assert.deepEqual(await took(() => faceRecords(req, sound(), model)), [undefined]);
    assert.deepEqual(await took(() => faceRecords({ ...req, angularDeflection: 0.3 }, sound(), model)), [0.3]);
    // The sliver fill's records (tidyResult's fill): face 23 failed, filled from its neighbours (at a deflection of 2,
    // the unit cube's faces slivers).
    const holed = sound();
    holed.faces = holed.faces.map((f) => (f.entityId === 23 ? { ...f, count: 0 } : f));
    holed.diagnostics = [failedError([23])];
    const failed = { ...holed, records: faceRecords(req, holed, model) };
    const tidy = { deflection: 2, zip: false, join: false, fill: true, fillTolerance: true, orient: false };
    const filled = tidyResult(model, failed, tidy);
    assert.equal(filled.faces.find((f) => f.entityId === 23 && f.count > 0) !== undefined, true);
    assert.deepEqual(await took(() => tidyResult(model, failed, { ...tidy, angularDeflection: 0.4 })), [0.4]);
    assert.deepEqual(await took(() => tidyResult(model, failed, tidy)), [undefined]);
    // orientResult's turned faces (every face wound the other way: the shell turned), and tidyResult's orient.
    let inside = sound();
    for (const id of FACES) inside = flipped(inside, id);
    const turned = { ...inside, records: faceRecords(req, inside, model) };
    assert.deepEqual(await took(() => orientResult(model, turned, D, { backend: 'x' }, 0.6)), [0.6]);
    assert.deepEqual(await took(() => tidyResult(model, turned, { ...tidy, deflection: D, fill: false, orient: true,
      healed: { backend: 'x' }, angularDeflection: 0.7 })), [0.7]);
    // judgeMeshHere: the request's.
    const m = sound();
    const mesh = { origin: m.origin, positions: m.positions, indices: m.indices,
      faces: m.faces.map((f) => ({ source: f.entityId, start: f.start, count: f.count })) };
    assert.deepEqual(await took(() => judgeMeshHere(model, { mesh: mesh as never, deflection: D,
      angularDeflection: 0.8 })), [0.8]);
    // tessellateScene and FallbackTessellator recording a backend's result on this thread: the request's.
    const plain = (name: string): Tessellator => ({
      info: { name, version: '1', license: 'A', formats: ['cad-brep'], supportsFaceIds: true, supportsEdges: true,
        supportsCurves: false },
      init: async () => {}, dispose: () => {}, tessellate: async () => sound() });
    const scene = (): Scene => ({ roots: [], parts: [{ name: 'cube', sources: [{ id: 7 }], origin: [0, 0, 0],
      lods: [], brep: { model } }], diagnostics: [], materials: [] } as unknown as Scene);
    assert.deepEqual(await took(() => tessellateScene(scene(), plain('a'), { target: 'rendering',
      linearDeflection: D, angularDeflection: 0.5 })), [0.5]);
    const t = new FallbackTessellator(plain('a'), plain('b'));
    await t.init();
    assert.deepEqual(await took(() => t.tessellate({ target: TARGETS.rendering, format: 'cad-brep',
      data: new Uint8Array(model.buffer), linearDeflection: D, angularDeflection: 0.9, records: true })), [0.9]);
    // Their tidying too: face 23 failed, the sliver fill's records (at a deflection of 2) judged at the request's.
    const failing = (name: string): Tessellator => ({ ...plain(name), tessellate: async () => {
      const r = sound();
      r.faces = r.faces.map((f) => (f.entityId === 23 ? { ...f, count: 0 } : f));
      r.diagnostics = [failedError([23])];
      return r;
    } });
    const fillAngles = async (f: () => Promise<unknown>) => {
      angles.length = 0;
      const out = await f();
      return [angles.length, [...new Set(angles)], out];
    };
    const [n1, a1] = await fillAngles(() => tessellateScene(scene(), failing('a'), { target: 'rendering',
      linearDeflection: 2, angularDeflection: 0.55 }));
    assert.deepEqual([n1, a1], [2, [0.55]]);
    const tf = new FallbackTessellator(failing('a'), failing('b'));
    await tf.init();
    const [n2, a2, out] = await fillAngles(() => tf.tessellate({ target: TARGETS.rendering, format: 'cad-brep',
      data: new Uint8Array(model.buffer), linearDeflection: 2, angularDeflection: 0.95, records: true }));
    assert.deepEqual([(out as TessellationResult).faces.some((f) => f.entityId === 23 && f.count > 0), a2],
      [true, [0.95]]);
    assert.ok((n2 as number) >= 2);
  } finally {
    setMeshJudge(NO_MESH_JUDGE);
  }
});
