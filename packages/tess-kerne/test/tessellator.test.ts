// KerneTessellator on cad-brep's test models through the WebAssembly module (build.sh module; skipped where it isn't
// built): the result's shape as cad-scene's other backends give it, closed where the model is (cad-scene's
// openEdges), faces cad-geom can't mesh reported, positions minus the origin, normals finite and unit, the same bytes
// twice in one instance and in fresh ones.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { BackendError, type BackendErrorCode, CHECK, coded, faceRecords, hasCode, KERNE_MESSAGES, openEdges,
  oracleMeasures, setAreaOracle, TARGETS, type TessellationProgress, type TessellationResult, checkSplitOf,
  splitByPosition, topologyProblems, weld } from '@ncotb/cad-scene';

/** A BackendError with `code`, and `and` of it. */
const backendError = (code: BackendErrorCode, and: (e: BackendError) => boolean = () => true) => (e: unknown) =>
  e instanceof BackendError && e.code === code && and(e);
import { idsClearedAbove, MODELS } from '../../cad-brep/test/models.ts';
import { judgeByTarget } from '../../cad-scene/src/tessellate.ts';
import { ballWithFlat, bsplineCylinder, line2, looseTorusPatch } from '../../cad-heal/test/models.ts';
import { areaOracle, init as initOracle, Oracle } from '../../cad-oracle/src/index.ts';
import { sampledParam } from '../../cad-oracle/test/reference/area-model.ts';
import { AREA_ORACLE } from '../../cad-scene/test/host-modules.ts';
import { type BrepData, BrepBuilder, BrepFormatError, brepToJson, curveEvaluator, decode, openBrep }
  from '../../cad-brep/src/index.ts';
import { type KerneFactory, type KerneInitOptions, KerneTessellator, INSERTED_KINDS,
  progressReporter, STAGES, STRETCH_BUDGET, VERSION } from '../src/index.ts';
import { failedCauses, failedKinds, keptDefects } from '../src/causes.ts';
import { Geometry } from '../../cad-geom/src/index.ts';
import { ANALYSES, MODELS as TESS_MODELS, affineFeetOff, albatrosCollinearSide, bentApex, bsplineApexHole,
  bsplineDome, bumpPatch, cap,
  coneApexLoop, meridianHemisphere as meridianHemisphereModel, occ8228Fold, pleatAtEdge, poleRowFan, spikeCut,
  cuspPocket_, fold, halfCap, knotAtEnd,
  loopless, luneOnSeam, luneQuarter, meridianHemisphere, rationalHalfCylinder, seamByInversion, seamFlipped,
  torusOuterHalf, uFold } from '../native/test/models.ts';

const dist = path.join(import.meta.dirname, '..', 'dist', 'tess_kerne.wasm');
const skip = fs.existsSync(dist) ? false : 'tess-kerne\'s module not built (run packages/tess-kerne/build.sh module)';
const pkg = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8')) as
  { version: string; license: string };

/**
 * What a result's `kerne.*` diagnostics must say, written from its run's stats (result.kerne): each code where its
 * list isn't empty, its data those stats. Every tessellation in this file is checked so (the prototype wrapped
 * below), the codes said counted for the last test.
 */
function kerneSaid(r: TessellationResult): [string, string, unknown][] {
  const k = r.kerne!, want: [string, string, unknown][] = [];
  const w = (severity: string, code: string, data: unknown) => want.push([severity, code, data]);
  const faces = (xs: number[] | undefined) => xs ?? [];
  if (k.refused.faces.length) w('warning', 'kerne.refused', k.refused);
  if (k.angles?.length) {
    const sum = (f: (a: NonNullable<typeof k.angles>[number]) => number) => k.angles!.reduce((n, a) => n + f(a), 0);
    w('info', 'kerne.thinTriangles', { faces: k.angles.map((a) => a.entityId), triangles: sum((a) => a.triangles),
      byDegrees: [0, 1, 2, 3, 4, 5].map((j) => sum((a) => a.byDegrees[j]!)), area: sum((a) => a.area),
      boundary: sum((a) => a.boundary), frozen: sum((a) => a.frozen), floor: sum((a) => a.floor),
      beside: sum((a) => a.beside), exempt: sum((a) => a.exempt) });
  }
  if (faces(k.curvesLeftOut).length) w('warning', 'kerne.curvesLeftOut', { curves: k.curvesLeftOut });
  if (faces(k.curvesUnconverged).length) w('warning', 'kerne.curvesUnconverged', { curves: k.curvesUnconverged });
  for (const c of ['unsplit', 'unsettled', 'capped'] as const) {
    if (k[c].length) w('warning', `kerne.${c}`, { faces: k[c] });
  }
  if (k.ringBlocked?.length) {
    w('warning', 'kerne.ringBlocked', { faces: k.ringBlocked.map((x) => ({ face: x.entityId, rounds: x.rounds })) });
  }
  for (const x of k.overBudget ?? []) {
    w('warning', 'kerne.overBudget', { face: x.entityId, expected: x.expected, budget: x.budget });
  }
  if (k.memoryCapped?.length) {
    w('warning', 'kerne.memoryCapped', { faces: k.memoryCapped.map((x) => ({ face: x.entityId, from: x.from,
      to: x.to })), budget: k.memoryBudget });
  }
  if (k.thinTiltDropped?.length) {
    w('info', 'kerne.thinTiltDropped', { faces: k.thinTiltDropped.map((x) => ({ face: x.entityId, bounded: x.bounded,
      unbounded: x.unbounded, restored: x.restored })) });
  }
  if (k.graded?.length) {
    w('info', 'kerne.graded', { faces: k.graded.map((x) => ({ face: x.entityId, stretch: x.stretch })) });
  }
  if (k.splitsDropped.length) {
    w('warning', 'kerne.splitsDropped', { faces: k.splitsDropped.map((x) => ({ face: x.entityId, count: x.count })) });
  }
  if (k.sampled.length) w('info', 'kerne.sampled', { faces: k.sampled });
  if (k.byInversion?.length) {
    w('info', 'kerne.byInversion', { faces: k.byInversion.map((x) => ({ face: x.entityId, triangles: x.triangles })) });
  }
  if (k.fanned?.length) w('warning', 'kerne.fanned', { faces: k.fanned });
  if (k.stripped?.length) {
    w('warning', 'kerne.stripped', { faces: k.stripped.map((x) => ({ face: x.entityId, width: x.width })) });
  }
  if (k.curled?.length) w('warning', 'kerne.curled', { faces: k.curled });
  if (k.projections.past + k.projections.byInversion > 0) w('info', 'kerne.projections', k.projections);
  if (k.loosened.length) w('info', 'kerne.loosened', { faces: k.loosened });
  if (k.traceFallbacks?.length) {
    w('info', 'kerne.traceFallbacks', { samples: k.traceFallbacks, local: k.traced!.local });
  }
  if (k.tangles?.length) w('warning', 'kerne.tangles', { tangles: k.tangles });
  if (k.folded?.length) w('info', 'kerne.folded', { folds: k.folds, faces: k.folded });
  if (k.holesOnly?.length) w('info', 'kerne.holesOnly', { faces: k.holesOnly });
  if (k.segmentCut?.length) w('info', 'kerne.segmentCut', { faces: k.segmentCut, disagreements: k.cutDisagreements });
  if (k.againstSense?.length) w('warning', 'kerne.againstSense', { faces: k.againstSense });
  return want;
}
/** The kerne.* codes said in this file's tessellations. */
const kerneCodesSaid = new Set<string>();
{
  const tessellate = KerneTessellator.prototype.tessellate;
  KerneTessellator.prototype.tessellate = async function (this: KerneTessellator, ...a) {
    const r = await tessellate.apply(this, a);
    if (r.kerne) {
      const key = (x: [string, string, unknown]) => JSON.stringify(x);
      const got = r.diagnostics.filter((d) => d.code?.startsWith('kerne.')).map((d) => [d.severity, d.code!,
        d.data] as [string, string, unknown]);
      for (const [, c] of got) kerneCodesSaid.add(c);
      assert.deepEqual(got.map(key).sort(), kerneSaid(r).map(key).sort(), 'kerne.* diagnostics against result.kerne');
      for (const d of r.diagnostics) assert.ok(d.code !== undefined, `a diagnostic without a code: ${d.message}`);
    }
    return r;
  };
}

async function tessellator(): Promise<KerneTessellator> {
  const t = new KerneTessellator();
  await t.init();
  return t;
}
const req = (name: keyof typeof MODELS, extra: object = {}) => ({ format: 'cad-brep' as const,
  target: TARGETS.rendering,
  data: new Uint8Array(MODELS[name]().finish().buffer), linearDeflection: 0.01, angularDeflection: 0.26,
  edges: true, ...extra });
/** Each face range's triangles' area, by its id. */
function areas(r: TessellationResult): Map<number | null, number> {
  const out = new Map<number | null, number>(), p = r.positions;
  for (const f of r.faces) {
    let a = 0;
    for (let t = f.start; t < f.start + f.count; t += 3) {
      const [i, j, k] = [r.indices[t]! * 3, r.indices[t + 1]! * 3, r.indices[t + 2]! * 3];
      const u = [p[j]! - p[i]!, p[j + 1]! - p[i + 1]!, p[j + 2]! - p[i + 2]!];
      const v = [p[k]! - p[i]!, p[k + 1]! - p[i + 1]!, p[k + 2]! - p[i + 2]!];
      a += 0.5 * Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!,
        u[0]! * v[1]! - u[1]! * v[0]!);
    }
    out.set(f.entityId, (out.get(f.entityId) ?? 0) + a);
  }
  return out;
}
const bytes = (r: TessellationResult) => JSON.stringify([Array.from(r.positions), Array.from(r.normals ?? []),
  Array.from(r.indices), r.faces, r.edges, Array.from(r.edgePositions ?? []), r.diagnostics]);

test('info: the workspace version and the build\'s id, AGPL-3.0-only, cad-brep only', { skip }, async () => {
  assert.equal(VERSION, pkg.version);
  const t = await tessellator();
  assert.match(t.info.version, new RegExp(`^${pkg.version.replace(/\./g, '\\.')}, [0-9a-f]{12}$`));
  assert.equal(t.info.license, 'AGPL-3.0-only');
  assert.equal(t.info.license, pkg.license);
  assert.deepEqual(t.info.formats, ['cad-brep']);
  await assert.rejects(t.tessellate({ ...req('cube'), format: 'step' }),
    backendError('formatRefused', (e) => e.format === 'step'));
  // Used before init (each entry), and a compiled module without a version: the caller's bugs.
  const bare = new KerneTessellator();
  await assert.rejects(bare.tessellate(req('cube')), backendError('notInitialized'));
  assert.throws(() => bare.expectedCounts(req('cube')), backendError('notInitialized'));
  assert.throws(() => bare.partSize(req('cube').data), backendError('notInitialized'));
  const wasm = await WebAssembly.compile(fs.readFileSync(new URL('../dist/tess_kerne.wasm', import.meta.url)));
  await assert.rejects(bare.init({ wasm }), backendError('needsVersion'));
});

test('measures: the area oracle\'s areas (this thread\'s oracleMeasures), none of its own; none unasked', { skip },
  async () => {
  const t = await tessellator();
  const r = await t.tessellate({ ...req('cube'), measures: true });
  assert.deepEqual(r.oracle, oracleMeasures(new Uint8Array(req('cube').data)));
  assert.equal(r.oracle!.length, 6);
  assert.equal(r.measures, undefined);
  assert.equal((await t.tessellate(req('cube'))).oracle, undefined);
});

test('measures: the uses it projected handed to the area oracle (one record each), so it measures those faces '
  + 'through them; none where every use has a p-curve', { skip }, async () => {
  const t = await tessellator();
  // The B-spline cylinder with none of its four uses given a p-curve.
  const d = bsplineCylinder(line2([1, 0], [0, 1])).finish();
  for (let c = 0; c < d.coedge.pcurve.length; c++) d.coedge.pcurve[c] = -1;
  const data = new Uint8Array(d.buffer);
  const seen: (Float64Array | undefined)[] = [];
  setAreaOracle({ name: 'spy', areas: (_m, _a, pr) => { seen.push(pr); return new Map(); } });
  try {
    await t.tessellate({ target: TARGETS.rendering, format: 'cad-brep', data, linearDeflection: 0.01,
      angularDeflection: 0.26, measures: true });
    // (The seam cylinder's every use has a p-curve; without measures nothing is asked.)
    await t.tessellate({ ...req('seamCylinder'), measures: true });
    await t.tessellate({ target: TARGETS.rendering, format: 'cad-brep', data, linearDeflection: 0.01,
      angularDeflection: 0.26 });
  } finally {
    setAreaOracle(AREA_ORACLE);
  }
  assert.equal(seen.length, 2);
  assert.equal(seen[1], undefined);
  const given = seen[0]!, rows: number[] = [];
  for (let at = 0; at < given.length; at += 2 + given[at + 1]!) rows.push(given[at]!);
  assert.deepEqual(rows, [0, 1, 2, 3]);
  // Through them alone (the oracle's own projections off): the face's area, 20 pi, trusted.
  const a = areaOracle(await initOracle(), { projectBare: false });
  assert.equal(a.areas(d).size, 0);
  const f = a.areas(d, undefined, given).get(9);
  assert.ok(f && Math.abs(f.area - 20 * Math.PI) <= f.error + 1e-6 * f.area, JSON.stringify(f));
});

test('closed models: every face meshed to its area, no open edge, every edge shared at its dihedral', { skip },
  async () => {
  const t = await tessellator();
  // (reversedUses: faces built inside out and used reversed, their sense false.)
  for (const name of ['cube', 'withVoid', 'reversedUses'] as const) {
    const d = MODELS[name]().finish();
    const r = await t.tessellate(req(name));
    assert.deepEqual(r.diagnostics, [], name);
    assert.ok(r.faces.length > 0 && r.faces.every((f) => f.count > 0), name);
    assert.equal(r.faces.reduce((n, f) => n + f.count, 0), r.indices.length);
    const { open, unjudged } = openEdges(d, r);
    assert.deepEqual(open, [], name);
    assert.deepEqual(unjudged, [], name);
    assert.ok(r.edges!.length > 0 && r.edges!.every((e) => e.kind === 'shared'), name);
    for (const e of r.edges!) assert.ok(Math.abs(e.dihedral! - Math.PI / 2) < 1e-6, `${name}: ${e.dihedral}`);
    // Each face's triangles' area its own, by cad-scene's area oracle (planes: exact).
    const got = areas(r);
    for (const o of oracleMeasures(d)) assert.ok(Math.abs(got.get(o.entityId)! - o.area) < 1e-6 * o.area, name);
  }
});

test('open edges: where its faces\' meshes miss each other, an error counting the edges (as OCCT\'s adapter says '
  + 'it), judged by its edges whether or not they were asked for', { skip }, async () => {
  // The module as built, but for its last triangle, collapsed to its first corner once meshed: the cube's edges that
  // triangle had on its side are its neighbours' alone.
  const real = (await import(new URL('../dist/tess_kerne.mjs', import.meta.url).href)).default as KerneFactory;
  const spoilt: KerneFactory = async (o) => {
    const m = await real(o) as Record<string, unknown> & { HEAPU32: Uint32Array };
    const tess = m._tc_tessellate as (...a: number[]) => number;
    const at = m._tc_indices as () => number, count = m._tc_num_indices as () => number;
    m._tc_tessellate = (...a: number[]) => {
      const rc = tess(...a), p = (at() >>> 0) >>> 2, n = count();
      m.HEAPU32[p + n - 2] = m.HEAPU32[p + n - 1] = m.HEAPU32[p + n - 3]!;
      return rc;
    };
    return m;
  };
  const t = new KerneTessellator();
  await t.init({ glue: spoilt });
  const d = MODELS.cube().finish();
  const r = await t.tessellate(req('cube'));
  const { open } = openEdges(d, r);
  assert.ok(open.length > 0 && open.length < 12, `${open}`);
  assert.deepEqual(r.diagnostics, [{ severity: 'error', message: `${open.length} edges along which the meshes of the `
    + 'faces they join don\'t meet: the mesh is open there', code: 'mesh.openEdges', data: { count: open.length,
    edges: open } }]);
  const unasked = await t.tessellate(req('cube', { edges: false }));
  assert.equal(unasked.edges, undefined);
  assert.equal(unasked.edgePositions, undefined);
  assert.deepEqual(unasked.diagnostics, r.diagnostics);
  // The module as built: none.
  const ok = await tessellator();
  assert.deepEqual((await ok.tessellate(req('cube', { edges: false }))).diagnostics, []);
});

test('a fold of two planes, one built facing down with its sense false: both up, the dihedral 45 degrees', { skip },
  async () => {
    const t = await tessellator();
    const r = await t.tessellate({ ...req('cube'), data: new Uint8Array(fold().finish().buffer) });
    assert.deepEqual(r.diagnostics, []);
    const shared = r.edges!.filter((e) => e.kind === 'shared');
    assert.equal(shared.length, 1);
    assert.ok(Math.abs(shared[0]!.dihedral! - Math.PI / 4) < 1e-6, String(shared[0]!.dihedral));
    // Both faces' normals up (+z component), as their senses say.
    for (let i = 2; i < r.normals!.length; i += 3) assert.ok(r.normals![i]! > 0.5);
  });

test('a model without ids: faces and edges with null entityIds, still meshed', { skip }, async () => {
  const t = await tessellator();
  // (The rows given no ids without one, as a model made otherwise may have them: the builder gives each a fresh one.)
  const r = await t.tessellate({ ...req('withoutIds'),
    data: new Uint8Array(idsClearedAbove(MODELS.withoutIds().finish(), 30).buffer) });
  assert.ok(r.faces.some((f) => f.entityId === null && f.count > 0));
  assert.ok(r.faces.some((f) => f.entityId !== null && f.count > 0));
  assert.ok(r.edges!.some((e) => e.entityId === null));
  assert.ok(!r.faces.some((f) => f.entityId === 0) && !r.edges!.some((e) => e.entityId === 0));
});

test('loose items as the other backends give them: curve items and wire edges as polylines within the deflection, '
  + 'composites by segment, unbounded curves left out and said, points with their ids', { skip }, async () => {
  const t = await tessellator();
  // Distance from p to curve row `row` of the model (cad-brep's evaluator, else the sampled search of cad-oracle's
  // test reference: independent of cad-geom's).
  const off = (d: BrepData, row: number) => {
    const c = curveEvaluator(d, row)!;
    return (p: number[]) => {
      const u = c.param(p) ?? (Number.isFinite(c.range[0]) && Number.isFinite(c.range[1])
        ? sampledParam(c, p, c.range, Math.max(256, 32 * (c.spans ?? 0))) : undefined);
      return u === undefined ? Infinity : Math.hypot(...c.point(u).map((x, j) => x - p[j]!));
    };
  };
  const at = (r: TessellationResult, k: number) => Array.from(r.curvePositions!.subarray(3 * k, 3 * k + 3));
  // everyKind: its 11 3D curves as items, none with an item id, the line (#501) the only curve with one.
  const model = MODELS.everyKind().finish(), r = await t.tessellate({ ...req('everyKind'), edges: false });
  const d = openBrep(model.buffer);
  // The line, hyperbola and parabola unbounded, left out; the composite's line segment too, its polyline given.
  // In item order: circle, ellipse, B-splines, polyline, trimmed, the composite's segment (row 7), offset.
  const rows = [1, 2, 5, 6, 7, 8, 7, 10];
  assert.equal(r.curves!.length, rows.length);
  // (By id: the line's #501, the others' the builder's: the hyperbola's, parabola's and composite's rows 3, 4 and 9.)
  assert.deepEqual(r.kerne!.curvesLeftOut, [501, ...[3, 4, 9].map((k) => d.curve.id[k])]);
  // Each polyline within the deflection of its curve: its points on it, its chords' quarter points within 0.01.
  r.curves!.forEach((c, i) => {
    const dist = off(d, rows[i]!);
    assert.ok(c.count >= 2);
    for (let k = c.start; k < c.start + c.count; k++) assert.ok(dist(at(r, k)) < 1e-6, `curve ${rows[i]} point ${k}`);
    for (let k = c.start; k + 1 < c.start + c.count; k++) {
      const a = at(r, k), b = at(r, k + 1);
      for (const w of [0.25, 0.5, 0.75]) {
        assert.ok(dist(a.map((x, j) => x + w * (b[j]! - x))) <= 0.01 + 1e-9, `curve ${rows[i]} chord ${k}`);
      }
    }
  });
  // The circle (row 1) periodic: closed, in at least 3 spans; the composite's segment reversed, (1, 1, 1) to (0, 0, 0).
  const circle = r.curves![0]!, last = r.curves![6]!;
  assert.ok(circle.count >= 4);
  const near = (p: number[], q: number[]) => Math.hypot(...p.map((x, j) => x - q[j]!)) < 1e-5;
  assert.ok(near(at(r, circle.start), at(r, circle.start + circle.count - 1)));
  assert.deepEqual([at(r, last.start), at(r, last.start + last.count - 1)], [[1, 1, 1], [0, 0, 0]]);
  // (Each by its item's id, which the builder gave as its curve row's; the composite's segment by its composite's.)
  assert.deepEqual(r.curves!.map((c) => c.entityId), [1, 2, 5, 6, 7, 8, 9, 10].map((k) => d.curve.id[k]));
  assert.deepEqual(Array.from(r.points!), [9, 8, 7]);
  assert.deepEqual(r.pointIds, [701]);
  // Minus the origin, as faces are.
  const o = await t.tessellate({ ...req('everyKind'), edges: false, origin: [1, 2, 3] });
  assert.deepEqual(Array.from(o.points!), [8, 6, 4]);
  assert.ok(near(Array.from(o.curvePositions!.subarray(0, 3)), at(r, 0).map((x, j) => x - [1, 2, 3][j]!)));
  // A wire body's edges, from vertex to vertex: (5, 0, 0) to (6, 0, 0) and on to (6, 1, 0), by their ids (given none:
  // the builder's).
  const w = await t.tessellate({ ...req('facetedAndWire'), edges: false });
  assert.deepEqual(w.curves!.map((c) => [c.entityId, c.count]), [[29, 2], [30, 2]]);
  assert.deepEqual(Array.from(w.curvePositions!), [5, 0, 0, 6, 0, 0, 6, 0, 0, 6, 1, 0]);
  assert.equal(w.points, undefined);
  // Points without an id null (cleared: the builder gives every row one).
  const n = await t.tessellate({ ...req('withoutIds'),
    data: new Uint8Array(idsClearedAbove(MODELS.withoutIds().finish(), 30).buffer) });
  assert.deepEqual(n.pointIds, [null, 30]);
  assert.deepEqual(Array.from(n.points!), [5, 5, 5, 6, 6, 6]);
  assert.equal(n.curves, undefined);
  assert.equal(t.info.supportsCurves, true);
  // Ids: an item's own, else its curve's.
  const b = new BrepBuilder();
  const ring = b.addCurve({ kind: 'circle', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] },
    radius: 1, id: 77 });
  b.addItem({ kind: 'curve', ref: ring });
  b.addItem({ kind: 'curve', ref: ring, id: 88 });
  const ids = await t.tessellate({ target: TARGETS.rendering, format: 'cad-brep',
    data: new Uint8Array(b.finish().buffer), linearDeflection: 0.01,
    angularDeflection: 0.26 });
  assert.deepEqual(ids.curves!.map((c) => c.entityId), [77, 88]);
  // A composite inside one reversed: its segments in reverse order, each reversed.
  const c = new BrepBuilder();
  const s1 = c.addCurve({ kind: 'polyline', points: [[0, 0, 0], [1, 0, 0]] });
  const s2 = c.addCurve({ kind: 'polyline', points: [[1, 0, 0], [1, 1, 0]] });
  const inner = c.addCurve({ kind: 'composite', segments: [{ curve: s1, sameSense: true, transition: 'continuous' },
    { curve: s2, sameSense: true, transition: 'continuous' }], selfIntersect: false });
  const outer = c.addCurve({ kind: 'composite', segments: [{ curve: inner, sameSense: false,
    transition: 'continuous' }], selfIntersect: false });
  c.addItem({ kind: 'curve', ref: outer, id: 5 });
  const nested = await t.tessellate({ target: TARGETS.rendering, format: 'cad-brep',
    data: new Uint8Array(c.finish().buffer),
    linearDeflection: 0.01, angularDeflection: 0.26 });
  assert.deepEqual(nested.curves!.map((x) => [x.entityId, x.count]), [[5, 2], [5, 2]]);
  assert.deepEqual(Array.from(nested.curvePositions!), [1, 1, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0]);
  // The angle alone (a unit circle at d = 1): no span turns more than 0.26, so at least 2 pi / 0.26 spans; no angle
  // and d = 10, one span would do but a periodic curve has at least 3.
  const unit = (angularDeflection: number, linearDeflection: number) => {
    const u = new BrepBuilder();
    u.addItem({ kind: 'curve', ref: u.addCurve({ kind: 'circle', position: { origin: [0, 0, 0], axis: [0, 0, 1],
      xDir: [1, 0, 0] }, radius: 1 }) });
    return t.tessellate({ target: TARGETS.rendering, format: 'cad-brep', data: new Uint8Array(u.finish().buffer),
      linearDeflection,
      angularDeflection });
  };
  assert.ok((await unit(0.26, 1)).curves![0]!.count - 1 >= Math.ceil(2 * Math.PI / 0.26));
  assert.ok((await unit(0, 10)).curves![0]!.count - 1 >= 3);
  // A wire edge that can't be sampled (on a line, from a vertex back to it): left out and said, no empty polyline.
  const e = new BrepBuilder();
  const v = e.addVertex({ point: [0, 0, 0] });
  const line = e.addCurve({ kind: 'line', point: [0, 0, 0], direction: [1, 0, 0], magnitude: 1 });
  const edge = e.addEdge({ curve: line, start: v, end: v, sameSense: true, id: 9 });
  e.addItem({ kind: 'body', ref: e.addBody({ kind: 'wire', members: [{ ref: edge, sense: true }] }) });
  const bad = await t.tessellate({ target: TARGETS.rendering, format: 'cad-brep',
    data: new Uint8Array(e.finish().buffer),
    linearDeflection: 0.01, angularDeflection: 0.26 });
  assert.equal(bad.curves, undefined);
  assert.deepEqual(bad.kerne!.curvesLeftOut, [9], JSON.stringify(bad.diagnostics));
  // A curve item whose sampling runs out: a circle of radius 1e6 mm at d = 1e-6 needs 2 pi sqrt(R / 8d), about 2.2
  // million spans (the floor, 0.1 d, far under their length), past edges.cpp's cap of a million samples: kept as
  // sampled, said unconverged.
  const big = new BrepBuilder({ uncertainty: 1e-9 });
  big.addItem({ kind: 'curve', id: 11, ref: big.addCurve({ kind: 'circle', position: { origin: [0, 0, 0],
    axis: [0, 0, 1], xDir: [1, 0, 0] }, radius: 1e6 }) });
  const runOut = await t.tessellate({ target: TARGETS.rendering, format: 'cad-brep',
    data: new Uint8Array(big.finish().buffer),
    linearDeflection: 1e-6, angularDeflection: 0 });
  assert.deepEqual([runOut.kerne!.curvesUnconverged, runOut.kerne!.curvesLeftOut], [[11], []],
    JSON.stringify(runOut.diagnostics));
  assert.ok(runOut.curves![0]!.count > 1e6);
});

