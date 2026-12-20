// judgeMeshHere: a file's mesh given records as a backend's result is, faces by their `source` (the model's face ids).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cube } from '../../cad-brep/test/models.ts';
import { quads } from './meshes.ts';
import { meshJudge as oracleJudge, init as initOracle } from '@ncotb/cad-oracle';
import { AREA, CHECK, classify, judgeMeshHere, judgeMeshJob, type JudgeMeshRequest, type Mesh, NO_MESH_JUDGE,
  resolveTarget, setMeshJudge, sourceBrepHash, type TessellationResult } from '../src/index.ts';
import './host-modules.ts';

setMeshJudge(NO_MESH_JUDGE);
const model = cube().finish();
const FACES = [21, 22, 23, 24, 25, 26];

/** A backend's result as a file's mesh holds it: faces and edges by `source`. */
function asMesh(r: TessellationResult): JudgeMeshRequest['mesh'] {
  return { origin: r.origin, positions: r.positions, indices: r.indices, splitOfBy: r.splitOfBy,
    faces: r.faces.map((f) => ({ source: f.entityId, start: f.start, count: f.count })),
    ...(r.edges && r.edgePositions ? { edgePositions: r.edgePositions, edges: r.edges.map((e) => ({ source: e.entityId,
      start: e.start, count: e.count, kind: e.kind })) as Mesh['edges'] } : {}) };
}
const col = (r: ReturnType<typeof judgeMeshHere>, name: string) => FACES.map((id) =>
  (r.records as unknown as Record<string, ArrayLike<number>>)[name]![r.records.entityId.indexOf(id)]);

test('judgeMeshHere on a model: a row for every model face, the oracle\'s areas, the part\'s size by cad-geom, every '
  + 'face sound', async () => {
  const j = judgeMeshHere(model, { mesh: asMesh(quads(model)), deflection: 0.01 });
  assert.deepEqual([...j.records.entityId].sort((x, y) => x - y), FACES);
  assert.deepEqual(col(j, 'triangles'), FACES.map(() => 2));
  // (The unit cube: its diagonal, sqrt 3; each face's area 1, the oracle's.)
  assert.equal(j.records.partSize, Math.sqrt(3));
  assert.deepEqual(col(j, 'oracleArea'), FACES.map(() => 1));
  assert.deepEqual(col(j, 'areaClass'), FACES.map(() => AREA.pass));
  // The edges' polylines given: holes measured (none); not joined, so unsewn not measured.
  assert.deepEqual(col(j, 'holeEdges'), FACES.map(() => 0));
  assert.deepEqual(col(j, 'misorientedAcrossEdges'), FACES.map(() => 0));
  assert.deepEqual(j.defectFaces, []);
  assert.deepEqual(j.diagnostics, []);
  // No mesh judge on this thread: distance and angle unmeasured, for the caller to refuse.
  assert.deepEqual(col(j, 'deflectionCheck'), FACES.map(() => CHECK.unmeasured));
  // The job opens the model's bytes in the worker: the same, the model named.
  const m = new Uint8Array(model.buffer);
  assert.deepEqual(await judgeMeshJob({ model: m, mesh: asMesh(quads(model)), deflection: 0.01 }),
    { ...j, sourceBrepHash: await sourceBrepHash(m) });
  assert.equal((await judgeMeshJob({ mesh: asMesh(quads(model)), deflection: 0.01 })).sourceBrepHash, undefined);
});

test('judgeMeshHere: a face the mesh lacks, a row of 0 triangles (crit-complete\'s), its neighbours\' edges open and '
  + 'named among the defects; a face wound against its neighbours counted across, on each', () => {
  const r = quads(model);
  const holed = { ...r, faces: r.faces.filter((f) => f.entityId !== 23) };
  const j = judgeMeshHere(model, { mesh: asMesh(holed), deflection: 0.01 });
  assert.equal(col(j, 'triangles')[FACES.indexOf(23)], 0);
  assert.equal(col(j, 'deflectionCheck')[FACES.indexOf(23)], CHECK.notApplicable);
  // (The shell with a face without triangles isn't judged whole: no defect faces from it.)
  assert.deepEqual(j.defectFaces, []);
  // Face 21's triangles wound the other way: it and its four neighbours across their shared edges.
  const ix = r.indices.slice(), f21 = r.faces.find((f) => f.entityId === 21)!;
  for (let t = f21.start; t < f21.start + f21.count; t += 3) [ix[t + 1], ix[t + 2]] = [ix[t + 2]!, ix[t + 1]!];
  const w = judgeMeshHere(model, { mesh: asMesh({ ...r, indices: ix }), deflection: 0.01 });
  const across = col(w, 'misorientedAcrossEdges');
  assert.equal(across[FACES.indexOf(21)], 4);
  assert.equal(across.filter((n) => n === 1).length, 4);
  assert.equal(w.defectFaces.length, 5);
  assert.ok(w.defectFaces.includes(21));
});

