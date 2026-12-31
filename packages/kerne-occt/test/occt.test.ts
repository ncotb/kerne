// Needs the built module (./build.sh) and the corpus checkout's cube (test_corpus/third_party/pull.sh); skipped
// without them.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { artifact, inputsHash } from '../../../scripts/check-dist.ts';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { AREA_ORACLE_ID } from '@ncotb/cad-oracle';
import { TARGETS, BackendError, type BackendErrorCode, coded, failedPart, hasCode, meshDeflections, openEdgesMessage,
  partInstances,
  type Part, tessellateScene } from '@ncotb/cad-scene';
import { buildSubset, parseStep } from '@ncotb/step-parser';
import { STEP_ADAPTER, STEP_WRITER_VERSION, StepTessellator } from '@ncotb/step-export';

/** A BackendError with `code`, and `and` of it. */
const backendError = (code: BackendErrorCode, and: (e: BackendError) => boolean = () => true) => (e: unknown) =>
  e instanceof BackendError && e.code === code && and(e);
import { importStep } from '@ncotb/step-import';
import { MAX_MESSAGE_CHARS, MAX_MESSAGES, Messages, OcctTessellator, type OcctFactory,
  type OcctInitOptions } from '../src/index.ts';
import { init as initOracle, meshJudge as oracleJudge } from '@ncotb/cad-oracle';
import { setMeshJudge } from '@ncotb/cad-scene';
import '../../cad-scene/test/host-modules.ts';

// (cad-oracle as this thread's mesh judge, as each worker has it: results are recorded or tidied here too.)
setMeshJudge(oracleJudge(await initOracle()));

const root = path.resolve(import.meta.dirname, '../../..');

/** Each loaded part's file: what its STEP subset is cut from (subsetOf). */
const fileOf = new WeakMap<Part, Uint8Array>();
async function load(f: string) {
  const bytes = new Uint8Array(fs.readFileSync(f));
  const r = await importStep(bytes);
  for (const p of r.scene.parts) {
    fileOf.set(p, bytes);
    const factor = r.semantics.structure.representations.get(rootOf(p))?.context?.lengthUnit?.factor;
    unitOf.set(p, (factor ?? 1e-3) * 1000);
  }
  return r;
}
/** Millimetres per the unit of a part's representation in its file: its subset's unit (the scene's are mm). */
const unitOf = new Map<Part, number>();
const fileUnit = (p: Part) => unitOf.get(p)!;
/** A part's origin in its subset's unit. */
const fileOrigin = (p: Part) => p.origin.map((x) => x / fileUnit(p)) as [number, number, number];
/** A part's shape representation's id. */
const rootOf = (p: Part) => p.sources[0]!.id;
/** A part's subset of its file: its representation and what it reaches, mapped items left out (as OCCT gets it). */
function subsetOf(p: Part): Uint8Array {
  const file = parseStep(fileOf.get(p)!), rep = file.index.position(rootOf(p));
  const items = file.instanceAt(rep);
  const refs = 'type' in items && items.attrs[1] ? items.attrs[1] : undefined;
  const ids = refs?.k === 'refs' ? Array.from(refs.v) : [];
  const exclude = new Set(ids.map((id) => file.index.position(id)).filter((q) => q >= 0
    && file.index.typeName(q) === 'MAPPED_ITEM'));
  return buildSubset(file, [rep], { exclude }).bytes;
}
const cube = path.join(root, 'test_corpus/third_party/occt-import-js/test/testfiles/cube-10x10mm/Cube 10x10.stp');
const built = fs.existsSync(path.join(import.meta.dirname, '../dist/kerne_occt.wasm'));
const skip = !built ? 'kerne-occt not built (run packages/kerne-occt/build.sh)' : !fs.existsSync(
  cube) ? 'corpus not fetched' : false;