test('the seam cylinder: its seam a seam; a sphere\'s faces: the whole one (no loops) and the hemisphere meshed',
  { skip },
  async () => {
    const t = await tessellator();
    const c = await t.tessellate(req('seamCylinder'));
    assert.deepEqual(c.diagnostics, []);
    const kinds = c.edges!.map((e) => e.kind).sort();
    assert.deepEqual(kinds, ['free', 'free', 'seam']);
    const s = await t.tessellate(req('spheres'));
    assert.equal(s.faces.length, 2);
    assert.ok(s.faces[0]!.count > 0);
    assert.ok(s.faces[1]!.count > 0);
    assert.ok(!s.diagnostics.some((x) => x.severity === 'error'), JSON.stringify(s.diagnostics));
    for (const r of [c, s]) {
      for (let i = 0; i < r.normals!.length; i += 3) {
        const n = Math.hypot(r.normals![i]!, r.normals![i + 1]!, r.normals![i + 2]!);
        assert.ok(Math.abs(n - 1) < 1e-6, `normal ${i / 3}: ${n}`);
      }
    }
  });

test('triangles still refused counted, those in a pole\'s fan apart: none at poles made as fans; ' +
  'a lune\'s, unfanned; a cylinder\'s',
  { skip }, async () => {
    const t = await tessellator();
    // (result.kerne's refused: the triangles still refused, and those slivers in a pole's fan.)
    const refused = async (model: { finish(): { buffer: ArrayBuffer } }, l: number, a: number) => {
      const r = await t.tessellate({ ...req('cube'), data: new Uint8Array(model.finish().buffer),
        linearDeflection: l, angularDeflection: a });
      return r.kerne!.refused;
    };
    // Faces through, round or at their poles, at settings that refused triangles in poles' fans before they were
    // made as fans: none there now.
    for (const [name, model] of [['halfCap', halfCap], ['luneQuarter', luneQuarter],
      ['meridianHemisphere', meridianHemisphere], ['cap', cap]] as const) {
      for (const [l, a] of [[0.01, 0.05], [0.001, 0.05], [0.001, 0.1]] as const) {
        const c = await refused(model(), l, a);
        assert.equal(c.poleSlivers, 0, `${name} at ${l}, ${a}: ${c.triangles} refused, ${c.poleSlivers} at a pole`);
      }
    }
    // luneOnSeam, with no p-curves, by inversion left its seam's side unsettled (no fan made on a guess); projected,
    // the side is the rule's (seamUseTakesTwin): settled, fanned, none refused at its poles, no unsettled seam.
    const r = await t.tessellate({ ...req('cube'), data: new Uint8Array(luneOnSeam().finish().buffer),
      linearDeflection: 0.01, angularDeflection: 0.05 });
    const l = r.kerne!.refused;
    assert.equal(l.poleSlivers, 0, `${l.triangles} refused, ${l.poleSlivers} at a pole`);
    assert.deepEqual(r.kerne!.unsettled, []);
    // By inversion (projection off), luneOnSeam's seam side is unsettled, no fan made: its pole's refused triangles,
    // the mesher's own, counted as at the pole (at 0.02 rad: at 0.05 its uses traced sample by sample leave none).
    const inverting = new KerneTessellator();
    await inverting.init({ projectMissingPcurves: false });
    const ri = await inverting.tessellate({ ...req('cube'), data: new Uint8Array(luneOnSeam().finish().buffer),
      linearDeflection: 0.01, angularDeflection: 0.02 });
    const li = ri.kerne!.refused;
    assert.ok(li.faces.length > 0, JSON.stringify(ri.diagnostics));
    assert.ok(li.poleSlivers >= 1 && li.poleSlivers <= li.triangles,
      `${li.triangles} refused, ${li.poleSlivers} at a pole`);
    assert.ok(ri.kerne!.unsettled.length > 0, JSON.stringify(ri.diagnostics));
    // bsplineApexHole's at 1e-3 mm and 0.1 rad: refused, none in a pole's fan (kept: past the deflection, the
    // check would fail or mark the face).
    const keeping = new KerneTessellator();
    await keeping.init({ checkDeviation: false });
    const ro = await keeping.tessellate({ ...req('cube'), data: new Uint8Array(bsplineApexHole().finish().buffer),
      linearDeflection: 1e-3, angularDeflection: 0.1 });
    const o = ro.kerne!.refused;
    assert.ok(o.faces.length > 0);
    assert.ok(o.triangles >= 1);
    assert.equal(o.poleSlivers, 0);
  });

test('init({checkDeviation}): a face left farther from its surface than the deflection fails; false never checked',
  { skip }, async () => {
    // torusOuterHalf from its boundary alone (one point, its turned triangles kept): its triangles across the tube
    // past the deflection. Checked (without keepDefects), its face fails (the failed faces' diagnostic, no triangles
    // for it); not checked, kept as meshed.
    const data = new Uint8Array(torusOuterHalf().finish().buffer);
    const run = async (checkDeviation: boolean) => {
      const t = new KerneTessellator();
      await t.init({ checkDeviation, keepDefects: false, maxPointsPerFace: 1, failCapped: false,
        failTurnedOver: false });
      return t.tessellate({ ...req('cube'), data, linearDeflection: 0.1 });
    };
    const strict = await run(true), never = await run(false);
    const failed = (r: TessellationResult) => r.diagnostics.some((x) => hasCode(x, 'mesh.facesFailed'));
    assert.ok(failed(strict), JSON.stringify(strict.diagnostics));
    assert.ok(!failed(never), JSON.stringify(never.diagnostics));
    assert.ok(strict.indices.length < never.indices.length);
    // (The figures its cause states, as numbers: at least that x d, past 1 x max(d, tol) = 1 x 0.1 mm, without
    // keepDefects.)
    const [f] = strict.kerne!.failedFaces;
    assert.equal(f?.kind, 'pastDeflection');
    assert.ok(f!.deviation!.timesD > 1, JSON.stringify(f));
    assert.deepEqual([f!.deviation!.limit, f!.deviation!.within], [1, 0.1]);
    assert.deepEqual(never.kerne!.failedFaces, []);
  });

test('init({maxPointsPerFace}): a face that reaches it fails, said as capped, not as an unsettled seam', { skip },
  async () => {
  const t = new KerneTessellator();
  await t.init({ maxPointsPerFace: 20, checkDeviation: false, keepDefects: false });
  const r = await t.tessellate({ ...req('spheres'), linearDeflection: 1e-3 });
  // (As data: every failed face capped, its kind capped, none an unsettled seam.)
  const k = r.kerne!;
  assert.ok(k.capped.length > 0, JSON.stringify(r.diagnostics));
  assert.deepEqual(k.failedFaces.map((x) => [x.entityId, x.kind]), k.capped.map((id) => [id, 'capped']));
  // (Each one's cap as numbers: the triangles it stopped at, its cap, the expected count; no memory budget lowered it.)
  for (const x of k.failedFaces) {
    assert.ok(x.capped!.triangles > 0 && x.capped!.cap > 0 && x.capped!.expected > 0, JSON.stringify(x));
    assert.equal(x.capped!.capBefore, undefined);
    assert.deepEqual([x.turned, x.deviation, x.thrown], [undefined, undefined, undefined]);
  }
  assert.deepEqual(k.unsettled, []);
  assert.ok(r.diagnostics.some((x) => hasCode(x, 'mesh.facesFailed') && x.severity === 'error'
    && x.data.count === k.capped.length));
  const u = new KerneTessellator();
  await u.init();
  const ru = await u.tessellate({ ...req('spheres'), linearDeflection: 1e-3 });
  assert.deepEqual([ru.kerne!.capped, ru.kerne!.failedFaces, ru.defects?.filter((x) => x.capped) ?? []], [[], [], []]);
});

test('init({failCapped, failTurnedOver, keepDefects}): false keeps a capped face, meshed; without keepDefects it '
  + 'fails, with it (the default) it\'s kept and said', { skip }, async () => {
  const faces = async (opts: { failCapped?: boolean; keepDefects?: boolean }) => {
    const t = new KerneTessellator();
    await t.init({ maxPointsPerFace: 20, checkDeviation: false, ...opts });
    const r = await t.tessellate({ ...req('spheres'), linearDeflection: 1e-3 });
    return { failed: r.diagnostics.some((x) => hasCode(x, 'mesh.facesFailed')),
      kept: (r.defects ?? []).map((d) => ({ capped: d.capped, turned: d.turned, deviation: d.deviation,
        pastLimits: d.pastLimits })) };
  };
  assert.equal((await faces({ keepDefects: false })).failed, true);
  assert.equal((await faces({ failCapped: false, keepDefects: false })).failed, false);
  // (Its deviation not checked here: kept for the cap alone.)
  const kept = await faces({});
  assert.equal(kept.failed, false);
  // (Each face kept, spheres' two, for the cap alone.)
  assert.ok(kept.kept.length > 0);
  for (const k of kept.kept) assert.deepEqual(k, { capped: true, turned: 0, deviation: 0, pastLimits: false });
  // torusOuterHalf with next to no refinement: a triangle turned against its surface, failing its face but with
  // failTurnedOver false.
  const turned = async (failTurnedOver: boolean) => {
    const t = new KerneTessellator();
    await t.init({ maxPointsPerFace: 1, failCapped: false, checkDeviation: false, failTurnedOver, keepDefects: false });
    const r = await t.tessellate({ ...req('cube'), data: new Uint8Array(torusOuterHalf().finish().buffer),
      linearDeflection: 0.1 });
    return r.diagnostics.some((x) => hasCode(x, 'mesh.facesFailed'));
  };
  assert.equal(await turned(true), true);
  assert.equal(await turned(false), false);
});

test('a request\'s analysis read (info.readsAnalysis): an edge past repair met as any other, its faces meshed, its '
  + 'distance (at its tolerance, within the deflection here) no defect, its samples neither respaced nor split',
{ skip }, async () => {
  const t = new KerneTessellator();
  await t.init();
  assert.equal(t.info.readsAnalysis, true);
  const data = new Uint8Array(TESS_MODELS.poleLunes().finish().buffer);
  // (Edges at the faces' angle, as the fixture's counts were made: at half, the plain mesh's edges are finer too.)
  const run = (analysis?: Uint8Array) => t.tessellate({ ...req('cube'), data, linearDeflection: 0.01,
    edgeAngularDeflection: 0.26, ...(analysis ? { analysis } : {}) });
  const healed = await run(ANALYSES.lunesEdgePast!.data()), plain = await run();
  assert.equal(failedCauses(healed).size, 0);
  assert.equal(keptDefects(healed).size, 0);
  assert.ok(healed.indices.length > 0 && healed.indices.length < plain.indices.length);
});

test('init({develop}): false meshes each face in (u, v), true (the default) in its developed plane where that is the '
  + 'nearer isotropic frame', { skip }, async () => {
  // (cylinderVast, radius 8000: u in radians, so its developed plane divides its metric's stretch by the radius.)
  const data = new Uint8Array(TESS_MODELS.cylinderVast().finish().buffer);
  const mesh = async (opts: { develop?: boolean }) => {
    const t = new KerneTessellator();
    await t.init(opts);
    const r = await t.tessellate({ ...req('cube'), data, linearDeflection: 0.1, edges: false });
    assert.equal(failedCauses(r).size, 0);
    return [...r.positions].join(',') + '|' + [...r.indices].join(',');
  };
  const plain = await mesh({}), developed = await mesh({ develop: true }), uv = await mesh({ develop: false });
  assert.equal(plain, developed);
  assert.notEqual(uv, developed);
});

test('init({areaBalance}): 2% by default, a narrow face\'s area within it; 0 leaves the boundary\'s chords as they '
  + 'are, a quarter short', { skip }, async () => {
  // (narrowSegment: an arc of radius 10 against its chord, 0.2 apart; its area 50 (a - sin a).)
  const data = new Uint8Array(TESS_MODELS.narrowSegment().finish().buffer);
  const a = 2 * Math.acos(1 - 0.2 / 10), exact = 50 * (a - Math.sin(a));
  const area = async (opts: { areaBalance?: number }) => {
    const t = new KerneTessellator();
    await t.init(opts);
    // (The arc's edge at the faces' angle: at half, its chords alone come within a quarter.)
    const r = await t.tessellate({ ...req('cube'), data, linearDeflection: 0.1, angularDeflection: Math.PI / 12,
      edgeAngularDeflection: Math.PI / 12, edges: false });
    assert.equal(failedCauses(r).size, 0);
    const p = r.positions, ix = r.indices;
    let s = 0;
    for (let k = 0; k < ix.length; k += 3) {
      const [i, j, l] = [ix[k]! * 3, ix[k + 1]! * 3, ix[k + 2]! * 3];
      const u = [p[j]! - p[i]!, p[j + 1]! - p[i + 1]!, p[j + 2]! - p[i + 2]!];
      const v = [p[l]! - p[i]!, p[l + 1]! - p[i + 1]!, p[l + 2]! - p[i + 2]!];
      s += 0.5 * Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!,
        u[0]! * v[1]! - u[1]! * v[0]!);
    }
    return s / exact - 1;
  };
  const byDefault = await area({}), at2 = await area({ areaBalance: 0.02 }), off = await area({ areaBalance: 0 });
  assert.equal(byDefault, at2);
  assert.ok(Math.abs(at2) <= 0.02, `at 2%: ${at2}`);
  assert.ok(off < -0.2, `off: ${off}`);
});

test('an edge off its face\'s surface past max(d, tol): the face kept, the edge and its distance said, past the '
  + 'limits; with keepDefects off, failed for it', { skip }, async () => {
  // (edgeBulge: a 10 mm square whose top side is an arc 0.5 over it, its use placed on its feet: 50 x 0.01.)
  const model = TESS_MODELS.edgeBulge().finish(), data = new Uint8Array(model.buffer);
  // (The builder's ids: the face's, and the arc's, the edge on a circle.)
  const face = model.face.id[0]!, arc = [...model.edge.id].find((_, k) => decode.curve(model,
    decode.edge(model, k).curve!).kind === 'circle')!;
  const run = async (keepDefects: boolean) => {
    const t = new KerneTessellator();
    await t.init({ keepDefects });
    return t.tessellate({ ...req('cube'), data, linearDeflection: 0.01 });
  };
  const kept = await run(true);
  assert.equal(failedCauses(kept).size, 0);
  const what = `50 x the larger of d and tol, edge #${arc} 0.5 mm off its surface, past the limits`;
  // (As numbers too: none turned, 50 x max(d, tol), not capped, the edge and its distance.)
  assert.deepEqual(kept.defects, [{ entityId: face, pastLimits: true, what, turned: 0, deviation: 50, capped: false,
    offSurface: { kind: 'edge', id: arc, distance: 0.5 } }]);
  const failed = await run(false);
  assert.equal([...failedCauses(failed).values()][0],
    `invalidModel: an edge (#${arc}) 0.5 mm off its surface, 50 x max(d, tol)`);
  assert.deepEqual([...failedKinds(failed)], [[face, 'offSurfacePastLimit']]);
  assert.deepEqual(failed.kerne!.failedFaces.map(({ entityId, offSurface }) => ({ entityId, offSurface })),
    [{ entityId: face, offSurface: { kind: 'edge', id: arc, distance: 0.5, ratio: 50 } }]);
});

test('init({countAngles}): the faces\' triangles under the minimum angle said, by angle; none without it',
  { skip }, async () => {
  const run = async (countAngles: boolean) => {
    const t = new KerneTessellator();
    await t.init({ countAngles, minAngle: 0.4 });
    // (A plane's cusps: triangles under the angle whatever the metric.)
    return (await t.tessellate({ ...req('cube'), data: new Uint8Array(cuspPocket_().finish().buffer),
      linearDeflection: 0.01 })).kerne!.angles;
  };
  // (result.kerne's angles: per face, its triangles under the angle, as many by degrees.)
  const said = await run(true);
  const triangles = (said ?? []).reduce((a, x) => a + x.triangles, 0);
  assert.ok(triangles > 0, JSON.stringify(said));
  for (const x of said!) assert.equal(x.byDegrees.reduce((a, n) => a + n, 0), x.triangles, JSON.stringify(x));
  assert.equal(await run(false), undefined);
});

test('init({countRounds}): the part\'s split rounds in result.kerne (none on a cube\'s planes, some on spheres '
  + 'meshed fine, at most the cap); nothing without it', { skip }, async () => {
  const rounds = async (countRounds: boolean, name: keyof typeof MODELS, linearDeflection: number) => {
    const t = new KerneTessellator();
    await t.init({ countRounds });
    return (await t.tessellate({ ...req(name), linearDeflection })).kerne!.rounds;
  };
  assert.equal(await rounds(true, 'cube', 0.1), 0);
  const fine = await rounds(true, 'spheres', 0.001);
  assert.ok(fine! >= 1 && fine! <= 24, String(fine));
  assert.equal(await rounds(false, 'spheres', 0.001), undefined);
});

test('init({countStages}): the part\'s meshing by stage in result.kerne, every STAGES name in order (on a cube, the '
  + 'part\'s one-time stages once each, every face meshed and bounded, no round remeshing; on spheres meshed fine, '
  + 'a remeshing per round; meshOnce holding its boundary and mesh2, the rounds their split and remesh); the same '
  + 'mesh; nothing without it', { skip }, async () => {
  const run = async (countStages: boolean, name: keyof typeof MODELS, linearDeflection: number) => {
    const t = new KerneTessellator();
    await t.init({ countStages, countRounds: true });
    return t.tessellate({ ...req(name), linearDeflection });
  };
  const by = (r: TessellationResult) => Object.fromEntries((r.kerne!.stages ?? []).map((x) => [x.stage, x]));
  const cube = await run(true, 'cube', 0.1);
  assert.deepEqual(cube.kerne!.stages!.map((x) => x.stage), [...STAGES]);
  const c = by(cube);
  for (const k of ['surfaces', 'firstEdges', 'criteria', 'respace', 'poles', 'creases', 'firstMeshing', 'retries',
    'after', 'checks'])
    assert.equal(c[k]!.calls, 1, k);
  assert.equal(c.remesh!.calls, 0);
  assert.ok(c.meshOnce!.calls >= 6 && c.boundary!.calls === c.meshOnce!.calls && c.mesh2!.calls === c.meshOnce!.calls,
    JSON.stringify([c.meshOnce, c.boundary, c.mesh2]));
  assert.ok(c.meshOnce!.triangles >= cube.indices.length / 3 && c.mesh2!.triangles >= cube.indices.length / 3,
    JSON.stringify([c.meshOnce, c.mesh2, cube.indices.length / 3]));
  for (const x of cube.kerne!.stages!) assert.ok(x.ms >= 0 && Number.isFinite(x.ms), JSON.stringify(x));
  const fine = await run(true, 'spheres', 0.001);
  const f = by(fine);
  assert.ok(fine.kerne!.rounds! >= 1, String(fine.kerne!.rounds));
  assert.equal(f.remesh!.calls, fine.kerne!.rounds);
  assert.ok(f.split!.calls >= f.remesh!.calls && f.meshOnce!.calls > f.firstMeshing!.calls,
    JSON.stringify([f.split, f.remesh, f.meshOnce]));
  // (Inclusive: the time inside a stage's own stages within its own, to the clock's rounding.)
  assert.ok(f.boundary!.ms + f.mesh2!.ms <= f.meshOnce!.ms + 1e-3, JSON.stringify([f.boundary, f.mesh2, f.meshOnce]));
  assert.ok(f.split!.ms + f.remesh!.ms <= f.rounds!.ms + 1e-3, JSON.stringify([f.split, f.remesh, f.rounds]));
  const plain = await run(false, 'spheres', 0.001);
  assert.equal(plain.kerne!.stages, undefined);
  assert.deepEqual([plain.positions, plain.indices], [fine.positions, fine.indices]);
});

