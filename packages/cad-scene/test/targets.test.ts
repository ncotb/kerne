import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AREA, CHECK, chooseFace, classify, classifyAll, compareFaces, CRITERIA, type Criterion, describeTarget,
  distanceLimit, type EdgeRecords, edgesByFace, type FaceClass, type FaceRecords, H_FLOOR, hasValue, type Level,
  ORIENTATION, resolveTarget, TARGET_NAMES, TARGETS, type TargetName, targetTimeoutMs, wantsFallback }
  from '../src/index.ts';

const D = 0.1, ANGLE = 0.26;
const ctx = { linearDeflection: D, angularDeflection: ANGLE };
const deg = (d: number) => (d * Math.PI) / 180;
/** Radians as the records' degrees. */
const toDeg = (r: number) => r * 180 / Math.PI;

/**
 * One face's record, sound unless `x` says otherwise (a backend measuring crit-distance and crit-angle, passing
 * both).
 */
function one(x: Partial<Record<keyof FaceRecords, number>> = {}): FaceRecords {
  const v = { triangles: 100, degenerate: 0, overusedEdges: 0, misorientedEdges: 0, nonManifoldVertices: 0,
    pinchedVertices: 0, openEdges: 4, holeEdges: 0, tolerance: 1e-5,
    area: 1, oracleArea: 1, areaClass: AREA.pass, maxSurfaceDeflectionMillimeters: 0.05,
    deflectionCheck: CHECK.bounded, maxSurfaceAngleDeviationDegrees: 5, surfaceAngleCheck: CHECK.bounded, turned: 0,
    folds: 0, foldArea: 0, minAngle: deg(30), longestEdge: 1,
    unsewnEdges: 0, misorientedAcrossEdges: 0, orientation: ORIENTATION.asShipped, filled: 0,
    ...x };
  const { partSize = 100, ...cols } = v as Record<string, number>;
  return { entityId: Uint32Array.of(7), partSize,
    ...Object.fromEntries(Object.entries(cols).map(([k, n]) => [k, Float64Array.of(n)])),
    edges: edgesOf([[70, CHECK.bounded, 0.05, 1e-5, [7]]]) } as unknown as FaceRecords;
}

/** Edge records of rows [id, check, value, tolerance, the faces using it]. */
function edgesOf(rows: [number, number, number, number, number[]][]): EdgeRecords {
  const faceStart = new Uint32Array(rows.length + 1);
  rows.forEach(([, , , , f], k) => { faceStart[k + 1] = faceStart[k]! + f.length; });
  return { entityId: Uint32Array.from(rows, (r) => r[0]), segments: Uint32Array.from(rows, () => 4),
    edgeDeflectionCheck: Uint8Array.from(rows, (r) => r[1]), maxEdgeDeflectionMillimeters: Float64Array.from(rows,
      (r) => r[2]), tolerance: Float64Array.from(rows, (r) => r[3]), faceStart,
    faceIds: Uint32Array.from(rows.flatMap((r) => r[4])) };
}

/** The criterion's class under each target, in TARGET_NAMES' order. */
const classes = (r: FaceRecords, c: (typeof CRITERIA)[number], expected?: ReadonlyMap<number, number>) =>
  TARGET_NAMES.map((t) => classify(r, 0, TARGETS[t], { ...ctx, ...(expected ? { expected } : {}) }).criteria[c].class);
const all = (x: FaceClass) => [x, x, x];

test('a sound face passes every criterion under every target, crit-self-intersection unchecked', () => {
  for (const t of TARGET_NAMES) {
    const f = classify(one(), 0, TARGETS[t], ctx);
    assert.equal(f.overall, 'pass', t);
    for (const c of CRITERIA) {
      assert.equal(f.criteria[c].class, c === 'crit-self-intersection' ? 'unchecked' : 'pass', `${t} ${c}`);
    }
  }
});