test('a 10 mm cube: faces with entity ids, edges, the origin subtracted in double precision', { skip }, async () => {
  const tess = new OcctTessellator();
  await tess.init();
  const { scene } = await load(cube);
  assert.equal(scene.parts.length, 1);
  const part = scene.parts[0]!;
  assert.ok(part.brep);
  const req = { format: 'step' as const, target: TARGETS.rendering, data: subsetOf(part), rootId: rootOf(part),
    linearDeflection: 0.01,
    angularDeflection: 0.5, edges: true };
  const plain = await tess.tessellate(req);
  assert.deepEqual(plain.diagnostics, []);
  assert.deepEqual(plain.origin, [0, 0, 0]);
  // Six planar faces, each two triangles, each with a distinct ADVANCED_FACE id; twelve shared edges.
  assert.equal(plain.faces.length, 6);
  assert.ok(plain.faces.every((f) => f.entityId !== null && f.count === 6));
  assert.equal(new Set(plain.faces.map((f) => f.entityId)).size, 6);
  assert.equal(plain.indices.length, 36);
  assert.deepEqual(plain.edges!.map((e) => e.kind), Array(12).fill('shared'));
  assert.ok(plain.edges!.every((e) => e.entityId !== null && Math.abs(e.dihedral! - Math.PI / 2) < 1e-6));
  const span = (a: Float32Array, k: number) => { let lo = Infinity, hi = -Infinity;
    for (let i = k; i < a.length; i += 3) { lo = Math.min(lo, a[i]!); hi = Math.max(hi, a[i]!); } return hi - lo; };
  assert.deepEqual([0, 1, 2].map((k) => span(plain.positions, k)), [10, 10, 10]);
  // With an origin, each position is the double-precision difference rounded once to float32 (the cube's coordinates
  // are exact in float32, so plain.positions holds them exactly).
  const origin: [number, number, number] = [1e7 + 0.1, -2e7 + 0.3, 0.7];
  const shifted = await tess.tessellate({ ...req, origin });
  assert.deepEqual(shifted.origin, origin);
  for (let i = 0; i < plain.positions.length; i++) assert.equal(shifted.positions[i],
    Math.fround(plain.positions[i]! - origin[i % 3]!));
  assert.equal(shifted.edgePositions![0], Math.fround(plain.edgePositions![0]! - origin[0]));
  // Through the driver: the importer's origin is the cube's centre (positions as made, off the grid).
  const { meshes } = await tessellateScene(scene, new StepTessellator(tess),
    { target: 'rendering', linearDeflection: 0.01, angularDeflection: 0.5, quantizePositions: false });
  const mesh = meshes.get(0)!;
  assert.deepEqual(mesh.origin, part.origin);
  assert.ok(mesh.positions!.every((x) => Math.abs(x) <= 5 + 1e-6)); // within +/-5 mm of the centre
  assert.equal([...partInstances(scene)].length, 1);
});

test('measures: each face\'s area, perimeter and soundness when asked for, by its ADVANCED_FACE id', { skip },
  async () => {
  const tess = new OcctTessellator();
  await tess.init();
  const { scene } = await load(cube);
  const part = scene.parts[0]!;
  const req = { format: 'step' as const, target: TARGETS.rendering, data: subsetOf(part), rootId: rootOf(part),
    linearDeflection: 0.01, angularDeflection: 0.5 };
  assert.equal((await tess.tessellate(req)).measures, undefined);
  const r = await tess.tessellate({ ...req, measures: true });
  // Six faces of 10 x 10 mm, each bounded by 40 mm, sound; the ids those of the faces' ranges.
  assert.equal(r.measures!.length, 6);
  assert.deepEqual(r.measures!.map((m) => m.entityId).sort(), r.faces.map((f) => f.entityId).sort());
  for (const m of r.measures!) {
    assert.ok(Math.abs(m.area - 100) < 1e-6 && Math.abs(m.perimeter - 40) < 1e-6 && m.valid, JSON.stringify(m));
  }
  // And the next request without them has none (the switch is per request).
  assert.equal((await tess.tessellate(req)).measures, undefined);
  // Through the driver: kept on the part, by the backend's name and version (and the STEP writer's on the STEP
  // route).
  await tessellateScene(scene, tess, { target: 'rendering', linearDeflection: 0.01, angularDeflection: 0.5 });
  assert.equal(part.measures!.by, `${tess.info.name} ${tess.info.version}`);
  assert.equal(part.measures!.faces.size, 6);
  const viaStep = new OcctTessellator({ route: 'step' });
  await viaStep.init();
  const step = new StepTessellator(viaStep);
  const again = (await load(cube)).scene;
  await tessellateScene(again, step, { target: 'rendering', linearDeflection: 0.01, angularDeflection: 0.5 });
  const m = again.parts[0]!.measures!;
  assert.equal(m.by,
    `${step.info.name} ${viaStep.info.version}, STEP writer ${STEP_WRITER_VERSION}, adapter ${STEP_ADAPTER}`);
  assert.equal(m.faces.size, 6);
  viaStep.dispose();
});

test('unreadable input: an error diagnostic, an empty result', { skip: built ? false : 'kerne-occt not built' },
  async () => {
  // (The module: natively OCCT's printing is on the part only in a pool's child process, runas.test.ts.)
  const tess = new OcctTessellator();
  await tess.init({ runAs: 'wasm' });
  const r = await tess.tessellate(
    { target: TARGETS.rendering, format: 'step', data: new TextEncoder().encode('not STEP'), linearDeflection: 1,
      angularDeflection: 0.5 });
  assert.equal(r.indices.length, 0);
  // OCCT's own message, then the failure.
  assert.deepEqual(r.diagnostics, [
    coded('warning', 'occt.printed', { text: 'ERR StepFile : Undefined Parsing: Line 2: Incorrect syntax: '
      + 'unexpected TYPE, expecting STEP', charsLeftOut: 0 }),
    { severity: 'error', message: 'OCCT: read failed', code: 'mesh.partFailed',
      data: { backend: 'OCCT', kind: 'readFailed', reason: 'read failed' } },
  ]);
  await assert.rejects(new OcctTessellator().tessellate(
    { target: TARGETS.rendering, format: 'step', data: new Uint8Array(), linearDeflection: 1, angularDeflection: 0.5 }),
    backendError('notInitialized'));
});

