// corpus_checks/native_wasm.ts's comparison of tess-kerne's two builds' results for a part, on results made here:
// its kinds (the same bytes, the same triangles within its float32 steps, other meshes, failures on one or both), the
// faces meshed, in error or warned of by one build only, the areas' bins, the results' `ranAs`, and its plants.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHECK, faceRecords, MESH_PROFILES, type TessellationResult } from '../packages/cad-scene/src/index.ts';
import { bin, comparePart, expectedOf, f32Step, type Known, KNOWN, plant, plantSeen, type Problem, sortProblems, STEPS,
  uncounted } from '../corpus_checks/native_wasm.ts';

const { linearDeflection: LIN, angularDeflection: ANG } = MESH_PROFILES.medium;

/**
 * A part of two unit squares (faces 1 and 2, two triangles each; face 2 at z = 5), as `ranAs` made it, with its
 * records; `distance` each face's reported deviation (millimetres), `drop` faces left without triangles.
 */
function part(ranAs: 'native' | 'wasm', o: { distance?: [number, number]; drop?: number[]; scale?: number;
  split?: boolean } = {}): TessellationResult {
  const s = o.scale ?? 1;
  const positions = Float32Array.of(0, 0, 0, s, 0, 0, s, s, 0, 0, s, 0, 0, 0, 5, s, 0, 5, s, s, 5, 0, s, 5);
  // (`split`: the first square's diagonal the other way, the same vertices and area.)
  const first = o.split ? [0, 1, 3, 1, 2, 3] : [0, 1, 2, 0, 2, 3];
  const all = [...first, 4, 5, 6, 4, 6, 7];
  const faces = [{ entityId: 1, start: 0, count: 6 }, { entityId: 2, start: 6, count: 6 }]
    .map((f) => (o.drop?.includes(f.entityId) ? { ...f, count: 0 } : f));
  const d = o.distance ?? [LIN / 2, LIN / 2];
  const r: TessellationResult = { origin: [0, 0, 0], positions, indices: Uint32Array.from(all), faces,
    diagnostics: [], splitOfBy: 'position', ranAs };
  const records = faceRecords({ linearDeflection: LIN, angularDeflection: ANG }, r, undefined, { partSize: 10 });
  // (Each face's deviation as measured: without a model the records have none to measure.)
  for (let k = 0; k < 2; k++) {
    records.deflectionCheck[k] = CHECK.measured;
    records.maxSurfaceDeflectionMillimeters[k] = d[k]!;
  }
  return { ...r, records };
}

test('f32Step: the spacing of float32 values', () => {
  assert.equal(f32Step(1), 2 ** -23);
  assert.equal(f32Step(1.5), 2 ** -23);
  assert.equal(f32Step(2), 2 ** -22);
  assert.equal(f32Step(-1000), 2 ** -14);
  assert.equal(f32Step(0), 2 ** -149);
});

test('bin: relative differences within 0.1%, 1%, 5%, past', () => {
  assert.deepEqual([0, 1e-3, 1.1e-3, 0.01, 0.02, 0.05, 0.06].map(bin),
    ['0.1%', '0.1%', '1%', '1%', '5%', '5%', 'worse']);
});

test('comparePart: the same bytes; the same triangles within the float32 steps; past them, other meshes', () => {
  const same = comparePart({ native: part('native'), wasm: part('wasm') });
  assert.equal(same.kind, 'sameBytes');
  assert.deepEqual(same.ranAsWrong, []);
  assert.deepEqual(same.triangles, { native: 4, wasm: 4 });
  assert.equal(same.facesBoth, 2);
  assert.equal(same.facesSameCount, 2);
  assert.deepEqual(same.areaBins, { '0.1%': 2, '1%': 0, '5%': 0, worse: 0 });
  // (A position STEPS float32 steps off: the same triangles; one step more: other meshes. The normals aside.)
  const near = part('native'), far = part('native');
  near.positions[6] = 1 + STEPS * 2 ** -23;
  far.positions[6] = 1 + (STEPS + 1) * 2 ** -23;
  assert.equal(comparePart({ native: near, wasm: part('wasm') }).kind, 'sameTriangles');
  assert.equal(comparePart({ native: far, wasm: part('wasm') }).kind, 'differ');
  const normals = { ...part('native'), normals: new Float32Array(24).fill(1) };
  assert.equal(comparePart({ native: normals, wasm: part('wasm') }).kind, 'sameTriangles');
  // Another diagonal: other meshes of the same faces, the areas the same.
  const other = comparePart({ native: part('native', { split: true }), wasm: part('wasm') });
  assert.equal(other.kind, 'differ');
  assert.equal(other.facesSameCount, 2);
  assert.deepEqual(other.meshedOnly, { native: [], wasm: [] });
  assert.deepEqual(other.areaBins, { '0.1%': 2, '1%': 0, '5%': 0, worse: 0 });
  // The same indices in other face ranges (face 2's range shorter): other meshes, face 2 with another count.
  const w = part('wasm');
  const short = comparePart({ native: part('native'), wasm: { ...w, faces: [w.faces[0]!, { ...w.faces[1]!,
    count: 3 }] } });
  assert.equal(short.kind, 'differ');
  assert.equal(short.facesBoth, 2);
  assert.equal(short.facesSameCount, 1);
});