test('init({listPoles}): every face\'s poles as its closed surface has them in result.kerne, 5 numbers each, in the '
  + 'part\'s coordinates (the spheres\' surfaces\' poles, those their faces reach at a mesh vertex; none on a cube); '
  + 'nothing without it', { skip }, async () => {
  const poles = async (listPoles: boolean, name: keyof typeof MODELS) => {
    const t = new KerneTessellator();
    await t.init({ listPoles });
    const r = await t.tessellate(req(name));
    return { r, said: r.kerne!.poles };
  };
  assert.deepEqual((await poles(true, 'cube')).said, []);
  const { r, said } = await poles(true, 'spheres');
  assert.ok(said!.length >= 5 && said!.length % 5 === 0, String(said!.length));
  // (A surface's poles, whether its face reaches them or not: those it does at a vertex of the mesh.)
  let atVertex = 0;
  for (let k = 0; k < said!.length; k += 5) {
    const p = said!.slice(k + 2, k + 5);
    let nearest = Infinity;
    for (let i = 0; i < r.positions.length / 3; i++)
      nearest = Math.min(nearest, Math.hypot(...[0, 1, 2].map((c) => r.positions[3 * i + c]! + r.origin[c]! - p[c]!)));
    atVertex += nearest < 1e-4 ? 1 : 0;
  }
  assert.ok(atVertex >= 1, String(atVertex));
  assert.equal((await poles(false, 'spheres')).said, undefined);
});

test('init({minAngle}): the mesher\'s target smallest angle, 10 degrees by default, more triangles at 0.5 rad',
  { skip }, async () => {
  const count = async (minAngle?: number) => {
    const t = new KerneTessellator();
    await t.init(minAngle === undefined ? {} : { minAngle });
    return (await t.tessellate({ ...req('spheres'), linearDeflection: 0.01 })).indices.length / 3;
  };
  const [none, byDefault, tenDegrees, shaped] = [await count(0), await count(), await count(Math.PI / 18),
    await count(0.5)];
  assert.equal(byDefault, tenDegrees);
  assert.notEqual(byDefault, none);
  assert.ok(shaped > byDefault && shaped > none, `${none}, ${byDefault}, ${shaped}`);
  // A request's own minAngle (cad-scene's TessellationRequest) in place of init's, for that request.
  const t = new KerneTessellator();
  await t.init();
  const own = async (minAngle: number) =>
    (await t.tessellate({ ...req('spheres'), linearDeflection: 0.01, minAngle })).indices.length / 3;
  assert.equal(await own(0.5), shaped);
  assert.equal(await own(0), none);
});

test('init({maxEdge}): no triangle edge longer than that fraction of the part\'s size (partSize); none by default; '
  + 'a request\'s in its place',
  { skip },
  async () => {
  // (longPlate: 100 by 4, its size the diagonal.)
  const data = new Uint8Array(TESS_MODELS.longPlate().finish().buffer), size = Math.hypot(100, 4);
  const longest = async (maxEdge?: number, own?: number) => {
    const t = new KerneTessellator();
    await t.init(maxEdge === undefined ? {} : { maxEdge });
    const r = await t.tessellate({ target: TARGETS.rendering, format: 'cad-brep', data, linearDeflection: 0.1,
      angularDeflection: 0.26,
      ...(own !== undefined ? { maxEdge: own } : {}) });
    assert.equal(r.faces.filter((f) => f.count === 0).length, 0);
    let l = 0;
    const p = r.positions, ix = r.indices;
    for (let k = 0; k < ix.length; k += 3)
      for (let j = 0; j < 3; j++) {
        const a = 3 * ix[k + j]!, b = 3 * ix[k + (j + 1) % 3]!;
        l = Math.max(l, Math.hypot(p[a]! - p[b]!, p[a + 1]! - p[b + 1]!, p[a + 2]! - p[b + 2]!));
      }
    return l;
  };
  const t = new KerneTessellator();
  await t.init();
  assert.ok(Math.abs(t.partSize(data) - size) <= 1e-9 * size, String(t.partSize(data)));
  assert.throws(() => t.partSize(new Uint8Array(16)), (e) => e instanceof BrepFormatError && e.code === 'refused');
  assert.throws(() => t.expectedCounts({ data: new Uint8Array(16), linearDeflection: 0.01, angularDeflection: 0.26 }),
    (e) => e instanceof BrepFormatError && e.code === 'refused');
  const limit = 0.03 * size, capped = await longest(0.03);
  assert.ok(capped <= limit * (1 + 1e-6) && capped > 0.5 * limit, `${capped} against ${limit}`);
  for (const off of [undefined, 0]) assert.ok(await longest(off) > 4 * limit);
  // A request's own maxEdge (cad-scene's TessellationRequest) in place of init's, for that request.
  assert.equal(await longest(undefined, 0.03), capped);
  assert.ok(await longest(0.03, 0) > 4 * limit);
});

test('elementaryStretchCap: elementary faces\' stretch capped from their first meshing (more, shorter triangles on a '
  + 'long cylinder), free-form ones not (the same tube as an extrusion); a request\'s in place of init\'s; the '
  + 'expected counts follow it', { skip }, async () => {
  // (Face ids, for the expected counts' map.)
  const ided = (d: BrepData) => {
    d.face.id.forEach((_, k) => { d.face.id[k] = 100 + k; });
    return new Uint8Array(d.buffer);
  };
  const tube = { format: 'cad-brep' as const, target: TARGETS.rendering, data: ided(TESS_MODELS.longBand().finish()),
    linearDeflection: 0.01,
    angularDeflection: 0.26 };
  const swept = { ...tube, data: ided(TESS_MODELS.longSweep().finish()) };
  const off = new KerneTessellator(), on = new KerneTessellator();
  await off.init();
  await on.init({ elementaryStretchCap: 16 });
  const tri = async (t: KerneTessellator, r: typeof tube & { elementaryStretchCap?: number }) => {
    const x = await t.tessellate(r);
    assert.equal(x.faces.filter((f) => f.count === 0).length, 0);
    return x;
  };
  const [a, b] = [await tri(off, tube), await tri(on, tube)];
  assert.ok(b.indices.length > 1.5 * a.indices.length, `${a.indices.length / 3} -> ${b.indices.length / 3}`);
  // (Free-form: the same bits.)
  const [c, d] = [await tri(off, swept), await tri(on, swept)];
  assert.deepEqual([c.positions, c.indices], [d.positions, d.indices]);
  // The request's: on over init's off, off (0) over init's on.
  assert.deepEqual((await tri(off, { ...tube, elementaryStretchCap: 16 })).indices, b.indices);
  assert.deepEqual((await tri(on, { ...tube, elementaryStretchCap: 0 })).indices, a.indices);
  // Under 1 or not finite: none.
  for (const x of [0.5, NaN, -1]) assert.deepEqual((await tri(off, { ...tube, elementaryStretchCap: x })).indices,
    a.indices, String(x));
  const sum = (m: Map<number, number>) => {
    assert.ok(m.size > 0);
    return [...m.values()].reduce((p, q) => p + q, 0);
  };
  assert.ok(sum(off.expectedCounts({ ...tube, elementaryStretchCap: 16 })) > 1.5 * sum(off.expectedCounts(tube)));
  assert.equal(sum(off.expectedCounts({ ...swept, elementaryStretchCap: 16 })), sum(off.expectedCounts(swept)));
});

test('flipShape: off by default, on by init({flipShape}) (lanternBand5\'s facets across its thin band flipped along '
  + 'it: other triangles, as many, none of its boundary\'s points moved); a request\'s in place of init\'s', { skip },
  async () => {
  const d = TESS_MODELS.lanternBand5().finish();
  d.face.id.forEach((_, k) => { d.face.id[k] = 100 + k; });
  const band = { format: 'cad-brep' as const, target: TARGETS.rendering, data: new Uint8Array(d.buffer),
    linearDeflection: 0.03,
    angularDeflection: 0.26 };
  const off = new KerneTessellator(), on = new KerneTessellator();
  await off.init();
  await on.init({ flipShape: true });
  const [a, b] = [await off.tessellate(band), await on.tessellate(band)];
  assert.equal(a.indices.length, b.indices.length);
  assert.notDeepEqual(a.indices, b.indices);
  assert.deepEqual(a.positions, b.positions);
  // The request's: on over init's off, off over init's on; absent, init's.
  assert.deepEqual((await off.tessellate({ ...band, flipShape: true })).indices, b.indices);
  assert.deepEqual((await on.tessellate({ ...band, flipShape: false })).indices, a.indices);
  assert.deepEqual((await on.tessellate(band)).indices, b.indices);
});

test('elementaryStretchCap with the developed plane: the cap holds there as in (u, v), and the developed frame is '
  + 'used (longBand at 0.01)', { skip }, async () => {
  const data = new Uint8Array(TESS_MODELS.longBand().finish().buffer);
  const mesh = async (develop: boolean, cap: number) => {
    const t = new KerneTessellator();
    await t.init({ develop, elementaryStretchCap: cap });
    const r = await t.tessellate({ target: TARGETS.rendering, format: 'cad-brep', data, linearDeflection: 0.01,
      angularDeflection: 0.26 });
    assert.equal(r.faces.filter((f) => f.count === 0).length, 0);
    // The worst triangle's longest edge squared over twice its area (its longest edge over its height there).
    let worst = 0;
    for (let i = 0; i < r.indices.length; i += 3) {
      const p = [0, 1, 2].map((k) => [0, 1, 2].map((c) => r.positions[3 * r.indices[i + k]! + c]!));
      const e = [0, 1, 2].map((k) => Math.hypot(...[0, 1, 2].map((c) => p[k]![c]! - p[(k + 1) % 3]![c]!)));
      const h = (e[0]! + e[1]! + e[2]!) / 2;
      worst = Math.max(worst, Math.max(...e) ** 2 / (2 * Math.sqrt(h * (h - e[0]!) * (h - e[1]!) * (h - e[2]!))));
    }
    return { n: r.indices.length / 3, worst, key: r.indices.join(',') };
  };
  const [uv, dev, plain] = [await mesh(false, 16), await mesh(true, 16), await mesh(true, 0)];
  // Uncapped its worst is past 400; capped at 16 near 50 in both frames.
  assert.ok(plain.worst > 400, String(plain.worst));
  for (const m of [uv, dev]) assert.ok(m.worst < 64 && m.n > 10 * plain.n, `${m.worst} ${m.n}`);
  assert.notEqual(uv.key, dev.key);
});

test('refinement not blocked by a pole ring\'s segments, frozen in the mesher: bentApex at 0.01 and 0.05, none ' +
  'said, none refused; with freezeRings false, said and refused', { skip }, async () => {
  // (At 0.35 rad: at the 10-degree default bentApex at 0.05 asks a ring segment split once too.)
  const t = new KerneTessellator();
  await t.init({ checkDeviation: false, minAngle: 0.35 });
  const blocked = async (d: number) => {
    // (Edges at the faces' angle: the ring's segments as the fixture was made for.)
    const r = await t.tessellate({ ...req('cube'), data: new Uint8Array(bentApex().finish().buffer),
      linearDeflection: d, edgeAngularDeflection: 0.26 });
    assert.equal(r.kerne!.refused.triangles, 0);
    return r.kerne!.ringBlocked;
  };
  assert.deepEqual(await blocked(0.01), []);
  assert.deepEqual(await blocked(0.05), []);
  // (Not frozen, init({freezeRings: false}): at 0.01 its ring's segments asked split, the face said, refused.)
  const off = new KerneTessellator();
  await off.init({ checkDeviation: false, minAngle: 0.35, freezeRings: false });
  const r = await off.tessellate({ ...req('cube'), data: new Uint8Array(bentApex().finish().buffer),
    linearDeflection: 0.01, edgeAngularDeflection: 0.26 });
  assert.equal(r.kerne!.ringBlocked?.length, 1);
  assert.ok(r.kerne!.refused.triangles > 0);
  assert.ok(r.diagnostics.some((x) => x.code === 'kerne.ringBlocked'));
});

test('triangles accepted by inversion, said (kerne.byInversion) with their count: noseSpan\'s cylinder at 1 mm, its '
  + 'rows bunched along its axis, under a few times its expected triangles, no triangle refused; a sphere\'s (its '
  + 'closed form) none', { skip }, async () => {
  const t = new KerneTessellator();
  await t.init({ countExpected: true });
  const r = await t.tessellate({ ...req('cube'), data: new Uint8Array(TESS_MODELS.noseSpan().finish().buffer),
    linearDeflection: 1 });
  const k = r.kerne!;
  assert.equal(k.byInversion?.length, 1, JSON.stringify(k.byInversion));
  assert.ok(k.byInversion![0]!.triangles > 0);
  assert.ok(k.byInversion![0]!.triangles <= r.indices.length / 3);
  assert.equal(k.refused.triangles, 0);
  const [, expected, meshed] = k.expected!;
  assert.ok(meshed! <= 8 * expected!, `${meshed} against ${expected}`);
  const s = await t.tessellate({ ...req('spheres'), linearDeflection: 0.1 });
  assert.deepEqual(s.kerne!.byInversion, []);
});

test('faces with deviations sampled, said: a free-form B-spline dome\'s at its pole; a torus\'s inner half (bounded by '
  + 'its derivatives where its closed form fails), a sphere\'s, a B-spline dome that is exactly a sphere (its closed '
  + 'form), a B-spline\'s without a pole not; a face with triangles accepted by inversion (a sample) sampled, the '
  + 'torus\'s and bumpPatch\'s, bounded without it', { skip }, async () => {
    // (Without acceptance by inversion; with it, the torus's and bumpPatch's faces sampled exactly where it accepted.)
    const t = await tessellator();
    const strict = new KerneTessellator();
    await strict.init({ byInversion: false });
    const sampled = async (data: Uint8Array) =>
      (await strict.tessellate({ ...req('cube'), data })).kerne!.sampled.length;
    for (const model of [torusOuterHalf(), bumpPatch()]) {
      const data = new Uint8Array(model.finish().buffer);
      const inverted = (await t.tessellate({ ...req('cube'), data })).kerne!;
      assert.ok(inverted.byInversion!.length > 0);
      assert.deepEqual(inverted.sampled, inverted.byInversion!.map((x) => x.entityId));
      const bounded = (await strict.tessellate({ ...req('cube'), data })).kerne!;
      assert.deepEqual([bounded.sampled.length, bounded.byInversion!.length], [0, 0]);
    }
    assert.equal(await sampled(new Uint8Array(bsplineDome(1e-3).finish().buffer)), 1);
    assert.equal(await sampled(new Uint8Array(bsplineDome().finish().buffer)), 0);
    assert.equal(await sampled(new Uint8Array(bumpPatch().finish().buffer)), 0);
    assert.equal(await sampled(new Uint8Array(MODELS.seamCylinder().finish().buffer)), 0);
    assert.equal(await sampled(new Uint8Array(MODELS.spheres().finish().buffer)), 0);
  });

test('reported: a face whose distance can\'t be bounded within its deflection reports its worst at samples, '
  + 'sampled (a lower bound); the cube\'s planes exactly 0', { skip }, async () => {
  // bsplineApexHole at a cap of 20 points: kept with triangles refused for their deviation; its apex unbounded.
  const t = new KerneTessellator();
  await t.init({ maxPointsPerFace: 20, failCapped: false });
  const r = await t.tessellate({ ...req('cube'), data: new Uint8Array(bsplineApexHole().finish().buffer),
    linearDeflection: 0.002 });
  const [x] = r.reported!;
  assert.equal(x!.deflectionCheck, CHECK.sampled);
  assert.ok(x!.maxSurfaceDeflectionMillimeters > 0, `${x!.maxSurfaceDeflectionMillimeters}`);
  const cube = await (await tessellator()).tessellate(req('cube'));
  for (const y of cube.reported!) {
    assert.deepEqual([y.deflectionCheck, y.maxSurfaceDeflectionMillimeters], [CHECK.measured, 0]);
    assert.equal(y.surfaceAngleCheck, CHECK.measured);
    assert.ok(y.maxSurfaceAngleDeviationRadians < 1e-6, `${y.maxSurfaceAngleDeviationRadians}`);
  }
});

test('faces failed to mesh, each by status and cause: a plane with no loops (no natural extent); its sphere meshed',
  { skip }, async () => {
    const t = await tessellator();
    // (Its rows without ids, as a model made otherwise may have them.)
    const r = await t.tessellate({ ...req('cube'), data: new Uint8Array(idsClearedAbove(loopless().finish(), 0)
      .buffer) });
    assert.equal(r.faces.length, 2);
    assert.equal(r.faces[0]!.count, 0);
    assert.ok(r.faces[1]!.count > 0);
    const cause = 'no edge loops, and its surface\'s natural extent doesn\'t close (a whole plane, cylinder or cone)';
    // Read back (causes.ts): the failed face's id (0: the test model's faces have none) to its cause, nothing for the
    // one meshed.
    assert.deepEqual([...failedCauses(r)], [[0, `unsupported: ${cause}`]]);
    // Coded: the face counted, not named (it has no id), and its status, cause and its kind; in result.kerne too.
    assert.deepEqual(r.diagnostics.filter((x) => x.code === 'mesh.facesFailed' || x.code === 'mesh.causes')
      .map((x) => [x.code, x.data]), [['mesh.facesFailed', { count: 1, faces: [] }], ['mesh.causes', { causes: [
      { face: 0, status: 'unsupported', cause, kind: 'noLoopsNoExtent' }] }]]);
    assert.deepEqual(r.kerne!.failedFaces, [{ entityId: 0, status: 'unsupported', kind: 'noLoopsNoExtent', cause }]);
  });

/**
 * A geometric set's surface items, no face of the model: a bilinear B-spline patch 2 by 1 on z = 0 (item #901), a unit
 * sphere (#902), a torus of radii 3 and 1 (#903), a whole plane (#904), and the patch again moved to z = 1 with no
 * item id, its surface's #905; with `cube`, the unit box's six faces besides.
 */
test('a loose face with one loop on a sphere or torus is the side Part 42 gives the loop, whichever that is',
  { skip }, async () => {
    const t = await tessellator();
    const close = (got: number | undefined, want: number, what: string) =>
      assert.ok(Math.abs(got! - want) <= 0.01 * want, `${what}: ${got} against ${want}`);
    for (const cap of [true, false]) {
      const data = new Uint8Array(ballWithFlat({ cap, flat: 'none' }).finish().buffer);
      const r = await t.tessellate({ ...req('cube'), data, edges: false });
      close(areas(r).get(1), cap ? 3.2 * Math.PI : 12.8 * Math.PI, `ball, cap ${cap}`);
    }
    const patch = 3 + Math.sin(1), whole = 12 * Math.PI ** 2;
    for (const ccw of [true, false]) {
      const data = new Uint8Array(looseTorusPatch(ccw).finish().buffer);
      const r = await t.tessellate({ ...req('cube'), data, edges: false });
      close(areas(r).get(3), ccw ? patch : whole - patch, `torus, ccw ${ccw}`);
    }
    // (Used by a shell too, the face isn't loose: alone in its sheet, nothing orients it, and it's meshed as the loop
    // has it, its inside.)
    const data = new Uint8Array(looseTorusPatch(false, true).finish().buffer);
    close(areas(await t.tessellate({ ...req('cube'), data, edges: false })).get(3), patch, 'torus in a shell');
  });

/**
 * Two faces of the engine's bearing cage (#301485 and #301488 as healing leaves them), each alone as a loose face (id
 * 7): on a sphere (R 125.3) near its pole, between an arc of a latitude (a circle of radius 3.24) and a cubic that
 * bows towards the pole by about 0.19 of its chord, so at the cage's deflection (0.2) it is sampled at its ends alone
 * and the loop's chords in (u, v) all lie on the latitude. Coedges as the file has them; `reversed`, their order and
 * orientations turned, so Part 42's face is the sphere less the patch. Also the patch's area: R^2 x the integral over
 * u of sin v0 - sin v along the cubic (the area element R^2 cos v du dv), the trapezoid rule on its points.
 */
const CAGE_SPHERE = { origin: [-108.464499718855, 2.69457232088499, -0.873259561165632],
  axis: [-0.9790455433911945, -0.19372218713887893, 0.06278167070068988],
  xDir: [0.1941051011621672, -0.9809807387012373, -8.678365574620307e-18] };
const CAGE_CIRCLE = { origin: [14.1688879252698, 26.9598460162924, -8.737172544530178],
  axis: [0.9790455433911945, 0.19372218713887893, -0.06278167070068988],
  xDir: [0.20364141024320345, -0.9313569560713301, 0.3018350483487724] };
