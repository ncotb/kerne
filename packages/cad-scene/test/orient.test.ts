import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type BrepData, BrepBuilder, writeAnalysis } from '@ncotb/cad-brep';
import { box } from '../../cad-brep/test/models.ts';
import { quads } from './meshes.ts';
import { TARGETS, coded, FallbackTessellator, hasCode, orientResult, shellsOriented, tessellateScene, woundClosed,
  wrongShells, type Scene, type TessellationResult, type Tessellator } from '../src/index.ts';
import { unworded } from './diagnostics.ts';
import { checkSplitOf, splitByPosition, topologyProblems } from '../src/split.ts';
import { NO_MESH_JUDGE, setMeshJudge } from '../src/index.ts';
import './geom-module.ts';

// (No mesh judge on this thread but where a test sets one: the faces a judge would take stay CHECK.unmeasured.)
setMeshJudge(NO_MESH_JUDGE);

/**
 * A 4 mm box with a 1 mm void (faces 21-26 and 1021-1026): the void's shell used as `voidSense` says (false: facing
 * into the void, as it should; true: facing into the material, as a source can give it), the outer one as
 * `outerSense` says; `kind` the body's.
 */
function model(voidSense = false, outerSense = true, kind: 'solid' | 'sheet' = 'solid'): BrepData {
  const b = new BrepBuilder();
  const outer = box(b, [4, 4, 4]);
  const inner = box(b, [1, 1, 1], [1, 1, 1], 1000);
  const body = b.addBody({ kind, members: [{ ref: outer, sense: outerSense }, { ref: inner, sense: voidSense }],
    id: 500 });
  b.addItem({ kind: 'body', ref: body });
  return b.finish();
}

/** The signed volume of `r`'s triangles of the faces `ids`. */
function volume(r: TessellationResult, ids: (id: number) => boolean): number {
  let v = 0;
  for (const f of r.faces) {
    if (f.entityId === null || !ids(f.entityId)) continue;
    for (let k = f.start; k < f.start + f.count; k += 3) {
      const [a, b, c] = [0, 1, 2].map((j) => Array.from(r.positions.subarray(3 * r.indices[k + j]!,
        3 * r.indices[k + j]! + 3))) as [number[], number[], number[]];
      v += (a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!)
        + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)) / 6;
    }
  }
  return Math.round(v * 1e9) / 1e9;
}
const inVoid = (id: number) => id > 1000, outside = (id: number) => id < 1000;

test('orient: woundClosed, each edge used as often each way', () => {
  const tet = [0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2];
  const w = (t: number[], n = 4) => woundClosed(Uint32Array.from(t), n);
  assert.ok(w(tet) && w([]));
  // One triangle turned, one missing, one twice: open or wound both ways.
  assert.ok(!w([...tet.slice(0, 9), 0, 2, 3]) && !w(tet.slice(0, 9)) && !w([...tet, 0, 1, 3]));
  // A triangle alone: its edges 0-1 and 1-2 one way, 0-2 the other (adjacent keys, each edge's own balance).
  assert.ok(!w([0, 1, 2], 3));
  // An edge used four times, twice each way (two tetrahedra on it); an edge from a vertex to itself ignored.
  assert.ok(w([...tet, ...tet.map((v) => (v < 2 ? v : v + 2))], 6) && w([...tet, 1, 1, 2, 2, 1, 1]));
  // Indices near the end of the exact range, and a balance each way that sums to zero over two edges.
  const big = 6e7, a = big - 4;
  assert.ok(w(tet.map((v) => a + v), big));
  assert.ok(!w([0, 1, 2, 0, 1, 3, 2, 3, 0, 3, 2, 1].map((v) => a + v), big));
});

test('orient: a solid whose shells face out of the material left as it is', () => {
  const d = model();
  const r = quads(d);
  assert.equal(volume(r, outside), 64);
  assert.equal(volume(r, inVoid), -1);
  assert.deepEqual(wrongShells(d, r, 0.1), []);
  assert.equal(orientResult(d, r, 0.1), r);
});

