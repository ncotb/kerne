// Mesh-only parts' ids (mesh-ids.ts): the source's kept, the rest from the part's counter, faces first, then a mesh's
// curves without one sharing one, then its points; edges never given one; validate's checks of them.

import assert from 'node:assert/strict';
import test from 'node:test';
import { BrepBuilder } from '@ncotb/cad-brep';
import { giveMeshIds, isMeshId, sceneProblems, type Mesh, type Part, type Scene } from '../src/index.ts';

/** A mesh of two triangles and, as asked, face ranges, edges, curves and points (sources as given). */
function mesh(o: { faces?: (number | null)[]; edges?: (number | null)[]; curves?: (number | null)[];
  points?: (number | null)[] } = {}): Mesh {
  const m: Mesh = { provenance: 'file', origin: [0, 0, 0], positions: new Float32Array(12),
    indices: Uint32Array.of(0, 1, 2, 0, 2, 3),
    faces: (o.faces ?? []).map((source, k, all) => ({ source, start: 6 * k / all.length, count: 6 / all.length })) };
  if (o.edges) {
    m.edgePositions = new Float32Array(6 * o.edges.length);
    m.edges = o.edges.map((source, k) => ({ source, start: 2 * k, count: 2, kind: 'free' }));
  }
  if (o.curves) {
    m.curvePositions = new Float32Array(6 * o.curves.length);
    m.curves = o.curves.map((source, k) => ({ source, start: 2 * k, count: 2 }));
  }
  if (o.points) {
    m.points = new Float32Array(3 * o.points.length);
    m.pointSources = o.points;
  }
  return m;
}
const part = (meshes: Mesh[], extra: Partial<Part> = {}): Part => ({ name: 'p', sources: [], properties: {},
  origin: [0, 0, 0], meshesFromFile: meshes, ...extra });
const scene = (parts: Part[], extra: Partial<Scene> = {}): Scene => ({ unit: 'millimetre', components: [], roots: [],
  parts, materials: [], layers: [], overrides: [], properties: {}, diagnostics: [], ...extra });
/** Each mesh's ids: faces', edges', curves', points'. */
const ids = (p: Part) => p.meshesFromFile!.map((m) => [m.faces.map((f) => f.source),
  (m.edges ?? []).map((e) => e.source), (m.curves ?? []).map((c) => c.source), m.pointSources ?? []]);
const kinds = (s: Scene) => sceneProblems(s).map((x) => [x.kind, x.at]);

test('giveMeshIds: a file without ids numbered from 1, faces first (one face for triangles of none), then a mesh\'s '
  + 'curves one id, its points one; edges none; the counter above them', () => {
  const s = scene([part([mesh({ edges: [null, null], curves: [null, null], points: [null, null] })])]);
  giveMeshIds(s);
  assert.deepEqual(ids(s.parts[0]!), [[[1], [null, null], [2, 2], [3, 3]]]);
  assert.deepEqual(s.parts[0]!.meshesFromFile![0]!.faces, [{ source: 1, start: 0, count: 6 }]);
  assert.equal(s.parts[0]!.nextId, 4);
  assert.deepEqual(kinds(s), []);
  // Faces numbered by the importer (from 1) kept; several meshes: every face before any line.
  const t = scene([part([mesh({ faces: [1, 2], curves: [null] }), mesh({ faces: [null], points: [null] })])]);
  giveMeshIds(t);
  assert.deepEqual(ids(t.parts[0]!), [[[1, 2], [], [4], []], [[3], [], [], [5]]]);
  assert.equal(t.parts[0]!.nextId, 6);
  // Points without sources: given them.
  const u = scene([part([mesh({ faces: [1] })])]);
  u.parts[0]!.meshesFromFile![0]!.points = new Float32Array(6);
  giveMeshIds(u);
  assert.deepEqual([u.parts[0]!.meshesFromFile![0]!.pointSources, u.parts[0]!.nextId], [[2, 2], 3]);
  // Curves an importer numbered kept; those without share one id, above every held one.
  const w = scene([part([mesh({ faces: [1], curves: [null, 7, null], points: [5, null] })])]);
  giveMeshIds(w);
  assert.deepEqual([ids(w.parts[0]!), w.parts[0]!.nextId], [[[[1], [], [8, 7, 8], [5, 9]]], 10]);
  // Again: nothing to give, the counter kept.
  giveMeshIds(t);
  assert.deepEqual([ids(t.parts[0]!)[0], t.parts[0]!.nextId], [[[1, 2], [], [4], []], 6]);
});