test('crit-complete, crit-manifold, crit-oriented, crit-turned, crit-degenerate: past or not, each '
  + 'target\'s level', () => {
  assert.deepEqual(classes(one({ triangles: 0 }), 'crit-complete'), all('error'));
  // (Only the sliver fill meshed it: a warning under every target.)
  assert.deepEqual(classes(one({ filled: 1 }), 'crit-complete'), all('warn'));
  assert.deepEqual(classes(one({ overusedEdges: 1 }), 'crit-manifold'), ['warn', 'error', 'error']);
  assert.deepEqual(classes(one({ misorientedEdges: 1 }), 'crit-manifold'), ['warn', 'error', 'error']);
  // A non-manifold vertex, within the face or across faces: an error under manufacturing and analysis, nothing under
  // rendering (whose crit-manifold only warns).
  assert.deepEqual(classes(one({ nonManifoldVertices: 1 }), 'crit-manifold'), ['pass', 'error', 'error']);
  assert.deepEqual(classes(one({ pinchedVertices: 2 }), 'crit-manifold'), ['pass', 'error', 'error']);
  assert.equal(classify(one({ pinchedVertices: 2, misorientedEdges: 1 }), 0, TARGETS.analysis, ctx)
    .criteria['crit-manifold'].value, 3);
  // Edges wound against another face's: likewise (counted with the rest); -1, not measured, counts nothing.
  assert.deepEqual(classes(one({ misorientedAcrossEdges: 1 }), 'crit-manifold'), ['pass', 'error', 'error']);
  assert.equal(classify(one({ misorientedAcrossEdges: 4, overusedEdges: 1 }), 0, TARGETS.manufacturing, ctx)
    .criteria['crit-manifold'].value, 5);
  assert.deepEqual(classes(one({ misorientedAcrossEdges: -1 }), 'crit-manifold'), all('pass'));
  assert.deepEqual(classes(one({ misorientedAcrossEdges: -1, overusedEdges: 1 }), 'crit-manifold'),
    ['warn', 'error', 'error']);
  assert.deepEqual(classes(one({ holeEdges: 2 }), 'crit-manifold'), ['warn', 'error', 'error']);
  assert.deepEqual(classes(one({ unsewnEdges: 1 }), 'crit-manifold'), ['warn', 'error', 'error']);
  // (Holes unknown: not counted; not joined: unverified.)
  assert.deepEqual(classes(one({ holeEdges: -1 }), 'crit-manifold'), all('pass'));
  assert.deepEqual(classes(one({ unsewnEdges: -1 }), 'crit-manifold'), all('unverified'));
  assert.deepEqual(classes(one({ orientation: ORIENTATION.turned }), 'crit-oriented'), all('warn'));
  assert.deepEqual(classes(one({ turned: 3 }), 'crit-turned'), all('warn'));
  assert.deepEqual(classes(one({ turned: -1 }), 'crit-turned'), all('unchecked'));
  assert.deepEqual(classes(one({ degenerate: 1 }), 'crit-degenerate'), all('warn'));
  // A target warning of a criterion and failing it too: the error.
  const both = { ...TARGETS.rendering, levels: { ...TARGETS.rendering.levels,
    'crit-manifold': { warn: 1, error: 1 } } };
  assert.equal(classify(one({ overusedEdges: 1 }), 0, both, ctx).criteria['crit-manifold'].class, 'error');
  // Each criterion by its own level: a target failing a turned-over shell but only warning of turned triangles.
  const strict = { ...TARGETS.rendering, levels: { ...TARGETS.rendering.levels, 'crit-oriented': { error: 1 } } };
  assert.equal(classify(one({ orientation: ORIENTATION.turned }), 0, strict, ctx).criteria['crit-oriented'].class,
    'error');
  assert.equal(classify(one({ turned: 2 }), 0, strict, ctx).criteria['crit-turned'].class, 'warn');
});

test('crit-area: off its area, a warning, an error past the target\'s fraction (analysis: past the true limit)', () => {
  assert.deepEqual(classes(one({ areaClass: AREA.short, area: 0.9 }), 'crit-area'), ['warn', 'warn', 'error']);
  assert.deepEqual(classes(one({ areaClass: AREA.short, area: 0.8 }), 'crit-area'), ['warn', 'error', 'error']);
  assert.deepEqual(classes(one({ areaClass: AREA.over, area: 1.3 }), 'crit-area'), ['error', 'error', 'error']);
  assert.deepEqual(classes(one({ areaClass: AREA.over, area: 1.2 }), 'crit-area'), ['warn', 'error', 'error']);
  assert.deepEqual(classes(one({ areaClass: AREA.unverified }), 'crit-area'), all('unverified'));
  // Unmeasurable (the backend finds the face unsound, no oracle area): an error everywhere, with no value to compare.
  assert.deepEqual(classes(one({ areaClass: AREA.unmeasurable }), 'crit-area'), all('error'));
  const u = classify(one({ areaClass: AREA.unmeasurable }), 0, TARGETS.rendering, ctx).criteria['crit-area'];
  assert.deepEqual([u.unmeasured, u.value, u.ratio], [true, undefined, undefined]);
  const b = classify(one({ areaClass: AREA.short, area: 0.8 }), 0, TARGETS.manufacturing, ctx).criteria['crit-area'];
  assert.ok(Math.abs(b.ratio! - 0.2) < 1e-12);
});