test('a part OCCT throws on: its text in the diag as given, quotes and backslashes escaped (the builder alone: no '
  + 'input is known to make OCCT say one)', { skip: built ? false : 'kerne-occt not built' }, async () => {
  const factory = (await import(new URL('../dist/kerne_occt.mjs', import.meta.url).href)).default as unknown as
    (arg: object) => Promise<{ HEAPU8: Uint8Array; _malloc(n: number): number; _free(p: number): void;
      _occt_test_failure_diag(p: number): void; _occt_diag(): number; UTF8ToString(p: number): string }>;
  const module = await WebAssembly.compile(fs.readFileSync(new URL('../dist/kerne_occt.wasm', import.meta.url)));
  const instantiateWasm = (imports: WebAssembly.Imports, done: (i: WebAssembly.Instance) => void) => {
    void WebAssembly.instantiate(module, imports).then(done);
    return {};
  };
  const m = await factory({ instantiateWasm, print: () => {}, printErr: () => {} });
  const what = 'BRep_API: "command" not done at C:\\occt\\x';
  const bytes = new TextEncoder().encode(what);
  const p = m._malloc(bytes.length + 1);
  m.HEAPU8.set(bytes, p);
  m.HEAPU8[p + bytes.length] = 0;
  m._occt_test_failure_diag(p);
  m._free(p);
  assert.deepEqual(JSON.parse(m.UTF8ToString(m._occt_diag())), { error: 'Standard_Failure', what });
});

test("OCCT's messages: warnings on the part, never printed", { skip }, async () => {
  // (The module: natively OCCT's printing is on the part only in a pool's child process, runas.test.ts.)
  const tess = new OcctTessellator();
  await tess.init({ runAs: 'wasm' });
  const { scene } = await load(cube);
  const part = scene.parts[0]!;
  assert.ok(part.brep);
  // A reference to an entity that isn't there: OCCT prints a count of them, and reads the rest.
  const text = new TextDecoder().decode(subsetOf(part));
  const end = text.lastIndexOf('ENDSEC;');
  const dangling = new TextEncoder().encode(
    `${text.slice(0, end)}#900000=VERTEX_POINT('',#900001);\n${text.slice(end)}`);
  const req = { format: 'step' as const, target: TARGETS.rendering, data: dangling, rootId: rootOf(part),
    linearDeflection: 0.01,
    angularDeflection: 0.5 };
  const printed: unknown[] = [];
  const restore = [process.stdout, process.stderr].map((s) => {
    const write = s.write;
    s.write = ((c: unknown) => (printed.push(c), true)) as typeof s.write;
    return () => { s.write = write; };
  });
  let r, clean;
  try {
    r = await tess.tessellate(req);
    clean = await tess.tessellate({ ...req, data: subsetOf(part) });
  } finally {
    for (const f of restore) f();
  }
  assert.deepEqual(printed, []);
  assert.deepEqual(r.diagnostics,
    [coded('warning', 'occt.printed', { text: 'ERR StepReaderData : Unresolved Reference : Fails Count : 1',
      charsLeftOut: 0 })]);
  assert.equal(r.indices.length, 36);
  assert.deepEqual(clean.diagnostics, []);
});

test("OCCT's messages: at most MAX_MESSAGES of MAX_MESSAGE_CHARS in all, the rest counted", () => {
  const many = new Messages();
  for (let i = 0; i < MAX_MESSAGES + 3; i++) many.add(`*** ERR ${i} ***`);
  many.add('');
  const d = many.diagnostics();
  assert.deepEqual(d, [...Array.from({ length: MAX_MESSAGES },
    (_, i) => coded('warning', 'occt.printed', { text: `ERR ${i}`, charsLeftOut: 0 })),
  coded('warning', 'occt.printedLeftOut', { count: 3 })]);
  const long = new Messages();
  long.add('a'.repeat(MAX_MESSAGE_CHARS - 10));
  long.add('b'.repeat(30));
  long.add('c');
  assert.deepEqual(long.diagnostics(), [
    coded('warning', 'occt.printed', { text: 'a'.repeat(MAX_MESSAGE_CHARS - 10), charsLeftOut: 0 }),
    coded('warning', 'occt.printed', { text: 'b'.repeat(10), charsLeftOut: 20 }),
    coded('warning', 'occt.printedLeftOut', { count: 1 })]);
  assert.deepEqual(new Messages().diagnostics(), []);
});