test('orient: a void facing into the material, and an outer shell facing in, turned over', () => {
  for (const [voidSense, outerSense, wrong] of [[true, true, [1]], [false, false, [0]], [true, false, [0, 1]]] as
    const) {
    const d = model(voidSense, outerSense);
    const r = quads(d);
    const w = wrongShells(d, r, 0.1);
    assert.deepEqual(w.map((x) => x.shell), wrong);
    assert.deepEqual(w.map((x) => Math.round(x.volume * 1e9) / 1e9), wrong.map((s) => (s === 0 ? -64 : 1)));
    const o = orientResult(d, r, 0.1);
    assert.equal(volume(o, outside), 64);
    assert.equal(volume(o, inVoid), -1);
    assert.deepEqual(o.diagnostics, [coded('warning', 'mesh.turned', { shells: w.map((x) => x.id) })]);
    assert.deepEqual(wrongShells(d, o, 0.1), []);
    // Classes by topology kept through the turn: still closed over them.
    const t = orientResult(d, { ...r, ...splitByPosition(r.positions, r.indices), splitOfBy: 'topology' }, 0.1);
    assert.deepEqual([t.splitOfBy, checkSplitOf(t), topologyProblems(t).problems], ['topology', [], []]);
    if (wrong.length === 1 && wrong[0] === 1) {
      // A vertex of the void's (turned) used by an outer face too: copied for the void, the copy a split of it.
      const inner = r.faces.find((x) => x.entityId! >= 1000)!, outer = r.faces.find((x) => x.entityId! < 1000)!;
      const shared = r.indices[inner.start]!, ix = Uint32Array.from(r.indices);
      ix[outer.start] = shared;
      const u = orientResult(d, { ...r, indices: ix, ...splitByPosition(r.positions, ix), splitOfBy: 'topology' }, 0.1);
      const n = r.positions.length / 3;
      assert.equal(u.positions.length / 3, n + 1);
      assert.deepEqual([u.splitOf![n], checkSplitOf(u)], [shared, []]);
    }
    // With a degenerate triangle (two corners at one position, as backends give them) in a face: judged the same.
    const f = r.faces.find((x) => x.entityId === 1021 || (x.entityId === 21 && wrong[0] === 0))!;
    const [a, b] = [r.indices[f.start]!, r.indices[f.start + 1]!];
    const indices = [...r.indices.subarray(0, f.start + f.count), a, b, b, ...r.indices.subarray(f.start + f.count)];
    const faces = r.faces.map((x) => (x === f ? { ...x, count: x.count + 3 }
      : x.start > f.start ? { ...x, start: x.start + 3 } : x));
    assert.deepEqual(wrongShells(d, { ...r, indices: Uint32Array.from(indices), faces }, 0.1).map((x) => x.shell),
      wrong);
    // The faces' ranges and the rest of the result as they were.
    assert.deepEqual(o.faces, r.faces);
    assert.equal(o.edges, r.edges);
  }
});

test('orient: shells not judged', () => {
  const d = model(true);
  const r = quads(d);
  // A sheet's shells.
  assert.deepEqual(wrongShells(model(true, true, 'sheet'), r, 0.1), []);
  // A face of the void without triangles: its mesh open.
  const without = { ...r, faces: r.faces.map((f) => (f.entityId === 1021 ? { ...f, count: 0 } : f)) };
  assert.deepEqual(wrongShells(d, without, 0.1), []);
  // A face of the void's triangles wound the other way: closed, but not consistently wound.
  const one = r.faces.find((f) => f.entityId === 1022)!;
  const indices = Uint32Array.from(r.indices);
  for (let k = one.start; k < one.start + one.count; k += 3) [indices[k + 1], indices[k + 2]] = [indices[k + 2]!,
    indices[k + 1]!];
  assert.deepEqual(wrongShells(d, { ...r, indices }, 0.1), []);
  // A face of the void's corner moved off: its mesh open there.
  assert.deepEqual(wrongShells(d, quads(d, { face: 1021, corner: 0, by: [0, 0, 0.01] }), 0.1), []);
  // A volume no larger than the shell's area times the deflection: its sign not sure (the void's area 6).
  assert.deepEqual(wrongShells(d, r, 1 / 6).map((x) => x.shell), []);
  assert.deepEqual(wrongShells(d, r, 0.16).map((x) => x.shell), [1]);
  // A face the void shares with another shell (a sheet of it alone): turning the void would turn the sheet's.
  const b = new BrepBuilder();
  const outer = box(b, [4, 4, 4]);
  const inner = box(b, [1, 1, 1], [1, 1, 1], 1000);
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: outer, sense: true },
    { ref: inner, sense: true }] }) });
  // (Face rows in order: the outer box's 0-5, the void's 6-11.)
  const sheet = b.addShell({ kind: 'open', faces: [{ face: 6, sense: true }] });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: sheet, sense: true }] }) });
  const shared = b.finish();
  assert.equal(shared.face.id[6], 1021);
  assert.deepEqual(wrongShells(shared, quads(shared), 0.1), []);
  // The same model without the sheet: the void judged.
  assert.deepEqual(wrongShells(d, quads(d), 0.1).map((x) => x.shell), [1]);
  // A solid's second shell beside its first, not inside it (a source's two lumps in one solid): no void, not judged;
  // inside the first's box, even only just, judged.
  for (const [at, wrong] of [[[5, 1, 1], []], [[1, 1, 3.5], []], [[1, 1, 3], [1]], [[0, 1, 1], [1]],
    [[-0.5, 1, 1], []]] as const) {
    const c = new BrepBuilder();
    const one = box(c, [4, 4, 4]);
    const two = box(c, [1, 1, 1], [...at], 1000);
    c.addItem({ kind: 'body', ref: c.addBody({ kind: 'solid', members: [{ ref: one, sense: true },
      { ref: two, sense: true }] }) });
    const beside = c.finish();
    assert.deepEqual(wrongShells(beside, quads(beside), 0.1).map((x) => x.shell), wrong);
  }
});