const CAGE_FACES = [
  { start: [14.2721624186391, 25.500954201000702, -11.6282915407655],
    end: [14.2721624186498, 27.4740830320623, -5.53990892217937], knots: [1.38256481576971e-16, 0.00640012814670696],
    poles: [[14.2721624186444, 25.5009542010017, -11.628291540766], [14.277589364589701, 26.3929891674838,
      -9.67477105223752], [14.277589364595, 27.0506987778381, -7.64531017937545],
    [14.2721624186498, 27.4740830320623, -5.53990892217937]],
    circleForward: true, coedges: [['circle', 'reversed'], ['cubic', 'forward']] },
  { start: [13.8554224218192, 27.5145381165285, -11.913909243122099],
    end: [13.8554224218192, 29.272432008254302, -6.48966605777056], knots: [3.62220895948012e-17, 0.00570198255595361],
    poles: [[13.855422421824999, 27.5145381165281, -11.9139092431219], [13.8594410879058, 28.2740079015453,
      -10.1620578968494], [13.859441087911701, 28.8599725321199, -8.3539768350653],
    [13.8554224218309, 29.2724320082532, -6.48966605777018]],
    circleForward: false, coedges: [['cubic', 'reversed'], ['circle', 'reversed']] },
] as const;
function cageFace(which: 0 | 1, reversed: boolean): { model: BrepBuilder; patch: number; sphere: number } {
  const F = CAGE_FACES[which], R = 125.3;
  const b = new BrepBuilder({ uncertainty: 0.02 });
  const sphere = b.addSurface({ kind: 'sphere', position: CAGE_SPHERE, radius: R });
  const [s, e] = [b.addVertex({ point: [...F.start] }), b.addVertex({ point: [...F.end] })];
  const circle = b.addCurve({ kind: 'circle', position: CAGE_CIRCLE, radius: 3.24000000001524 });
  const cubic = b.addCurve({ kind: 'bspline', degree: 3, knots: [...F.knots], multiplicities: [4, 4],
    poles: F.poles.map((p) => [...p]), closed: false, selfIntersect: false, form: 'unspecified' });
  const edge = {
    circle: b.addEdge({ curve: circle, start: F.circleForward ? s : e, end: F.circleForward ? e : s,
      sameSense: false }),
    cubic: b.addEdge({ curve: cubic, start: s, end: e, sameSense: true }),
  };
  let coedges = F.coedges.map(([k, o]) => ({ edge: edge[k], orientation: o as 'forward' | 'reversed' }));
  if (reversed) coedges = coedges.reverse().map((c) => ({ ...c,
    orientation: c.orientation === 'forward' ? 'reversed' as const : 'forward' as const }));
  const face = b.addFace({ surface: sphere, sameSense: true, id: 7, loops: [{ kind: 'edge', bound: 'outer',
    coedges }] });
  b.addItem({ kind: 'face', ref: face, id: 8 });
  const dot = (a: readonly number[], c: readonly number[]) => a[0]! * c[0]! + a[1]! * c[1]! + a[2]! * c[2]!;
  const { origin: O, axis: A, xDir: X } = CAGE_SPHERE;
  const Y = [A[1]! * X[2]! - A[2]! * X[1]!, A[2]! * X[0]! - A[0]! * X[2]!, A[0]! * X[1]! - A[1]! * X[0]!];
  const sinV0 = dot(CAGE_CIRCLE.origin.map((x, i) => x - O[i]!), A) / R;
  let patch = 0, last: [number, number] | undefined;
  const N = 20000;
  for (let i = 0; i <= N; i++) {
    const t = i / N, w = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t ** 2 * (1 - t), t ** 3];
    const d = [0, 1, 2].map((k) => w.reduce((q, wj, j) => q + wj * F.poles[j]![k]!, 0) - O[k]!);
    let u = Math.atan2(dot(d, Y), dot(d, X));
    if (last) while (u - last[0] > Math.PI) u -= 2 * Math.PI;
    if (last) while (last[0] - u > Math.PI) u += 2 * Math.PI;
    const f = sinV0 - dot(d, A) / Math.hypot(d[0]!, d[1]!, d[2]!);
    if (last) patch += 0.5 * (f + last[1]) * (u - last[0]);
    last = [u, f];
  }
  return { model: b, patch: Math.abs(patch) * R ** 2, sphere: 4 * Math.PI * R ** 2 };
}

test('a loose face on a sphere near its pole, its loop an arc of a latitude and a cubic sampled at its ends that '
  + 'bows towards the pole (the engine\'s bearing cage), is the side its loop gives, either way round and with either '
  + 'edge first (the loop\'s area in (u, v) refined past its chords before its sign is read)', { skip }, async () => {
  const t = await tessellator();
  for (const which of [0, 1] as const) for (const reversed of [false, true]) {
    const { model, patch, sphere } = cageFace(which, reversed);
    assert.ok(patch > 5 && patch < 15, `face ${which}: the patch's own area ${patch}`);
    const data = new Uint8Array(model.finish().buffer);
    for (const linearDeflection of [0.2, 0.1, 0.05]) {
      const r = await t.tessellate({ ...req('cube'), data, edges: false, linearDeflection,
        angularDeflection: Math.PI / 6 });
      const want = reversed ? sphere - patch : patch, got = areas(r).get(7), what =
        `face ${which}, reversed ${reversed}, deflection ${linearDeflection}`;
      assert.ok(got !== undefined && Math.abs(got - want) <= 0.02 * want, `${what}: ${got} against ${want}`);
      assert.equal((r.kerne!.holesOnly ?? []).includes(7), reversed, what);
    }
  }
});