test('crit-folds: folds by the folded triangles\' share of the face\'s mesh area: warned of, an error past the '
  + 'target\'s fraction', () => {
  assert.deepEqual(classes(one({ folds: 0, foldArea: 0 }), 'crit-folds'), all('pass'));
  // Rendering warns past 0.1 % and errors past 5 %, manufacturing warns on any and errors past 1 %, analysis warns on
  // any and errors past 0.1 % (each limit itself not past it).
  const share = (x: number) => classes(one({ folds: 2, foldArea: x, area: 1 }), 'crit-folds');
  assert.deepEqual(TARGET_NAMES, ['rendering', 'manufacturing', 'analysis']);
  assert.deepEqual(share(0.0005), ['pass', 'warn', 'warn']);
  assert.deepEqual(share(0.001), ['pass', 'warn', 'warn']);
  assert.deepEqual(share(0.002), ['warn', 'warn', 'error']);
  assert.deepEqual(share(0.01), ['warn', 'warn', 'error']);
  assert.deepEqual(share(0.02), ['warn', 'error', 'error']);
  assert.deepEqual(share(0.05), ['warn', 'error', 'error']);
  assert.deepEqual(share(0.06), all('error'));
  assert.deepEqual(share(0), ['pass', 'warn', 'warn']);
  assert.deepEqual(classes(one({ folds: 51, foldArea: 0.9 }), 'crit-folds'), all('error'));
  const m = classify(one({ folds: 3, foldArea: 0.05, area: 0.5 }), 0, TARGETS.rendering, ctx).criteria['crit-folds'];
  assert.deepEqual([m.value, m.ratio], [3, 0.1]);
  // No error level: warned of whatever the share.
  const lax = { ...TARGETS.rendering, levels: { ...TARGETS.rendering.levels, 'crit-folds': { warn: 1 } } };
  assert.equal(classify(one({ folds: 51, foldArea: 0.9 }), 0, lax, ctx).criteria['crit-folds'].class, 'warn');
});

test('crit-distance and crit-angle: by their ratio to max(d, the face\'s tolerance) and the angle (degrees); '
  + 'unmeasured and unmeasurable unchecked; not applicable passed', () => {
  const dev = (d: number, tolerance = 1e-5) => one({ deflectionCheck: CHECK.measured,
    maxSurfaceDeflectionMillimeters: d, tolerance });
  assert.deepEqual(classes(dev(0.15), 'crit-distance'), all('warn'));
  assert.deepEqual(classes(dev(0.25), 'crit-distance'), ['warn', 'error', 'error']);
  assert.deepEqual(classes(dev(1.1), 'crit-distance'), all('error'));
  assert.deepEqual(classes(dev(0.09), 'crit-distance'), all('pass'));
  // The face's tolerance above d: its limit.
  assert.deepEqual(classes(dev(0.25, 0.2), 'crit-distance'), all('warn'));
  assert.equal(classify(dev(0.25, 0.2), 0, TARGETS.manufacturing, ctx).criteria['crit-distance'].limit, 0.2);
  // A bound: classed by its value, said bounded.
  const bound = one({ deflectionCheck: CHECK.bounded, maxSurfaceDeflectionMillimeters: 0.25 });
  assert.deepEqual(classes(bound, 'crit-distance'), ['warn', 'error', 'error']);
  assert.equal(classify(bound, 0, TARGETS.analysis, ctx).criteria['crit-distance'].bounded, true);
  for (const c of [CHECK.unmeasured, CHECK.unmeasurable]) {
    assert.deepEqual(classes(one({ deflectionCheck: c, maxSurfaceDeflectionMillimeters: 5 }), 'crit-distance'),
      all('unchecked'));
    assert.deepEqual(classes(one({ surfaceAngleCheck: c, maxSurfaceAngleDeviationDegrees: 90 }), 'crit-angle'),
      all('unchecked'));
  }
  // Not applicable (no triangles, or no B-rep): passed, said so.
  const na = one({ deflectionCheck: CHECK.notApplicable, maxSurfaceDeflectionMillimeters: 0 });
  assert.deepEqual(classes(na, 'crit-distance'), all('pass'));
  assert.equal(classify(na, 0, TARGETS.analysis, ctx).criteria['crit-distance'].notApplicable, true);
  // A value NaN beside a code with one: unchecked, never a pass.
  assert.deepEqual(classes(one({ deflectionCheck: CHECK.measured, maxSurfaceDeflectionMillimeters: NaN }),
    'crit-distance'), all('unchecked'));
  const angle = (radians: number) => one({ surfaceAngleCheck: CHECK.measured,
    maxSurfaceAngleDeviationDegrees: toDeg(radians) });
  assert.deepEqual(classes(angle(0.4), 'crit-angle'), all('warn'));
  assert.deepEqual(classes(angle(0.6), 'crit-angle'), ['warn', 'error', 'error']);
  assert.deepEqual(classes(angle(0.2), 'crit-angle'), all('pass'));
});

