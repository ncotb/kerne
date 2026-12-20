import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cube } from '../../cad-brep/test/models.ts';
import { quads } from './meshes.ts';
import { repeats } from '../src/manifold.ts';
import { TARGETS, coded, type Diagnostic, edgeUsers, FallbackTessellator, hasCode, judgeResult, notManifoldCount,
  notManifoldData,
  notManifoldDiagnostic,
  notManifoldMessage, openEdgesError, openEdgesMessage, reported, type Scene, shellDefects, shellsManifold,
  tessellateScene, type TessellationResult, type Tessellator } from '../src/index.ts';
import { unworded } from './diagnostics.ts';
import { NO_MESH_JUDGE, setMeshJudge } from '../src/index.ts';
import './host-modules.ts';

// (No mesh judge on this thread: the faces a judge would take stay unjudged, CHECK.noJudge.)
setMeshJudge(NO_MESH_JUDGE);

const d = cube().finish();
/** The cube's faces (cad-brep's test cube): 21 the bottom (z 0), 22 the top, 23 to 26 the sides. */
const PRISTINE = { shells: 1, open: 0, misoriented: 0, nonManifold: 0, vertices: 0, faces: [],
  facesBy: { open: [], edges: [], vertices: [] }, edges: [], openEnds: [], apart: 0 };

/** The error for the cube with face 21 wound against its neighbours (flipped). */
const WOUND = 'not a closed, oriented manifold over its closed shells: 4 mesh edges (4 used twice the same way: '
  + 'on edge #9, by #21 and #25; on edge #12, by #21 and #23; on edge #10, by #21 and #24; ...); faces #21, #23, '
  + '#24, #25, #26';
/** WOUND's data: face 21 against each of its four neighbours, along the edge they share. */
const WOUND_DATA = { open: 0, misoriented: 4, nonManifold: 0, vertices: 0, faces: [21, 23, 24, 25, 26],
  edges: ([[25, 9], [23, 12], [24, 10], [26, 11]] as const).map(([f, e]) => ({ kind: 'misoriented' as const,
    uses: [[21, 1], [f, 1]] as [number, number][], on: [e] })) };

/** `r` with face `id`'s triangles wound the other way. */
function flipped(r: TessellationResult, id: number): TessellationResult {
  const f = r.faces.find((x) => x.entityId === id)!;
  const indices = Uint32Array.from(r.indices);
  for (let t = f.start; t < f.start + f.count; t += 3)
    [indices[t + 1], indices[t + 2]] = [indices[t + 2]!, indices[t + 1]!];
  return { ...r, indices };
}

test('manifold: the cube meshed face by face, its faces sharing positions only, is closed and oriented', () => {
  assert.deepEqual(shellDefects(d, quads(d)), PRISTINE);
  assert.equal(notManifoldDiagnostic(d, quads(d)), undefined);
  // A scene mesh's faces name theirs as `source`: the same verdict.
  const r = quads(d);
  const mesh = { positions: r.positions, indices: r.indices, faces: r.faces.map((f) => ({ source: f.entityId,
    start: f.start, count: f.count })) };
  assert.deepEqual(shellDefects(d, mesh), PRISTINE);
});

test('manifold: a face wound against its neighbours: its four sides used twice the same way, it named first', () => {
  const x = shellDefects(d, flipped(quads(d), 21));
  // (Its diagonal is its own two triangles', still once each way; each side's other use is a neighbour's.)
  assert.deepEqual([x.open, x.misoriented, x.nonManifold], [0, 4, 0]);
  // Its four corners' fans don't close either.
  assert.equal(x.vertices, 4);
  assert.deepEqual(x.facesBy.edges, [[21, 4], [23, 1], [24, 1], [25, 1], [26, 1]]);
  assert.ok(!shellsManifold(x));
  // Reported: the edges; its corners aren't told again.
  // Each side on the model's edge 21 shares with its neighbour, used once by each.
  assert.deepEqual(x.edges.map((e) => [e.kind, e.on.length, e.uses.map(([f, n]) => [f === 21, n])]),
    Array(4).fill(['misoriented', 1, [[true, 1], [false, 1]]]));
  const msg = WOUND;
  assert.deepEqual(unworded(notManifoldDiagnostic(d, flipped(quads(d), 21))!), { severity: 'error',
    code: 'mesh.notManifold', data: WOUND_DATA });
  const wound = notManifoldDiagnostic(d, flipped(quads(d), 21))!;
  assert.equal(notManifoldCount([wound]), 4);
  assert.equal(notManifoldCount([{ ...wound, severity: 'warning' }]), 4);
  // (Its words under another code count nothing; nor does an info.)
  assert.equal(notManifoldCount([{ ...coded('error', 'occt.printed', { text: 'x', charsLeftOut: 0 }), message: msg },
    { ...wound, severity: 'info' }]), 0);
});

