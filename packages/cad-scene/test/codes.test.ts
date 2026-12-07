import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coded, DIAGNOSTIC_MESSAGES, type DiagnosticCode, failedError, hasCode, messageOf, namedIds, openEdgesError }
  from '../src/index.ts';

// Each code's message, word for word (the wording under test: nothing reads it back).
test('codes: each builder\'s message from its data', () => {
  assert.equal(messageOf('mesh.facesFailed', { count: 3, faces: [] }), '3 faces failed to mesh');
  assert.equal(messageOf('mesh.facesFailed', { count: 2, faces: [7, 9] }), '2 faces failed to mesh: #7, #9');
  const eleven = Array.from({ length: 11 }, (_, i) => i + 1);
  assert.equal(messageOf('mesh.facesFailed', { count: 11, faces: eleven }),
    '11 faces failed to mesh: #1, #2, #3, #4, #5, #6, #7, #8, #9, #10, ...');
  assert.equal(messageOf('mesh.facesFailed', { count: 10, faces: eleven.slice(0, 10) }),
    '10 faces failed to mesh: #1, #2, #3, #4, #5, #6, #7, #8, #9, #10');
  assert.equal(messageOf('mesh.openEdges', { count: 2, edges: [4, 5] }),
    '2 edges along which the meshes of the faces they join don\'t meet: the mesh is open there');
  assert.equal(messageOf('mesh.causes', { causes: [{ face: 3, status: 'singular', cause: 'a pole' },
    { face: 4, status: 'unsupported' }, { face: 5, status: 'singular', cause: 'a pole' }] }),
  'faces failed to mesh, by cause: singular: a pole 2 (#3, #5); unsupported: cause not given 1 (#4)');
  assert.equal(messageOf('mesh.keptDefects', { defects: [{ entityId: 3, pastLimits: false, what: '2 triangles turned' },
    { entityId: 8, pastLimits: true, what: 'past the limits' }] }),
  'faces kept with defects: 2 (#3 (2 triangles turned), #8 (past the limits))');
  assert.equal(messageOf('mesh.notManifold', { open: 1, misoriented: 0, nonManifold: 2, vertices: 0, faces: [4, 5],
    edges: [{ kind: 'nonManifold', uses: [[4, 2], [5, 1]], on: [] }, { kind: 'nonManifold', uses: [[4, 3]], on: [] },
      { kind: 'nonManifold', uses: [[5, 1]], on: [6, 7] }, { kind: 'misoriented', uses: [[4, 1], [5, 1]], on: [8] }] }),
  'not a closed, oriented manifold over its closed shells: 3 mesh edges (1 used once, 2 used more than twice: on no '
    + 'edge its faces share, used 3 times: twice by #4, once by #5; inside face #4, used 3 times: 3 times by #4; on '
    + 'edge #6 or #7, used 1 times: once by #5; ...); faces #4, #5');
  assert.equal(messageOf('mesh.notManifold', { open: 0, misoriented: 1, nonManifold: 0, vertices: 1, faces: [2],
    edges: [{ kind: 'misoriented', uses: [[2, 1], [3, 1]], on: [9] }] }),
  'not a closed, oriented manifold over its closed shells: 1 mesh edge (1 used twice the same way: on edge #9, by #2 '
    + 'and #3) and 1 vertex whose triangles aren\'t one fan; faces #2');
  assert.equal(messageOf('smlib.retried', { retried: 3, improved: 2 }), '3 faces meshed badly in their shells, meshed '
    + 'again alone, unhealed, healed, with shorter edges or larger (2 better so)');
  assert.equal(messageOf('smlib.folded', { count: 4 }),
    '4 triangles SMLib made twice or folded back on themselves removed');
  assert.equal(namedIds([]), '');
});

test('codes: coded gives the code, its data and the builder\'s message; hasCode tells the code', () => {
  const d = coded('error', 'mesh.facesFailed', { count: 1, faces: [4] });
  assert.deepEqual(d, { severity: 'error', message: '1 faces failed to mesh: #4', code: 'mesh.facesFailed',
    data: { count: 1, faces: [4] } });
  assert.ok(hasCode(d, 'mesh.facesFailed') && !hasCode(d, 'mesh.openEdges'));
  assert.ok(!hasCode({ severity: 'error', message: '1 faces failed to mesh: #4' } as { code?: DiagnosticCode },
    'mesh.facesFailed'));
  // Lists whole in the data, whatever the message names.
  const twelve = Array.from({ length: 12 }, (_, i) => 100 + i);
  assert.deepEqual(failedError(twelve).data, { count: 12, faces: twelve });
  assert.deepEqual(openEdgesError(twelve).data, { count: 12, edges: twelve });
  assert.deepEqual(openEdgesError(3).data, { count: 3 });
  // Every code has a builder.
  assert.deepEqual(Object.keys(DIAGNOSTIC_MESSAGES).sort(), ['mesh.causes', 'mesh.facesFailed', 'mesh.keptDefects',
    'mesh.notManifold', 'mesh.openEdges', 'smlib.folded', 'smlib.retried']);
});