test('crit-distance: its limit raised to the largest tolerance of the face\'s own edges (theirs and their vertices\', '
  + 'as recorded), not to another face\'s edge\'s; the face\'s own where larger', () => {
  const at = (edges: EdgeRecords | undefined, tolerance = 1e-5) => {
    const r = one({ deflectionCheck: CHECK.measured, maxSurfaceDeflectionMillimeters: 0.25, tolerance });
    return { ...r, edges } as FaceRecords;
  };
  const limit = (r: FaceRecords) => classify(r, 0, TARGETS.manufacturing, ctx).criteria['crit-distance'].limit;
  // One edge of the face at 0.2: 0.25 against 0.2, a warning everywhere (against d it would be an error past 2 x).
  const grown = at(edgesOf([[70, CHECK.bounded, 0.05, 0.2, [7]]]));
  assert.deepEqual(classes(grown, 'crit-distance'), all('warn'));
  assert.equal(limit(grown), 0.2);
  // The largest of several, wherever it comes in the rows.
  for (const t of [[0.3, 0.2, 1e-5], [1e-5, 0.3, 0.2], [0.2, 1e-5, 0.3]]) {
    assert.equal(limit(at(edgesOf(t.map((x, i) => [70 + i, CHECK.bounded, 0.05, x, [7]])))), 0.3, String(t));
  }
  // An edge only another face uses: not this face's limit.
  const other = at(edgesOf([[70, CHECK.bounded, 0.05, 1e-5, [7]], [71, CHECK.bounded, 0.05, 0.5, [8]]]));
  assert.equal(limit(other), D);
  assert.deepEqual(classes(other, 'crit-distance'), ['warn', 'error', 'error']);
  // The face's own tolerance above its edges': its own; no edge records: its own.
  assert.equal(limit(at(edgesOf([[70, CHECK.bounded, 0.05, 0.15, [7]]]), 0.2)), 0.2);
  assert.equal(limit(at(undefined, 0.2)), 0.2);
  // A NaN tolerance (face or edge) adds nothing.
  assert.equal(limit(at(edgesOf([[70, CHECK.bounded, 0.05, NaN, [7]]]), NaN)), D);
  assert.equal(limit(at(edgesOf([[70, CHECK.bounded, 0.05, NaN, [7]], [71, CHECK.bounded, 0.05, 0.2, [7]]]))), 0.2);
});

test('distanceLimit: crit-distance\'s limit as classify takes it, max(d, the face\'s own and its edges\' '
  + 'tolerances), with or without the caller\'s edgesByFace', () => {
  const r = { ...one({ deflectionCheck: CHECK.measured, maxSurfaceDeflectionMillimeters: 0.25, tolerance: 0.02 }),
    edges: edgesOf([[70, CHECK.bounded, 0.05, 0.04, [7]], [71, CHECK.bounded, 0.05, 0.5, [8]]]) } as FaceRecords;
  const byFace = edgesByFace(r);
  // The face's edge 70 at 0.04 (71 is another face's): d where d is larger, else 0.04.
  for (const [d, want] of [[0.1, 0.1], [0.01, 0.04], [0.04, 0.04]] as const) {
    assert.equal(distanceLimit(r, 0, d), want, `d ${d}`);
    assert.equal(distanceLimit(r, 0, d, byFace), want, `d ${d}, byFace`);
    assert.equal(classify(r, 0, TARGETS.manufacturing, { ...ctx, linearDeflection: d }, byFace)
      .criteria['crit-distance'].limit, want, `classify at d ${d}`);
  }
  // Without edge records: the face's own, d where larger.
  const bare = { ...r, edges: undefined } as FaceRecords;
  assert.equal(distanceLimit(bare, 0, 0.01), 0.02);
  assert.equal(distanceLimit(bare, 0, 0.1), 0.1);
});