const gbssr = path.join(root, 'test_corpus/third_party/gkv311-opencascade-dataset/step/trj8_c2-ac-214.stp');
test("a geometrically bounded surface representation: the geometric set's surface meshed, with its id; a wireframe's "
  + "curve", { skip: skip || (!fs.existsSync(gbssr) && 'corpus not fetched') }, async () => {
  const tess = new OcctTessellator();
  await tess.init();
  const { scene } = await load(gbssr);
  // The annotation-only representation #62 isn't a part; the wireframe #248 has no faces, only its curve set's
  // B-spline #72, returned without asking for edges.
  assert.deepEqual(scene.parts.map((p) => p.brep && rootOf(p)), [248, 245]);
  const { meshes, diagnostics } = await tessellateScene(scene, new StepTessellator(tess),
    { target: 'rendering', linearDeflection: 0.1, angularDeflection: 0.5 });
  assert.deepEqual(diagnostics, []);
  const wire = meshes.get(0)!;
  assert.deepEqual([wire.indices.length, wire.faces, wire.edges, wire.points], [0, [], undefined, undefined]);
  assert.deepEqual(wire.curves!.map((c) => [c.source, c.start]), [[72, 0]]);
  assert.ok(wire.curves![0]!.count > 2 && wire.curvePositions!.length === 3 * wire.curves![0]!.count);
  // One face, from the CURVE_BOUNDED_SURFACE #235 (styled green: the part's material).
  assert.deepEqual(meshes.get(1)!.faces.map((f) => f.source), [235]);
  assert.deepEqual(scene.materials[scene.parts[1]!.material!]!.color, [0, 1, 0]);
  tess.dispose();
});

const step = (name: string) => path.join(root, 'test_corpus/third_party/gkv311-opencascade-dataset/step', name);
const area = (r: { positions: Float32Array; indices: Uint32Array }) => {
  let a = 0;
  const p = r.positions, ix = r.indices;
  for (let k = 0; k < ix.length; k += 3) {
    const [i, j, l] = [ix[k]! * 3, ix[k + 1]! * 3, ix[k + 2]! * 3];
    const u = [p[j]! - p[i]!, p[j + 1]! - p[i + 1]!, p[j + 2]! - p[i + 2]!],
      v = [p[l]! - p[i]!, p[l + 1]! - p[i + 1]!, p[l + 2]! - p[i + 2]!];
    a += Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
  }
  return a;
};
const closed = [step('trj4_k1_geo-pe-214.stp'), step('bug28414_bug_toroidal_surface.stp')];
test('a lone boundary on a sphere or torus: the small region in a geometric set, the face as written otherwise',
  { skip: skip || (!closed.every((f) => fs.existsSync(f)) && 'corpus not fetched') }, async () => {
  const tess = new OcctTessellator();
  await tess.init();
  const areaOf = async (f: string) => {
    const { scene } = await load(f);
    const p = scene.parts.find((q) => !!q.brep && !/WIREFRAME/.test(String(q.properties.representation)));
    assert.ok(p?.brep);
    return area(await tess.tessellate(
      { target: TARGETS.rendering, format: 'step', data: subsetOf(p), rootId: rootOf(p), origin: fileOrigin(p),
      linearDeflection: 0.2 / fileUnit(p),
      angularDeflection: 0.3 }));
  };
  // In inches: 9.07 as OCCT 7.6 reads it, matching the other writers' copies of the model (tc 5838 mm^2, md 5756 mm^2);
  // 10.56 with OCCT 8's natural bounds on the six curve-bounded spheres and tori.
  const gbssr = await areaOf(closed[0]!);
  assert.ok(Math.abs(gbssr - 9.07) < 0.05, `${gbssr}`);
  // OCCT's own test of bug 28414 expects 3593.35 mm^2; with the 7.6 healing it would be 156.
  const face = await areaOf(closed[1]!);
  assert.ok(Math.abs(face - 3593.35) < 0.01 * 3593.35, `${face}`);
  tess.dispose();
});

const conical = path.join(root,
  'test_corpus/third_party/occt-import-js/test/testfiles/conical-surface/conical-surface.step');
test("our patch 0001: a cone whose seam pcurves slope by 3e-14 in U meshed (OCCT 8.1's seam amplifier swapped them)",
  { skip: skip || (!fs.existsSync(conical) && 'corpus not fetched') }, async () => {
  const tess = new OcctTessellator();
  await tess.init();
  assert.match(tess.info.version, / \+ patches [^,]*0001-brepmesh-cone-seam-pcurves/);
  const { scene } = await load(conical);
  const p = scene.parts[0]!;
  assert.ok(p.brep);
  const r = await tess.tessellate({ target: TARGETS.rendering, format: 'step', data: subsetOf(p), rootId: rootOf(p),
    origin: fileOrigin(p),
    linearDeflection: 0.1 / fileUnit(p), angularDeflection: 0.5 });
  tess.dispose();
  const cone = r.faces.filter((f) => f.entityId === 78);
  assert.ok(cone.length && cone.every((f) => f.count > 0), JSON.stringify(r.faces));
  // The frustum's lateral area, pi (R + r) s, in square inches: 0.69515.
  const a = cone.reduce((t, f) => t + area({ positions: r.positions, indices: r.indices.subarray(f.start,
    f.start + f.count) }), 0);
  assert.ok(Math.abs(a - 0.69515) < 0.01 * 0.69515, `${a}`);
  assert.ok(!r.diagnostics.some((d) => hasCode(d, 'mesh.facesFailed')), JSON.stringify(r.diagnostics));
});

