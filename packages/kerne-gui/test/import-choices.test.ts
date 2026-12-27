// The importers' choices among the settings: what's copied, and what changing makes the file be read again.
import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultSettings, importChanged, importChoicesOf } from '../src/tessellation.ts';

test('importChoicesOf: the settings\' four choices; Compact normals absent (an older recording) is off', () => {
  const s = defaultSettings('medium');
  assert.deepEqual(importChoicesOf(s), { dropDegenerate: true, repairNestedEdges: true, creaseAngle: s.creaseAngle,
    octNormals: true });
  assert.deepEqual(importChoicesOf({ ...s, dropDegenerate: false, repairNestedEdges: false, creaseAngle: 12,
    octNormals: false }), { dropDegenerate: false, repairNestedEdges: false, creaseAngle: 12, octNormals: false });
  // (The others absent: the importers' defaults.)
  assert.deepEqual(importChoicesOf({}), { dropDegenerate: true, repairNestedEdges: true, creaseAngle: s.creaseAngle,
    octNormals: false });
});

test('importChanged: each choice alone, and nothing else', () => {
  const s = defaultSettings('medium');
  assert.equal(importChanged(s, { ...s }), false);
  const other = { ...s, profile: 'fine' as const, quantizePositions: false, heal: !s.heal };
  assert.equal(importChanged(s, other), false);
  assert.equal(importChanged(s, { ...s, octNormals: false }), true);
  assert.equal(importChanged(s, { ...s, dropDegenerate: false }), true);
  assert.equal(importChanged(s, { ...s, repairNestedEdges: false }), true);
  assert.equal(importChanged(s, { ...s, creaseAngle: s.creaseAngle + 1 }), true);
});