test('crit-distance and crit-angle sampled (a lower bound): classed by their ratio as measured ones, said sampled; '
  + 'hasValue for every code', () => {
  const dev = (d: number) => one({ deflectionCheck: CHECK.sampled, maxSurfaceDeflectionMillimeters: d });
  assert.deepEqual(classes(dev(0.09), 'crit-distance'), all('pass'));
  assert.deepEqual(classes(dev(0.15), 'crit-distance'), all('warn'));
  assert.deepEqual(classes(dev(0.25), 'crit-distance'), ['warn', 'error', 'error']);
  const c = classify(dev(0.25), 0, TARGETS.analysis, ctx).criteria['crit-distance'];
  assert.deepEqual(c, { class: 'error', value: 0.25, limit: D, ratio: 0.25 / D, sampled: true });
  const ang = classify(one({ surfaceAngleCheck: CHECK.sampled, maxSurfaceAngleDeviationDegrees: toDeg(0.6) }), 0,
    TARGETS.analysis, ctx).criteria['crit-angle'];
  assert.deepEqual(ang, { class: 'error', value: toDeg(0.6), limit: toDeg(ANGLE), ratio: toDeg(0.6) / toDeg(ANGLE),
    sampled: true });
  assert.deepEqual(classes(one({ surfaceAngleCheck: CHECK.sampled, maxSurfaceAngleDeviationDegrees: toDeg(0.1) }),
    'crit-angle'), all('pass'));
  // Measured and bounded values aren't said sampled; measured ones not bounded.
  for (const check of [CHECK.measured, CHECK.bounded]) {
    const x = classify(one({ deflectionCheck: check, maxSurfaceDeflectionMillimeters: 0.25 }), 0, TARGETS.analysis,
      ctx).criteria['crit-distance'];
    assert.deepEqual([x.sampled, x.bounded], [undefined, check === CHECK.bounded ? true : undefined]);
  }
  // Two sampled meshes of a face compared by their values, as measured ones are.
  const cl = (deviation: number) => classify(dev(deviation), 0, TARGETS.rendering, ctx);
  assert.ok(compareFaces(cl(0.12), cl(0.15)) < 0);
  assert.ok(compareFaces(cl(0.15), cl(0.12)) > 0);
  // A code it doesn't know reads as unchecked, not as a value.
  assert.deepEqual(classes(one({ deflectionCheck: 99, maxSurfaceDeflectionMillimeters: 5 }), 'crit-distance'),
    all('unchecked'));
  assert.deepEqual(Object.entries(CHECK).filter(([, v]) => hasValue(v)).map(([k]) => k),
    ['measured', 'bounded', 'sampled', 'notApplicable']);
});

test('crit-smallest-angle, crit-longest-edge and crit-triangles: the smallest angle, the longest edge, the '
  + 'triangles against their limits', () => {
  // Rendering doesn't judge it (its minAngle still asked).
  assert.deepEqual(classes(one({ minAngle: deg(8) }), 'crit-smallest-angle'), ['pass', 'warn', 'warn']);
  assert.deepEqual(classes(one({ minAngle: deg(6) }), 'crit-smallest-angle'), ['pass', 'warn', 'error']);
  assert.equal(TARGETS.rendering.meshing.minAngle, deg(10));
  // The longest edge: only analysis sets a limit, 5 % of the part's size (100: 5).
  assert.deepEqual(classes(one({ longestEdge: 6 }), 'crit-longest-edge'), ['pass', 'pass', 'warn']);
  assert.deepEqual(classes(one({ longestEdge: 8 }), 'crit-longest-edge'), ['pass', 'pass', 'error']);
  assert.deepEqual(classes(one({ longestEdge: 6, partSize: NaN }), 'crit-longest-edge'),
    ['pass', 'pass', 'unverified']);
  // crit-triangles: min(ceiling, max(200,000, 64 x expected)), the expected count triage's (the face's, 7, by id).
  const tri = (triangles: number, expected?: number) => classes(one({ triangles }), 'crit-triangles',
    expected === undefined ? undefined : new Map([[7, expected]]));
  assert.deepEqual(tri(H_FLOOR + 1, 1000), all('error'));
  assert.deepEqual(tri(H_FLOOR + 1, 10_000), all('pass'));
  // (The floor: 64 x 1,000 is under it.)
  assert.deepEqual(tri(100_000, 1000), all('pass'));
  assert.deepEqual(tri(640_001, 10_000), all('error'));
  assert.equal(classify(one({ triangles: 1 }), 0, TARGETS.analysis, { ...ctx, expected: new Map([[7, 1e6]]) })
    .criteria['crit-triangles'].limit, TARGETS.analysis.ceiling);
  // No count (none given, 0, NaN, or another face's only): passed to the floor, unverified to the ceiling, an error
  // past it.
  for (const n of [undefined, 0, NaN]) {
    assert.deepEqual(tri(H_FLOOR, n), all('pass'), `${n}`);
    assert.deepEqual(tri(H_FLOOR + 1, n), all('unverified'), `${n}`);
    assert.deepEqual(tri(TARGETS.analysis.ceiling + 1, n), all('error'), `${n}`);
  }
  assert.deepEqual(classes(one({ triangles: H_FLOOR + 1 }), 'crit-triangles', new Map([[8, 1e5]])),
    all('unverified'));
});