test('comparePart: areas binned per face, the worst named', () => {
  // (Scaled 1.02: every square's area 4.04% larger.)
  const c = comparePart({ native: part('native', { scale: 1.02 }), wasm: part('wasm') });
  assert.deepEqual(c.areaBins, { '0.1%': 0, '1%': 0, '5%': 2, worse: 0 });
  assert.equal(c.worstArea!.face, 1);
  assert.ok(Math.abs(c.worstArea!.rel - (1 - 1 / 1.0404)) < 1e-6, String(c.worstArea!.rel));
});

test('comparePart: failures on one build or both, an Error or a result failed by its diagnostics', () => {
  const failed = (b: 'native' | 'wasm'): TessellationResult => ({ ...part(b), indices: new Uint32Array(0),
    faces: [], diagnostics: [{ severity: 'error', message: 'x', code: 'test', data: {} } as never] });
  assert.equal(comparePart({ native: new Error('x'), wasm: part('wasm') }).kind, 'nativeOnlyFailed');
  assert.equal(comparePart({ native: part('native'), wasm: failed('wasm') }).kind, 'wasmOnlyFailed');
  assert.equal(comparePart({ native: failed('native'), wasm: new Error('y') }).kind, 'bothFailed');
  // (No triangles without an error said isn't failed: an empty part.)
  const empty = { ...part('native'), indices: new Uint32Array(0), faces: [] };
  assert.equal(comparePart({ native: empty, wasm: { ...empty, ranAs: 'wasm' } }).kind, 'sameBytes');
});

test('comparePart: faces meshed by one build only, each side', () => {
  const a = comparePart({ native: part('native', { drop: [2] }), wasm: part('wasm') });
  assert.deepEqual(a.meshedOnly, { native: [], wasm: [2] });
  assert.equal(a.facesBoth, 1);
  const b = comparePart({ native: part('native'), wasm: part('wasm', { drop: [1] }) });
  assert.deepEqual(b.meshedOnly, { native: [1], wasm: [] });
});

test('comparePart: faces in error or warned of under the rendering target by one build only, each side', () => {
  // (Rendering: crit-distance warned of past 1 x the deflection, an error past 10 x.)
  const warn = [2 * LIN, LIN / 2] as [number, number], error = [LIN / 2, 20 * LIN] as [number, number];
  const a = comparePart({ native: part('native', { distance: warn }), wasm: part('wasm') });
  assert.deepEqual(a.warnOnly, { native: [1], wasm: [] });
  assert.deepEqual(a.errorOnly, { native: [], wasm: [] });
  const b = comparePart({ native: part('native'), wasm: part('wasm', { distance: error }) });
  assert.deepEqual(b.errorOnly, { native: [], wasm: [2] });
  assert.deepEqual(b.warnOnly, { native: [], wasm: [] });
  const c = comparePart({ native: part('native', { distance: error }), wasm: part('wasm', { distance: warn }) });
  assert.deepEqual(c.errorOnly, { native: [2], wasm: [] });
  assert.deepEqual(c.warnOnly, { native: [], wasm: [1] });
  // Warned of by one, in error by the other: in error by one only, warned of by neither only.
  const e = comparePart({ native: part('native', { distance: [LIN / 2, 2 * LIN] }),
    wasm: part('wasm', { distance: error }) });
  assert.deepEqual([e.errorOnly, e.warnOnly], [{ native: [], wasm: [2] }, { native: [], wasm: [] }]);
  const f = comparePart({ native: part('native', { distance: error }),
    wasm: part('wasm', { distance: [LIN / 2, 2 * LIN] }) });
  assert.deepEqual([f.errorOnly, f.warnOnly], [{ native: [2], wasm: [] }, { native: [], wasm: [] }]);
  // Both warned of, or both in error: neither one-sided.
  const d = comparePart({ native: part('native', { distance: error }), wasm: part('wasm', { distance: error }) });
  assert.deepEqual([d.errorOnly, d.warnOnly], [{ native: [], wasm: [] }, { native: [], wasm: [] }]);
});

test('comparePart: crit-triangles by each result\'s own expected counts (its reported point caps)', () => {
  // (Face 1 with 300,000 triangles in its records: past the floor; an error where its expected count makes the
  // limit 64 x 1, unverified (not an error) without one.)
  const big = (b: 'native' | 'wasm', expected: number) => {
    const r = part(b);
    r.records!.triangles[0] = 300_000;
    return { ...r, reported: [{ entityId: 1, deflectionCheck: CHECK.measured, maxSurfaceDeflectionMillimeters: 0,
      surfaceAngleCheck: CHECK.measured, maxSurfaceAngleDeviationRadians: 0, expected }] };
  };
  const one = comparePart({ native: big('native', 1), wasm: big('wasm', 0) });
  assert.deepEqual(one.errorOnly, { native: [1], wasm: [] });
  const none = comparePart({ native: big('native', 0), wasm: big('wasm', 0) });
  assert.deepEqual(none.errorOnly, { native: [], wasm: [] });
});

