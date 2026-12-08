// The native builder's part of the wrapper's diag as diagnostics (src/builder.ts), from diags in the wrapper's shape
// (fixtures: no module needed), and from a module built before the kinds (warnings as strings, refusals as text).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coded, hasCode } from '@ncotb/cad-scene';
import { builderWarnings, partFailed } from '../src/builder.ts';

test('builder warnings by kind: each of its entity, its fields as data, its words as before', () => {
  const ds = builderWarnings([
    { kind: 'vertexLoop', entity: 'face', ids: [5], on: 'torus' },
    { kind: 'surfaceNoCounterpart', entity: 'face', ids: [8], surfaceKind: 'offset' },
    { kind: 'surfaceNoCounterpart', entity: 'face', ids: [9], surfaceKind: 'extrusion' },
    { kind: 'lineMoved', entity: 'edge', ids: [11] },
    { kind: 'occtFailed', entity: 'surface', ids: [3], what: 'Standard_ConstructionError' },
    { kind: 'curveNoEdge', entity: 'curve', ids: [] },
  ]);
  assert.deepEqual(ds.map((d) => d.message), [
    'native builder: face #5: a vertex loop on a torus left out (as OCCT\'s STEP reader leaves it out)',
    'native builder: face #8: its surface (an offset) has no counterpart in OCCT; left out (as OCCT\'s STEP reader '
      + 'leaves it out)',
    'native builder: face #9: its surface (an extrusion) has no counterpart in OCCT; left out (as OCCT\'s STEP '
      + 'reader leaves it out)',
    'native builder: edge #11: its line moved through its vertices (as OCCT\'s STEP reader moves it)',
    'native builder: surface #3: OCCT failed on it (Standard_ConstructionError); left out',
    'native builder: curve #0: no edge along it (unbounded?); left out (as OCCT\'s STEP reader leaves it out)',
  ]);
  assert.ok(ds.every((d) => d.severity === 'warning' && hasCode(d, 'build.warning')));
  assert.deepEqual(ds[0]!.data, { builder: 'native builder', kind: 'vertexLoop', entity: 'face', ids: [5],
    fields: { on: 'torus' }, reason: 'face #5: a vertex loop on a torus left out (as OCCT\'s STEP reader leaves it '
      + 'out)' });
  assert.deepEqual(ds[3]!.data, { builder: 'native builder', kind: 'lineMoved', entity: 'edge', ids: [11],
    reason: 'edge #11: its line moved through its vertices (as OCCT\'s STEP reader moves it)' });
  // A kind this table doesn't know (a newer module): named by the kind.
  assert.equal(builderWarnings([{ kind: 'newKind', entity: 'edge', ids: [2] }])[0]!.message,
    'native builder: edge #2: newKind');
  // A module of before the kinds: its strings as they are.
  assert.deepEqual(builderWarnings(['face #5: x']), [coded('warning', 'build.warning', { builder: 'native builder',
    kind: 'text', ids: [], reason: 'face #5: x' })]);
  assert.deepEqual(builderWarnings(undefined), []);
});

test('a whole part\'s failure by return code: the builder\'s refusals with their words, OCCT\'s failures', () => {
  const builder = (reason: string) => coded('error', 'mesh.partFailed', { backend: 'native builder', kind: 'builder',
    reason });
  assert.deepEqual(partFailed(-5, { error: 'notModel', builder: [] }), builder('not a cad-brep buffer'));
  assert.deepEqual(partFailed(-5, { error: 'notBuilt', unbuilt: 'curveKind', curveKind: 'composite curve',
    builder: [] }), builder('not built yet: a composite curve'));
  assert.deepEqual(partFailed(-5, { error: 'notBuilt', unbuilt: 'pcurveKind', curveKind: 'offset curve' }),
    builder('not built yet: a p-curve that is an offset curve'));
  assert.deepEqual(partFailed(-5, { error: 'notBuilt', unbuilt: 'edgeNoVertex' }),
    builder('not built yet: an edge without a vertex'));
  assert.deepEqual(partFailed(-5, { error: 'notBuilt', unbuilt: 'surfaceKind', surfaceKind: 'extrusion' }),
    builder('not built yet: an extrusion'));
  assert.deepEqual(partFailed(-5, { error: 'occtFailed', what: 'x' }), builder('OCCT: x'));
  // A module of before the kinds: its text as the reason.
  assert.deepEqual(partFailed(-5, { error: 'not built yet: a composite curve' }),
    builder('not built yet: a composite curve'));
  assert.deepEqual(partFailed(-1, { error: 'read failed' }), coded('error', 'mesh.partFailed', { backend: 'OCCT',
    kind: 'readFailed', reason: 'read failed' }));
  assert.equal(partFailed(-3, { error: 'Standard_Failure', what: 'w' }).message, 'OCCT: Standard_Failure: w');
  assert.equal(partFailed(-7, { error: 'e' }).message, 'OCCT: e');
  assert.equal((partFailed(-7, { error: 'e' }).data as { kind: string }).kind, 'rc -7');
});