test('orient: normals negated; a vertex a turned face shares with another copied', () => {
  const d = model(true);
  const q = quads(d);
  // One of the outer faces' triangles made to use a void corner too (its shell then not judged; the void still is).
  const f = q.faces.find((x) => x.entityId === 21)!;
  const v = q.indices[q.faces.find((x) => x.entityId === 1021)!.start]!;
  const indices = Uint32Array.from(q.indices);
  indices[f.start] = v;
  const n = q.positions.length / 3;
  const normals = new Float32Array(3 * n);
  for (let k = 0; k < n; k++) normals.set([k, 2, 1], 3 * k);
  const r = { ...q, indices, normals };
  const o = orientResult(d, r, 0.1);
  assert.deepEqual(wrongShells(d, r, 0.1).map((x) => x.shell), [1]);
  assert.equal(o.positions.length, q.positions.length + 3);
  assert.deepEqual(Array.from(o.positions.subarray(3 * n)), Array.from(q.positions.subarray(3 * v, 3 * v + 3)));
  // The outer face keeps the vertex and its normal; the void's faces use the copy, its normal negated.
  assert.equal(o.indices[f.start], v);
  assert.deepEqual(Array.from(o.normals!.subarray(3 * v, 3 * v + 3)), [v, 2, 1]);
  assert.deepEqual(Array.from(o.normals!.subarray(3 * n)), [-v, -2, -1]);
  const g = o.faces.find((x) => x.entityId === 1021)!;
  assert.ok(Array.from(o.indices.subarray(g.start, g.start + g.count)).includes(n));
  assert.ok(!Array.from(o.indices.subarray(g.start, g.start + g.count)).includes(v));
  // A vertex only the void uses: negated in place; one only the outer shell uses kept.
  const w = o.indices[g.start + 1]!;
  assert.ok(w < n);
  assert.deepEqual(Array.from(o.normals!.subarray(3 * w, 3 * w + 3)), [-w, -2, -1]);
  const u = o.indices[o.faces.find((x) => x.entityId === 22)!.start]!;
  assert.deepEqual(Array.from(o.normals!.subarray(3 * u, 3 * u + 3)), [u, 2, 1]);
  assert.equal(volume(o, inVoid), -1);
});

/** A backend answering with `r`. */
function backend(r: TessellationResult) {
  const t: Tessellator & { asked: number } = { asked: 0,
    info: { name: 'fake', version: '1', license: 'x', formats: ['cad-brep'], supportsFaceIds: true,
      supportsEdges: true, supportsCurves: false },
    init: async () => {}, tessellate: async () => { t.asked++; return r; }, dispose: () => {} };
  return t;
}

