import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHECK, type FaceRecords, type Mesh, type TessellationParameters } from '@ncotb/cad-scene';
import { faceRecordLines, meshLines } from '../src/mesh-info.ts';

/** Records of three faces (ids 7, 8, 9): their distances and angles, and how each was found. */
function records(): FaceRecords {
  return { entityId: Uint32Array.of(7, 8, 9),
    maxSurfaceDeflectionMillimeters: Float64Array.of(0.02, 0.125, NaN),
    deflectionCheck: Uint8Array.of(CHECK.measured, CHECK.bounded, CHECK.unmeasurable),
    maxSurfaceAngleDeviationDegrees: Float64Array.of(3, 12.5, 40),
    surfaceAngleCheck: Uint8Array.of(CHECK.measured, CHECK.sampled, CHECK.sampled) } as unknown as FaceRecords;
}

/** Two triangles. */
const tris = (): Mesh => ({ origin: [0, 0, 0], positions: new Float32Array(12),
  indices: Uint32Array.of(0, 1, 2, 0, 2, 3), faces: [] });

const params: TessellationParameters = { primaryBackend: 'tess-kerne', primaryBackendVersion: '0.5.0',
  fallbackBackend: 'smlib', fallbackBackendVersion: '0.5.0', target: 'manufacturing',
  deflectionLimitMillimeters: 0.05, surfaceAngleLimitDegrees: 15, edgeAngleLimitDegrees: 7.5,
  minTriCornerLimitDegrees: 0, keepFailingFaces: false };

test('meshLines: a tessellated mesh, its backends and the fallback\'s share, its parameters, the faces withheld, the '
  + 'worst of its records with how each face\'s was found, its measures\' model', () => {
  const m: Mesh = { ...tris(), provenance: 'tessellated', tessParams: params, facesFromFallback: [8],
    withheldFaces: [9], faceTriageRecords: records(), sourceBrepHash: 'h1' };
  assert.deepEqual(meshLines(m, [], { by: 'x', faces: new Map(), sourceBrepHash: 'h1' }), [
    'Mesh: tessellated by tess-kerne, smlib the fallback, which made 1 face, 2 triangles',
    'Versions: tess-kerne 0.5.0; smlib 0.5.0',
    'Made for manufacturing: deflection 0.05 mm, surface angle 15 deg, edge angle 7.5 deg, smallest corner 0 deg',
    'Withheld: 1 face in error under manufacturing',
    'Off the surfaces: worst 0.125 mm (1 measured, 1 bounded, 1 unmeasurable)',
    'Normals off the surfaces: worst 40 deg (1 measured, 2 sampled)',
    'Measures: of the model this mesh is of']);
  // The fallback's whole, none of it, no fallback; faces in error kept; measures of another model.
  const whole = meshLines({ ...m, facesFromFallback: 'all', tessParams: { ...params, keepFailingFaces: true } }, [],
    { by: 'x', faces: new Map(), sourceBrepHash: 'h2' });
  assert.equal(whole[0], 'Mesh: tessellated by tess-kerne, smlib the fallback, which made it all, 2 triangles');
  assert.ok(whole[2]!.endsWith(', faces in error kept'));
  assert.equal(whole.at(-1), 'Measures: of another model than this mesh\'s (healed since, or not yet)');
  assert.match(meshLines({ ...m, facesFromFallback: undefined })[0]!, /which made none of it/);
  const { fallbackBackend: _, fallbackBackendVersion: __, ...alone } = params;
  assert.deepEqual(meshLines({ ...m, tessParams: alone }).slice(0, 2), ['Mesh: tessellated by tess-kerne, 2 triangles',
    'Versions: tess-kerne 0.5.0']);
  // (Measures without a model named, or a mesh without one: nothing said of it.)
  assert.ok(!meshLines(m, [], { by: 'x', faces: new Map() }).some((l) => l.startsWith('Measures')));
});