const oneFails = step('trj7_b1-ec-214.stp');
test('a face that fails to mesh is an error, in a part meshed otherwise (not a failed part)',
  { skip: skip || (!fs.existsSync(oneFails) && 'corpus not fetched') }, async () => {
  const tess = new OcctTessellator();
  await tess.init();
  const { scene } = await load(oneFails);
  const p = scene.parts[0]!;
  assert.equal(rootOf(p), 10);
  const r = await tess.tessellate({ target: TARGETS.rendering, format: 'cad-brep',
    data: new Uint8Array(p.brep!.model.buffer), origin: p.origin,
    ...meshDeflections({ profile: 'medium' }) });
  tess.dispose();
  assert.deepEqual(r.diagnostics.filter((d) => d.code === 'mesh.facesFailed'),
    [{ severity: 'error', message: '1 faces failed to mesh', code: 'mesh.facesFailed',
      data: { count: 1, faces: [] } }]);
  assert.ok(r.indices.length > 0 && !failedPart(r));
});

test('with measures, the area oracle\'s areas (cad-scene\'s), by face id; none without, or on the STEP route',
  { skip }, async () => {
  const tess = new OcctTessellator();
  await tess.init();
  const q = (await load(cube)).scene.parts.find((x) => x.brep)!;
  const req = { format: 'cad-brep' as const, target: TARGETS.rendering, data: new Uint8Array(q.brep!.model.buffer),
    origin: q.origin,
    ...meshDeflections({ profile: 'medium' }) };
  const r = await tess.tessellate({ ...req, measures: true });
  const none = await tess.tessellate(req);
  tess.dispose();
  // The 10 mm cube's six faces.
  assert.equal(r.oracle!.length, 6);
  for (const o of r.oracle!) {
    assert.ok(Math.abs(o.area - 100) < 1e-9 && Math.abs(o.perimeter - 40) < 1e-9, JSON.stringify(o));
    assert.ok(r.measures!.some((m) => m.entityId === o.entityId));
  }
  assert.equal(none.oracle, undefined);
});

const open = step('bug28118_18547.stp');
test('faces whose meshes miss each other along 2 edges: an error saying so, edges asked for or not, both routes',
  { skip: skip || (!fs.existsSync(open) && 'corpus not fetched') }, async () => {
  const { scene } = await load(open);
  const p = scene.parts.find((q) => q.brep && rootOf(q) === 11)!;
  const want = { severity: 'error', message: openEdgesMessage(2), code: 'mesh.openEdges',
    data: { count: 2, edges: [4093, 4161] } };
  const req = { format: 'cad-brep' as const, target: TARGETS.rendering, data: new Uint8Array(p.brep!.model.buffer),
    origin: p.origin,
    ...meshDeflections({ profile: 'medium' }) };
  const native = new OcctTessellator();
  await native.init();
  for (const edges of [true, false]) {
    const r = await native.tessellate({ ...req, edges });
    assert.deepEqual(r.diagnostics.filter((d) => d.severity === 'error'), [want]);
    assert.equal(r.edges !== undefined, edges);
    assert.ok(r.indices.length > 0 && !failedPart(r));
  }
  native.dispose();
  // The STEP route: judged by StepTessellator, on the model's ids (OCCT's own are the file's).
  const viaStep = new OcctTessellator({ route: 'step' });
  await viaStep.init();
  const r = await new StepTessellator(viaStep).tessellate(req);
  viaStep.dispose();
  assert.deepEqual(r.diagnostics.filter((d) => d.severity === 'error'), [want]);
  assert.equal(r.edges, undefined);
  // A closed part (the cube): none.
  const closed = new OcctTessellator();
  await closed.init();
  const q = (await load(cube)).scene.parts.find((x) => x.brep)!;
  const rq = await closed.tessellate({ ...req, data: new Uint8Array(q.brep!.model.buffer), origin: q.origin });
  closed.dispose();
  assert.ok(rq.indices.length > 0);
  assert.deepEqual(rq.diagnostics.filter((d) => d.severity === 'error'), []);
});