test('giveMeshIds: written ids kept, the rest above them, the part\'s counter and the file\'s firstFreshId', () => {
  // Our extras' ids (a B-rep part written as meshes): faces 100 and 200 and an edge 150; a face and a curve without.
  const written = () => part([mesh({ faces: [200, null, 100], edges: [150, null], curves: [null] })]);
  const a = scene([written()]);
  giveMeshIds(a);
  assert.deepEqual(ids(a.parts[0]!), [[[200, 201, 100], [150, null], [202], []]]);
  assert.equal(a.parts[0]!.nextId, 203);
  // The written counter above them: from it.
  const b = scene([written()]);
  b.parts[0]!.nextId = 500;
  giveMeshIds(b);
  assert.deepEqual(ids(b.parts[0]!), [[[200, 500, 100], [150, null], [501], []]]);
  assert.equal(b.parts[0]!.nextId, 502);
  // AP242: above the file's largest # (firstFreshId), its faces' own ids kept.
  const c = scene([written()], { firstFreshId: 9000 });
  giveMeshIds(c);
  assert.deepEqual(ids(c.parts[0]!), [[[200, 9000, 100], [150, null], [9001], []]]);
  assert.equal(c.parts[0]!.nextId, 9002);
});

test('giveMeshIds: a part with a B-rep model left as it is (its meshes carry its rows\' ids)', () => {
  const p = part([mesh({ edges: [null] })], { brep: { model: new BrepBuilder().finish() } });
  giveMeshIds(scene([p]));
  assert.deepEqual([ids(p), p.nextId], [[[[], [null], [], []]], undefined]);
});

test('isMeshId: a positive integer below 2^32', () => {
  assert.deepEqual([1, 2 ** 32 - 1, 0, -1, 1.5, 2 ** 32, NaN, '3'].map(isMeshId),
    [true, true, false, false, false, false, false, false]);
});

test('validate: with a counter, every face, curve and point an id below it, an edge one or none, valid, held by one '
  + 'kind only', () => {
  const s = scene([part([mesh({ faces: [1, 2, 1], edges: [3, 2, null], curves: [null, 0], points: [9] }),
    mesh({ curves: [3] })], { nextId: 9 })]);
  assert.deepEqual(kinds(s), [
    ['meshIdMissing', 'parts[0].meshesFromFile[0].curves[0]'],
    ['meshIdInvalid', 'parts[0].meshesFromFile[0].curves[1]'],
    ['meshIdPastCounter', 'parts[0].meshesFromFile[0].points[0]'],
    ['meshIdMissing', 'parts[0].meshesFromFile[1].faces'],
    // Face 2 also an edge's; edge 3 also a curve's (another mesh); face 1 twice is one face's ranges; an edge without
    // an id (not referable) is no problem.
    ['meshIdShared', 'parts[0].meshesFromFile[0].edges[1]'],
    ['meshIdShared', 'parts[0].meshesFromFile[1].curves[0]']]);
  // Points without sources.
  const q = scene([part([mesh({ faces: [1] })], { nextId: 2 })]);
  q.parts[0]!.meshesFromFile![0]!.points = new Float32Array(3);
  assert.deepEqual(kinds(q), [['meshIdMissing', 'parts[0].meshesFromFile[0].pointSources']]);
  // A face without an id.
  const f = scene([part([mesh({ faces: [1, null] })], { nextId: 2 })]);
  assert.deepEqual(kinds(f), [['meshIdMissing', 'parts[0].meshesFromFile[0].faces[1]']]);
  // A part with a B-rep model: its meshes carry its rows' ids, not checked here (validateBrep checks its rows).
  const b = scene([part([mesh({ faces: [null] })], { nextId: 2, brep: { model: new BrepBuilder().finish() } })]);
  assert.deepEqual(kinds(b).filter(([k]) => String(k).startsWith('meshId')), []);
  // No counter (a scene built by hand): not checked.
  delete s.parts[0]!.nextId;
  assert.deepEqual(kinds(s), []);
});