test('manifold: a defect edge between faces sharing two model edges is put on the one whose polyline has it, else on '
  + 'both', () => {
  const mesh = flipped(quads(d), 21);
  // Face 25's loop given one of 21's other edges (#12, which 21 shares with 23) in place of one of its own: 21 and 25
  // then share #9 and #12, and the side on #9 is the defect.
  const rowOf = (id: number) => [...d.edge.id].indexOf(id);
  const f25 = [...d.face.id].indexOf(25), loop = d.face.firstLoop[f25]!;
  const own = Array.from({ length: d.loop.count[loop]! }, (_, k) => d.loop.first[loop]! + k)
    .find((c) => ![9, 12].includes(d.edge.id[d.coedge.edge[c]!]!) && d.edge.id[d.coedge.edge[c]!] !== undefined)!;
  const edge = Int32Array.from(d.coedge.edge);
  edge[own] = rowOf(12);
  const shared = { ...d, coedge: { ...d.coedge, edge } } as typeof d;
  const on = (m: typeof mesh) => shellDefects(shared, m).edges.find((e) => e.uses.some(([f]) => f === 25))!.on;
  assert.deepEqual(on(mesh), [9]);
  assert.deepEqual(on({ ...mesh, edges: undefined, edgePositions: undefined }), [9, 12]);
  // Polylines that hold neither: both.
  assert.deepEqual(on({ ...mesh, edges: mesh.edges!.filter((e) => e.entityId !== 9) }), [9, 12]);
});