test('meshLines: a file\'s mesh, which of them, the accuracy it states; not judged said', () => {
  const a: Mesh = { ...tris(), provenance: 'file', statedAccuracy: { chordal: 0.01, angular: 5 } };
  const b: Mesh = { ...tris(), provenance: 'file', faceTriageRecords: records() };
  assert.deepEqual(meshLines(a, [a, b]), ['Mesh: the file\'s (1 of 2), 2 triangles',
    'The file states: chordal 0.01 mm, angular 5 deg', 'Not judged']);
  assert.equal(meshLines(b, [a, b])[0], 'Mesh: the file\'s (2 of 2), 2 triangles');
  assert.equal(meshLines(b, [b])[0], 'Mesh: the file\'s, 2 triangles');
  // Its parameters where the file recorded them (our own export read back).
  // (No versions line for it: the file's.)
  assert.equal(meshLines({ ...b, tessParams: params }, [b])[1]!.startsWith('Made for manufacturing'), true);
  // Judged, but its faces named nothing to record (a glTF file's without our extras).
  const none = { ...records(), entityId: new Uint32Array() } as FaceRecords;
  assert.deepEqual(meshLines({ ...b, faceTriageRecords: none }, [b]).slice(1),
    ['Judged: no faces named (the file names none)']);
  // A mesh made by hand: its triangles alone.
  assert.deepEqual(meshLines(tris()), ['Mesh: 2 triangles']);
  // Every value missing: none found.
  const r = { ...records(), maxSurfaceDeflectionMillimeters: Float64Array.of(NaN, NaN, NaN) } as FaceRecords;
  assert.match(meshLines({ ...b, faceTriageRecords: r })[1]!, /^Off the surfaces: none found \(/);
});

test('meshLines and faceRecordLines: a mesh on a grid, its step said and its worst error added to each distance; '
  + 'oct16 normals said', () => {
  // (Step 0.002 mm: the grid's worst error sqrt(3)/2 x 0.002 = 0.001732 mm, said as 0.00173.)
  const m: Mesh = { ...tris(), provenance: 'tessellated', faceTriageRecords: records(),
    tessParams: { ...params, octNormals: true, positionStep: 0.002 } };
  const lines = meshLines(m);
  assert.equal(lines[2], 'Made for manufacturing: deflection 0.05 mm, surface angle 15 deg, edge angle 7.5 deg, '
    + 'smallest corner 0 deg, oct16 normals, positions on a 0.002 mm grid');
  assert.equal(lines[3], 'Off the surfaces: worst 0.127 mm, the grid\'s 0.00173 mm in it (1 measured, 1 bounded, '
    + '1 unmeasurable)');
  assert.equal(lines[4], 'Normals off the surfaces: worst 40 deg (1 measured, 2 sampled)');
  assert.deepEqual(faceRecordLines(m, 7), ['Off its surface: 0.0217 mm, the grid\'s 0.00173 mm in it (measured)',
    'Normals off its surface: 3 deg (measured)']);
  assert.equal(faceRecordLines(m, 9)[0], 'Off its surface: none (unmeasurable)');
  // Oct16 normals alone: no grid said or added.
  const oct = meshLines({ ...m, tessParams: { ...params, octNormals: true } });
  assert.ok(oct[2]!.endsWith(', oct16 normals'));
  assert.equal(oct[3], 'Off the surfaces: worst 0.125 mm (1 measured, 1 bounded, 1 unmeasurable)');
});

test('faceRecordLines: a face\'s row, its distance and angle and how each was found; none without a row', () => {
  const m: Mesh = { ...tris(), faceTriageRecords: records() };
  assert.deepEqual(faceRecordLines(m, 8), ['Off its surface: 0.125 mm (bounded)',
    'Normals off its surface: 12.5 deg (sampled)']);
  assert.deepEqual(faceRecordLines(m, 9), ['Off its surface: none (unmeasurable)',
    'Normals off its surface: 40 deg (sampled)']);
  assert.deepEqual(faceRecordLines(m, 6), []);
  assert.deepEqual(faceRecordLines(tris(), 8), []);
  assert.deepEqual(faceRecordLines(undefined, 8), []);
});