test('tessellateScene and the fallback orient (orient: false opts out)', async () => {
  const d = model(true);
  const scene = (): Scene => ({ unit: 'millimetre', components: [], roots: [], materials: [], layers: [],
    overrides: [], properties: {}, diagnostics: [], parts: [{ name: 'p', sources: [{ format: 'step', id: 7 }],
      properties: {}, origin: [0, 0, 0], lods: [], brep: { model: d } }] });
  const turned = ['mesh.turned', { shells: wrongShells(d, quads(d), 0.1).map((x) => x.id) }];
  const s = scene();
  // (The target's verdicts aside: crit-oriented's warnings on the faces of the shells turned.)
  const own = (d: { code?: string }) => d.code !== 'face.verdict' && d.code !== 'target.summary';
  const out = await tessellateScene(s, backend(quads(d)), { target: 'rendering', linearDeflection: 0.1 });
  assert.deepEqual(out.diagnostics.filter(own).map((x) => [x.code, x.data]), [turned]);
  const mesh = s.parts[0]!.lods[0]!.mesh;
  const asResult = { ...quads(d), positions: mesh.positions, indices: mesh.indices,
    faces: mesh.faces.map((f) => ({ entityId: f.source, start: f.start, count: f.count })) };
  assert.equal(volume(asResult, inVoid), -1);
  const off = scene();
  const kept = await tessellateScene(off, backend(quads(d)), { target: 'rendering', linearDeflection: 0.1,
    orient: false });
  assert.deepEqual(kept.diagnostics.filter(own), []);
  const m2 = off.parts[0]!.lods[0]!.mesh;
  assert.equal(volume({ ...asResult, positions: m2.positions, indices: m2.indices }, inVoid), 1);
  const req = { format: 'cad-brep' as const, target: TARGETS.rendering, data: new Uint8Array(d.buffer),
    linearDeflection: 0.1,
    angularDeflection: 0.5 };
  for (const orient of [true, false]) {
    const t = new FallbackTessellator(backend(quads(d)), backend(quads(d)), { orient });
    await t.init();
    const res = await t.tessellate(req);
    assert.equal(volume(res, inVoid), orient ? -1 : 1);
    assert.deepEqual(res.diagnostics.filter((x) => hasCode(x, 'mesh.turned')).map((x) => [x.code, x.data]),
      orient ? [turned] : []);
  }
});

test('a healed model whose shells healing oriented: a mesh turned is the backend\'s doing, said as such', async () => {
  // The model's shells as healing recorded them (analysis shell rows, facing found by the volume); the backend's mesh
  // of the void facing into the material all the same.
  const d = model(true), r = quads(d);
  const head = {
    analysis: { model: new Array(8).fill(0), uncertainty: [1e-6], measureRelTol: [NaN], measureProject: [0] } };
  const analysis = writeAnalysis({ ...head, shell: { volume: [64, 0, 1, 0], facing: [1, 1], facingFrom: [1, 1],
    turned: [0, 0] } });
  assert.ok(shellsOriented(analysis) && shellsOriented(new Uint8Array(analysis.buffer)));
  assert.ok(!shellsOriented(undefined) && !shellsOriented(writeAnalysis(head)));
  const w = wrongShells(d, r, 0.1);
  const o = orientResult(d, r, 0.1, { backend: 'fake 1' });
  assert.equal(volume(o, inVoid), -1);
  const healed = (by: string) => ({ severity: 'warning', code: 'mesh.turned', data: { shells: w.map((x) => x.id),
    healed: by } });
  assert.deepEqual(o.diagnostics.map(unworded), [healed('fake 1')]);
  // tessellateScene names its backend; the fallback the tessellator that meshed it.
  const s: Scene = { unit: 'millimetre', components: [], roots: [], materials: [], layers: [], overrides: [],
    properties: {}, diagnostics: [], parts: [{ name: 'p', sources: [{ format: 'step', id: 7 }], properties: {},
      origin: [0, 0, 0], lods: [], brep: { model: d, analysis } }] };
  const b = backend(quads(d));
  const own = (d: { code?: string }) => d.code !== 'face.verdict' && d.code !== 'target.summary';
  const out = await tessellateScene(s, b, { target: 'rendering', linearDeflection: 0.1 });
  assert.deepEqual(out.diagnostics.filter(own).map(unworded), [{ ...healed(`${b.info.name} ${b.info.version}`),
    source: { format: 'step', id: 7 } }]);
  const t = new FallbackTessellator(backend(quads(d)), backend(quads(d)));
  await t.init();
  const res = await t.tessellate({ target: TARGETS.rendering, format: 'cad-brep', data: new Uint8Array(d.buffer),
    linearDeflection: 0.1, angularDeflection: 0.5, analysis: new Uint8Array(analysis.buffer) });
  assert.deepEqual(res.diagnostics.map(unworded), [healed(`${b.info.name} ${b.info.version}`)]);
});