test('manifold: a face meshed twice (the model using it once): every one of its edges used more than twice', () => {
  const r = quads(d);
  const twice = { ...r, faces: [...r.faces, { ...r.faces.find((f) => f.entityId === 22)! }] };
  const x = shellDefects(d, twice);
  // Its four sides three times each, its diagonal four times (twice each way).
  assert.deepEqual([x.open, x.misoriented, x.nonManifold], [0, 0, 5]);
  // The sides on the model's edges, twice by it and once by a neighbour; the diagonal inside it, on none.
  const sides = x.edges.filter((e) => e.on.length), diagonal = x.edges.filter((e) => !e.on.length);
  assert.deepEqual(sides.map((e) => [e.on.length, e.uses[0]]), Array(4).fill([1, [22, 2]]));
  assert.deepEqual(diagonal.map((e) => e.uses), [[[22, 4]]]);
  assert.match(notManifoldMessage(x), /inside face #22, used 4 times: 4 times by #22/);
  // The model using it twice (another use of its row): each use's mesh once, its exact repeats one.
  const row = [...d.face.id].indexOf(22);
  const doubled = { ...d, faceUse: { ...d.faceUse, face: Int32Array.from([...d.faceUse.face, row]) } };
  assert.deepEqual(shellDefects(doubled as typeof d, twice), PRISTINE);
});

test('manifold: a mesh open along an edge: used once there, told unless the open edges are said already', () => {
  // Face 24's first corner moved in its own mesh alone: its two sides there, and their copies in 21 and 25, once each.
  const x = shellDefects(d, quads(d, { face: 24, corner: 0, by: [0, 0, 1e-3] }));
  assert.deepEqual([x.open, x.misoriented, x.nonManifold], [4, 0, 0]);
  assert.deepEqual(x.facesBy.open, [[24, 2], [21, 1], [25, 1]]);
  const said = reported(x, false), quiet = reported(x, true);
  assert.deepEqual([said.open, said.vertices, said.faces], [4, 0, [[24, 2], [21, 1], [25, 1]]]);
  assert.deepEqual([quiet.open, quiet.vertices, quiet.faces], [0, 0, []]);
  assert.ok(shellsManifold(quiet));
  assert.equal(notManifoldMessage(said), 'not a closed, oriented manifold over its closed shells: 4 mesh edges '
    + '(4 used once); faces #24, #21, #25');
});

test('manifold: closed shells only, judged whole: one with a face without triangles isn\'t (open by design)', () => {
  const r = quads(d, { face: 24, corner: 0, by: [0, 0, 1e-3] });
  const without = { ...r, faces: r.faces.map((f) => (f.entityId === 23 ? { ...f, count: 0 } : f)) };
  assert.deepEqual(shellDefects(d, without), { ...PRISTINE, shells: 0 });
  assert.deepEqual(shellDefects(d, { ...r, faces: r.faces.filter((f) => f.entityId !== 23) }).shells, 0);
  // An open shell (the cube's said open) isn't judged, its gap there or not.
  const sheet = { ...d, shell: { ...d.shell, kind: Uint8Array.from(d.shell.kind, () => 2) } };
  assert.deepEqual(shellDefects(sheet as typeof d, r), { ...PRISTINE, shells: 0 });
});

test('manifold: degenerate triangles (two corners at one position) aren\'t judged (dropDegenerate drops them)',
  () => {
  const r = quads(d);
  const f = r.faces.find((x) => x.entityId === 21)!;
  // A triangle of face 21's first two corners and a copy of the first (its own index, the same position).
  const a = r.indices[f.start]!, b = r.indices[f.start + 1]!;
  const positions = Float32Array.from([...r.positions, ...r.positions.subarray(3 * a, 3 * a + 3)]);
  const copy = positions.length / 3 - 1;
  const indices = Uint32Array.from([...r.indices.subarray(0, f.start + f.count), a, b, copy,
    ...r.indices.subarray(f.start + f.count)]);
  const faces = r.faces.map((x) => (x.entityId === 21 ? { ...x, count: x.count + 3 }
    : x.start > f.start ? { ...x, start: x.start + 3 } : x));
  assert.deepEqual(shellDefects(d, { ...r, positions, indices, faces }), PRISTINE);
});

test('manifold: a vertex where two closed fans touch, every edge sound: told by its vertex alone', () => {
  // Each face's triangles a closed tetrahedron of its own (the check reads the mesh, not the faces' shapes): 21's
  // from the origin into x, y, z >= 0, 22's its reflection through the origin (wound the other way, so outward too),
  // sharing only the origin; 23 to 26 apart. Every edge once each way; the origin's triangles two fans.
  const A = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const OUT = [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3];
  const positions: number[] = [], indices: number[] = [], faces: TessellationResult['faces'] = [];
  const add = (id: number, corners: number[][], winding: number[]) => {
    const base = positions.length / 3;
    for (const c of corners) positions.push(...c);
    faces.push({ entityId: id, start: indices.length, count: winding.length });
    indices.push(...winding.map((k) => base + k));
  };
  add(21, A, OUT);
  // (Reflected: the same triangles, each wound the other way; its first corner the origin again, a copy of 21's.)
  add(22, A.map((c) => c.map((x) => -x)), OUT.map((_, k) => OUT[k - (k % 3) + [0, 2, 1][k % 3]!]!));
  for (const id of [23, 24, 25, 26]) add(id, A.map((c) => [c[0]! + 3 * id, c[1]!, c[2]!]), OUT);
  const x = shellDefects(d, { positions: Float32Array.from(positions), indices: Uint32Array.from(indices), faces });
  assert.deepEqual([x.open, x.misoriented, x.nonManifold, x.vertices], [0, 0, 0, 1]);
  assert.deepEqual(x.facesBy.vertices, [[21, 3], [22, 3]]);
  const msg = notManifoldMessage(reported(x, false));
  assert.equal(msg, 'not a closed, oriented manifold over its closed shells: 1 vertex whose triangles aren\'t one '
    + 'fan; faces #21, #22');
  assert.equal(notManifoldCount([coded('error', 'mesh.notManifold', notManifoldData(reported(x, false)))]), 1);
});

/** A one-part scene of the cube. */
const scene = (): Scene => ({ unit: 'millimetre', components: [], roots: [], materials: [], layers: [], overrides: [],
  properties: {}, diagnostics: [], parts: [{ name: 'p', sources: [{ format: 'step', id: 7 }], properties: {},
    origin: [0, 0, 0], brep: { model: d } }] });
/** A backend answering every request with `r`. */
function backend(r: TessellationResult, name = 'fake', keep = false): Tessellator & { asked: number } {
  const t: Tessellator & { asked: number } = { asked: 0,
    info: { name, version: '1', license: 'x', formats: ['cad-brep'], supportsFaceIds: true, supportsEdges: true,
      supportsCurves: false },
    init: async () => {},
    tessellate: async () => { t.asked++; return { ...r, diagnostics: keep ? r.diagnostics : [] }; },
    dispose: () => {} };
  return t;
}

test('tessellateScene: an error where a part\'s mesh, as kept, isn\'t a closed, oriented manifold, its faces on the '
  + 'mesh (defectFaces, as the message orders them); manifold: false none', async () => {
  const bad = flipped(quads(d), 21);
  const msg = WOUND;
  // (The faces in error kept, as the mesh is what's checked; the target's verdicts on them aside.)
  const opts = { target: 'manufacturing' as const, keepFailingFaces: true, measures: false, join: false, fill: false,
    orient: false, linearDeflection: 0.1 };
  const sc = scene();
  const r = await tessellateScene(sc, backend(bad), opts);
  const shells = (x: { diagnostics: Diagnostic[] }) => x.diagnostics.filter((y) => hasCode(y, 'mesh.notManifold'));
  assert.deepEqual(shells(r).map(unworded), [{ severity: 'error', code: 'mesh.notManifold', data: WOUND_DATA,
    source: { format: 'step', id: 7 } }]);
  assert.deepEqual(sc.parts[0]!.meshForManufacturing!.defectFaces, [21, 23, 24, 25, 26]);
  // Its four sides' segments, each on the cube's corners.
  const seg = sc.parts[0]!.meshForManufacturing!.defectEdgePositions!;
  assert.equal(seg.length, 4 * 6);
  assert.ok([...seg].every((v) => v === 0 || v === 1), `${[...seg]}`);
  // Under a target: a warning where its crit-manifold only warns (rendering), an error where it's one (manufacturing).
  for (const [target, severity] of [['rendering', 'warning'], ['manufacturing', 'error']] as const) {
    const t = await tessellateScene(scene(), backend(bad), { ...opts, target });
    assert.deepEqual(t.diagnostics.filter((x) => hasCode(x, 'mesh.notManifold')).map((x) => [x.severity, x.data]),
      [[severity, WOUND_DATA]], target);
  }
  const good = scene();
  assert.deepEqual((await tessellateScene(good, backend(quads(d)), opts)).diagnostics, []);
  assert.equal(good.parts[0]!.meshForManufacturing!.defectFaces, undefined);
  const off = scene();
  assert.deepEqual(shells(await tessellateScene(off, backend(bad), { ...opts, manifold: false })), []);
  assert.equal(off.parts[0]!.meshForManufacturing!.defectFaces, undefined);
});

test('tessellateScene: a mesh open along edges, said by the open-edge error: a warning under a target whose '
  + 'crit-manifold only warns, else an error; its open mesh edges on the mesh (defectEdgePositions) and their faces '
  + '(defectFaces)',
async () => {
  // Face 24's first corner moved in its own mesh alone: 4 mesh edges used once, the backend saying the edges open.
  const open = { ...quads(d, { face: 24, corner: 0, by: [0, 0, 1e-3] }), diagnostics: [openEdgesError(2)] };
  const opts = { measures: false, join: false, fill: false, orient: false, linearDeflection: 0.1 };
  for (const [target, severity] of [['rendering', 'warning'], ['manufacturing', 'error']] as const) {
    const sc = scene();
    const r = await tessellateScene(sc, backend(open, 'fake', true), { ...opts, target });
    const said = r.diagnostics.filter((x) => x.code === 'mesh.openEdges');
    assert.deepEqual(said.map((x) => x.severity), [severity], String(target));
    // Not told twice: the shell check leaves edges used once to the open-edge diagnostic.
    assert.ok(!r.diagnostics.some((x) => x.code === 'mesh.notManifold'), String(target));
    const mesh = (target === 'rendering' ? sc.parts[0]!.meshForRendering : sc.parts[0]!.meshForManufacturing)!;
    if (target === 'manufacturing') {
      // There face 24's crit-manifold is an error: it's withheld, its shell then open by design, so no defects on the
      // mesh.
      assert.deepEqual(mesh.withheldFaces, [24]);
      assert.equal(mesh.defectFaces, undefined);
      continue;
    }
    assert.deepEqual([...mesh.defectFaces!].sort(), [21, 24, 25], String(target));
    assert.equal(mesh.defectEdgePositions!.length, 4 * 6, String(target));
  }
});

test('fallback: a primary whose mesh isn\'t an oriented manifold falls back where that\'s an error (manufacturing), '
  + 'for the faces wound against each other (records\' misorientedAcrossEdges); not where it\'s a warning (rendering)',
async () => {
  const bad = flipped(quads(d), 21);
  const v = judgeResult(bad, d, 0.1);
  assert.equal(v.ok, false);
  assert.deepEqual(v.problems.map((p) => p.kind === 'notManifold' && p.shells.open + p.shells.misoriented
    + p.shells.nonManifold + p.shells.vertices), [4]);
  // (Face 21 and each face across an edge from it: an edge can't tell which of its two faces is wrong.)
  const pair = new Set<number>([21]);
  for (const faces of edgeUsers(d).values()) if (faces.includes(21)) for (const f of faces) pair.add(f);
  assert.equal(pair.size, 5);
  for (const [target, asked, by] of [['manufacturing', 1, 'a 1, with 5 faces by b 1'], ['rendering', 0, 'a 1']] as
    const) {
    const a = backend(bad, 'a'), b = backend(quads(d), 'b');
    const t = new FallbackTessellator(a, b, { fill: false, orient: false });
    const r = await t.tessellate({ target: TARGETS[target], format: 'cad-brep', data: new Uint8Array(d.buffer),
      origin: [0, 0, 0], linearDeflection: 0.1, angularDeflection: 0.5 });
    assert.deepEqual([b.asked, r.backend], [asked, by], target);
    if (asked) {
      assert.deepEqual([...r.meshedBy!.faces!].sort((x, y) => x - y), [...pair].sort((x, y) => x - y));
      assert.equal(judgeResult(r, d, 0.1).ok, true);
    }
  }
});

test('manifold: repeats, a triangle wound the same way from any corner a repeat; the other way, or fewer, not', () => {
  const t = [1, 2, 3, 4, 5, 6, 2, 3, 1, 3, 1, 2, 1, 3, 2, 1, 2, 3, 0, 1, 2, 5, 6, 4];
  assert.deepEqual(Array.from(repeats(t)), [0, 0, 1, 1, 0, 1, 0, 1]);
  assert.deepEqual(Array.from(repeats([])), []);
  // (Two corners the same, the third not.)
  assert.deepEqual(Array.from(repeats([1, 2, 3, 1, 2, 4, 2, 4, 1])), [0, 0, 1]);
});

/**
 * `r` with vertex classes by topology: every vertex one with the first at its position, but face `apart`'s, each its
 * own (its points only coincide with its neighbours').
 */
function classed(r: TessellationResult, apart?: number): TessellationResult {
  const n = r.positions.length / 3, splitOf = new Uint32Array(n), own = new Uint8Array(n), first = new Map<string,
    number>();
  const f = r.faces.find((x) => x.entityId === apart);
  if (f) for (let t = f.start; t < f.start + f.count; t++) own[r.indices[t]!] = 1;
  for (let v = 0; v < n; v++) {
    const key = Array.from(r.positions.subarray(3 * v, 3 * v + 3)).join();
    if (own[v]) splitOf[v] = v;
    else splitOf[v] = first.get(key) ?? (first.set(key, v), v);
  }
  return { ...r, splitOf, splitOfBy: 'topology' };
}

test('manifold by topology: a mesh closed by position whose classes keep a face apart is open along its sides, ' +
  'said as closed only by position; an error under manufacturing and analysis, a warning under rendering', async () => {
  // Face 21 (the bottom) apart: its four sides and each neighbour's side along them used once, all 8 closed when
  // welded by position.
  const x = shellDefects(d, classed(quads(d), 21));
  assert.deepEqual([x.open, x.apart, x.misoriented, x.nonManifold], [8, 8, 0, 0]);
  assert.deepEqual(x.facesBy.open, [[21, 4], [23, 1], [24, 1], [25, 1], [26, 1]]);
  // Every face's points one with its neighbours': closed and oriented. By position (or none): welded, closed.
  assert.ok(shellsManifold(shellDefects(d, classed(quads(d)))));
  assert.deepEqual(shellDefects(d, classed(quads(d))).apart, 0);
  assert.ok(shellsManifold(shellDefects(d, { ...classed(quads(d), 21), splitOfBy: 'position' })));
  // By topology with no splits stored: every vertex its own, every face apart, its every side open.
  const each = shellDefects(d, { ...quads(d), splitOfBy: 'topology' });
  assert.deepEqual([each.open, each.apart], [24, 24]);
  // A triangle with two corners at one position isn't judged, whatever their classes: face 22's first triangle given
  // a fourth corner's copy (a class of its own) at its first corner, then a sliver with it.
  const q = classed(quads(d));
  const f22 = q.faces.find((f) => f.entityId === 22)!, a = q.indices[f22.start]!, b = q.indices[f22.start + 1]!;
  const n = q.positions.length / 3;
  const sliver: TessellationResult = { ...q, positions: Float32Array.of(...q.positions, ...q.positions.subarray(3 * a,
    3 * a + 3)), splitOf: Uint32Array.of(...q.splitOf!, n), indices: Uint32Array.of(...q.indices.subarray(0,
    f22.start + f22.count), a, n, b, ...q.indices.subarray(f22.start + f22.count)), faces: q.faces.map((f) =>
    f.entityId === 22 ? { ...f, count: f.count + 3 } : f.start > f22.start ? { ...f, start: f.start + 3 } : f) };
  assert.ok(shellsManifold(shellDefects(d, sliver)));
  // Apart and wound against its neighbours too: open, not misoriented (no edge is shared to be wound against), and
  // none closed by position (welded, each pair runs the same way).
  const both = shellDefects(d, classed(flipped(quads(d), 21), 21));
  assert.deepEqual([both.open, both.apart, both.misoriented], [8, 0, 0]);
  // An edge open by position as well isn't closed only by position: face 24's corner moved, face 21 apart.
  const moved = shellDefects(d, classed(quads(d, { face: 24, corner: 0, by: [0, 0, 1e-3] }), 21));
  assert.ok(moved.open > moved.apart && moved.apart > 0, `${moved.open} ${moved.apart}`);
  const data = notManifoldData(reported(x, false));
  assert.equal(data.apart, 8);
  assert.equal(notManifoldData(reported(x, true)).apart, undefined);
  assert.equal(notManifoldData(reported(shellDefects(d, flipped(quads(d), 21)), false)).apart, undefined);
  const opts = { keepFailingFaces: true, measures: false, join: false, fill: false, orient: false,
    linearDeflection: 0.1 };
  for (const [target, severity] of [['rendering', 'warning'], ['manufacturing', 'error'], ['analysis', 'error']] as
    const) {
    const t = await tessellateScene(scene(), backend(classed(quads(d), 21)), { ...opts, target });
    assert.deepEqual(t.diagnostics.filter((y) => hasCode(y, 'mesh.notManifold')).map((y) => [y.severity,
      hasCode(y, 'mesh.notManifold') && y.data.apart]), [[severity, 8]], target);
    const good = await tessellateScene(scene(), backend(classed(quads(d))), { ...opts, target });
    assert.ok(!good.diagnostics.some((y) => hasCode(y, 'mesh.notManifold')), target);
  }
});