const mixed = step('trj6_as1-td-214.stp');
test("a solid with a curve set beside it: the set's curves and points, by id, minus the origin, apart from the edges",
  { skip: skip || (!fs.existsSync(mixed) && 'corpus not fetched') }, async () => {
  const tess = new OcctTessellator();
  await tess.init();
  const { scene } = await load(mixed);
  const p = scene.parts.find((q) => q.brep && rootOf(q) === 830);
  assert.ok(p?.brep);
  const r = await tess.tessellate(
    { target: TARGETS.rendering, format: 'step', data: subsetOf(p), rootId: 830, origin: p.origin,
      linearDeflection: 0.1,
      angularDeflection: 0.5, edges: true });
  assert.ok(r.indices.length > 0);
  assert.ok(r.edges!.length > 0 && r.edges!.every((e) => e.kind !== 'free'));
  // #823's elements: the trimmed lines #807 and #812, and fourteen points.
  assert.deepEqual(r.curves!.map((c) => [c.entityId, c.count]), [[807, 2], [812, 2]]);
  assert.deepEqual([...r.pointIds!].sort(), [799, 800, 801, 802, 813, 814, 815, 816, 817, 818, 819, 820, 821, 822]);
  const at = (a: Float32Array, k: number) => [a[3 * k]!, a[3 * k + 1]!, a[3 * k + 2]!];
  assert.deepEqual(at(r.points!, r.pointIds!.indexOf(813)),
    [47.5 - p.origin[0], 62.00961894 - p.origin[1], -p.origin[2]].map(Math.fround));
  const ends = [0, 1].map((k) => at(r.curvePositions!, k));
  assert.ok(ends.some((q) => q.every((x, i) => Math.abs(x - [40, 75, 0][i]! + p.origin[i]!) < 1e-4)),
    JSON.stringify(ends));
  tess.dispose();
});

const wireframes = [step('trj6_c1-pe-214.stp'), step('trj5_k1-ct-214.stp')];
test("curve ids: a composite curve's segments take the composite's, an edge-based wireframe's curves their edges'",
  { skip: skip || (!wireframes.every((f) => fs.existsSync(f)) && 'corpus not fetched') }, async () => {
  const tess = new OcctTessellator();
  await tess.init();
  const ids = async (f: string, root: number) => {
    const { scene } = await load(f);
    const p = scene.parts.find((q) => q.brep && rootOf(q) === root);
    assert.ok(p?.brep);
    const r = await tess.tessellate(
      { target: TARGETS.rendering, format: 'step', data: subsetOf(p), rootId: root, origin: fileOrigin(p),
        linearDeflection: 0.1 / fileUnit(p),
      angularDeflection: 0.5 });
    assert.deepEqual(r.diagnostics, []);
    return r.curves!.map((c) => c.entityId);
  };
  // #312 of four segments, #322 and #332 of one each.
  assert.deepEqual(await ids(wireframes[0]!, 537), [312, 312, 312, 312, 322, 332]);
  // Sixteen CONNECTED_EDGE_SETs of one EDGE_CURVE each.
  assert.deepEqual(await ids(wireframes[1]!, 38),
    [31, 47, 59, 69, 83, 95, 107, 117, 131, 143, 155, 165, 179, 191, 203, 213]);
  tess.dispose();
});

test('an abort inside OCCT (a trap) fails the part, coded (mesh.partFailed, aborted), and the next call gets a new '
  + 'instance; any other throw is thrown, the instance kept', { skip }, async () => {
  const bytes = fs.readFileSync(new URL('../dist/kerne_occt.wasm', import.meta.url));
  const factory = (await import(new URL('../dist/kerne_occt.mjs', import.meta.url).href)).default as OcctFactory;
  const { scene } = await load(cube);
  const part = scene.parts[0]!;
  const req = { format: 'step' as const, target: TARGETS.rendering, data: subsetOf(part), rootId: rootOf(part),
    linearDeflection: 0.01,
    angularDeflection: 0.5 };
  // (Each instance's _occt_tessellate made to throw `next` once, as the module does when OCCT aborts.)
  let instances = 0, next: Error | undefined;
  const tess = new OcctTessellator();
  await tess.init({ glue: async (arg) => {
    instances++;
    const m = await factory(arg) as Record<string, unknown>;
    const call = m._occt_tessellate as (...a: number[]) => number;
    m._occt_tessellate = (...a: number[]) => {
      const e = next;
      next = undefined;
      if (e) throw e;
      return call(...a);
    };
    return m;
  }, wasm: bytes, version: 'x' });
  try {
    const good = await tess.tessellate(req);
    assert.ok(good.indices.length > 0);
    next = new WebAssembly.RuntimeError('unreachable');
    const r = await tess.tessellate(req);
    assert.equal(r.indices.length, 0);
    assert.deepEqual(r.faces, []);
    assert.deepEqual(r.diagnostics, [coded('error', 'mesh.partFailed',
      { backend: 'OCCT', kind: 'aborted', reason: 'aborted inside OCCT' })]);
    assert.equal(instances, 1);
    assert.deepEqual(await tess.tessellate(req), good);
    assert.equal(instances, 2);
    // Not a trap: ours to throw, and the instance (not dead) kept.
    next = new TypeError('x');
    await assert.rejects(tess.tessellate(req), TypeError);
    assert.deepEqual(await tess.tessellate(req), good);
    assert.equal(instances, 2);
    // Disposed, after an abort too, it's unloaded: no new instance.
    next = new WebAssembly.RuntimeError('unreachable');
    await tess.tessellate(req);
    tess.dispose();
    await assert.rejects(tess.tessellate(req), backendError('notInitialized'));
    assert.equal(instances, 2);
  } finally {
    tess.dispose();
  }
});