test('comparePart: a result whose ranAs is not its pool\'s build', () => {
  const c = comparePart({ native: part('wasm'), wasm: { ...part('wasm'), ranAs: undefined } });
  assert.deepEqual(c.ranAsWrong, [{ build: 'native', said: 'wasm' }, { build: 'wasm', said: 'nothing' }]);
});

test('plant and plantSeen: each bug changes the native outcome and the comparison shows it', () => {
  for (const what of ['fail', 'face', 'error', 'area', 'ranAs']) {
    const p = plant(part('native'), true, what);
    assert.ok(p.changed, what);
    assert.ok(plantSeen(comparePart({ native: p.o, wasm: part('wasm') }), what), what);
    // (Unplanted, nothing seen.)
    assert.equal(plantSeen(comparePart({ native: part('native'), wasm: part('wasm') }), what), false, what);
  }
  assert.equal(plant(part('native'), false, 'fail').changed, false);
  assert.equal(plant(new Error('x'), true, 'face').changed, false);
  assert.equal(plant(part('native'), true, '').changed, false);
});

test('BACKEND=smlib: tess-kerne\'s reported counts as SMLib\'s expectedTriangles; a face or surface item without one '
  + 'listed, so the part is meshed by neither build', () => {
  const r = part('wasm');
  assert.equal(expectedOf(r), undefined, 'nothing reported: no counts');
  const reported = (id: number, expected: number) => ({ entityId: id, expected }) as NonNullable<
    TessellationResult['reported']>[number];
  r.reported = [reported(1, 4), reported(2, 0), reported(7, NaN)];
  const e = expectedOf(r)!;
  assert.deepEqual([Array.from(e.entityId), Array.from(e.expected), e.partSize], [[1, 2, 7], [4, 0, NaN], 10]);
  // Faces 1 and 2 counted (0 a count), 7's NaN none, 9 absent, an id 0 never countable; sorted.
  const kinds = (...ids: number[]) => new Map(ids.map((id) => [id, 0]));
  assert.deepEqual(uncounted(kinds(1, 2), e), []);
  assert.deepEqual(uncounted(kinds(9, 7, 1, 2), e), [7, 9]);
  assert.deepEqual(uncounted(kinds(0, 1), { ...e, entityId: Float64Array.of(1, 0, 7) }), [0]);
  assert.deepEqual(uncounted(kinds(3, 1), { ...e, expected: Float64Array.of(-1, 0, 0) }), [1, 3]);
  assert.deepEqual(uncounted(kinds(1, 2), undefined), [1, 2]);
});

test('sortProblems: a problem known by its file, part and kind listed apart with its entry; another kind, part or '
  + 'file, or no part, failing; entries none matched unseen', () => {
  const k = (file: string, part: number, kind: Known['kind']): Known => ({ file, part, kind, why: `${file}${part}` });
  const known = [k('a', 1, 'errorNativeOnly'), k('a', 1, 'meshedWasmOnly'), k('b', 2, 'wasmOnlyFailed')];
  const p = (file: string, part: number | undefined, kind: Problem['kind']): Problem => ({ file, part, kind,
    text: `${file} ${part} ${kind}` });
  const problems = [p('a', 1, 'errorNativeOnly'), p('a', 1, 'errorWasmOnly'), p('a', 2, 'errorNativeOnly'),
    p('c', 1, 'errorNativeOnly'), p('a', undefined, 'errorNativeOnly'), p('b', 2, 'wasmOnlyFailed')];
  const r = sortProblems(problems, known);
  assert.deepEqual(r.failing, [problems[1], problems[2], problems[3], problems[4]]);
  assert.deepEqual(r.known, [{ p: problems[0], k: known[0] }, { p: problems[5], k: known[2] }]);
  assert.deepEqual(r.unseen, [known[1]]);
  assert.deepEqual(sortProblems([], known).unseen, known);
  assert.deepEqual(sortProblems(problems, []).failing, problems);
});

test('KNOWN: none for tess-kerne; each entry once by file, part and kind, with a reason', () => {
  assert.deepEqual(KNOWN.kerne, []);
  for (const list of [KNOWN.smlib, KNOWN.occt]) {
    const keys = list.map((x) => `${x.file} ${x.part} ${x.kind}`);
    assert.equal(new Set(keys).size, keys.length);
    assert.ok(list.every((x) => x.why.length > 0));
  }
  assert.deepEqual([KNOWN.smlib.length, KNOWN.occt.length], [5, 15]);
  // SMLib's: the k1 UG translations' one face each, in error natively only (both builds mesh it).
  assert.deepEqual(KNOWN.smlib.map((x) => [x.file.replace(/.*\//, ''), x.part, x.kind]), [
    ['trj4_k1_top-ug-214.stp', 11, 'errorNativeOnly'], ['trj5_k1-ug-214.stp', 11, 'errorNativeOnly'],
    ['trj6_k1-ug-214.stp', 11, 'errorNativeOnly'], ['trj7_k1-ug-214.stp', 11, 'errorNativeOnly'],
    ['trj8_k1-ug-214.stp', 11, 'errorNativeOnly']]);
});