function surfaceItems(cube = false): BrepBuilder {
  const b = cube ? MODELS.cube() : new BrepBuilder();
  const position = { origin: [5, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
  const patch = (z: number, id?: number) => b.addSurface({ kind: 'bspline', uDegree: 1, vDegree: 1, uKnots: [0, 1],
    vKnots: [0, 1], uMultiplicities: [2, 2], vMultiplicities: [2, 2],
    poles: [[[0, 0, z], [0, 1, z]], [[2, 0, z], [2, 1, z]]], uClosed: false, vClosed: false, selfIntersect: false,
    form: 'unspecified', ...(id ? { id } : {}) });
  b.addItem({ kind: 'surface', ref: patch(0), id: 901 });
  b.addItem({ kind: 'surface', ref: b.addSurface({ kind: 'sphere', position, radius: 1 }), id: 902 });
  b.addItem({ kind: 'surface', ref: b.addSurface({ kind: 'torus', position: { ...position, origin: [20, 0, 0] },
    majorRadius: 3, minorRadius: 1 }), id: 903 });
  b.addItem({ kind: 'surface', ref: b.addSurface({ kind: 'plane', position }), id: 904 });
  b.addItem({ kind: 'surface', ref: patch(1, 905) });
  return b;
}

test('surface items meshed as faces over their natural extent, by their item\'s id (else the surface\'s), facing '
  + 'their surface\'s normal; one with none (a whole plane) failed with its cause, the rest kept; beside a solid',
  { skip }, async () => {
    const t = await tessellator();
    for (const cube of [false, true]) {
      const data = new Uint8Array(surfaceItems(cube).finish().buffer);
      const r = await t.tessellate({ ...req('cube'), data, edges: false });
      const a = areas(r), byId = new Map(r.faces.map((f) => [f.entityId, f]));
      const close = (id: number, want: number, tol: number) =>
        assert.ok(Math.abs(a.get(id)! - want) <= tol * want, `#${id} ${a.get(id)} against ${want}`);
      close(901, 2, 1e-9), close(905, 2, 1e-9), close(902, 4 * Math.PI, 0.01), close(903, 12 * Math.PI ** 2, 0.01);
      assert.equal(byId.get(904)?.count, 0);
      assert.deepEqual([...failedCauses(r).keys()], [904]);
      assert.deepEqual(r.diagnostics.filter((x) => hasCode(x, 'mesh.facesFailed')).map((x) => [x.severity, x.data]),
        [['error', { count: 1, faces: [904] }]], JSON.stringify(r.diagnostics));
      if (cube) for (let f = 0; f < 6; f++) assert.ok(r.faces[f]!.count > 0 && r.faces[f]!.entityId !== 901);
      // (Each triangle's normal by its winding: the patches' +z, the sphere's and torus's away from their centres.)
      const p = r.positions, ix = r.indices;
      const v = (k: number) => [p[3 * k]!, p[3 * k + 1]!, p[3 * k + 2]!];
      for (const [id, out] of [[901, () => [0, 0, 1]], [905, () => [0, 0, 1]],
        [902, (c: number[]) => [c[0]! - 5, c[1]!, c[2]!]],
        [903, (c: number[]) => { const q = Math.hypot(c[0]! - 20, c[1]!), s = 3 / q;
          return [c[0]! - 20 - s * (c[0]! - 20), c[1]! - s * c[1]!, c[2]!]; }]] as const) {
        const f = byId.get(id)!;
        for (let i = f.start; i < f.start + f.count; i += 3) {
          const [x, y, z] = [v(ix[i]!), v(ix[i + 1]!), v(ix[i + 2]!)];
          const e1 = x.map((q, j) => y[j]! - q), e2 = x.map((q, j) => z[j]! - q);
          const n = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!,
            e1[0]! * e2[1]! - e1[1]! * e2[0]!];
          const c = x.map((q, j) => (q + y[j]! + z[j]!) / 3), o = out(c);
          assert.ok(n[0]! * o[0]! + n[1]! * o[1]! + n[2]! * o[2]! > 0, `#${id}'s triangle ${i / 3} turned`);
        }
      }
      // The part's size and expected counts see them too.
      assert.ok(t.partSize(data) > 20, String(t.partSize(data)));
      const ids = [...t.expectedCounts({ data, linearDeflection: 0.01, angularDeflection: 0.26 }).keys()];
      for (const id of [901, 902, 903, 905]) assert.ok(ids.includes(id), `${id} in ${ids}`);
    }
  });

/**
 * A face's facets classed from the shipped mesh alone, as the crit-angle rule's definitions read (cad-oracle's dev
 * notes), by the refinement floor (0.1 x the deflection on these models, their tolerance below it): small (every side
 * within it), thin (twice its area over its longest side within it) or held (thicker); each class's count and worst
 * angle between the facet and its corners' shipped normals, in radians, the thin ones' turned over (past a right angle)
 * apart; the thin ones with a corner at one of `poles`. Facets within 0.1 % of the floor either way left out.
 */
function facetClasses(r: TessellationResult, face: number, floor: number, poles: number[][] = []) {
  const f = r.faces.find((x) => x.entityId === face)!;
  const P = (v: number) => [0, 1, 2].map((i) => r.positions[3 * v + i]! + (r.origin?.[i] ?? 0));
  const out = { held: { n: 0, worst: 0 }, thin: { n: 0, worst: 0 }, turned: { n: 0, worst: 0 },
    small: { n: 0, worst: 0 }, near: 0, thinAtPole: 0 };
  for (let i = f.start; i < f.start + f.count; i += 3) {
    const v = [r.indices[i]!, r.indices[i + 1]!, r.indices[i + 2]!];
    const [a, b, c] = v.map(P) as [number[], number[], number[]];
    const e = b.map((x, k) => x - a[k]!), h = c.map((x, k) => x - a[k]!);
    const g = [e[1]! * h[2]! - e[2]! * h[1]!, e[2]! * h[0]! - e[0]! * h[2]!, e[0]! * h[1]! - e[1]! * h[0]!];
    const gl = Math.hypot(g[0]!, g[1]!, g[2]!);
    if (!(gl > 0)) continue;
    const side = (x: number[], y: number[]) => Math.hypot(x[0]! - y[0]!, x[1]! - y[1]!, x[2]! - y[2]!);
    const sides = [side(a, b), side(b, c), side(c, a)], longest = Math.max(sides[0]!, sides[1]!, sides[2]!);
    const height = gl / longest;
    if (Math.abs(height - floor) < 1e-3 * floor || sides.some((x) => Math.abs(x - floor) < 1e-3 * floor)) {
      out.near++;
      continue;
    }
    let worst = 0;
    for (const k of v) {
      const n = [0, 1, 2].map((j) => r.normals![3 * k + j]!);
      worst = Math.max(worst, Math.acos(Math.max(-1, Math.min(1, (g[0]! * n[0]! + g[1]! * n[1]! + g[2]! * n[2]!) /
        (gl * Math.hypot(n[0]!, n[1]!, n[2]!))))));
    }
    const k = sides.every((x) => x < floor) ? out.small : height < floor
      ? (worst > 0.5 * Math.PI ? out.turned : out.thin) : out.held;
    k.n++, k.worst = Math.max(k.worst, worst);
    if ((k === out.thin || k === out.turned) && poles.some((q) => [a, b, c].some((x) => side(x, q) < 1e-6)))
      out.thinAtPole++;
  }
  return out;
}

test('reported: a face\'s angle by the crit-angle rule every backend is judged by: over the triangles thicker than '
  + 'the floor, and the thin ones only where turned over; those below the floor, at a pole and by a fold left out and '
  + 'counted, natively and as WebAssembly', { skip }, async () => {
  // (Without acceptance by inversion: with it vanishingCornerPatch meshes with no facet below the floor to leave out.)
  const builds = [new KerneTessellator(), new KerneTessellator()];
  await builds[0]!.init({ byInversion: false });
  await builds[1]!.init({ runAs: 'wasm', byInversion: false });
  const deg = (x: number) => x * 180 / Math.PI;
  for (const [k, t] of builds.entries()) {
    const run = async (make: () => BrepBuilder, extra: object = {}, lin = 0.01, ang = 0.26) => {
      const r = await t.tessellate({ format: 'cad-brep', data: new Uint8Array(make().finish().buffer),
        target: TARGETS.manufacturing, linearDeflection: lin, angularDeflection: ang, edges: false, ...extra });
      const poles = [[0, 0, 1], [0, 0, -1]];
      return { r, y: r.reported![0]!, c: facetClasses(r, r.reported![0]!.entityId, 0.1 * lin, poles) };
    };
    const what = k ? 'wasm' : 'default build';
    // vanishingCornerPatch: no pole, fold or loose corner; sampled, its angle its held facets' worst (none of its thin
    // ones turned), its small ones the ones left out.
    {
      const { y, c } = await run(TESS_MODELS.vanishingCornerPatch);
      assert.equal(c.near, 0, what);
      assert.ok(c.held.n > 0 && c.thin.n > 0 && c.small.n > 0 && c.turned.n === 0, `${what}: ${JSON.stringify(c)}`);
      assert.equal(y.surfaceAngleCheck, CHECK.sampled, what);
      assert.ok(Math.abs(y.maxSurfaceAngleDeviationRadians - c.held.worst) < 1e-4, `${what}: ` +
        `${deg(y.maxSurfaceAngleDeviationRadians)} against ${deg(c.held.worst)}`);
      assert.equal(y.angleExcluded, c.small.n, what);
    }
    // lanternBand5 without the thin tilt bound: thin facets tilted far past the angle but not turned over, not counted;
    // the angle its held facets' worst, none left out.
    {
      const { y, c } = await run(TESS_MODELS.lanternBand5, { thinTilt: 0 });
      assert.ok(c.thin.worst > 2 * c.held.worst && c.thin.worst > 0.26 && c.turned.n === 0,
        `${what}: ${JSON.stringify(c)}`);
      assert.ok(Math.abs(y.maxSurfaceAngleDeviationRadians - c.held.worst) < 1e-4, `${what}: ` +
        `${deg(y.maxSurfaceAngleDeviationRadians)} against ${deg(c.held.worst)}`);
      assert.equal(y.angleExcluded, 0, what);
    }
    // Smooth poles' fans, thinner than the floor (a unit hemisphere bounded by a meridian, its poles (0, 0, +/-1), at
    // a deflection of 1 and an angle of 0.03): judged by distance alone, left out with the small facets; nothing left.
    {
      const { y, c } = await run(meridianHemisphereModel, {}, 1, 0.03);
      assert.ok(c.thin.n + c.turned.n > 0 && c.thinAtPole === c.thin.n + c.turned.n && c.held.n === 0,
        `${what}: ${JSON.stringify(c)}`);
      assert.equal(y.angleExcluded, c.small.n + c.thinAtPole + c.near, what);
      assert.equal(y.surfaceAngleCheck, CHECK.unmeasurable, what);
    }
    // A pleat (pleatAtEdge, its normal reversed across a strip): its facets turned over there, held and thin, left out
    // (by a fold), the face's angle within its limit.
    {
      const { y, c } = await run(pleatAtEdge);
      assert.ok(c.turned.n > 0 && c.held.worst > 0.5 * Math.PI, `${what}: ${JSON.stringify(c)}`);
      assert.ok(y.angleExcluded! > 0, what);
      assert.ok(y.maxSurfaceAngleDeviationRadians < 0.26, `${what}: ${deg(y.maxSurfaceAngleDeviationRadians)}`);
    }
    // A fold-back band (occ8228Fold at 0.1, its floor 0.01): some facets by its folds left out, but thin ones turned
    // right over away from them counted: the face's angle past every held facet's (127 degrees), within the thin
    // turned ones' worst.
    {
      const { y, c } = await run(occ8228Fold, {}, 0.1);
      assert.ok(c.turned.n > 0 && c.turned.worst > c.held.worst, `${what}: ${JSON.stringify(c)}`);
      assert.ok(y.angleExcluded! > 0, what);
      assert.ok(y.maxSurfaceAngleDeviationRadians > c.held.worst + 1e-3 &&
        y.maxSurfaceAngleDeviationRadians <= c.turned.worst + 1e-4,
        `${what}: ${deg(y.maxSurfaceAngleDeviationRadians)}`);
    }
    // albatrosCollinearSide (loose edges): its angle its held facets' worst; more left out than its small ones (loose
    // corners), never more than its small and thin ones.
    {
      const { y, c } = await run(albatrosCollinearSide);
      assert.ok(Math.abs(y.maxSurfaceAngleDeviationRadians - c.held.worst) < 1e-4, `${what}: ` +
        `${deg(y.maxSurfaceAngleDeviationRadians)} against ${deg(c.held.worst)}`);
      assert.ok(y.angleExcluded! > c.small.n && y.angleExcluded! <= c.small.n + c.thin.n + c.turned.n + c.near, what);
    }
  }
});

test('reported: the triangles left out of a face\'s angle the same as cad-oracle\'s judge leaves out of the same mesh '
  + '(the rule shared, its inputs each side\'s own: fans\' ends, distances off the surface, the origin), the output\'s '
  + 'origin the part\'s or far from it (float32 then leaving thin facets uncertain or unresolved), natively and as '
  + 'WebAssembly', { skip }, async () => {
  const builds = [await tessellator(), new KerneTessellator()];
  await builds[1]!.init({ runAs: 'wasm' });
  const mod = await initOracle();
  const cases: [string, () => BrepBuilder, object, number, number][] = [
    ['vanishingCornerPatch', TESS_MODELS.vanishingCornerPatch, {}, 0.01, 0.26],
    ['lanternBand5', TESS_MODELS.lanternBand5, { thinTilt: 0 }, 0.01, 0.26],
    ['meridianHemisphere', meridianHemisphereModel, {}, 1, 0.03],
    ['pleatAtEdge', pleatAtEdge, {}, 0.01, 0.26],
    ['albatrosCollinearSide', albatrosCollinearSide, {}, 0.01, 0.26],
    ['bsplineApexHole', bsplineApexHole, {}, 0.01, 0.26],
  ];
  const origins: ([number, number, number] | undefined)[] = [undefined, [1000, 0, 0], [-3000, 2000, 1000]];
  let uncertain = 0;
  for (const [k, t] of builds.entries())
    for (const [name, make, extra, lin, ang] of cases)
    // (bsplineApexHole's apex fan folds over in float32 far from the origin, the face failed: its own origin only.)
    for (const origin of name === 'bsplineApexHole' ? [undefined] : origins) {
      const data = make().finish();
      const r = await t.tessellate({ format: 'cad-brep', data: new Uint8Array(data.buffer),
        target: TARGETS.manufacturing, linearDeflection: lin, angularDeflection: ang, edges: false, origin, ...extra });
      using o = new Oracle(mod, data.buffer);
      const j = o.judgeMesh(r, lin, ang);
      let left = 0;
      for (const [f, face] of r.faces.entries()) {
        const y = r.reported!.find((x) => x.entityId === face.entityId)!;
        assert.equal(y.angleExcluded, j.angleExcluded[f],
          `${k ? 'wasm' : 'default build'} ${name} #${face.entityId} at ${origin}`);
        left += y.angleExcluded!;
      }
      // (Each case leaves some out: none would make the check empty.)
      assert.ok(left > 0 || name === 'lanternBand5', name);
      uncertain += j.skips.uncertain;
    }
  // (Some thin facets uncertain: the far origins test the rule's rounding bound too.)
  assert.ok(uncertain > 0);
});

test('partSize is cad-geom\'s (Geometry.partSize), to its last bits, natively and as WebAssembly: on every test '
  + 'model, cad-brep\'s, and with surface items, alone and beside a solid', { skip }, async () => {
  const builds = [await tessellator(), new KerneTessellator()];
  await builds[1]!.init({ runAs: 'wasm' });
  const builders: [string, () => BrepBuilder][] = [
    ...Object.entries(TESS_MODELS).map(([n, f]): [string, () => BrepBuilder] => [n, () => (f as () => BrepBuilder)()]),
    ...Object.entries(MODELS).map(([n, f]): [string, () => BrepBuilder] => [`cad-brep ${n}`, f]),
    ['surfaceItems', () => surfaceItems()], ['surfaceItems beside a cube', () => surfaceItems(true)]];
  for (const [name, make] of builders) {
    const data = new Uint8Array(make().finish().buffer);
    using g = await Geometry.open(data);
    // (One definition, compiled into tess-kerne's builds (native, and WebAssembly at -O3 -flto) and cad-geom's module
    // (-Os): their last bits can differ. A definition that differs, as surface items left out, is far past this.)
    const b = g.partSize();
    for (const [k, t] of builds.entries()) {
      const a = t.partSize(data);
      assert.ok(Math.abs(a - b) <= 1e-12 * b, `${name}, ${k ? 'wasm' : 'default build'}: ${a} against ${b}`);
    }
  }
});

test('failedCauses, failedKinds and keptDefects read data, never words: each mesh.causes entry\'s face to its '
  + '"status: cause" (a cause holding "; ", colons, digits and brackets kept whole; none given, said so), each kept '
  + 'face to its defects from the result\'s defects, else mesh.keptDefects; messages alone, whatever they say, read as '
  + 'nothing', () => {
  const causes = coded('info', 'mesh.causes', { causes: [{ face: 1, status: 'noConvergence', cause: 'its meshing '
    + 'stopped by an exception (bad; its cap 5 triangles)', kind: 'exception' }, { face: 30, status: 'singular',
    cause: 'a seam\'s side (u, v) 1 (#2)' }, { face: 7, status: 'invalidModel' }] });
  const words = { ...coded('info', 'occt.printed', { text: 'x', charsLeftOut: 0 }), message: causes.message };
  assert.deepEqual([...failedCauses({ diagnostics: [words, causes] })], [[1, 'noConvergence: its meshing stopped by '
    + 'an exception (bad; its cap 5 triangles)'], [30, 'singular: a seam\'s side (u, v) 1 (#2)'],
  [7, 'invalidModel: cause not given']]);
  assert.equal(failedCauses({ diagnostics: [words] }).size, 0);
  assert.deepEqual([...failedKinds({ diagnostics: [words, causes] })], [[1, 'exception']]);
  assert.equal(failedCauses({ diagnostics: [] }).size, 0);
  const defects = [{ entityId: 4, pastLimits: false, what: '2 triangles turned' }, { entityId: 12, pastLimits: true,
    what: 'at its point cap (a) b' }];
  const kept = coded('warning', 'mesh.keptDefects', { defects });
  const want = [[4, '2 triangles turned'], [12, 'at its point cap (a) b']];
  assert.deepEqual([...keptDefects({ diagnostics: [kept] })], want);
  assert.deepEqual([...keptDefects({ diagnostics: [], defects })], want);
  // (The result's own defects first: a diagnostic's copy may be another backend's after composition.)
  assert.deepEqual([...keptDefects({ diagnostics: [kept], defects: [defects[0]!] })], [want[0]]);
  assert.equal(keptDefects({ diagnostics: [{ ...coded('warning', 'occt.printed', { text: 'x', charsLeftOut: 0 }),
    message: kept.message }] }).size, 0);
});

test('progress: each face as it starts, throttled to one report per 100 ms; a real part reports its faces', { skip },
  async () => {
    // The reporter's rate, by a clock of its own: of reports at 0, 50, 99, 100, 150 and 250 ms, those at 0, 100, 250.
    let clock = 0;
    const got: TessellationProgress[] = [];
    const report = progressReporter((p) => got.push(p), 100, () => clock);
    for (const [t, row] of [[0, 0], [50, 1], [99, 2], [100, 3], [150, 4], [250, 5]] as const) {
      clock = t;
      report(3, row + 10, row, 0, row, 6);
    }
    assert.deepEqual(got.map((p) => p.row), [0, 3, 5]);
    assert.equal(got[1]!.message, 'face #13 (row 3), first pass, 3 of 6 faces done');
    assert.deepEqual({ ...got[2], message: undefined }, { message: undefined, phase: 'meshing', faceId: 15, row: 5,
      round: 0, facesDone: 5, facesTotal: 6 });
    report(3, 0, 7, 2, 1, 4);
    clock = 400;
    report(3, 0, 7, 2, 1, 4);
    assert.equal(got.at(-1)!.message, 'a face with no id (row 7), split round 2, 1 of 4 faces done');
    clock = 600;
    report(1, 0, -1, 0, 5, 40);
    assert.deepEqual(got.at(-1), { message: 'sampling edges: an edge, 5 of 40 edges and uses done', phase: 'edges',
      round: 0, edgesDone: 5, edgesTotal: 40 });
    clock = 800;
    report(1, 21, 3, 0, 30, 40);
    assert.deepEqual(got.at(-1), { message: 'sampling edges: a use on face #21 (row 3), 30 of 40 edges and uses done',
      phase: 'edges', faceId: 21, row: 3, round: 0, edgesDone: 30, edgesTotal: 40 });
    // The deviation check after the rounds (part.h's PartProgress::deviation), its face and the faces checked so far.
    clock = 1000;
    report(5, 21, 3, 2, 3, 6);
    assert.deepEqual(got.at(-1), { message: 'checking meshes\' deviation: face #21 (row 3), 3 of 6 faces done',
      phase: 'deviation', faceId: 21, row: 3, round: 2, facesDone: 3, facesTotal: 6 });
    // (The other phases: splitting, its spans; criteria and surfaces, by face.)
    clock = 1200;
    report(4, 0, -1, 1, 0, 57);
    assert.deepEqual(got.at(-1), { message: 'split round 1: splitting 57 edge spans', phase: 'splitting', round: 1,
      spans: 57 });
    clock = 1400;
    report(2, 21, 3, 0, 2, 6);
    assert.deepEqual(got.at(-1), { message: 'criteria: face #21 (row 3), 2 of 6 done', phase: 'criteria', faceId: 21,
      row: 3, round: 0, facesDone: 2, facesTotal: 6 });
    clock = 1600;
    report(0, 21, 3, 0, 1, 6);
    assert.equal(got.at(-1)!.phase, 'surfaces');
    // Across a real part (the cube's 6 faces, quick: the first report only), its first phase on its first face.
    const t = await tessellator();
    const seen: TessellationProgress[] = [];
    const r = await t.tessellate(req('cube'), (p) => seen.push(p));
    assert.ok(r.indices.length > 0);
    assert.ok(seen.length >= 1);
    assert.deepEqual([seen[0]!.phase, seen[0]!.row, seen[0]!.facesDone, seen[0]!.facesTotal], ['surfaces', 0, 0, 6]);
    assert.equal(seen[0]!.faceId, r.faces[0]!.entityId);
  });

test('the origin subtracted in double precision; without edges, none', { skip }, async () => {
  const t = await tessellator();
  const a = await t.tessellate(req('cube'));
  const b = await t.tessellate(req('cube', { origin: [0.5, -1, 2], edges: false }));
  assert.equal(b.edges, undefined);
  assert.deepEqual(b.origin, [0.5, -1, 2]);
  assert.equal(a.positions.length, b.positions.length);
  const o = [0.5, -1, 2];
  for (let i = 0; i < a.positions.length; i++) {
    assert.ok(Math.abs(b.positions[i]! - (a.positions[i]! - o[i % 3]!)) <= 1e-6, `coordinate ${i}`);
  }
});

test('the same part gives the same bytes: twice in one instance, and in a fresh one', { skip }, async () => {
  const t = await tessellator(), u = await tessellator();
  for (const name of ['cube', 'seamCylinder', 'spheres'] as const) {
    const a = bytes(await t.tessellate(req(name))), b = bytes(await t.tessellate(req(name)));
    const c = bytes(await u.tessellate(req(name)));
    assert.equal(a, b, name);
    assert.equal(a, c, name);
  }
});

test('bytes that aren\'t a model: an error, no triangles, the part failed as notModel in result.kerne', { skip },
  async () => {
  const t = await tessellator();
  const r = await t.tessellate({ ...req('cube'), data: new Uint8Array(64) });
  assert.equal(r.indices.length, 0);
  assert.deepEqual(r.diagnostics.map((x) => [x.severity, x.code, x.data]), [['error', 'mesh.partFailed',
    { backend: 'tess-kerne', kind: 'notModel', reason: 'not a cad-brep model' }]]);
  assert.deepEqual(r.kerne!.failedPart, { kind: 'notModel', reason: 'not a cad-brep model' });
  assert.deepEqual(r.kerne!.failedFaces, []);
});

test('a loop against its face\'s sense (a projected seam use\'s side contradicting it): meshed, reported with its id',
  { skip }, async () => {
  const t = await tessellator();
  const run = async (model: { finish(): BrepData }) => t.tessellate({ ...req('cube'),
    data: new Uint8Array(model.finish().buffer) });
  const flipped = await run(seamFlipped());
  assert.ok(flipped.indices.length > 0);
  // (By id: the fixture's face's, the builder's.)
  assert.deepEqual(flipped.kerne!.againstSense, [seamFlipped().finish().face.id[0]],
    JSON.stringify(flipped.diagnostics));
  const valid = await run(seamByInversion());
  assert.deepEqual(valid.kerne!.againstSense, []);
});

test('uses traced sample by sample: a local step that fell back on the global search said, with its edge and why',
  { skip }, async () => {
  // uFoldFar, projection off: its loop's middle 3 mm off its arm, past the tolerance and the spacing, so the samples
  // after its vertex fall back; uFold's 0.07 stays local, nothing said.
  const t = new KerneTessellator();
  await t.init({ projectMissingPcurves: false });
  const said = async (model: { finish(): { buffer: ArrayBuffer } }) => {
    const r = await t.tessellate({ ...req('cube'), data: new Uint8Array(model.finish().buffer), linearDeflection: 0.1,
      angularDeflection: 0.26 });
    return r.kerne!;
  };
  assert.deepEqual((await said(uFold())).traceFallbacks, []);
  const k = await said(uFold(-3));
  // (Each with its edge, parameter, distance and kind: the local foot farther from the surface than the sample
  // before, the global search's foot then past the tolerance; some samples traced locally before it.)
  assert.ok(k.traceFallbacks!.length > 0);
  for (const x of k.traceFallbacks!) assert.ok(x.kind === 'footFarther' && x.distance > 0.1, JSON.stringify(x));
  assert.ok(k.traced!.local > 0 && k.traced!.global >= k.traceFallbacks!.length, JSON.stringify(k.traced));
});

test('uses without p-curves counted by how they were sampled, said where one was made past 0.05 x the deflection',
  { skip }, async () => {
  const t = await tessellator();
  const counts = async (l: number) => {
    const r = await t.tessellate({ ...req('cube'), data: new Uint8Array(affineFeetOff().finish().buffer),
      linearDeflection: l, angularDeflection: 0.26 });
    const { within, past, byInversion } = r.kerne!.projections;
    return [within + past + byInversion, within, past, byInversion];
  };
  // At 0.05 every use within 2.5e-3 of its feet (the side 1.5e-3 to 2.1e-3 off): none past it; at 1e-3 the side's
  // two uses (its curve off the surface past 5e-5) made near their feet past that, none by inversion.
  const w = await counts(0.05);
  assert.deepEqual([w[2], w[3]], [0, 0]);
  const c = await counts(1e-3);
  assert.equal(c[0], c[1]! + c[2]! + c[3]!);
  assert.equal(c[2], 2);
  assert.equal(c[3], 0);
});

test('faces whose uses were fitted again at their edges\' tolerance (EdgeMesh::loosen), said', { skip }, async () => {
  const t = await tessellator();
  const r = await t.tessellate({ ...req('cube'), data: new Uint8Array(spikeCut().finish().buffer),
    linearDeflection: 0.1, angularDeflection: 7.5 * Math.PI / 180 });
  assert.deepEqual(r.kerne!.loosened, [18168]);
});

test('init({countInsertions}): the points inserted by what queued them in result.kerne; the mesh the same; off by '
  + 'default',
  { skip }, async () => {
    const run = async (on: boolean | undefined, data: Uint8Array) => {
      const t = new KerneTessellator();
      await t.init(on === undefined ? {} : { countInsertions: on });
      return t.tessellate({ ...req('cube'), data, edges: false });
    };
    const counts = (r: TessellationResult) => {
      const d = r.kerne!.inserted;
      if (!d) return undefined;
      assert.deepEqual(Object.keys(d), INSERTED_KINDS);
      return new Map(Object.entries(d));
    };
    // Independently: a face's vertices off its boundary in its triangles (no seam, pole or split boundary on these).
    const interior = (r: TessellationResult) => {
      let n = 0;
      for (const f of r.faces) {
        const used = new Set<number>(), side = new Map<string, number>();
        for (let k = f.start; k < f.start + f.count; k += 3) {
          for (let c = 0; c < 3; c++) {
            const a = r.indices[k + c]!, b = r.indices[k + (c + 1) % 3]!;
            used.add(a);
            const key = a < b ? `${a},${b}` : `${b},${a}`;
            side.set(key, (side.get(key) ?? 0) + 1);
          }
        }
        const boundary = new Set([...side].filter(([, m]) => m === 1).flatMap(([k]) => k.split(',').map(Number)));
        n += [...used].filter((v) => !boundary.has(v)).length;
      }
      return n;
    };
    const sum = (c: Map<string, number>) => [...c.values()].reduce((a, b) => a + b, 0);
    for (const [name, data] of [['bumpPatch', bumpPatch()], ['knotAtEnd', knotAtEnd()]] as const) {
      const bytesOf = new Uint8Array(data.finish().buffer);
      const on = await run(true, bytesOf), off = await run(false, bytesOf), dflt = await run(undefined, bytesOf);
      const c = counts(on);
      assert.ok(c, name);
      assert.equal(sum(c), interior(on), name);
      assert.ok(sum(c) > 0, name);
      // (A B-spline has no closed form.)
      assert.equal(c.get('deviation in closed form'), 0, name);
      assert.equal(counts(off), undefined), assert.equal(counts(dflt), undefined);
      assert.equal(bytes(on), bytes(off), name);
    }
    // A sphere's deviation is in closed form: some by it, none sampled or bounded.
    const sp = counts(await run(true, new Uint8Array(MODELS.spheres().finish().buffer)))!;
    assert.ok(sp.get('deviation in closed form')! > 0);
    assert.equal(sp.get('deviation sampled'), 0), assert.equal(sp.get('deviation bounded'), 0);
  });

test('init({countExpected}): each meshed face\'s triangles as its size metric expects them beside its mesh\'s, 3 '
  + 'numbers a face; the same mesh; nothing without it', { skip }, async () => {
  const run = async (countExpected: boolean) => {
    const t = new KerneTessellator();
    await t.init({ countExpected });
    const r = await t.tessellate(req('spheres'));
    return { r, said: r.kerne!.expected };
  };
  const on = await run(true), off = await run(false);
  assert.equal(off.said, undefined);
  const rows = on.said!;
  assert.equal(rows.length, 3 * on.r.faces.length);
  // (In the faces' order; the fixture's faces have no ids.)
  for (let k = 0; k < rows.length; k += 3) {
    assert.ok(rows[k + 1]! > 0);
    assert.equal(rows[k + 2], on.r.faces[k / 3]!.count / 3);
  }
  assert.deepEqual([...on.r.indices], [...off.r.indices]);
  // Faces failed at their point cap still there, with 0 meshed.
  const t = new KerneTessellator();
  await t.init({ countExpected: true, maxPointsPerFace: 50, keepDefects: false });
  const capped = await t.tessellate(req('spheres'));
  const failed = capped.kerne!.failedFaces;
  assert.ok(failed.length > 0 && failed.every((x) => x.kind === 'capped'), JSON.stringify(failed));
  const cappedRows = capped.kerne!.expected!;
  assert.equal(cappedRows.length, rows.length);
  for (let k = 0; k < cappedRows.length; k += 3) assert.ok(cappedRows[k + 1]! > 0);
  assert.ok(cappedRows.some((x, k) => k % 3 === 2 && x === 0));
});

test('a face bounded by holes only (sphereBelt\'s belt between two circles) said in an info diagnostic, meshed as '
  + 'its surface less them; none on a cube', { skip }, async () => {
  const t = new KerneTessellator();
  await t.init();
  const said = async (data: Uint8Array) => (await t.tessellate({ ...req('cube'), data })).kerne!.holesOnly;
  const belt = await said(new Uint8Array(TESS_MODELS.sphereBelt().finish().buffer));
  assert.equal(belt?.length, 1);
  assert.deepEqual(await said(new Uint8Array(MODELS.cube().finish().buffer)), []);
});

test('two winding loops no line crosses once each (segmentWavy) cut along an iso-line\'s span, said in an info '
  + 'diagnostic with no disagreement; none on a cube', { skip }, async () => {
  const t = new KerneTessellator();
  await t.init();
  const model = TESS_MODELS.segmentWavy().finish(), id = model.face.id[0]!;
  const r = await t.tessellate({ ...req('cube'), data: new Uint8Array(model.buffer), linearDeflection: 0.05 });
  assert.equal(failedCauses(r).size, 0);
  assert.deepEqual(r.kerne!.segmentCut, [id]);
  assert.deepEqual(r.kerne!.cutDisagreements, [0]);
  const said = r.diagnostics.find((d) => hasCode(d, 'kerne.segmentCut'));
  assert.ok(said && hasCode(said, 'kerne.segmentCut'));
  assert.deepEqual(said.data, { faces: [id], disagreements: [0] });
  const cube = await t.tessellate({ ...req('cube'), data: new Uint8Array(MODELS.cube().finish().buffer) });
  assert.deepEqual(cube.kerne!.segmentCut, []);
});

test('an apex\'s fan consistent along its chain: bsplineApexHole meshed by default (failFoldedFans on), '
  + 'its triangles at the apex manifold', { skip }, async () => {
  // (bsplineApexHole at 1e-3 mm and 0.1 rad: its apex's fan folded, 2 edges used twice the same way welded; either
  // its far ends' corners left out or its triangles each against the mesher's use of their ring segment mends it.)
  const t = new KerneTessellator();
  await t.init({ checkDeviation: false });
  const r = await t.tessellate({ ...req('cube'), data: new Uint8Array(bsplineApexHole().finish().buffer),
    linearDeflection: 1e-3, angularDeflection: 0.1 });
  assert.equal(failedCauses(r).size, 0);
  const key = (i: number) => [0, 1, 2].map((c) => r.positions[3 * i + c]).join(',');
  const used = new Map<string, number>();
  for (let k = 0; k < r.indices.length; k += 3) for (let i = 0; i < 3; i++) {
    const e = key(r.indices[k + i]!) + '>' + key(r.indices[k + (i + 1) % 3]!);
    used.set(e, (used.get(e) ?? 0) + 1);
  }
  assert.ok(r.indices.length > 0);
  assert.deepEqual([...used].filter(([, n]) => n > 1), []);
});

test('bsplineApexHole, its hole within its tolerance of the apex, meshes manifold with both rules against folds off '
  + '(its ring cut exactly into every edge: no fan to fold); failFoldedFans changes nothing', { skip }, async () => {
  // (At 1e-3 mm and 0.1 rad its ring's reach is under the part's tolerance: cut where its crossings are, the fan
  // stays on its side of the ring.)
  const data = new Uint8Array(bsplineApexHole().finish().buffer);
  const run = async (failFoldedFans?: boolean) => {
    const t = new KerneTessellator();
    await t.init({ checkDeviation: false, consistentFans: false, apexCorners: false,
      ...(failFoldedFans === undefined ? {} : { failFoldedFans }) });
    return t.tessellate({ ...req('cube'), data, linearDeflection: 1e-3, angularDeflection: 0.1 });
  };
  for (const r of [await run(), await run(false)]) {
    assert.equal(failedCauses(r).size, 0);
    assert.ok(r.indices.length > 0);
    const key = (i: number) => [0, 1, 2].map((c) => r.positions[3 * i + c]).join(',');
    const used = new Map<string, number>();
    for (let k = 0; k < r.indices.length; k += 3) for (let i = 0; i < 3; i++) {
      const e = key(r.indices[k + i]!) + '>' + key(r.indices[k + (i + 1) % 3]!);
      used.set(e, (used.get(e) ?? 0) + 1);
    }
    assert.deepEqual([...used].filter(([, n]) => n > 1), []);
  }
});

test('a pole whose row reaches as far as its ring gets no fan: poleRowFan meshed, whatever '
  + 'consistentFans and apexCorners', { skip }, async () => {
  // (poleRowFan at medium: VW #2452's #298974, its pole a row 0.12 long, its ring's reach 0.11: folded with a fan.)
  const data = new Uint8Array(poleRowFan().finish().buffer);
  for (const fans of [{}, { consistentFans: false, apexCorners: false }] as Record<string, boolean>[]) {
    const t = new KerneTessellator();
    await t.init(fans);
    const r = await t.tessellate({ ...req('cube'), data, linearDeflection: 0.1,
      angularDeflection: 15 * Math.PI / 180 });
    assert.equal(failedCauses(r).size, 0);
    assert.ok(r.indices.length > 0);
  }
});

test('init({capFloor, capMultiple, capCeiling}): a face past max(floor, multiple x its expected triangles) fails, '
  + 'its cap and expected count in the cause; by the defaults it meshes', { skip }, async () => {
  // (bumpPatch at 1e-3 mm meshes some 33,000 triangles against about 4,500 expected.)
  const data = new Uint8Array(bumpPatch().finish().buffer);
  const run = async (opts: { capFloor?: number; capMultiple?: number; capCeiling?: number }) => {
    const t = new KerneTessellator();
    await t.init({ ...opts, keepDefects: false });
    return t.tessellate({ ...req('cube'), data, linearDeflection: 1e-3, angularDeflection: 0.26 });
  };
  const tight = failedCauses(await run({ capFloor: 1000, capMultiple: 1 }));
  assert.equal(tight.size, 1);
  assert.match([...tight.values()][0]!,
    /^noConvergence: refinement stopped at its point cap, \d+ triangles \(its cap \d+: \d+ expected\)$/);
  assert.equal(failedCauses(await run({})).size, 0);
  assert.equal(failedCauses(await run({ capFloor: 1000, capMultiple: 1, capCeiling: 500 })).size, 1);
});

test('reported: each meshed face\'s worst distance and angle, how each is known, and its point cap count, as its '
  + 'triage record takes them; its turned triangles as the record measures them', { skip }, async () => {
  // (Ids of the test's own for the fixtures' faces: records are by id.)
  const withIds = (d: BrepData) => {
    d.face.id.forEach((_, k) => { d.face.id[k] = 100 + k; });
    return d;
  };
  // torusOuterHalf at a cap of 4 points: kept, its triangles past the deflection and some turned.
  const torus = withIds(torusOuterHalf().finish());
  const t = new KerneTessellator();
  await t.init({ maxPointsPerFace: 4, failCapped: false });
  const tr = { ...req('cube'), data: new Uint8Array(torus.buffer), linearDeflection: 0.1 };
  const r = await t.tessellate(tr);
  const [x] = r.reported!;
  // Past its deflection, so sampled: at least the kept defect's measured worst ("at least k x the larger of d and
  // tol": its deviation over d); some triangles turned, so its angle at least a right angle.
  const def = r.defects![0]!;
  assert.equal(x!.deflectionCheck, CHECK.sampled);
  assert.ok(x!.maxSurfaceDeflectionMillimeters / 0.1 >= def.deviation! - 1e-3,
    `${x!.maxSurfaceDeflectionMillimeters} ${def.what}`);
  assert.ok(def.turned! > 0);
  assert.equal(x!.surfaceAngleCheck, CHECK.sampled);
  assert.ok(x!.maxSurfaceAngleDeviationRadians > Math.PI / 2, `${x!.maxSurfaceAngleDeviationRadians}`);
  // (Its faces' records alone: its edges, which it doesn't bound, would need a mesh judge, which this thread has none
  // of.)
  const rec = faceRecords(tr, r, torus, { edges: false });
  assert.equal(rec.turned[0], def.turned, def.what);
  assert.equal(rec.deflectionCheck[0], CHECK.sampled);
  // An edge off its face's surface (0.5 mm): sampled, at least its distance.
  const bulge = withIds(TESS_MODELS.edgeBulge().finish());
  const u = await tessellator();
  const b = (await u.tessellate({ ...req('cube'), data: new Uint8Array(bulge.buffer), linearDeflection: 0.01 }))
    .reported![0]!;
  assert.equal(b.deflectionCheck, CHECK.sampled);
  assert.ok(b.maxSurfaceDeflectionMillimeters >= 0.5 - 1e-6, `${b.maxSurfaceDeflectionMillimeters}`);
  // The same at a deflection of 1 mm, the bulge within it: bounded, the plane's own bound 0 and its corners' distance
  // off it, so the most any of the mesh's points stands off z = 0.
  const within = await u.tessellate({ ...req('cube'), data: new Uint8Array(bulge.buffer), linearDeflection: 1 });
  let high = 0;
  for (let v = 0; v < within.positions.length / 3; v++)
    high = Math.max(high, Math.abs(within.positions[3 * v + 2]! + (within.origin?.[2] ?? 0)));
  const w = within.reported![0]!;
  assert.equal(w.deflectionCheck, CHECK.bounded);
  assert.ok(high > 0.4 && Math.abs(w.maxSurfaceDeflectionMillimeters - high) < 1e-5,
    `${w.maxSurfaceDeflectionMillimeters} ${high}`);
  // A plane's vertex 3 off it (liftedVertex): its facets there tilted, the angle exact on a plane, the most any
  // facet of the mesh turns from the plane's normal (its sense the face's), whatever the vertex's tolerance.
  for (const vertexTolerance of [NaN, 3.01]) {
    const d = withIds(TESS_MODELS.liftedVertex().finish());
    d.vertex.tolerance[0] = vertexTolerance;
    const l = await u.tessellate({ ...req('cube'), data: new Uint8Array(d.buffer) });
    const y = l.reported![0]!;
    const sense = d.face.sameSense[0] ? 1 : -1, n = planeNormal(d, 0).map((c) => sense * c);
    assert.equal(y.surfaceAngleCheck, CHECK.measured);
    assert.ok(Math.abs(y.maxSurfaceAngleDeviationRadians - worstFacetAngle(l, () => n)) < 1e-5,
      `${y.maxSurfaceAngleDeviationRadians} ${worstFacetAngle(l, () => n)}`);
    assert.ok(y.maxSurfaceAngleDeviationRadians > 0.26);
  }
  // The cube's planes: exact, 0, each face's count its first meshing's (no split rounds on planes).
  const cube = await u.tessellate(req('cube'));
  const counts = u.expectedCounts(req('cube'));
  assert.equal(cube.reported!.length, 6);
  for (const y of cube.reported!) {
    assert.deepEqual([y.deflectionCheck, y.surfaceAngleCheck], [CHECK.measured, CHECK.measured]);
    assert.ok(y.expected > 0);
    assert.equal(y.expected, counts.get(y.entityId));
  }
});


test('edges at the request\'s edges\' angle (edgeAngle: half the faces\' when absent), faces at the faces\'',
  { skip }, async () => {
    const t = await tessellator();
    // (seamCylinder, radius 2, at 1 mm: its circles' chords set by the angle alone.)
    const seg = async (o: object) => {
      const r = await t.tessellate(req('seamCylinder', { linearDeflection: 1, ...o }));
      // (Its edges have no ids: the longest polyline is a circle's.)
      return { circle: Math.max(...(r.edges ?? []).map((e) => e.count - 1)), tris: r.indices.length / 3 };
    };
    const half = await seg({ angularDeflection: 0.5 });
    assert.deepEqual(await seg({ angularDeflection: 0.5, edgeAngularDeflection: 0.25 }), half);
    // A finer edges' angle alone: more chords on the circles; a coarser one, fewer.
    const fine = await seg({ angularDeflection: 0.5, edgeAngularDeflection: 0.1 });
    const coarse = await seg({ angularDeflection: 0.5, edgeAngularDeflection: 0.5 });
    assert.ok(fine.circle > half.circle && half.circle > coarse.circle,
      `${coarse.circle} ${half.circle} ${fine.circle}`);
    // Where the angle alone sets them, at least 2 pi / the angle chords, at most a tenth more (edges.cpp's spare).
    assert.ok(fine.circle >= 2 * Math.PI / 0.1 && fine.circle <= 2 * Math.PI / (0.9 * 0.1) + 1, `${fine.circle}`);
  });

test('expectedCounts with the edges\' angle: a boundary sampled finer than the face\'s metric counted, a triangle a '
  + 'sample past it, none taken off for one coarser; the meshes within 2 x of their counts; a face\'s count the same '
  + 'for its (u, v) skewed', { skip }, async () => {
  const t = await tessellator();
  // (seamCylinder, radius 2, faces' angle 0.5: at 1 mm its metric wants a few triangles, its circles' chords set by
  // the edges' angle alone.)
  const run = async (linearDeflection: number, edgeAngularDeflection: number) => {
    const r = req('seamCylinder', { linearDeflection, angularDeflection: 0.5, edgeAngularDeflection });
    const res = await t.tessellate(r);
    return { tris: res.indices.length / 3, circle: Math.max(...(res.edges ?? []).map((e) => e.count - 1)),
      expected: [...t.expectedCounts(r).values()][0]! };
  };
  // (run's faces' angle 0.5; at 0.1, the face's metric finer than its edges at 0.5: a boundary coarser than the
  // metric takes nothing off, the count the same as with its edges at the metric's spacing, within the polygon's
  // shape.)
  const at = async (angularDeflection: number, edgeAngularDeflection: number) => [...t.expectedCounts(
    req('seamCylinder', { linearDeflection: 1, angularDeflection, edgeAngularDeflection })).values()][0]!;
  const matched = await at(0.1, 0.1), sparse = await at(0.1, 0.5);
  assert.ok(sparse >= 0.9 * matched && sparse <= 1.1 * matched, `${matched} ${sparse}`);
  const coarse = await run(1, 0.5), fine = await run(1, 0.1);
  // Its two circles' chords nearly all past the metric's: counted.
  assert.ok(fine.expected >= 0.9 * 2 * fine.circle, `${fine.expected} ${fine.circle}`);
  assert.ok(fine.expected > 3 * coarse.expected, `${coarse.expected} ${fine.expected}`);
  for (const [d, a] of [[1, 0.5], [1, 0.1], [0.01, 0.5], [0.01, 0.1], [0.01, 0.03]] as const) {
    const x = await run(d, a);
    assert.ok(x.tris <= 2 * x.expected && x.tris >= 0.5 * x.expected, `${d} ${a}: ${x.tris} ${x.expected}`);
  }
  // One quarter disc on a flat patch parameterized two ways, its (u, v) skewed (its sides diagonal there, its metric
  // with a cross term) or not, its arc sampled finer than a longest edge of 0.4 mm: the same count, the boundary's
  // length in the metric being the same in 3D.
  const quarter = async (name: 'quarterDiscSkew' | 'quarterDiscStraight') => {
    const d = TESS_MODELS[name]().finish();
    d.face.id[0] = 7;
    const data = new Uint8Array(d.buffer);
    return [...t.expectedCounts({ data, linearDeflection: 0.1, angularDeflection: 0.26, edgeAngularDeflection: 0.03,
      maxEdge: 0.4 / t.partSize(data) }).values()][0]!;
  };
  const skewed = await quarter('quarterDiscSkew'), straight = await quarter('quarterDiscStraight');
  assert.ok(Math.abs(skewed - straight) < 3e-3 * straight, `${skewed} ${straight}`);
});

const B24383 = path.join(import.meta.dirname, '../../../test_corpus/third_party/gkv311-opencascade-dataset/step/'
  + 'bug24383_224013.stp');
test('init({thinTilt}): bug24383 #11\'s small tori, their thin triangles\' facets tilting past the angle, a few '
  + 'percent over their areas unbounded (0), under 2% and two thirds of that by default (twice the angle), within '
  + 'half a percent at the angle (1)', { timeout: 600_000,
  skip: skip || (!fs.existsSync(B24383) ? 'corpus not pulled' : false) }, async () => {
  const { importStep } = await import('../../step-import/src/index.ts');
  const { init: initOracle, Oracle } = await import('../../cad-oracle/src/index.ts');
  const { scene } = await importStep(new Uint8Array(fs.readFileSync(B24383)));
  const p = scene.parts.find((q) => q.sources[0]?.id === 11 && q.brep)!;
  const d = openBrep(p.brep!.model.buffer), rq = { format: 'cad-brep' as const, target: TARGETS.rendering,
    data: new Uint8Array(p.brep!.model.buffer), origin: p.origin, linearDeflection: 0.1,
    angularDeflection: 15 * Math.PI / 180 };
  using o = new Oracle(await initOracle(), p.brep!.model.buffer);
  const exact = (id: number) => o.face(Array.from(d.face.id).indexOf(id)).area.value;
  const off = new KerneTessellator(), one = new KerneTessellator(), dflt = new KerneTessellator();
  // (At the angle with a floor of its own: under the default budget the tori, about 200 triangles, double under the
  // bound at k = 1 and are meshed without it; the floor keeps the bound on them.)
  await off.init({ thinTilt: 0 }), await one.init({ thinTilt: 1, thinTiltBudgetFloor: 10_000 }), await dflt.init();
  const a = areas(await off.tessellate(rq)), b = areas(await one.tessellate(rq)), c = areas(await dflt.tessellate(rq));
  for (const id of [11519, 11258]) {
    const unbounded = a.get(id)! / exact(id) - 1, atAngle = b.get(id)! / exact(id) - 1;
    const byDefault = c.get(id)! / exact(id) - 1;
    assert.ok(unbounded > 0.03, `#${id} unbounded: ${unbounded}`);
    assert.ok(byDefault > 0 && byDefault < 0.02 && byDefault < unbounded / 1.5, `#${id} by default: ${byDefault}`);
    assert.ok(Math.abs(atAngle) <= 0.005, `#${id} at the angle: ${atAngle}`);
  }
});

test('init({thinTiltBudget}): sitStandStretched, refining under the thin tilt bound past twice its triangles without '
  + 'it, meshed as unbounded and said in kerne.thinTiltDropped with both counts (each build); smallTorusPatch, within '
  + 'the budget, keeps the bound; unbounded or with no budget, nothing said; wgehaeuseTorusKept dropped past 1.5 '
  + 'times, kept at 2', { timeout: 600_000, skip }, async () => {
  const rq = (name: 'sitStandStretched' | 'smallTorusPatch') => ({ ...req('cube'),
    data: new Uint8Array(TESS_MODELS[name]().finish().buffer), linearDeflection: 0.1,
    angularDeflection: 15 * Math.PI / 180, edgeAngularDeflection: 7.5 * Math.PI / 180 });
  const run = async (options: KerneInitOptions, name: 'sitStandStretched' | 'smallTorusPatch') => {
    const t = new KerneTessellator();
    await t.init(options);
    return t.tessellate(rq(name));
  };
  const unbounded = await run({ thinTilt: 0 }, 'sitStandStretched');
  assert.ok(!unbounded.diagnostics.some((x) => hasCode(x, 'kerne.thinTiltDropped')));
  assert.equal(unbounded.kerne!.thinTiltDropped, undefined);
  for (const runAs of ['wasm', undefined] as const) {
    const r = await run(runAs ? { runAs } : {}, 'sitStandStretched');
    const face = r.faces[0]!.entityId!;
    const said = r.diagnostics.filter((x) => hasCode(x, 'kerne.thinTiltDropped'));
    assert.equal(said.length, 1);
    assert.equal(said[0]!.severity, 'info');
    const [f] = (said[0]!.data as { faces: { face: number; bounded: number; unbounded: number; restored: boolean }[] })
      .faces;
    assert.equal(f!.restored, false);
    assert.equal(f!.face, face);
    assert.ok(f!.unbounded > 0 && f!.bounded > 2 * f!.unbounded, JSON.stringify(f));
    assert.deepEqual(r.kerne!.thinTiltDropped, [{ entityId: face, bounded: f!.bounded, unbounded: f!.unbounded,
      restored: false }]);
    // (Its mesh the unbounded one.)
    assert.deepEqual(r.indices, unbounded.indices);
    assert.deepEqual(r.positions, unbounded.positions);
  }
  for (const options of [{}, { thinTiltBudget: 0 }]) {
    const r = await run(options, 'smallTorusPatch');
    assert.ok(!r.diagnostics.some((x) => hasCode(x, 'kerne.thinTiltDropped')));
    assert.equal(r.kerne!.thinTiltDropped, undefined);
  }
  const bounded = await run({}, 'smallTorusPatch'), none = await run({ thinTiltBudget: 0 }, 'smallTorusPatch');
  assert.deepEqual(bounded.indices, none.indices);
  assert.deepEqual(bounded.positions, none.positions);
  // (wgehaeuseTorusKept at d 0.05 and 7.5 degrees: 16,456 triangles under the bound against 9,610 without, within
  // twice, so kept by default and with no budget; past 1.5 times, dropped.)
  const torus = async (thinTiltBudget?: number) => {
    const t = new KerneTessellator();
    await t.init(thinTiltBudget === undefined ? {} : { thinTiltBudget });
    return t.tessellate({ ...req('cube'), data: new Uint8Array(TESS_MODELS.wgehaeuseTorusKept().finish().buffer),
      linearDeflection: 0.05, angularDeflection: 7.5 * Math.PI / 180, edgeAngularDeflection: 3.75 * Math.PI / 180 });
  };
  for (const b of [undefined, 0]) assert.equal((await torus(b)).kerne!.thinTiltDropped, undefined);
  const tight = (await torus(1.5)).kerne!.thinTiltDropped!;
  assert.equal(tight.length, 1);
  assert.ok(tight[0]!.bounded > 1.5 * tight[0]!.unbounded && tight[0]!.bounded < 2 * tight[0]!.unbounded,
    JSON.stringify(tight));
});

test('init({thinTiltRestore}): raceCarRestored, its bound dropped and the face still over its patch without it after '
  + 'the rounds, given the bound back and said restored in kerne.thinTiltDropped (each build), its mesh as with no '
  + 'budget nearly; at 0, left without it, said not restored', { timeout: 600_000, skip }, async () => {
  const run = async (options: KerneInitOptions) => {
    const t = new KerneTessellator();
    await t.init(options);
    return t.tessellate({ ...req('cube'), data: new Uint8Array(TESS_MODELS.raceCarRestored().finish().buffer),
      linearDeflection: 0.1, angularDeflection: 15 * Math.PI / 180, edgeAngularDeflection: 7.5 * Math.PI / 180 });
  };
  const said = (r: TessellationResult) => {
    const d = r.diagnostics.filter((x) => hasCode(x, 'kerne.thinTiltDropped'));
    assert.equal(d.length, 1);
    return (d[0]!.data as { faces: { face: number; bounded: number; unbounded: number; restored: boolean }[] }).faces;
  };
  const none = await run({ thinTiltBudget: 0 });
  assert.ok(!none.diagnostics.some((x) => hasCode(x, 'kerne.thinTiltDropped')));
  for (const runAs of ['wasm', undefined] as const) {
    const r = await run(runAs ? { runAs } : {}), left = await run(runAs ? { runAs, thinTiltRestore: 0 } : {
      thinTiltRestore: 0 });
    const [f] = said(r), [g] = said(left);
    assert.equal(f!.restored, true);
    assert.equal(g!.restored, false);
    assert.ok(f!.bounded > 2 * f!.unbounded, JSON.stringify(f));
    assert.deepEqual(r.kerne!.thinTiltDropped, [{ entityId: f!.face, bounded: f!.bounded, unbounded: f!.unbounded,
      restored: true }]);
    // (Its count back near the bounded mesh's, not the unbounded one's: the face's own 3,438, 3,718 and 1,088.)
    const n = r.indices.length / 3, m = none.indices.length / 3, l = left.indices.length / 3;
    assert.ok(n > 2 * l && Math.abs(n / m - 1) < 0.2, `${n} ${m} ${l}`);
  }
});

test('a request\'s thinTilt takes init\'s place for that request (a target\'s: rendering 0, the others 2): '
  + 'smallTorusPatch, whose thin facets the bound refines', { timeout: 120_000, skip }, async () => {
  const rq = (thinTilt?: number) => ({ ...req('cube'),
    data: new Uint8Array(TESS_MODELS.smallTorusPatch().finish().buffer), linearDeflection: 0.1,
    angularDeflection: 15 * Math.PI / 180, edgeAngularDeflection: 7.5 * Math.PI / 180,
    ...(thinTilt === undefined ? {} : { thinTilt }) });
  const bounded = new KerneTessellator(), unbounded = new KerneTessellator();
  await bounded.init();
  await unbounded.init({ thinTilt: 0 });
  const a = await bounded.tessellate(rq()), b = await unbounded.tessellate(rq());
  assert.notDeepEqual(a.indices, b.indices);
  for (const [t, thinTilt, want] of [[bounded, 0, b], [unbounded, 2, a], [bounded, undefined, a]] as const) {
    const r = await t.tessellate(rq(thinTilt));
    assert.deepEqual(r.indices, want.indices, String(thinTilt));
    assert.deepEqual(r.positions, want.positions, String(thinTilt));
  }
});

test('kerne.overPatch, record only: a face 1% or more over its patch listed with its ratio and triangles '
  + '(smallTorusPatch unbounded, lanternSliver both ways), none under it (smallTorusPatch by default, the cube)',
{ skip }, async () => {
  // (Without acceptance by inversion: with it smallTorusPatch at thinTilt 0 meshes under 1% over its patch.)
  const at = async (name: 'smallTorusPatch' | 'lanternSliver', thinTilt?: number) => {
    const t = new KerneTessellator();
    await t.init(thinTilt === undefined ? { byInversion: false } : { thinTilt, byInversion: false });
    return t.tessellate({ ...req('cube'), data: new Uint8Array(TESS_MODELS[name]().finish().buffer),
      linearDeflection: 0.1, angularDeflection: 0.26 });
  };
  const listed = (r: Awaited<ReturnType<typeof at>>, lo: number, hi: number) => {
    assert.equal(r.faces.length, 1);
    assert.equal(r.kerne!.overPatch!.length, 1);
    const x = r.kerne!.overPatch![0]!;
    assert.equal(x.entityId, r.faces[0]!.entityId ?? 0);
    assert.equal(x.triangles, r.faces[0]!.count / 3);
    assert.ok(x.ratio >= lo && x.ratio < hi, `${x.ratio}`);
    return x.ratio;
  };
  listed(await at('smallTorusPatch', 0), 1.01, 1.05);
  assert.equal((await at('smallTorusPatch')).kerne!.overPatch, undefined);
  // (lanternSliver's boundary sags past its surface: over its patch by far more than its thin facets account for.)
  const unbounded = listed(await at('lanternSliver', 0), 1.1, 1.3);
  assert.ok(listed(await at('lanternSliver'), 1.01, unbounded) < 1.1);
  const t = new KerneTessellator();
  await t.init();
  assert.equal((await t.tessellate(req('cube'))).kerne!.overPatch, undefined);
});

const GKV = path.join(import.meta.dirname, '../../../test_corpus/third_party/gkv311-opencascade-dataset/step/');
/** Each face's edges of one triangle only, by position: its border, and any hole. */
function borders(r: TessellationResult): Map<number | null, string[]> {
  const out = new Map<number | null, string[]>();
  for (const f of r.faces) {
    const at = (i: number) => [0, 1, 2].map((k) => r.positions[3 * i + k]).join(',');
    const uses = new Map<string, number>();
    for (let t = f.start; t < f.start + f.count; t += 3)
      for (let k = 0; k < 3; k++) {
        const e = [at(r.indices[t + k]!), at(r.indices[t + (k + 1) % 3]!)].sort().join(' ');
        uses.set(e, (uses.get(e) ?? 0) + 1);
      }
    out.set(f.entityId, [...uses].filter(([, n]) => n === 1).map(([e]) => e).sort());
  }
  return out;
}
/** Part `id` of the corpus file meshed with collapseNeedles off and on; on, no face with more turned, the same
 * faces failed, every face's border where it was (no point on an edge moved, no hole) and as many open edges. */
async function needlesOffOn(file: string, id: number) {
  const { importStep } = await import('../../step-import/src/index.ts');
  const { scene } = await importStep(new Uint8Array(fs.readFileSync(path.join(GKV, file))));
  const p = scene.parts.find((q) => q.sources[0]?.id === id && q.brep)!;
  const rq = { format: 'cad-brep' as const, target: TARGETS.rendering, data: new Uint8Array(p.brep!.model.buffer),
    origin: p.origin,
    linearDeflection: 0.1, angularDeflection: 15 * Math.PI / 180 };
  const off = new KerneTessellator(), on = new KerneTessellator();
  await off.init({ collapseNeedles: false }), await on.init();
  const a = await off.tessellate(rq), b = await on.tessellate(rq);
  const turned = (r: TessellationResult) => new Map((r.defects ?? []).map((x) => [x.entityId, x.turned ?? 0]));
  const ta = turned(a), tb = turned(b);
  for (const [f, n] of tb) assert.ok(n <= (ta.get(f) ?? 0), `#${f}: ${n} turned against ${ta.get(f) ?? 0} off`);
  assert.deepEqual([...failedCauses(b).keys()].sort(), [...failedCauses(a).keys()].sort());
  const ba = borders(a);
  for (const [f, e] of borders(b)) assert.deepEqual(e, ba.get(f), `#${f}'s border`);
  const d = openBrep(p.brep!.model.buffer);
  assert.equal(openEdges(d, b).open.length, openEdges(d, a).open.length);
  return { ta, tb };
}
const corpus = (file: string) => skip || (!fs.existsSync(path.join(GKV, file)) ? 'corpus not pulled' : false);
test('init({fanUnderTolerance}): faces no wider than the part\'s tolerance fanned and said in a warning; off, '
  + 'meshed as any face, none said', { skip }, async () => {
  const rq = { format: 'cad-brep' as const, target: TARGETS.rendering,
    data: new Uint8Array(TESS_MODELS.underToleranceTriangles().finish().buffer),
    linearDeflection: 0.1, angularDeflection: 0.26 };
  const on = new KerneTessellator(), off = new KerneTessellator();
  await on.init(), await off.init({ fanUnderTolerance: false });
  const a = await on.tessellate(rq), b = await off.tessellate(rq);
  assert.deepEqual([a.kerne!.fanned, a.kerne!.stripped], [[2, 4, 6], []]);
  assert.deepEqual([b.kerne!.fanned, b.kerne!.stripped], [[], []]);
});
test('init({fanUnderTolerance}): a face narrower than the part\'s tolerance still failed after the rounds (aquarium\'s '
  + 'thread ribbon) zipped between two sides of its loop, said in a warning naming its width (not among the fanned); '
  + 'off, failed, none said', { skip }, async () => {
  const rq = { format: 'cad-brep' as const, target: TARGETS.rendering,
    data: new Uint8Array(TESS_MODELS.ribbonCut().finish().buffer),
    linearDeflection: 0.1, angularDeflection: 0.26 };
  const on = new KerneTessellator(), off = new KerneTessellator();
  await on.init(), await off.init({ fanUnderTolerance: false });
  const a = await on.tessellate(rq), b = await off.tessellate(rq);
  assert.deepEqual(a.kerne!.fanned, []);
  assert.deepEqual(a.kerne!.stripped!.map((x) => [x.entityId, Number(x.width.toPrecision(2))]), [[216030, 0.0039]]);
  assert.deepEqual(a.kerne!.failedFaces, [], JSON.stringify(a.diagnostics));
  assert.deepEqual([b.kerne!.fanned, b.kerne!.stripped], [[], []]);
  assert.deepEqual(b.kerne!.failedFaces.map((x) => x.entityId), [216030]);
});
test('init({meshCurls}): bug24383\'s curls #10152 and #10172 meshed as their two loops and said in a warning; off, '
  + 'failed, none said', { skip }, async () => {
  const rq = { format: 'cad-brep' as const, target: TARGETS.rendering,
    data: new Uint8Array(TESS_MODELS.curlCut().finish().buffer),
    linearDeflection: 0.1, angularDeflection: 0.26 };
  const on = new KerneTessellator(), off = new KerneTessellator();
  await on.init(), await off.init({ meshCurls: false });
  const a = await on.tessellate(rq), b = await off.tessellate(rq);
  assert.deepEqual(a.kerne!.curled, [10152, 10172]);
  assert.deepEqual(a.kerne!.failedFaces, [], JSON.stringify(a.diagnostics));
  assert.deepEqual(b.kerne!.curled, []);
  assert.ok(b.kerne!.failedFaces.some((x) => x.entityId === 10152), JSON.stringify(b.diagnostics));
});
test('init({collapseNeedles}): OCC8228 #10\'s folded B-spline #64818, its needles collapsed: most of its turned '
  + 'triangles gone, no face with more turned than off, the same faces failed, every border unchanged',
  { timeout: 600_000, skip: corpus('OCC8228.stp') }, async () => {
  const { ta, tb } = await needlesOffOn('OCC8228.stp', 10);
  assert.ok(ta.get(64818)! > 10_000, `#64818 off: ${ta.get(64818)}`);
  // (Under a fifth only with the fans the first sweep's collapses mend swept again.)
  assert.ok(tb.get(64818)! < 0.2 * ta.get(64818)!, `#64818 on: ${tb.get(64818)} against ${ta.get(64818)}`);
});
test('init({collapseNeedles}): bug27693_cornetta #22, needles whose free end is on an edge left: every border '
  + 'unchanged', { timeout: 120_000, skip: corpus('bug27693_cornetta-step.stp') }, async () => {
  await needlesOffOn('bug27693_cornetta-step.stp', 22);
});

test('freeFormStretchBudget: bsplineTrough under the analysis target\'s limits, its budget lowered, keeps its own '
  + 'stretch with a warning for the user naming it; triage then withholds it for its smallest angle, the warning '
  + 'beside; at the default budget it meshes isotropic and passes', { skip }, async () => {
  const data = new Uint8Array(TESS_MODELS.bsplineTrough().finish().buffer), model = openBrep(data);
  const t = new KerneTessellator();
  await t.init();
  const judged = async (budget?: number) => {
    const r = await t.tessellate({ target: TARGETS.rendering, format: 'cad-brep', data, linearDeflection: 0.1,
      angularDeflection: 0.26,
      ...TARGETS.analysis.meshing, ...(budget !== undefined ? { freeFormStretchBudget: budget } : {}) });
    const records = faceRecords({ linearDeflection: 0.1 }, r, model,
      { partSize: t.partSize(data) });
    return judgeByTarget({ ...r, records }, TARGETS.analysis, { linearDeflection: 0.1, angularDeflection: 0.26,
      backend: 'kerne' });
  };
  const id = model.face.id[0]!;
  const over = await judged(1000);
  // (result.kerne's overBudget: the face, an even mesh's expected count past the budget; its warning that data.)
  const ob = over.result.kerne!.overBudget!;
  assert.deepEqual(ob.map((x) => [x.entityId, x.budget]), [[id, 1000]], JSON.stringify(over.result.diagnostics));
  assert.ok(ob[0]!.expected > 1000);
  assert.deepEqual(over.result.diagnostics.filter((d) => hasCode(d, 'kerne.overBudget')).map((d) => [d.severity,
    d.data]), [['warning', { face: id, expected: ob[0]!.expected, budget: 1000 }]]);
  assert.deepEqual(over.withheld, [id]);
  // (Withheld for its smallest angle: triage's verdict on it an error, crit-smallest-angle.)
  const error = over.diagnostics.find((d) => hasCode(d, 'face.verdict') && d.data.face === id);
  assert.ok(error && hasCode(error, 'face.verdict') && error.data.error, JSON.stringify(over.diagnostics));
  assert.ok(error.data.findings.some((c) => c.criterion === 'crit-smallest-angle'));
  const within = await judged();
  assert.equal(STRETCH_BUDGET, 200_000);
  assert.deepEqual(within.withheld, []);
  assert.deepEqual(within.result.kerne!.overBudget, []);
});

test('memoryBudget: sphereGrid under a budget it passes has later faces\' caps lowered, a warning naming them; an '
  + 'ample one, init\'s or a request\'s, the same bytes as none', { skip }, async () => {
  const data = new Uint8Array(TESS_MODELS.sphereGrid().finish().buffer);
  const t = new KerneTessellator();
  await t.init({ memoryBudget: 0 });
  const run = (extra: object = {}) => t.tessellate({ target: TARGETS.rendering, format: 'cad-brep', data,
    linearDeflection: 0.01,
    angularDeflection: 0.26, ...extra });
  const none = await run();
  const all = none.indices.length / 3;
  assert.ok(all > 3000);
  const capped = (r: Awaited<ReturnType<typeof run>>) => r.kerne!.memoryCapped!;
  assert.deepEqual(capped(none), []);
  const ample = await run({ memoryBudget: 1e15 });
  assert.deepEqual(ample.positions, none.positions);
  assert.deepEqual(ample.indices, none.indices);
  assert.deepEqual(capped(ample), []);
  // (The kept verdicts' 256 MiB, then room to keep half the part's triangles at the account's 128 bytes each.)
  const budget = 256 * 2 ** 20 + 128 * all / 2;
  const tight = await run({ memoryBudget: budget });
  assert.ok(tight.indices.length < none.indices.length);
  // (result.kerne's memoryCapped and the budget; its warning that data. Each cap lowered from the default.)
  const w = capped(tight);
  assert.ok(w.length > 0, JSON.stringify(tight.diagnostics));
  assert.equal(tight.kerne!.memoryBudget, budget);
  for (const x of w) assert.ok(x.from === 200_000 && x.to < x.from, JSON.stringify(x));
  assert.deepEqual(tight.diagnostics.filter((d) => hasCode(d, 'kerne.memoryCapped')).map((d) => [d.severity,
    d.data]), [['warning', { faces: w.map((x) => ({ face: x.entityId, from: x.from, to: x.to })), budget }]]);
  // (Only faces stopped at their lowered cap, each kept at its point cap; those whose lowered cap their mesh didn't
  // reach, the earlier faces', unnamed. Counted, not matched: sphereGrid's faces share an id.)
  assert.equal(w.length, (tight.defects ?? []).filter((d) => d.capped).length);
  // (init's budget the same as a request's.)
  const u = new KerneTessellator();
  await u.init({ memoryBudget: budget });
  const fromInit = await u.tessellate({ target: TARGETS.rendering, format: 'cad-brep', data, linearDeflection: 0.01,
    angularDeflection: 0.26 });
  assert.deepEqual(fromInit.indices, tight.indices);
  // (Never in its info, nor its mesh options: a cache doesn't key on the budget.)
  assert.deepEqual(['memoryBudget' in u.info, 'meshOptions' in u.info], [false, false]);
  // (Its limits instead, as resolved, the cap ceiling too: given, else the defaults, 10M triangles and the build's
  // budget, the native build's half the machine's memory and the module's 3.5 GiB; 0 no budget, not the default.)
  assert.deepEqual(u.info.limits, { capCeiling: 1e7, memoryBudget: budget });
  // (Each build: the module asked for, and the default, native where its binding loads.)
  for (const runAs of ['wasm', undefined] as const) {
    const w = new KerneTessellator();
    await w.init(runAs ? { runAs } : {});
    const ran = (await w.tessellate({ target: TARGETS.rendering, format: 'cad-brep', data, linearDeflection: 0.5,
      angularDeflection: 0.5 })).ranAs;
    assert.ok(runAs === undefined || ran === runAs);
    const buildBudget = ran === 'native' ? os.totalmem() / 2 : 3.5 * 2 ** 30;
    for (const [given, limits] of [[{}, { capCeiling: 1e7, memoryBudget: buildBudget }],
      [{ capCeiling: 2e6, memoryBudget: 0 }, { capCeiling: 2e6, memoryBudget: 0 }],
      [{ capCeiling: 0, memoryBudget: -1 }, { capCeiling: 1e7, memoryBudget: buildBudget }]] as const) {
      await w.init({ ...given, ...(runAs ? { runAs } : {}) });
      assert.deepEqual([w.info.limits, 'meshOptions' in w.info], [limits, false], `${runAs} ${JSON.stringify(given)}`);
    }
  }
  // (The other options init was given that change meshes in its info too, by name in order; not the module, its
  // name, the counts or the budget; one given as undefined not given; a value not a scalar a caller's bug.)
  await u.init({ stepOverTangles: false, collapseNeedles: false, develop: false, minAngle: 0.1, failCapped: undefined,
    countInsertions: true, countAngles: true, countRounds: true, listPoles: true, countExpected: true,
    countStages: true, memoryBudget: budget, version: 'x' });
  assert.deepEqual(Object.entries(u.info.meshOptions ?? {}),
    [['collapseNeedles', false], ['develop', false], ['minAngle', 0.1], ['stepOverTangles', false]]);
  await u.init({ countInsertions: true, countAngles: true, countRounds: true, listPoles: true, countExpected: true,
    countStages: true });
  assert.equal('meshOptions' in u.info, false);
  await assert.rejects(u.init({ capFloor: [1] as unknown as number }),
    backendError('badOption', (e) => e.option === 'capFloor'));
});

test('elementaryStretchBudget: widthCylinder isotropic past a budget of 1 says its graded stretch cap, 1.5, in its '
  + 'info; at the default budget, nothing', { skip }, async () => {
  const data = new Uint8Array(TESS_MODELS.widthCylinder().finish().buffer);
  const t = new KerneTessellator();
  await t.init();
  const said = async (budget?: number) => (await t.tessellate({ target: TARGETS.rendering, format: 'cad-brep', data,
    linearDeflection: 0.1,
    angularDeflection: 0.26, elementaryStretchCap: 1, ...(budget !== undefined ? { elementaryStretchBudget: budget }
      : {}) })).kerne!.graded;
  const graded = await said(1);
  assert.deepEqual(graded?.map((x) => x.stretch), [1.5]);
  assert.deepEqual(await said(), []);
});

test('a tangled edge (tangledEdge: its curve crossing itself) stepped over and said, without the corpus: one tangle, '
  + 'on the edge both faces use, both faces named', { skip }, async () => {
  const t = await tessellator();
  const r = await t.tessellate({ target: TARGETS.rendering, format: 'cad-brep',
    data: new Uint8Array(TESS_MODELS.tangledEdge().finish().buffer),
    linearDeflection: 0.01, angularDeflection: 0.26 });
  const tangles = r.kerne!.tangles ?? [];
  assert.equal(tangles.length, 1);
  assert.equal(tangles[0]!.faces.length, 2);
  assert.ok(tangles[0]!.reach > 0 && tangles[0]!.lo < tangles[0]!.hi);
  assert.ok(r.diagnostics.some((d) => d.code === 'kerne.tangles'));
});

// (Last: the codes the tessellations above said, each checked against result.kerne: every one.)
test('kerne.* diagnostics: every code said by a tessellation above, agreeing with result.kerne', { skip }, () => {
  // (kerne.nativeUnavailable says which build ran, not what the run did, and kerne.analysisRefused what was given:
  // runas.test.ts's, in both builds.)
  assert.deepEqual([...kerneCodesSaid].sort(), Object.keys(KERNE_MESSAGES).filter((c) =>
    c !== 'kerne.nativeUnavailable' && c !== 'kerne.analysisRefused').sort());
});

/** Face `f`'s plane's normal (its surface's axis), as the model states it. */
function planeNormal(d: BrepData, f: number): number[] {
  const surface = d.face.surface[f]!;
  const json = brepToJson(d) as { surfaces: { kind: string; position?: { axis: number[] } }[] };
  return json.surfaces[surface]!.position!.axis.map((c) => c / Math.hypot(...json.surfaces[surface]!.position!.axis));
}

/**
 * The most a facet of `r` (its shipped positions, plus its origin) turns from the surface's unit normal `normal` at
 * its corners, radians: max over triangles and corners of the angle between the facet's normal and normal(corner).
 */
function worstFacetAngle(r: TessellationResult, normal: (p: number[]) => number[], faceIndex?: number): number {
  const at = (v: number) => [0, 1, 2].map((i) => r.positions[3 * v + i]! + (r.origin?.[i] ?? 0));
  let worst = 0;
  r.faces.forEach((f, j) => {
    if (faceIndex !== undefined && j !== faceIndex) return;
    for (let k = f.start; k < f.start + f.count; k += 3) {
      const [a, b, c] = [0, 1, 2].map((i) => at(r.indices[k + i]!)) as [number[], number[], number[]];
      const e = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!], h = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
      const g = [e[1]! * h[2]! - e[2]! * h[1]!, e[2]! * h[0]! - e[0]! * h[2]!, e[0]! * h[1]! - e[1]! * h[0]!];
      const gl = Math.hypot(g[0]!, g[1]!, g[2]!);
      if (!(gl > 0)) continue;
      for (const p of [a, b, c]) {
        const n = normal(p);
        const cos = (g[0]! * n[0]! + g[1]! * n[1]! + g[2]! * n[2]!) / gl;
        worst = Math.max(worst, Math.acos(Math.min(1, Math.max(-1, cos))));
      }
    }
  });
  return worst;
}

