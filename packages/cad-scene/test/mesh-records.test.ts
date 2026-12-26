// A mesh's records as files carry them (mesh-records.ts): the JSON form and the text form each read back as written,
// whole or nothing; the text's faces by key, its digest and versions checked, read from pieces split anywhere.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyRecords } from '../src/records.ts';
import { CHECK, MESH_RECORDS_TAG, type MeshRecords, meshRecordsFromJson, meshRecordsFromText, meshRecordsJson,
  meshRecordsText, RECORDS_VERSION, type TessellationParameters, tessParamsFrom } from '../src/index.ts';

const params: TessellationParameters = { primaryBackend: 'kerne', fallbackBackend: 'smlib',
  primaryBackendVersion: 'k 1', fallbackBackendVersion: 's 2', target: 'manufacturing', deflectionLimitMillimeters: 0.1,
  surfaceAngleLimitDegrees: 15, edgeAngleLimitDegrees: 7.5, minTriCornerLimitDegrees: 10, keepFailingFaces: false };

/** Records of three faces, every column set to values of its kind: NaN, negatives, fractions and large ones. */
function records() {
  const r = emptyRecords([21, 7, 400], 123.25);
  r.triangles.set([12, 0, 4_000_000_000]), r.holeEdges.set([-1, 3, 0]), r.area.set([0.1 + 0.2, NaN, 1e300]);
  r.maxSurfaceDeflectionMillimeters.set([1e-9, NaN, 2.5]);
  r.deflectionCheck.set([CHECK.measured, CHECK.unmeasured, CHECK.sampled]);
  r.maxSurfaceAngleDeviationDegrees.set([0.25, 0, 180]), r.turned.set([-1, 2, 0]);
  r.minAngle.set([Number.MIN_VALUE, NaN, 1]);
  r.misorientedAcrossEdges.set([-1, 4, 0]), r.orientation.set([0, 1, 0]);
  return r;
}

const full: MeshRecords = { tessParams: params, statedAccuracy: { chordal: 0.2, angular: 10 },
  faceTriageRecords: records(), facesFromFallback: [7, 21], withheldFaces: [400] };

test('meshRecordsJson: read back as written, through JSON text; of another version or malformed, left out', () => {
  const back = (m: MeshRecords) => meshRecordsFromJson(JSON.parse(JSON.stringify(meshRecordsJson(m))));
  assert.deepEqual(back(full), full);
  assert.deepEqual(back({ facesFromFallback: 'all' }), { facesFromFallback: 'all' });
  assert.deepEqual(back({}), {});
  const j = JSON.parse(JSON.stringify(meshRecordsJson(full)));
  assert.equal(meshRecordsFromJson({ ...j, recordsVersion: RECORDS_VERSION - 1 }), undefined);
  assert.equal(meshRecordsFromJson([j]), undefined);
  // (Records whose columns don't all read: left out whole, the rest kept.)
  const { faceTriageRecords: _, ...rest } = full;
  for (const bad of [{ triangles: [1, 2] }, { triangles: [1, -2, 3] }, { orientation: [0, 1, 256] },
    { holeEdges: [0, 0.5, 0] }, { area: [1, '2', 3] }, { turned: [0, null, 0] }, { entityId: [21, 0, 400] },
    { partSize: 'big' }, { maxSurfaceDeflectionMillimeters: undefined }]) {
    assert.deepEqual(meshRecordsFromJson({ ...j, records: { ...j.records, ...bad } }), rest, JSON.stringify(bad));
  }
  // (Parameters of the wrong kind, or missing one: left out.)
  for (const bad of [{ target: 'viewing' }, { keepFailingFaces: 'no' }, { deflectionLimitMillimeters: -1 },
    { primaryBackendVersion: undefined }, { fallbackBackend: 3 }]) {
    assert.equal(tessParamsFrom({ ...params, ...bad }), undefined, JSON.stringify(bad));
    assert.equal(meshRecordsFromJson({ ...j, tessParams: { ...params, ...bad } })!.tessParams, undefined);
  }
});

test('tessParamsFrom: a thin mesh\'s octNormals and positionStep read back, in JSON and in text; of the wrong kind, '
  + 'the parameters left out', () => {
  const thin = { ...params, octNormals: true, positionStep: 0.0015 };
  assert.deepEqual(tessParamsFrom(JSON.parse(JSON.stringify(thin))), thin);
  assert.deepEqual(meshRecordsFromJson(JSON.parse(JSON.stringify(meshRecordsJson({ tessParams: thin }))))!.tessParams,
    thin);
  assert.deepEqual(meshRecordsFromText(text({ tessParams: thin }), { digest: DIGEST, faceOf }),
    { ok: true, records: { tessParams: thin } });
  assert.deepEqual(tessParamsFrom({ ...params, octNormals: false }), { ...params, octNormals: false });
  for (const bad of [{ octNormals: 'yes' }, { octNormals: 1 }, { positionStep: 0 }, { positionStep: -1 },
    { positionStep: '0.1' }, { positionStep: Infinity }]) {
    assert.equal(tessParamsFrom({ ...params, ...bad }), undefined, JSON.stringify(bad));
  }
});