test('faces and curves without a STEP id, and curves without a polygon: coded, by the counts the wrapper gives',
  { skip }, async () => {
  const bytes = fs.readFileSync(new URL('../dist/kerne_occt.wasm', import.meta.url));
  const factory = (await import(new URL('../dist/kerne_occt.mjs', import.meta.url).href)).default as OcctFactory;
  const { scene } = await load(cube);
  const part = scene.parts[0]!;
  const req = { format: 'step' as const, target: TARGETS.rendering, data: subsetOf(part), rootId: rootOf(part),
    linearDeflection: 0.01,
    angularDeflection: 0.5, curves: true };
  // (The wrapper's diag read with these counts in it.)
  let counts: Record<string, number> = {};
  const tess = new OcctTessellator();
  await tess.init({ glue: async (arg) => {
    const m = await factory(arg) as Record<string, unknown>;
    const diag = m._occt_diag as () => number, text = m.UTF8ToString as (p: number) => string;
    let at = -1;
    m._occt_diag = () => (at = diag());
    m.UTF8ToString = (p: number) => (p === at ? JSON.stringify({ ...JSON.parse(text(p)), ...counts }) : text(p));
    return m;
  }, wasm: bytes, version: 'x' });
  try {
    assert.deepEqual((await tess.tessellate(req)).diagnostics, []);
    counts = { unmapped: 2, curvesUnmapped: 3, curvesNoPolygon: 4 };
    assert.deepEqual((await tess.tessellate(req)).diagnostics, [coded('info', 'occt.facesUnmapped', { count: 2 }),
      coded('info', 'occt.curvesUnmapped', { count: 3 }), coded('warning', 'occt.curvesNoPolygon', { count: 4 })]);
  } finally {
    tess.dispose();
  }
});

test("a host's module: the glue and module given by URL, bytes, factory or compiled module, with a version",
  { skip }, async () => {
  const glue = new URL('../dist/kerne_occt.mjs', import.meta.url);
  const wasm = new URL('../dist/kerne_occt.wasm', import.meta.url);
  const bytes = fs.readFileSync(wasm);
  const { scene } = await load(cube);
  const part = scene.parts[0]!;
  assert.ok(part.brep);
  const req = { format: 'step' as const, target: TARGETS.rendering, data: subsetOf(part), rootId: rootOf(part),
    linearDeflection: 0.01,
    angularDeflection: 0.5, edges: true };
  const run = async (opts: OcctInitOptions) => {
    const tess = new OcctTessellator();
    await tess.init(opts);
    try { return { version: tess.info.version, result: await tess.tessellate(req) }; } finally { tess.dispose(); }
  };
  const ours = await run({ runAs: 'wasm' });
  // (The build id, then the adapter's number, then the route: the native one by default.)
  const [, id, adapter] = /, ([0-9a-f]{12}), (adapter \d+, native builder)$/.exec(ours.version)!;
  // With our OCCT patches named, if the build has any.
  assert.match(ours.version,
    /^OCCT 8\.1 \(3d097a0328\)( \+ patches [0-9a-z,-]+)?, [0-9a-f]{12}, adapter \d+, native builder$/);
  // (The id is the module's inputs hash, check-dist's, as its native build's.)
  assert.equal(id, inputsHash(artifact('kerne_occt.wasm')!.inputs).slice(0, 12));
  const patches = / \+ patches [^,]+/.exec(ours.version)?.[0] ?? '';
  // By URL (as a string, as a worker would get it), by bytes and compiled: the same id; named as a host's build
  // (with our patches, which the module names), or as the host names it (verbatim).
  const byUrl = await run({ glue: glue.href, wasm: wasm.href });
  assert.equal(byUrl.version, `OCCT, a host build${patches}, ${id}, ${adapter}`);
  assert.deepEqual(byUrl.result, ours.result);
  const factory = (await import(glue.href)).default as OcctFactory;
  const byBytes = await run({ glue: factory, wasm: bytes, version: 'host OCCT 8.1 r7' });
  assert.equal(byBytes.version, `host OCCT 8.1 r7, ${id}, ${adapter}`);
  assert.deepEqual(byBytes.result, ours.result);
  // Compiled: the version is required, naming the build.
  const module = await WebAssembly.compile(bytes);
  const compiled = await run({ glue, wasm: module, version: 'host OCCT 8.1 r7' });
  assert.equal(compiled.version, `host OCCT 8.1 r7, ${id}, ${adapter}`);
  assert.deepEqual(compiled.result, ours.result);
  // A module without a build id (an older one): named by its bytes' hash, which needs them (none compiled), the same
  // where crypto.subtle is missing (insecure contexts: a page over plain http, not from localhost).
  const idless: OcctFactory = async (arg) => {
    const m = await factory(arg) as Record<string, unknown>;
    delete m._occt_build_id;
    return m;
  };
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
  assert.equal((await run({ glue: idless, wasm: bytes, version: 'v' })).version, `v, wasm ${hash}, ${adapter}`);
  const own = Object.getOwnPropertyDescriptor(globalThis, 'crypto')!;
  Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true });
  try {
    assert.equal((await run({ glue: idless, wasm: bytes, version: 'v' })).version, `v, wasm ${hash}, ${adapter}`);
  } finally { Object.defineProperty(globalThis, 'crypto', own); }
  assert.equal((await run({ glue: idless, wasm: module, version: 'v' })).version, `v, ${adapter}`);
  await assert.rejects(new OcctTessellator().init({ wasm: module }), backendError('needsVersion'));
  // A module without our wrapper's exports fails at init, naming what's missing; the tessellator stays unloaded.
  const bare = new OcctTessellator();
  await assert.rejects(bare.init({ glue: async () => ({ HEAPU8: new Uint8Array(1) }), wasm: module, version: 'x' }),
    backendError('moduleLacks', (e) => e.missing!.includes('HEAPF32') && e.missing!.includes('_occt_tessellate')));
  await assert.rejects(bare.tessellate(req), backendError('notInitialized'));
  // One built before the id arrays were uint32 (0 for none), lacking the export that says so, is refused too.
  const old = new OcctTessellator();
  await assert.rejects(old.init({ glue: async (arg) => {
    const m = await factory(arg) as Record<string, unknown>;
    delete m._occt_ids_u32;
    return m;
  }, wasm: bytes, version: 'x' }), backendError('moduleLacks', (e) => e.missing!.join() === '_occt_ids_u32'));
  // One without the native builder: refused for the native route, naming the export.
  await assert.rejects(new OcctTessellator({ route: 'native' }).init({ glue: async (arg) => {
    const m = await factory(arg) as Record<string, unknown>;
    delete m._occt_tessellate_model;
    return m;
  }, wasm: bytes, version: 'x' }), backendError('moduleLacks', (e) => e.missing!.join() === '_occt_tessellate_model'));
  // The wrong glue for the module (SMLib's): its exports aren't OCCT's, and init rejects.
  const other = path.join(root, 'packages/kerne-smlib/dist/kerne_smlib.wasm');
  if (fs.existsSync(other)) {
    await assert.rejects(new OcctTessellator().init({ glue, wasm: fs.readFileSync(other) }),
      backendError('moduleLacks', (e) => e.missing!.includes('_malloc')));
  }
  // In a worker pool: the options are posted to each worker, a compiled module included.
  const { KernePool, PooledTessellator } = await import('@ncotb/kerne-workers');
  const pool = new PooledTessellator(new KernePool({ backend: { module: import.meta.resolve('@ncotb/kerne-occt'),
    export: 'OcctTessellator',
    options: { glue: glue.href, wasm: module, version: 'host OCCT 8.1 r7' } }, workers: 1 }));
  await pool.init();
  try {
    // (Its version names the workers' area oracle.)
    assert.equal(pool.info.version, `${compiled.version}, area oracle ${AREA_ORACLE_ID}`);
    assert.deepEqual(await pool.tessellate(req), ours.result);
  } finally {
    pool.dispose();
  }
});