test('a face\'s overall class its worst criterion\'s; unverified and unchecked don\'t count; classifyAll counts',
  () => {
    const f = (x: Parameters<typeof one>[0], t: TargetName) => classify(one(x), 0, TARGETS[t], ctx).overall;
    assert.equal(f({ minAngle: deg(8) }, 'analysis'), 'warn');
    assert.equal(f({ minAngle: deg(8), triangles: 0 }, 'rendering'), 'error');
    assert.equal(f({ areaClass: AREA.unverified, deflectionCheck: CHECK.unmeasured, turned: -1 }, 'analysis'), 'pass');
    const two = one({ minAngle: deg(8) });
    const { faces, counts } = classifyAll(two, TARGETS.analysis, ctx);
    assert.equal(faces.length, 1);
    assert.equal(faces[0]!.entityId, 7);
    assert.deepEqual(counts['crit-smallest-angle'], { pass: 0, warn: 1, error: 0, unchecked: 0, unverified: 0 });
    assert.deepEqual(counts['crit-self-intersection'], { pass: 0, warn: 0, error: 0, unchecked: 1, unverified: 0 });
  });

test('the targets as tess-kerne\'s README has them; describeTarget names each criterion\'s limit, the meshing '
  + 'limits and the fallback\'s trigger', () => {
  assert.deepEqual(TARGETS.rendering.meshing, { minAngle: deg(10), thinTilt: 0, deflectionFloor: 1e-5 });
  assert.deepEqual(TARGETS.manufacturing.meshing, { minAngle: deg(10), elementaryStretchCap: 16, thinTilt: 2 });
  assert.deepEqual(TARGETS.analysis.meshing, { minAngle: deg(10), maxEdge: 0.05, elementaryStretchCap: 1,
    elementaryWidthSize: 1, freeFormStretchCap: 1, elementaryStretchBudget: 200_000, freeFormStretchBudget: 200_000,
    flipShape: true, thinTilt: 2 });
  assert.equal(TARGETS.rendering.ceiling, 10_000_000);
  // Time per part: rendering's the host's; manufacturing's and analysis's raised at 0.461 ms an expected triangle.
  assert.deepEqual(TARGET_NAMES.map((t) => TARGETS[t].limits), [undefined, { msPerTriangle: 0.461 },
    { timeoutMs: 900_000, msPerTriangle: 0.461 }]);
  assert.match(describeTarget(TARGETS.manufacturing), /^ {2}time per part: raised to 0\.461 ms per expected /m);
  assert.doesNotMatch(describeTarget(TARGETS.rendering), /time per part/);
  // Each criterion's levels under each target (rendering, manufacturing, analysis), as the README's table has them.
  const levels: [Criterion, Level, Level, Level][] = [
    ['crit-complete', { error: 1 }, { error: 1 }, { error: 1 }],
    ['crit-manifold', { warn: 1 }, { error: 1 }, { error: 1 }],
    ['crit-oriented', { warn: 1 }, { warn: 1 }, { warn: 1 }],
    ['crit-area', { warn: 1, errorFraction: 0.25 }, { warn: 1, errorFraction: 0.15 }, { error: 1 }],
    ['crit-distance', { warn: 1, error: 10 }, { warn: 1, error: 2 }, { warn: 1, error: 2 }],
    ['crit-edge-distance', { warn: 1, error: 10 }, { warn: 1, error: 2 }, { warn: 1, error: 2 }],
    ['crit-angle', { warn: 1 }, { warn: 1, error: 2 }, { warn: 1, error: 2 }],
    ['crit-turned', { warn: 1 }, { warn: 1 }, { warn: 1 }],
    ['crit-folds', { warn: 1, warnFraction: 0.001, errorFraction: 0.05 }, { warn: 1, errorFraction: 0.01 },
      { warn: 1, errorFraction: 0.001 }],
    ['crit-smallest-angle', {}, { warn: 1 }, { warn: 1, error: 1.5 }],
    ['crit-longest-edge', { warn: 1 }, { warn: 1 }, { warn: 1, error: 1.5 }],
    ['crit-triangles', { error: 1 }, { error: 1 }, { error: 1 }],
    ['crit-degenerate', { warn: 1 }, { warn: 1 }, { warn: 1 }],
    ['crit-self-intersection', {}, {}, {}],
  ];
  assert.deepEqual(CRITERIA, levels.map(([x]) => x));
  for (const [x, ...l] of levels) assert.deepEqual(TARGET_NAMES.map((t) => TARGETS[t].levels[x]), l, x);
  for (const t of TARGET_NAMES) assert.deepEqual(Object.keys(TARGETS[t].levels).sort(), [...CRITERIA].sort(), t);
  const text = describeTarget(TARGETS.analysis);
  for (const c of CRITERIA) assert.match(text, new RegExp(`^  ${c}  `, 'm'));
  assert.match(text, new RegExp('^ {2}crit-distance .*max\\(d, the face\'s tolerance, its edges\' and their '
    + 'vertices\' tolerances\\).*: warn past 1 x; error past 2 x$', 'm'));
  assert.match(text, /^ {2}crit-area .*: error past 1 x$/m);
  assert.match(describeTarget(TARGETS.rendering), /^ {2}crit-area .*: warn past 1 x; error past 25 % of the area$/m);
  assert.match(describeTarget(TARGETS.rendering),
    /^ {2}crit-folds .*: warn past 0\.1 % of the area; error past 5 % of the /m);
  assert.match(text, /^ {2}crit-folds .*: warn past 1 x; error past 0\.1 % of the area$/m);
  assert.match(text, /^ {2}crit-complete .*: error$/m);
  // Criteria without a magnitude worded by their level alone.
  for (const x of ['crit-manifold', 'crit-oriented', 'crit-turned', 'crit-degenerate']) {
    assert.match(text, new RegExp(`^ {2}${x} .*: (warn|error)$`, 'm'), x);
  }
  assert.match(text, /^ {2}crit-self-intersection .*: allowed$/m);
  assert.match(text, /meshing limits: smallest angle 10 deg, longest edge 5 % of the part's size, elementary/);
  assert.match(text,
    new RegExp('meshing limits: .*, elementary faces\' stretch capped at 1, their size at most 1 x their width, '
      + 'free-form faces\' stretch capped at 1 \\(their own where an even mesh would take over 200000 triangles\\), '
      + 'shape flips, thin facets\' tilt at most 2 x the angle$', 'm'));
  assert.match(describeTarget(TARGETS.rendering),
    /meshing limits: smallest angle 10 deg, thin facets' tilt unbounded$/m);
  assert.match(describeTarget(TARGETS.manufacturing),
    /stretch capped at 16, thin facets' tilt at most 2 x the angle$/m);
  assert.doesNotMatch(describeTarget(TARGETS.manufacturing), /their width/);
  assert.doesNotMatch(describeTarget(TARGETS.manufacturing), /shape flips/);
  assert.deepEqual(TARGET_NAMES.map((t) => TARGETS[t].fallbackOn), ['error', 'error', 'warn']);
  assert.match(text, /^ {2}fallback: asked where a face misses a true limit \(warned of or in error\), or the part /m);
  assert.match(describeTarget(TARGETS.rendering), /^ {2}fallback: asked where a face is in error, or the part /m);
  assert.equal(resolveTarget('analysis'), TARGETS.analysis);
  const custom = { ...TARGETS.rendering, name: 'rendering' as const };
  assert.equal(resolveTarget(custom), custom);
});

// (Manufacturing: the first target to warn of crit-smallest-angle, which these use for a warning.)
const R = TARGETS.manufacturing, A = TARGETS.analysis;
const cl = (x: Parameters<typeof one>[0], t = R) => classify(one(x), 0, t, ctx);

test('chooseFace: passing first, the primary\'s on a tie; warned over in error; both warned: compareFaces; both in '
  + 'error: withheld', () => {
  const pass = cl({}), warn = cl({ minAngle: deg(8) }), error = cl({ triangles: 0 });
  assert.equal(chooseFace(pass, pass), 'primary');
  assert.equal(chooseFace(pass, error), 'primary');
  assert.equal(chooseFace(warn, pass), 'fallback');
  assert.equal(chooseFace(error, pass), 'fallback');
  assert.equal(chooseFace(warn, error), 'primary');
  assert.equal(chooseFace(error, warn), 'fallback');
  assert.equal(chooseFace(error, error), 'withheld');
  // (No record of the face in the fallback's: in error there.)
  assert.equal(chooseFace(warn, undefined), 'primary');
  assert.equal(chooseFace(error, undefined), 'withheld');
  // Both warned: the better by compareFaces, the primary's on a tie.
  assert.equal(chooseFace(warn, cl({ minAngle: deg(9) })), 'fallback');
  assert.equal(chooseFace(warn, cl({ minAngle: deg(7) })), 'primary');
  assert.equal(chooseFace(warn, cl({ minAngle: deg(8) })), 'primary');
});

test('compareFaces: criterion by criterion in order, by class then by the amount past the limit; unchecked and '
  + 'unverified as passing; crit-complete\'s count not compared', () => {
  // crit-manifold before crit-smallest-angle: a face open along an edge is worse than one with a small angle,
  // whatever the angle.
  assert.ok(compareFaces(cl({ minAngle: deg(2) }), cl({ unsewnEdges: 1 })) < 0);
  // Within a class: the ratio (b: how far off; f: the limit over the angle), else the value (a's edges).
  assert.ok(compareFaces(cl({ areaClass: AREA.short, area: 0.9 }), cl({ areaClass: AREA.short, area: 0.95 })) > 0);
  assert.ok(compareFaces(cl({ unsewnEdges: 1 }), cl({ unsewnEdges: 3 })) < 0);
  assert.ok(compareFaces(cl({ turned: 2 }), cl({ turned: 1 })) > 0);
  assert.ok(compareFaces(cl({ degenerate: 1 }), cl({ degenerate: 4 })) < 0);
  // crit-folds by its share, before crit-smallest-angle: more folded loses whatever the angle; two unmeasurable
  // areas tie on crit-area.
  assert.ok(compareFaces(cl({ folds: 1, foldArea: 0.02, minAngle: deg(9) }), cl({ folds: 3, foldArea: 0.01,
    minAngle: deg(5) })) > 0);
  assert.equal(compareFaces(cl({ areaClass: AREA.unmeasurable }), cl({ areaClass: AREA.unmeasurable })), 0);
  // An earlier criterion's amount decides before a later one's class differs.
  assert.ok(compareFaces(cl({ unsewnEdges: 1, minAngle: deg(2) }), cl({ unsewnEdges: 2 })) < 0);
  // Passing values aren't compared (the triangle count, a longer edge within the limit).
  assert.equal(compareFaces(cl({ triangles: 10 }), cl({ triangles: 1000 })), 0);
  assert.equal(compareFaces(cl({ longestEdge: 1 }, A), cl({ longestEdge: 2 }, A)), 0);
  assert.equal(compareFaces(cl({ areaClass: AREA.unverified }), cl({})), 0);
  assert.equal(compareFaces(cl({ deflectionCheck: CHECK.unmeasured }), cl({})), 0);
  assert.ok(compareFaces(cl({ deflectionCheck: CHECK.bounded, maxSurfaceDeflectionMillimeters: 0.12 }),
    cl({ deflectionCheck: CHECK.bounded, maxSurfaceDeflectionMillimeters: 0.15 })) < 0);
});

test('wantsFallback: an error under every target; a warning only where the target asks on warnings (analysis)', () => {
  for (const t of TARGET_NAMES) {
    assert.equal(wantsFallback(cl({ triangles: 0 }, TARGETS[t]), TARGETS[t]), true, t);
    assert.equal(wantsFallback(cl({}, TARGETS[t]), TARGETS[t]), false, t);
    assert.equal(wantsFallback(cl({ minAngle: deg(8) }, TARGETS[t]), TARGETS[t]), t === 'analysis', t);
  }
});

test('targetTimeoutMs: analysis a part 900 s in a worker, the others and none the pool\'s default; a host\'s lower '
  + 'limit wins, a higher one or none (0) gives the target\'s', () => {
  assert.equal(targetTimeoutMs(TARGETS.analysis), 900_000);
  assert.equal(targetTimeoutMs(TARGETS.rendering), undefined);
  assert.equal(targetTimeoutMs(TARGETS.manufacturing), undefined);
  assert.equal(targetTimeoutMs(undefined), undefined);
  assert.equal(targetTimeoutMs(TARGETS.analysis, 60_000), 60_000);
  assert.equal(targetTimeoutMs(TARGETS.analysis, 1_800_000), 900_000);
  assert.equal(targetTimeoutMs(TARGETS.analysis, 0), 900_000);
  assert.equal(targetTimeoutMs(TARGETS.rendering, 60_000), 60_000);
  assert.equal(targetTimeoutMs(undefined, 0), 0);
});