const keyOf = (f: number) => `0.${f * 3}`;
const faceOf = (k: string) => (/^0\.\d+$/.test(k) && Number(k.slice(2)) % 3 === 0 ? Number(k.slice(2)) / 3 : undefined);
const DIGEST = 'ab12';
const text = (m: MeshRecords) => [...meshRecordsText(m, { digest: DIGEST, keyOf })];

test('meshRecordsText: read back as written, line by line, from pieces split anywhere', () => {
  const lines = text(full), whole = lines.join('');
  // (One line a piece: a large mesh's text never one string.)
  assert.ok(lines.every((l) => l.endsWith('\n') && l.indexOf('\n') === l.length - 1));
  assert.ok(whole.startsWith(`${MESH_RECORDS_TAG} 1\nrecords ${RECORDS_VERSION}\ndigest ${DIGEST}\n`));
  assert.ok(whole.endsWith('end 3\n'));
  for (const size of [1, 2, 7, 64, whole.length]) {
    const pieces: string[] = [];
    for (let i = 0; i < whole.length; i += size) pieces.push(whole.slice(i, i + size));
    assert.deepEqual(meshRecordsFromText(pieces, { digest: DIGEST, faceOf }), { ok: true, records: full }, `${size}`);
  }
  for (const m of [{}, { facesFromFallback: 'all' as const }, { tessParams: params, withheldFaces: [3, 1] }]) {
    const sorted = m.withheldFaces ? { ...m, withheldFaces: [1, 3] } : m;
    assert.deepEqual(meshRecordsFromText(text(m), { digest: DIGEST, faceOf }), { ok: true, records: sorted });
  }
  assert.throws(() => text({ withheldFaces: [5] }).length && [...meshRecordsText({ withheldFaces: [5] },
    { digest: DIGEST, keyOf: () => undefined })]);
  assert.throws(() => [...meshRecordsText({}, { digest: 'a b', keyOf })]);
});

test('meshRecordsFromText: whole or nothing, each refusal by why', () => {
  const whole = text(full).join('');
  const read = (s: string, digest = DIGEST, of = faceOf) => meshRecordsFromText([s], { digest, faceOf: of });
  const why = (s: string, digest = DIGEST, of = faceOf) => {
    const r = read(s, digest, of);
    return r.ok ? 'ok' : r.why;
  };
  assert.equal(why(whole), 'ok');
  const cases: [string, string][] = [
    [whole.replace(MESH_RECORDS_TAG, 'other'), 'format'],
    [whole.replace(`${MESH_RECORDS_TAG} 1`, `${MESH_RECORDS_TAG} 2`), 'format'],
    ['', 'format'],
    [whole.replace(`records ${RECORDS_VERSION}`, `records ${RECORDS_VERSION + 1}`), 'recordsVersion'],
    [whole.replace(`digest ${DIGEST}`, 'digest ab13'), 'digest'],
    [whole.replace('face 0.21 ', 'face 0.22 '), 'key'],
    [whole.replace('face 0.21 ', 'face 0.63 '), 'key'],
    [whole.replace('withheld 0.1200', 'withheld 0.1201'), 'key'],
    [whole.slice(0, whole.indexOf('end')), 'truncated'],
    [whole.slice(0, whole.indexOf('end') + 4), 'truncated'],
    [`${whole}face 0.3\n`, 'line'],
    [`${whole}${whole.match(/face 0\.63 .*\n/)![0].replace('0.63', '0.3')}`, 'line'],
    [whole.replace(/(face 0\.63 .*)\n/, '$1 0\n'), 'line'],
    [whole.replace('end 3', 'end 2'), 'line'],
    [whole.replace(/face 0\.63 12 /, 'face 0.63 1.5 '), 'line'],
    [whole.replace(/face 0\.63 12 /, 'face 0.63 NaN '), 'line'],
    [whole.replace(/face 0\.63 12 /, 'face 0.63 -12 '), 'line'],
    [whole.replace(/face 0\.63 12 /, 'face 0.63 0x1 '), 'line'],
    [whole.replace(/face 0\.63 12 /, 'face 0.63 Infinity '), 'line'],
    [whole.replace(/face 0\.63 12 \S+/, 'face 0.63 12'), 'line'],
    [whole.replace('columns triangles', 'columns trianglez'), 'line'],
    [whole.replace(/params .*\n/, 'params {"x":1}\n'), 'line'],
    [whole.replace(/params .*\n/, 'params {\n'), 'line'],
    [whole.replace(/stated .*\n/, 'stated {"chordal":-1}\n'), 'line'],
    [whole.replace('fallback 0.21', 'fallback all'), 'line'],
    [whole.replace('partSize 123.25\n', ''), 'line'],
  ];
  for (const [k, [s, w]] of cases.entries()) {
    assert.notEqual(s, whole, `case ${k}`);
    assert.equal(why(s), w, `case ${k}`);
  }
  // (A face given twice.)
  const twice = whole.replace('face 0.1200', 'face 0.21');
  assert.equal(why(twice), 'key');
});