const unsound = path.join(root, 'test_corpus/third_party/gkv311-opencascade-dataset/step/trj3_s1-al-214.stp');
test('measures: a face OCCT finds unsound is said to be (trj3_s1-al-214.stp #1311), sound ones not', {
  skip: !built ? 'kerne-occt not built' : !fs.existsSync(unsound) ? 'the corpus is missing' : false }, async () => {
  const tess = new OcctTessellator();
  await tess.init();
  const { scene } = await load(unsound);
  const part = scene.parts[0]!;
  const r = await tess.tessellate({ target: TARGETS.rendering, format: 'step', data: subsetOf(part),
    rootId: rootOf(part),
    linearDeflection: 0.1, angularDeflection: 0.26, measures: true });
  const m = new Map(r.measures!.map((x) => [x.entityId, x]));
  assert.equal(m.get(1311)?.valid, false);
  assert.ok(r.measures!.filter((x) => x.valid).length > r.measures!.length / 2);
});

const asm = path.join(root, 'test_corpus/third_party/gkv311-opencascade-dataset/step/as1-oc-214-mat.stp');

// tess-cache relies on it: one entry serves requests with and without edges.
test('edges add polylines only: the triangles, normals, faces and measures are the same without them', { skip },
  async () => {
    const tess = new OcctTessellator();
    await tess.init();
    const { scene } = await load(asm);
    const parts = scene.parts.filter((p) => p.brep);
    assert.equal(parts.length, 5);
    for (const p of parts) {
      const req = { format: 'step' as const, target: TARGETS.rendering, data: subsetOf(p), rootId: rootOf(p),
        origin: fileOrigin(p),
        linearDeflection: 0.1 / fileUnit(p), angularDeflection: 0.5, measures: true };
      const { edges, edgePositions, ...a } = await tess.tessellate({ ...req, edges: true });
      const b = await tess.tessellate({ ...req, edges: false });
      assert.ok(edges?.length && edgePositions?.length);
      assert.ok(!('edges' in b) && !('edgePositions' in b));
      assert.ok(a.indices.length > 0);
      assert.deepEqual(b, a);
    }
    tess.dispose();
  });
