// The wrapper's diag as diagnostics (src/builder.ts), from diags in the wrapper's shape (fixtures: no module needed).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coded, hasCode } from '@ncotb/cad-scene';
import { builderWarnings, meshDiagnostics, partFailed } from '../src/builder.ts';

test('builder warnings by kind: their ids and fields as data, their words as before', () => {
  const ds = builderWarnings([
    { kind: 'edgeNoCurve', left: 'faces', ids: [4, 7] },
    { kind: 'curveItemKind', left: 'curveItems', ids: [9], curveKind: 'hyperbola' },
    { kind: 'shellNotBuilt', left: 'faces', ids: [], status: 3 },
    { kind: 'surfaceRefused', left: 'looseSurfaces', ids: [12], surfaceKind: 'offset' },
    { kind: 'spindleNoBounds', left: 'facesWithoutLoops', ids: [5] },
    { kind: 'internalExternal', left: 'coedges', ids: [2] },
  ]);
  assert.deepEqual(ds.map((d) => d.message), [
    'SMLib builder: edges without a 3D curve (faces left out)',
    'SMLib builder: hyperbola curve items (left out: unbounded or not built)',
    'SMLib builder: shells SMLib couldn\'t build (status 3)',
    'SMLib builder: offset surfaces SMLib refused (loose surfaces left out)',
    'SMLib builder: spindle tori without bounds (faces without loops left out)',
    'SMLib builder: internal and external coedges (left out)',
  ]);
  assert.ok(ds.every((d) => d.severity === 'warning' && hasCode(d, 'build.warning')));
  assert.deepEqual(ds[0]!.data, { builder: 'SMLib builder', kind: 'edgeNoCurve', left: 'faces', ids: [4, 7],
    reason: 'edges without a 3D curve (faces left out)' });
  assert.deepEqual(ds[1]!.data, { builder: 'SMLib builder', kind: 'curveItemKind', left: 'curveItems', ids: [9],
    fields: { curveKind: 'hyperbola' }, reason: 'hyperbola curve items (left out: unbounded or not built)' });
  assert.deepEqual((ds[2]!.data as { fields?: unknown }).fields, { status: 3 });
  // A kind a newer module gives that this table doesn't know: named by the kind.
  assert.equal(builderWarnings([{ kind: 'newKind', left: 'faces', ids: [] }])[0]!.message,
    'SMLib builder: newKind (faces left out)');
  assert.deepEqual(builderWarnings(undefined), []);
});

test('a whole part\'s failure by return code: the builder\'s refusal, a throw, out of memory', () => {
  assert.deepEqual(partFailed(-5, { error: 'notModel' }), coded('error', 'mesh.partFailed', {
    backend: 'SMLib builder', kind: 'builder', reason: 'not a cad-brep buffer of this version' }));
  assert.deepEqual(partFailed(-6, { error: 'outOfMemory' }).data, { backend: 'SMLib', kind: 'outOfMemory',
    reason: 'out of memory' });
  assert.equal(partFailed(-6, { error: 'outOfMemory' }).message, 'SMLib: out of memory');
  assert.equal(partFailed(-3, { error: 'exception', what: 'bad' }).message, 'SMLib: exception: bad');
  assert.equal(partFailed(-3, { error: 'exception' }).message, 'SMLib: exception');
  assert.deepEqual(partFailed(-9, { error: 'x' }).data, { backend: 'SMLib', kind: 'rc -9', reason: 'x' });
});

test('a meshed part: its faces failed and left out with their ids, its open edges with theirs', () => {
  const { stats, diagnostics } = meshDiagnostics({ failures: 2, leftOut: 1, failedFaces: [8, 3], leftOutFaces: [11],
    unjoined: 3, unjoinedEdges: [20, 21], retried: 2, improved: 1, remeasured: 5, remeasuredFine: 3, folded: 4,
    tessStatuses: [[1001, 3], [1003, 1]], tessStatusFaces: [17] });
  assert.deepEqual(stats, { failures: 2, leftOut: 1, retried: 2, improved: 1, remeasured: 5, remeasuredFine: 3,
    folded: 4, unjoined: 3 });
  assert.deepEqual(diagnostics, [
    coded('error', 'mesh.facesFailed', { count: 3, faces: [8, 3, 11] }),
    coded('info', 'smlib.retried', { retried: 2, improved: 1 }),
    coded('info', 'smlib.folded', { count: 4 }),
    coded('error', 'mesh.openEdges', { count: 3, edges: [20, 21] }),
    coded('warning', 'smlib.tessellateStatus', { statuses: [{ status: 1001, count: 3 }, { status: 1003, count: 1 }],
      faces: [17] }),
  ]);
  assert.deepEqual(meshDiagnostics({}).diagnostics, []);
  assert.deepEqual(meshDiagnostics({ tessStatuses: [], tessStatusFaces: [] }).diagnostics, []);
  // A shell's call names no face.
  assert.deepEqual(meshDiagnostics({ tessStatuses: [[1001, 1]], tessStatusFaces: [] }).diagnostics[0]!.data,
    { statuses: [{ status: 1001, count: 1 }], faces: [] });
});