/** The distance from point c to the triangle a, b, d. */
function pointTriangle(c: number[], a: number[], b: number[], d: number[]): number {
  const sub = (x: number[], y: number[]) => [x[0]! - y[0]!, x[1]! - y[1]!, x[2]! - y[2]!];
  const dot = (x: number[], y: number[]) => x[0]! * y[0]! + x[1]! * y[1]! + x[2]! * y[2]!;
  const seg = (p: number[], q: number[]) => {
    const e = sub(q, p), t = Math.min(1, Math.max(0, dot(sub(c, p), e) / dot(e, e)));
    return Math.hypot(...sub(c, [p[0]! + t * e[0]!, p[1]! + t * e[1]!, p[2]! + t * e[2]!]));
  };
  // Inside the triangle's prism: the plane's distance; else the nearest side's.
  const e1 = sub(b, a), e2 = sub(d, a), n = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!,
    e1[0]! * e2[1]! - e1[1]! * e2[0]!];
  const side = (p: number[], q: number[]) => {
    const e = sub(q, p), w = sub(c, p);
    return dot([e[1]! * w[2]! - e[2]! * w[1]!, e[2]! * w[0]! - e[0]! * w[2]!, e[0]! * w[1]! - e[1]! * w[0]!], n);
  };
  if (side(a, b) >= 0 && side(b, d) >= 0 && side(d, a) >= 0) return Math.abs(dot(sub(c, a), n)) / Math.hypot(...n);
  return Math.min(seg(a, b), seg(b, d), seg(d, a));
}

