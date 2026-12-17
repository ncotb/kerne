import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AREA, CHECK, EXPECTED, type FaceRecords, H_FLOOR, H_MULTIPLE, ORIENTATION, TARGETS, type TriageRequest,
  triagePart } from '../src/index.ts';
import { reportedCounts, triageRequestOf } from '../src/triage.ts';

const context = { linearDeflection: 0.1, angularDeflection: 0.26 };
const request: TriageRequest = { data: new Uint8Array(8), linearDeflection: 0.1, angularDeflection: 0.26 };

/** Faces 7 and 9, sound but for their triangles (`tri`), the records' own counts `own` (0: none). */
function two(tri: [number, number], own: [number, number]): FaceRecords {
  const col = (a: number, b = a) => Float64Array.of(a, b);
  return { entityId: Uint32Array.of(7, 9), partSize: 100, triangles: col(tri[0], tri[1]), degenerate: col(0),
    overusedEdges: col(0), misorientedEdges: col(0), nonManifoldVertices: col(0), pinchedVertices: col(0),
    openEdges: col(4), holeEdges: col(0), tolerance: col(1e-5), area: col(1), oracleArea: col(1),
    areaClass: col(AREA.pass), maxSurfaceDeflectionMillimeters: col(0.05), deflectionCheck: col(CHECK.bounded),
    maxSurfaceAngleDeviationDegrees: col(5), surfaceAngleCheck: col(CHECK.bounded), turned: col(0), folds: col(0),
    foldArea: col(0), minAngle: col(Math.PI / 6), longestEdge: col(1), expected: col(own[0], own[1]),
    expectedSource: col(own[0] ? EXPECTED.firstMeshing : EXPECTED.none, own[1] ? EXPECTED.firstMeshing : EXPECTED.none),
    unsewnEdges: col(0), orientation: col(ORIENTATION.asShipped), filled: col(0) } as unknown as FaceRecords;
}
const cls = (o: Awaited<ReturnType<typeof triagePart>>) => o.faces.map((f) => [f.entityId,
  f.criteria['crit-triangles'].class]);

test('triagePart: crit-triangles by the counts it is given or counts, before the records\' own', async () => {
  // Face 7 over its limit for an expected 1000 (64,000 < limit < its triangles), face 9 under it for 10,000.
  const many = H_FLOOR + 1;
  assert.ok(many > H_MULTIPLE * 1000 && many < H_MULTIPLE * 10_000);
  const target = TARGETS.manufacturing;
  // The records' own counts say both pass (10,000 each); the counted ones fail face 7.
  const records = two([many, many], [10_000, 10_000]);
  const counts = { entityId: Float64Array.of(7, 9), count: Float64Array.of(1000, 10_000) };
  let asked: TriageRequest | undefined;
  const count = async (r: TriageRequest) => (asked = r, counts);
  const counted = await triagePart({ request, records, target, context }, count);
  assert.equal(asked, request);
  assert.deepEqual(cls(counted), [[7, 'error'], [9, 'pass']]);
  assert.equal(counted.expected, counts);
  assert.equal(counted.expectedFrom, 'counted');
  assert.equal(counted.counts['crit-triangles'].error, 1);
  // Reported counts are taken without counting.
  asked = undefined;
  const reported = await triagePart({ request, records, target, context, reported: counts }, count);
  assert.equal(asked, undefined);
  assert.deepEqual(cls(reported), [[7, 'error'], [9, 'pass']]);
  assert.equal(reported.expectedFrom, 'reported');
  // A face the counts leave out has none: unverified between the floor and the ceiling, whatever the records say.
  const only9 = { entityId: Float64Array.of(9), count: Float64Array.of(10_000) };
  assert.deepEqual(cls(await triagePart({ request, records, target, context, reported: only9 })),
    [[7, 'unverified'], [9, 'pass']]);
  // A zero count is none.
  const zero = { entityId: Float64Array.of(7, 9), count: Float64Array.of(0, 10_000) };
  assert.deepEqual(cls(await triagePart({ request, records, target, context, reported: zero })),
    [[7, 'unverified'], [9, 'pass']]);
  // Neither: the records' own counts.
  const own = await triagePart({ request, records: two([many, many], [1000, 10_000]), target, context });
  assert.deepEqual(cls(own), [[7, 'error'], [9, 'pass']]);
  assert.equal(own.expected, undefined);
  assert.equal(own.expectedFrom, 'none');
});

test('triageRequestOf: the fields counts are made under, the rest left out; reportedCounts: the reported counts '
  + 'above 0', () => {
  const data = new Uint8Array(4), analysis = new Uint8Array(2);
  const t = TARGETS.rendering;
  assert.deepEqual(triageRequestOf({ format: 'cad-brep', target: t, data, analysis, linearDeflection: 0.1,
    angularDeflection: 0.2, edgeAngularDeflection: 0.3, minAngle: 0.4, maxEdge: 0.5, elementaryStretchCap: 6,
    elementaryWidthSize: 7, freeFormStretchCap: 8, elementaryStretchBudget: 9, freeFormStretchBudget: 10,
    records: true, edges: true, origin: [1, 2, 3] }), { data, analysis, linearDeflection: 0.1,
    angularDeflection: 0.2, edgeAngularDeflection: 0.3,
    minAngle: 0.4, maxEdge: 0.5, elementaryStretchCap: 6, elementaryWidthSize: 7, freeFormStretchCap: 8,
    elementaryStretchBudget: 9, freeFormStretchBudget: 10 });
  assert.deepEqual(triageRequestOf({ format: 'cad-brep', target: t, data, linearDeflection: 0.1,
    angularDeflection: 0.2 }),
    { data, linearDeflection: 0.1, angularDeflection: 0.2 });
  const row = (entityId: number, expected: number) => ({ entityId, deflectionCheck: CHECK.bounded,
    maxSurfaceDeflectionMillimeters: 0, surfaceAngleCheck: CHECK.bounded, maxSurfaceAngleDeviationRadians: 0,
    expected });
  const c = reportedCounts({ reported: [row(4, 12), row(5, 0), row(6, 3)] })!;
  assert.deepEqual([[...c.entityId], [...c.count]], [[4, 6], [12, 3]]);
  assert.equal(reportedCounts({ reported: [row(5, 0)] }), undefined);
  assert.equal(reportedCounts({}), undefined);
});