test('orient: a turned face\'s crit-angle the turned mesh\'s, judged against its sense where healing oriented the '
  + 'shells, else unchecked; its crit-distance kept', async () => {
  const { init, meshJudge: oracleJudge } = await import('../../cad-oracle/src/index.ts');
  const { CHECK, faceRecords, meshJudge, MeshJudgeError, NO_MESH_JUDGE, setMeshJudge } =
    await import('../src/index.ts');
  // The box's void wound into the material by the backend (the model right): orientResult turns it.
  const d = model();
  const q = quads(d);
  const indices = Uint32Array.from(q.indices);
  for (const f of q.faces) if (inVoid(f.entityId!)) for (let k = f.start; k < f.start + f.count; k += 3) {
    [indices[k + 1], indices[k + 2]] = [indices[k + 2]!, indices[k + 1]!];
  }
  const real = oracleJudge(await init()), asked: number[][] = [], before = meshJudge();
  setMeshJudge({ name: real.name, judge: (m, x, defl) => {
    asked.push(x.faces.map((f) => f.entityId!));
    return real.judge(m, x, defl);
  } });
  try {
    const shipped = { ...q, indices };
    const r = { ...shipped, records: faceRecords({ linearDeflection: 0.1 }, shipped, d) };
    // As a backend classing its triangles would give them (thin facets measured, some excluded): the judge classes
    // none, so a turned face's thin facets go unmeasured and its excluded to 0; the others' kept.
    const k1021 = r.records.entityId.indexOf(1021), k21 = r.records.entityId.indexOf(21);
    for (const k of [k1021, k21]) {
      r.records.thinAngleCheck[k] = CHECK.bounded, r.records.maxThinAngleDeviationDegrees[k] = 7;
      r.records.angleExcludedTriangles[k] = 2;
    }
    const thin = (x: TessellationResult, k: number) => [x.records!.thinAngleCheck[k],
      x.records!.maxThinAngleDeviationDegrees[k], x.records!.angleExcludedTriangles[k]];
    const at = (x: TessellationResult, id: number) => {
      const k = x.records!.entityId.indexOf(id);
      return [x.records!.deflectionCheck[k], x.records!.maxSurfaceDeflectionMillimeters[k],
        x.records!.surfaceAngleCheck[k], x.records!.maxSurfaceAngleDeviationDegrees[k]];
    };
    // As shipped: the void's facets against their faces' senses, 180 degrees; the outer faces' 0.
    assert.ok(Math.abs(at(r, 1021)[3]! - 180) < 1e-4 && at(r, 21)[3]! < 1e-4, `${at(r, 1021)} ${at(r, 21)}`);
    asked.length = 0;
    const healed = orientResult(d, r, 0.1, { backend: 'fake' });
    // (Only the turned faces judged again.)
    assert.deepEqual(asked, [[1021, 1022, 1023, 1024, 1025, 1026]]);
    assert.deepEqual(at(healed, 1021).slice(0, 3), [CHECK.sampled, at(r, 1021)[1], CHECK.sampled]);
    assert.ok(at(healed, 1021)[3]! < 1e-4, `${at(healed, 1021)}`);
    assert.deepEqual(at(healed, 21), at(r, 21));
    assert.deepEqual(thin(healed, k1021), [CHECK.unmeasured, NaN, 0]);
    assert.deepEqual(thin(healed, k21), [CHECK.bounded, 7, 2]);
    const unhealed = orientResult(d, r, 0.1);
    assert.deepEqual(at(unhealed, 1021), [CHECK.sampled, at(r, 1021)[1], CHECK.unmeasured, NaN]);
    assert.deepEqual(at(unhealed, 21), at(r, 21));
    // Healed on a thread with NO_MESH_JUDGE: unmeasured; none set: thrown; unhealed, unmeasured either way.
    setMeshJudge(NO_MESH_JUDGE);
    assert.deepEqual(at(orientResult(d, r, 0.1, { backend: 'fake' }), 1021).slice(2), [CHECK.unmeasured, NaN]);
    setMeshJudge(undefined);
    assert.throws(() => orientResult(d, r, 0.1, { backend: 'fake' }),
      (e) => e instanceof MeshJudgeError && e.code === 'noMeshJudge');
    assert.deepEqual(at(orientResult(d, r, 0.1), 1021).slice(2), [CHECK.unmeasured, NaN]);
  } finally {
    setMeshJudge(before);
  }
});