test('reported, against geometry worked out apart from tess-kerne: spheres\' distance and angle exact (the radius '
  + 'less the nearest a facet comes to the centre; the facets\' corners\' angle), a cylinder\'s bounded within the '
  + 'deflection and the angle, and at least its corners\' angle', { skip }, async () => {
  const t = await tessellator();
  const r = await t.tessellate(req('spheres'));
  assert.equal(r.reported!.length, 2);
  const at = (v: number) => [0, 1, 2].map((i) => r.positions[3 * v + i]! + (r.origin?.[i] ?? 0));
  r.faces.forEach((f, j) => {
    const y = r.reported!.find((x) => x.entityId === f.entityId)!;
    // (The whole sphere's centre the origin, the hemisphere's (10, 0, 0); radius 1.)
    const c = at(r.indices[f.start]!)[0]! > 5 ? [10, 0, 0] : [0, 0, 0];
    let dist = 0;
    for (let k = f.start; k < f.start + f.count; k += 3)
      dist = Math.max(dist, 1 - pointTriangle(c, at(r.indices[k]!), at(r.indices[k + 1]!), at(r.indices[k + 2]!)));
    // (The hemisphere's equator samples lie on its circle only to rounding: bounded there, at most a rounding more.)
    assert.ok([CHECK.measured, CHECK.bounded].includes(y.deflectionCheck as 1 | 2), `${y.deflectionCheck}`);
    assert.ok(Math.abs(y.maxSurfaceDeflectionMillimeters - dist) < 1e-5,
      `${y.maxSurfaceDeflectionMillimeters} ${dist}`);
    assert.equal(y.surfaceAngleCheck, CHECK.measured);
    const ang = worstFacetAngle(r, (p) => [p[0]! - c[0]!, p[1]! - c[1]!, p[2]! - c[2]!], j);
    assert.ok(Math.abs(y.maxSurfaceAngleDeviationRadians - ang) < 1e-4, `${y.maxSurfaceAngleDeviationRadians} ${ang}`);
  });
  assert.equal(r.reported!.find((x) => x.entityId === r.faces[0]!.entityId)!.deflectionCheck, CHECK.measured);
  // The cylinder (radius 2 about z): bounded, within the deflection and the angle, at least what its corners show.
  const cyl = await t.tessellate(req('seamCylinder'));
  const [y] = cyl.reported!;
  assert.deepEqual([y!.deflectionCheck, y!.surfaceAngleCheck], [CHECK.bounded, CHECK.bounded]);
  assert.ok(y!.maxSurfaceDeflectionMillimeters > 0 && y!.maxSurfaceDeflectionMillimeters <= 0.01);
  const corners = worstFacetAngle(cyl, (p) => [p[0]!, p[1]!, 0]);
  assert.ok(y!.maxSurfaceAngleDeviationRadians >= corners - 1e-6 && y!.maxSurfaceAngleDeviationRadians <= 0.26,
    `${y!.maxSurfaceAngleDeviationRadians} ${corners}`);
});

test('reported: a cone\'s apex fan left out of the angle (the crit-angle rule: judged by distance alone) and counted; '
  + 'the rest of its facets\' worst at their corners, within the angle; natively and as WebAssembly',
{ skip }, async () => {
  // (coneApexLoop: apex (0, 0, -1), semi-angle 45 deg, opening up to its base circle of radius 1 at z = 0. The normal
  // at azimuth phi, along its generator and so at the apex too along it: (cos phi, sin phi, -1) / sqrt 2, reversed
  // where the face runs against the surface.)
  const builds = [await tessellator(), new KerneTessellator()];
  await builds[1]!.init({ runAs: 'wasm' });
  for (const [k, t] of builds.entries())
    for (const turned of [false, true])
      for (const angularDeflection of [0.26, 0.5]) {
        const what = `${k ? 'wasm' : 'default build'}, turned ${turned}, ${angularDeflection}`;
        const r = await t.tessellate({ ...req('cube'), data: new Uint8Array(coneApexLoop(turned).finish().buffer),
          linearDeflection: 0.01, angularDeflection });
        const y = r.reported![0]!, f = r.faces[0]!;
        const at = (v: number) => [0, 1, 2].map((i) => r.positions[3 * v + i]! + (r.origin?.[i] ?? 0));
        const s = turned ? -1 : 1;
        const normalAt = (phi: number) => [s * Math.cos(phi) / Math.SQRT2, s * Math.sin(phi) / Math.SQRT2,
          -s / Math.SQRT2];
        let worst = 0, fan = 0;
        for (let i = f.start; i < f.start + f.count; i += 3) {
          const p = [0, 1, 2].map((j) => at(r.indices[i + j]!));
          const e = p[1]!.map((x, j) => x - p[0]![j]!), h = p[2]!.map((x, j) => x - p[0]![j]!);
          const g = [e[1]! * h[2]! - e[2]! * h[1]!, e[2]! * h[0]! - e[0]! * h[2]!, e[0]! * h[1]! - e[1]! * h[0]!];
          const gl = Math.hypot(g[0]!, g[1]!, g[2]!);
          if (!(gl > 0)) continue;
          // (A corner at the apex: the fan's, left out.)
          if (p.some((q) => Math.hypot(q[0]!, q[1]!) < 1e-9)) {
            fan++;
            continue;
          }
          for (let j = 0; j < 3; j++) {
            const q = p[j]!, n = normalAt(Math.atan2(q[1]!, q[0]!));
            worst = Math.max(worst, Math.acos(Math.min(1, Math.max(-1, (g[0]! * n[0]! + g[1]! * n[1]!
              + g[2]! * n[2]!) / gl))));
          }
        }
        assert.ok(fan >= 3, `${what}: ${fan} facets at the apex`);
        assert.ok(y.angleExcluded! >= fan, `${what}: ${y.angleExcluded} left out, ${fan} at the apex`);
        assert.ok(worst < angularDeflection, `${what}: the mesh's worst ${worst}`);
        assert.ok(y.surfaceAngleCheck === CHECK.sampled || y.surfaceAngleCheck === CHECK.bounded, what);
        if (y.surfaceAngleCheck === CHECK.sampled) {
          assert.ok(Math.abs(y.maxSurfaceAngleDeviationRadians - worst) < 1e-6,
            `${what}: ${y.maxSurfaceAngleDeviationRadians} against ${worst}`);
        } else {
          assert.ok(y.maxSurfaceAngleDeviationRadians >= worst - 1e-6
            && y.maxSurfaceAngleDeviationRadians <= angularDeflection, `${what}: ${y.maxSurfaceAngleDeviationRadians}`);
        }
      }
});

test('reported: a rational B-spline that is exactly a half-cylinder (as1\'s holes, its weights 1/3 and written to 11 '
  + 'digits) bounded by the cylinder\'s closed form, natively and as WebAssembly: at least the mesh\'s distance off '
  + 'the cylinder, within twice it, and within the limit', { skip }, async () => {
  // (Radius 5 about the z axis: a point's distance off it |hypot(x, y) - 5|, the mesh's worst over each triangle
  // sampled at 231 barycentric points. Its boundary's (u, v), its edges' samples inverted, land past the surface's
  // u range by rounding: the measure takes them clamped.)
  const builds = [await tessellator(), new KerneTessellator()];
  await builds[1]!.init({ runAs: 'wasm' });
  for (const [k, t] of builds.entries())
    for (const third of [1 / 3, 0.33333333333])
      for (const [linearDeflection, angularDeflection] of [[0.2, Math.PI / 6], [0.1, 0.26], [0.01, 0.1]] as const) {
        const what = `${k ? 'wasm' : 'default build'}, weights ${third}, ${linearDeflection}`;
        const data = new Uint8Array(rationalHalfCylinder(third).finish().buffer);
        const r = await t.tessellate({ ...req('cube'), data, linearDeflection, angularDeflection });
        const y = r.reported![0]!;
        const at = (v: number) => [0, 1, 2].map((i) => r.positions[3 * v + i]! + (r.origin?.[i] ?? 0));
        let worst = 0;
        for (let i = 0; i < r.indices.length; i += 3) {
          const [a, b, c] = [0, 1, 2].map((j) => at(r.indices[i + j]!));
          for (let x = 0; x <= 20; x++)
            for (let z = 0; x + z <= 20; z++) {
              const q = [0, 1].map((j) => (a![j]! * (20 - x - z) + b![j]! * x + c![j]! * z) / 20);
              worst = Math.max(worst, Math.abs(Math.hypot(q[0]!, q[1]!) - 5));
            }
        }
        assert.equal(y.deflectionCheck, CHECK.bounded, what);
        const v = y.maxSurfaceDeflectionMillimeters;
        assert.ok(v >= worst && v <= 2 * worst && v <= linearDeflection, `${what}: ${v} against ${worst}`);
      }
});