test('judgeMeshHere judges at the deflection it\'s given: a face a little short of its area short at a fine one, '
  + 'within the slack of a coarse one', () => {
  // Face 21's first corner moved 0.3 along one of its own sides' directions, inward (in its plane): its quad loses
  // a sliver of its area.
  const r0 = quads(model), f = r0.faces.find((x) => x.entityId === 21)!;
  const p = (k: number) => Array.from(r0.positions.subarray(3 * r0.indices[f.start + k]!, 3 * r0.indices[f.start + k]!
    + 3));
  const along = p(1).map((x, i) => x - p(0)[i]!);
  const r = quads(model, { face: 21, corner: 0, by: along.map((x) => 0.3 * x) as [number, number, number] });
  const at = (deflection: number) => col(judgeMeshHere(model, { mesh: asMesh(r), deflection }), 'areaClass')[
    FACES.indexOf(21)];
  assert.equal(at(0.001), AREA.short);
  assert.equal(at(1), AREA.pass);
});

test('judgeMeshHere without a model: the mesh\'s faces only, the mesh the shape (distance and angle not applicable), '
  + 'no part size, no defects judged against shells', () => {
  const j = judgeMeshHere(undefined, { mesh: asMesh(quads(model)), deflection: 0.01 });
  assert.deepEqual([...j.records.entityId].sort((x, y) => x - y), FACES);
  assert.deepEqual(col(j, 'deflectionCheck'), FACES.map(() => CHECK.notApplicable));
  assert.deepEqual(col(j, 'surfaceAngleCheck'), FACES.map(() => CHECK.notApplicable));
  assert.ok(Number.isNaN(j.records.partSize));
  assert.deepEqual(col(j, 'misorientedAcrossEdges'), FACES.map(() => -1));
  assert.deepEqual(j.defectFaces, []);
  // A face of no id: no row.
  const r = quads(model);
  const loose = judgeMeshHere(undefined, { mesh: asMesh({ ...r, faces: r.faces.map((f) => (f.entityId === 21
    ? { ...f, entityId: null } : f)) }), deflection: 0.01 });
  assert.deepEqual([...loose.records.entityId].sort((x, y) => x - y), FACES.filter((id) => id !== 21));
});

test('judgeMeshHere on a healed model: a file face the healing dropped (a sliver, a fin, a flat piece) a row of its '
  + 'own, its triangles kept, unjudged (area unverified, distance and angle unmeasurable), failing nothing',
  async () => {
  // (Healing adds no faces; it drops some. Face 23's triangles stand for such a face's, the model without it as 999.)
  const r = quads(model);
  const dropped = { ...r, faces: r.faces.map((f) => (f.entityId === 23 ? { ...f, entityId: 999 } : f)) };
  setMeshJudge(oracleJudge(await initOracle()));
  try {
    const j = judgeMeshHere(model, { mesh: asMesh(dropped), deflection: 0.01 });
    const k = j.records.entityId.indexOf(999);
    assert.ok(k >= 0);
    const row = (name: string) => (j.records as unknown as Record<string, ArrayLike<number>>)[name]![k];
    assert.deepEqual([row('triangles'), row('areaClass'), row('deflectionCheck'), row('surfaceAngleCheck')],
      [2, AREA.unverified, CHECK.unmeasurable, CHECK.unmeasurable]);
    assert.ok(Number.isNaN(row('oracleArea')!));
    // The model's own faces measured as ever; its face 23, without triangles, the hole.
    assert.deepEqual(col(j, 'deflectionCheck'), FACES.map((id) => (id === 23 ? CHECK.notApplicable : CHECK.sampled)));
    assert.equal(col(j, 'triangles')[FACES.indexOf(23)], 0);
    const c = classify(j.records, k, resolveTarget('manufacturing'),
      { linearDeflection: 0.01, angularDeflection: 0.2 });
    assert.deepEqual([c.criteria['crit-area'].class, c.criteria['crit-distance'].class, c.criteria['crit-angle'].class],
      ['unverified', 'unchecked', 'unchecked']);
    assert.equal(c.overall, 'pass');
  } finally {
    setMeshJudge(NO_MESH_JUDGE);
  }
});