test('reported: a pole\'s fan left out of the angle (the crit-angle rule) and counted, where the normal varies along '
  + 'its generators (a B-spline apex, its rows bent) and at a sphere\'s pole; the rest sampled, the sphere\'s measured '
  + 'exactly; both natively and as WebAssembly', { skip }, async () => {
  const builds = [await tessellator(), new KerneTessellator()];
  await builds[1]!.init({ runAs: 'wasm' });
  /**
   * The worst angle over the face's facets' corners, `normal` giving a corner's (j of triangle p) unit normal, and the
   * facets with a corner at one of `poles` (left out).
   */
  const worstOf = (r: TessellationResult, normal: (p: number[][], j: number) => number[], poles: number[][]) => {
    const f = r.faces[0]!;
    const at = (v: number) => [0, 1, 2].map((i) => r.positions[3 * v + i]! + (r.origin?.[i] ?? 0));
    let worst = 0, fan = 0;
    for (let i = f.start; i < f.start + f.count; i += 3) {
      const p = [0, 1, 2].map((j) => at(r.indices[i + j]!));
      const e = p[1]!.map((x, j) => x - p[0]![j]!), h = p[2]!.map((x, j) => x - p[0]![j]!);
      const g = [e[1]! * h[2]! - e[2]! * h[1]!, e[2]! * h[0]! - e[0]! * h[2]!, e[0]! * h[1]! - e[1]! * h[0]!];
      const gl = Math.hypot(g[0]!, g[1]!, g[2]!);
      if (!(gl > 0)) continue;
      if (p.some((q) => poles.some((o) => Math.hypot(q[0]! - o[0]!, q[1]! - o[1]!, q[2]! - o[2]!) < 1e-9))) {
        fan++;
        continue;
      }
      for (let j = 0; j < 3; j++) {
        const n = normal(p, j);
        worst = Math.max(worst, Math.acos(Math.min(1, Math.max(-1, (g[0]! * n[0]! + g[1]! * n[1]! + g[2]! * n[2]!)
          / gl))));
      }
    }
    return { worst, fan };
  };
  // A sphere's cap round its pole and the rest past the other pole (radius 1 about the origin): the normal p, or -p
  // where the face runs against the surface; at a pole one normal whichever way in.
  for (const [k, t] of builds.entries())
    for (const rest of [false, true]) {
      const r = await t.tessellate({ ...req('cube'), data: new Uint8Array(cap(false, rest).finish().buffer),
        linearDeflection: 0.01, angularDeflection: 0.26 });
      const y = r.reported![0]!, s = rest ? -1 : 1;
      const { worst: want, fan } = worstOf(r, (p, j) => p[j]!.map((x) => s * x / Math.hypot(...p[j]!)),
        [[0, 0, 1], [0, 0, -1]]);
      assert.ok(fan >= 3 && y.angleExcluded! >= fan, `${y.angleExcluded} left out, ${fan} at a pole`);
      assert.equal(y.surfaceAngleCheck, CHECK.measured);
      assert.ok(Math.abs(y.maxSurfaceAngleDeviationRadians - want) < 1e-6,
        `${k ? 'wasm' : 'default build'}, rest ${rest}: ${y.maxSurfaceAngleDeviationRadians} against ${want}`);
    }
  // A quarter apex: v from the apex (the row of poles at the origin) out to a quarter circle of radius 1 at z = 1, its
  // middle row lifted 0.8, so the normal turns along each generator. A surface item, meshed over its whole domain.
  const b = new BrepBuilder();
  const arc = [[1, 0, 1], [1, 1, 1], [0, 1, 1]];
  b.addItem({ kind: 'surface', ref: b.addSurface({ kind: 'bspline', uDegree: 2, vDegree: 3, uKnots: [0, 1],
    vKnots: [0, 1], uMultiplicities: [3, 3], vMultiplicities: [4, 4],
    poles: arc.map((q) => [[0, 0, 0], [0, 0, 0.6], q.map((x) => 0.67 * x), q]), uClosed: false, vClosed: false,
    selfIntersect: false, form: 'unspecified' }) });
  const data = new Uint8Array(b.finish().buffer);
  using g = await Geometry.open(data);
  // (A corner's (u, v) by inversion; its normal S_u x S_v there.)
  const uvOf = (q: number[]) => { const inv = g.invertSurface(0, q, [0, 1, 0, 1], 1e-12);
    return [inv.params[0]!, inv.params[1]!]; };
  const normalAt = (u: number, v: number) => {
    const e = g.evalSurface(0, [u, v], 1).values;
    const a = [e[3]!, e[4]!, e[5]!], c = [e[6]!, e[7]!, e[8]!];
    const n = [a[1]! * c[2]! - a[2]! * c[1]!, a[2]! * c[0]! - a[0]! * c[2]!, a[0]! * c[1]! - a[1]! * c[0]!];
    const l = Math.hypot(n[0]!, n[1]!, n[2]!);
    return n.map((x) => x / l);
  };
  const cornerNormal = (p: number[][], j: number) => {
    const [u, v] = uvOf(p[j]!);
    return normalAt(u!, v!);
  };
  for (const [k, t] of builds.entries())
    for (const [linearDeflection, angularDeflection] of [[0.01, 0.26], [0.3, 1]] as const) {
      const what = `${k ? 'wasm' : 'default build'}, ${linearDeflection} mm, ${angularDeflection} rad`;
      const r = await t.tessellate({ ...req('cube'), data, linearDeflection, angularDeflection });
      const y = r.reported![0]!;
      const { worst: want, fan } = worstOf(r, cornerNormal, [[0, 0, 0]]);
      assert.ok(fan >= 2 && y.angleExcluded! >= fan, `${what}: ${y.angleExcluded} left out, ${fan} at the apex`);
      assert.equal(y.surfaceAngleCheck, CHECK.sampled, what);
      assert.ok(Math.abs(y.maxSurfaceAngleDeviationRadians - want) < 1e-5,
        `${what}: ${y.maxSurfaceAngleDeviationRadians} against ${want}`);
    }
});

test('reported: a check bounded only within the limit the face was meshed to (its distance within the deflection, its '
  + 'angle within the angle); B-spline faces whose samples are within it but whose bound isn\'t, sampled',
{ skip }, async () => {
  const t = await tessellator();
  let within = 0;
  for (const name of ['bumpPatch', 'bsplineDome', 'torusOuterHalf', 'bsplineTrough', 'smallTorusPatch'] as const)
    for (const angularDeflection of [0.26, 0.1]) {
      const r = await t.tessellate({ ...req('cube'), data: new Uint8Array(TESS_MODELS[name]().finish().buffer),
        linearDeflection: 0.01, angularDeflection });
      for (const y of r.reported!) {
        if (y.deflectionCheck === CHECK.bounded) assert.ok(y.maxSurfaceDeflectionMillimeters <= 0.01, name);
        if (y.surfaceAngleCheck === CHECK.bounded) assert.ok(y.maxSurfaceAngleDeviationRadians <= angularDeflection,
          `${name} ${angularDeflection}: ${y.maxSurfaceAngleDeviationRadians}`);
        if (y.surfaceAngleCheck === CHECK.sampled && y.maxSurfaceAngleDeviationRadians < angularDeflection) within++;
      }
    }
  assert.ok(within >= 3, `${within}`);
});

/** A result's classes of more than one vertex, each its members ascending. */
function classes(r: TessellationResult): number[][] {
  const by = new Map<number, number[]>();
  const s = r.splitOf;
  if (s) for (let v = 0; v < s.length; v++) by.set(s[v]!, [...(by.get(s[v]!) ?? []), v]);
  return [...by.values()].filter((c) => c.length > 1);
}

test('splitOf by topology: a cube\'s corners three faces\' each, a void\'s box apart from its outer one, a seam\'s two '
  + 'sides one, a crease\'s copies one, and the spheres\' as their points; points that only coincide stay apart',
{ skip }, async () => {
  const t = await tessellator();
  const run = async (data: Uint8Array) => t.tessellate({ ...req('cube'), data });
  const of = (name: keyof typeof MODELS) => run(new Uint8Array(MODELS[name]().finish().buffer));
  for (const name of ['cube', 'withVoid', 'seamCylinder', 'spheres'] as const) {
    const r = await of(name);
    assert.equal(r.splitOfBy, 'topology', name);
    assert.deepEqual(checkSplitOf(r), [], name);
  }
  // The cube's planes meshed on their corners alone: 8 classes of 3; with its void, 16 (its inner box's 8 its own).
  for (const [name, corners] of [['cube', 8], ['withVoid', 16]] as const) {
    const r = await of(name);
    assert.equal(r.positions.length / 3, 3 * corners, name);
    assert.deepEqual(classes(r).map((c) => c.length), new Array(corners).fill(3), name);
    assert.deepEqual(topologyProblems(r), { by: 'topology', problems: [] }, name);
  }
  // The seam (x = 2, y = 0): each of its points twice, u = 0 and u = 2 pi; every other point alone.
  const cyl = await of('seamCylinder');
  const onSeam = (v: number) => cyl.positions[3 * v] === 2 && cyl.positions[3 * v + 1] === 0;
  const pairs = classes(cyl);
  assert.ok(pairs.length >= 2);
  assert.ok(pairs.every((c) => c.length === 2 && c.every(onSeam)));
  let seam = 0;
  for (let v = 0; v < cyl.positions.length / 3; v++) seam += onSeam(v) ? 1 : 0;
  assert.equal(seam, 2 * pairs.length);
  // The spheres: no two points coincide but by topology (a pole's, a cut's two sides), so as a weld would say.
  const sp = await of('spheres');
  assert.deepEqual(sp.splitOf, splitByPosition(sp.positions, sp.indices).splitOf);
  // Two squares on z = 0, (0, 0)-(1, 1) and (1, 0)-(2, 1) along x = 1, or (1, 1)-(2, 2) at the corner (1, 1): their
  // own vertices and edges there, so apart by topology, though a weld joins the side's two ends or the corner; given
  // the one edge, its two ends one.
  const squares = (dx: number, dy: number, shared: boolean) => {
    const b = new BrepBuilder();
    const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
    const corners = [[[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]],
      [[dx, dy, 0], [dx + 1, dy, 0], [dx + 1, dy + 1, 0], [dx, dy + 1, 0]]];
    const vs = corners.map((cs) => cs.map((point) => b.addVertex({ point })));
    if (shared) vs[1]![0] = vs[0]![1]!, vs[1]![3] = vs[0]![2]!;
    const edge = (p: number, q: number, from: number[], to: number[]) => b.addEdge({ curve: b.addCurve({
      kind: 'line', point: from, direction: [to[0]! - from[0]!, to[1]! - from[1]!, 0], magnitude: 1 }), start: p,
      end: q, sameSense: true, range: [0, 1] });
    const sides = vs.map((v, k) => v.map((p, i) => edge(p, v[(i + 1) % 4]!, corners[k]![i]!,
      corners[k]![(i + 1) % 4]!)));
    const coedges = sides.map((es) => es.map((e) => ({ edge: e, orientation: 'forward' as 'forward' | 'reversed' })));
    if (shared) coedges[1]![3] = { edge: sides[0]![1]!, orientation: 'reversed' };
    const faces = coedges.map((cs) => b.addFace({ surface: plane, sameSense: true,
      loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges: cs }] }));
    const shell = b.addShell({ kind: 'open', faces: faces.map((face) => ({ face, sense: true })) });
    b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: shell, sense: true }] }) });
    return run(new Uint8Array(b.finish().buffer));
  };
  for (const [dx, dy, welded] of [[1, 0, 2], [1, 1, 1]] as const) {
    const r = await squares(dx, dy, false);
    assert.equal(r.positions.length / 3, 8);
    assert.deepEqual(classes(r), []);
    assert.equal(8 - weld(r.positions).positions.length / 3, welded);
  }
  const joined = await squares(1, 0, true);
  assert.deepEqual(classes(joined).map((c) => c.length), [2, 2]);
  assert.deepEqual(checkSplitOf(joined), []);
  // One face creased along x = 5 and y = 4: its points on a crease copied, a side each (the crossing's four), and no
  // edge sample under them, so one point by their face alone; a weld of the one face says the same.
  const roof = await run(new Uint8Array(TESS_MODELS.roofCross().finish().buffer));
  assert.equal(roof.faces.length, 1);
  assert.ok(classes(roof).length >= 3);
  assert.ok(classes(roof).some((c) => c.length === 4));
  assert.deepEqual(roof.splitOf, splitByPosition(roof.positions, roof.indices).splitOf);
});

test('a closed B-spline edge with knots to 12 digits beside its range\'s thirds: no two classes at one float32 '
  + 'position (OCC22962-dm1-oc-214 #1231)', { skip }, async () => {
  // knotThirdDisk: a disk inside one closed circle edge, its knots 3e-13 from the range's thirds. Every class one
  // float32 position and every position one class, at the medium profile and finer, with or without an origin.
  const t = await tessellator();
  const data = new Uint8Array(TESS_MODELS.knotThirdDisk().finish().buffer);
  for (const [lin, origin] of [[0.1, [0, 0, 0]], [0.01, [0, 0, 0]], [0.1, [100, -50, 7]]] as const) {
    const r = await t.tessellate({ ...req('cube'), data, linearDeflection: lin,
      origin: [...origin] as [number, number, number] });
    const n = r.positions.length / 3, root = (v: number) => r.splitOf ? r.splitOf[v]! : v;
    const at = new Map<string, number>();
    for (let v = 0; v < n; v++) {
      const key = `${r.positions[3 * v]},${r.positions[3 * v + 1]},${r.positions[3 * v + 2]}`;
      const c = at.get(key);
      if (c === undefined) at.set(key, root(v));
      else assert.equal(root(v), c, `${lin} ${origin}: vertex ${v} at ${key}`);
    }
    assert.equal(new Set(Array.from({ length: n }, (_, v) => root(v))).size, at.size, `${lin} ${origin}`);
  }
});

test('splitOf by topology, a class per fan at a model vertex: two cubes meeting at a corner and two cones tip to tip, '
  + 'as two shells or one pinched there, leave each fan\'s points at the vertex a class of their own', { skip },
async () => {
  const t = await tessellator();
  const run = (name: 'cornerCubes' | 'cornerCubesOneShell' | 'apexCones' | 'apexConesOneShell') =>
    t.tessellate({ ...req('cube'), data: new Uint8Array(TESS_MODELS[name]().finish().buffer) });
  const at = (r: TessellationResult, v: number, p: number[]) => [0, 1, 2].every((i) => r.positions[3 * v + i] === p[i]);
  // Each vertex's face: the range of `faces` its triangles are in.
  const faceOf = (r: TessellationResult) => {
    const f = new Int32Array(r.positions.length / 3).fill(-1);
    r.faces.forEach((g, j) => { for (let k = g.start; k < g.start + g.count; k++) f[r.indices[k]!] = j; });
    return f;
  };
  // The cubes' planes meshed on their corners alone: 12 faces of 4 points, 16 corners of 3 faces each, two of them at
  // (1, 1, 1), one cube's three faces each.
  for (const name of ['cornerCubes', 'cornerCubesOneShell'] as const) {
    const r = await run(name);
    assert.equal(r.splitOfBy, 'topology', name);
    assert.deepEqual(checkSplitOf(r), [], name);
    assert.equal(r.positions.length / 3, 48, name);
    const cs = classes(r);
    assert.deepEqual(cs.map((c) => c.length), new Array(16).fill(3), name);
    const f = faceOf(r);
    const shared = cs.filter((c) => at(r, c[0]!, [1, 1, 1]));
    assert.equal(shared.length, 2, name);
    // (The first cube's faces are the first six: the builder's order, which tess-kerne keeps.)
    assert.deepEqual(shared.map((c) => c.map((v) => f[v]! < 6 ? 0 : 1)).sort(), [[0, 0, 0], [1, 1, 1]], name);
    assert.deepEqual(topologyProblems(r), { by: 'topology', problems: [] }, name);
  }
  // The cones: every point at the apex in a class of its face's alone (a pole's fans one point within the face), one
  // class per cone.
  for (const name of ['apexCones', 'apexConesOneShell'] as const) {
    const r = await run(name);
    assert.equal(r.splitOfBy, 'topology', name);
    assert.deepEqual(checkSplitOf(r), [], name);
    assert.equal(r.faces.length, 2, name);
    const f = faceOf(r), s = r.splitOf!;
    const apex = [...Array(r.positions.length / 3).keys()].filter((v) => at(r, v, [0, 0, 0]));
    assert.ok(apex.some((v) => f[v] === 0) && apex.some((v) => f[v] === 1), name);
    const roots = new Set(apex.map((v) => s[v]!));
    assert.equal(roots.size, 2, name);
    for (const root of roots) assert.equal(new Set(apex.filter((v) => s[v] === root).map((v) => f[v])).size, 1, name);
  }
});


test('reportedEdges: each model edge with an id once, its bound at least its polyline\'s distance from its curve '
  + '(an independent reference: cad-brep\'s evaluator, densely sampled then refined, at the points but the ends and '
  + 'the chords\' quarter points) and within its limit, tight on circles; a polyline\'s kinks, folds and cusps '
  + 'crossed by spans the drops made; a loose bound none (each build)', { timeout: 900_000, skip }, async () => {
  type Rep = { entityId: Uint32Array; bound: Float64Array };
  const names = ['seamCylinder', 'spheres', 'cone', 'everyKind', 'threadBand', 'cuspPlaneLone', 'cuspEdge', 'nearCusp6',
    'sideCusp', 'knotAtEnd', 'lineWobble', 'mergedCornerStrip', 'foldedEdgePair', 'edgeFarOff', 'vertexOff',
    'edgesOff'] as const;
  // vertexOff: seamCylinder with its top vertex 0.02 off its edges' curves (out along x), its tolerance 0.05;
  // edgesOff: the same, the tolerance its two edges' (the top circle and the seam) instead.
  const model = (n: string): BrepData => {
    if (!n.endsWith('Off') || n === 'edgeFarOff') {
      return ((n in MODELS ? MODELS : TESS_MODELS) as Record<string, () => BrepBuilder>)[n]!().finish();
    }
    const d = MODELS.seamCylinder().finish();
    d.vertex.point[3] = 2.02;
    if (n === 'vertexOff') d.vertex.tolerance[1] = 0.05;
    else d.edge.tolerance[1] = d.edge.tolerance[2] = 0.05;
    return d;
  };
  for (const runAs of ['wasm', undefined] as const) {
    const t = new KerneTessellator();
    await t.init(runAs ? { runAs } : {});
    let bounded = 0, circles = 0, kinked = 0, offEnd = 0;
    for (const name of names) {
      const d = model(name), D = 0.01;
      const r = await t.tessellate({ ...req('cube'), data: new Uint8Array(d.buffer), linearDeflection: D });
      const rep = (r as { reportedEdges?: Rep }).reportedEdges!;
      const ids = [...new Set(r.edges!.map((e) => e.entityId).filter((x) => x !== null))];
      assert.deepEqual([...rep.entityId], ids, name);
      const rows = new Map<number, number>();
      for (let k = 0; k < d.edge.id.length; k++) rows.set(d.edge.id[k]!, k);
      for (let i = 0; i < rep.entityId.length; i++) {
        const id = rep.entityId[i]!, b = rep.bound[i]!, e = decode.edge(d, rows.get(id)!);
        if (name === 'knotAtEnd' && id === 10) assert.ok(Number.isNaN(b), `${name} #${id}: ${b}`);
        if (Number.isNaN(b)) continue;
        bounded++;
        // (The limit: the deflection, the edge's tolerance, its vertices', the part's 1e-5.)
        const limit = Math.max(D, e.tolerance ?? 0, ...[e.start, e.end].map((v) => v === undefined ? 0
          : d.vertex.tolerance[v]! || 0), 1e-5);
        assert.ok(b <= limit, `${name} #${id}: ${b} past ${limit}`);
        const c = curveEvaluator(d, e.curve!)!, range = (e.range ?? c.range) as [number, number];
        const lo = Math.min(...range), hi = Math.max(...range), N = 4000;
        const from = (p: number[]) => {
          const at = (u: number) => Math.hypot(...c.point(u).map((x, j) => x - p[j]!));
          // (The closed form's foot, where it has one, and the dense search's, where the range is finite: each a point
          // of the curve, the nearer kept.)
          const closed = c.param(p);
          let best = closed === undefined ? Infinity : at(closed), bu = lo;
          if (!Number.isFinite(hi - lo)) return best;
          for (let k = 0; k <= N; k++) {
            const u = lo + (hi - lo) * k / N, v = at(u);
            if (v < best) best = v, bu = u;
          }
          const h = (hi - lo) / N, u = sampledParam(c, p, [Math.max(lo, bu - h), Math.min(hi, bu + h)], 400);
          return u === undefined ? best : Math.min(best, at(u));
        };
        const line = r.edges!.find((x) => x.entityId === id)!;
        const pt = (k: number) => [0, 1, 2].map((j) => r.edgePositions![3 * k + j]! + r.origin[j]!);
        let worst = 0, size = 0;
        for (let k = line.start; k + 1 < line.start + line.count; k++) {
          const a = pt(k), q = pt(k + 1);
          for (let j = 0; j < 3; j++) size = Math.max(size, Math.abs(r.edgePositions![3 * k + j]!));
          for (const s of [0, 0.25, 0.5, 0.75]) {
            if (k > line.start || s > 0) worst = Math.max(worst, from(a.map((x, j) => x + s * (q[j]! - x))));
          }
        }
        // (Each float32 point within 2^-24 of its magnitude in each coordinate of where the bound has it.)
        const slack = 2 ** -23 * Math.sqrt(3) * (size + 1);
        assert.ok(worst <= b + slack, `${name} #${id}: ${worst} past the bound ${b}`);
        // (Tight on a circle sampled on it; vertexOff's and edgesOff's top circle ends 0.02 off it, in both terms.)
        const moved = name === 'vertexOff' || name === 'edgesOff';
        if (decode.curve(d, e.curve!).kind === 'circle' && worst > 1e-6 && !moved) {
          circles++;
          assert.ok(b <= 1.1 * worst + slack, `${name} #${id}: ${b} against ${worst}`);
        }
        if (name === 'cuspPlaneLone' && worst > 1e-3) kinked++;
        // (The seam: its top end at the vertex, 0.02 off; past the deflection, within the vertex's tolerance.)
        if ((name === 'vertexOff' || name === 'edgesOff') && decode.curve(d, e.curve!).kind === 'line') {
          offEnd++;
          assert.ok(b >= 0.02 - 1e-9 && worst > 0.01, `${name} #${id}: ${b} ${worst}`);
        }
      }
    }
    assert.ok(bounded >= 40 && circles >= 4 && kinked === 1 && offEnd === 2,
      `${runAs}: ${bounded} ${circles} ${kinked} ${offEnd}`);
  }
});
