// The scene tree's actions as lines: expectations written from kerne-optree's README's table of lines.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NO_PLACEMENT, opLine, placementChoice, subAssemblyText, unusedIds, type SceneOp } from '../src/scene-ops.ts';

const line = (op: SceneOp): string => {
  const r = opLine(op);
  assert.ok('line' in r, JSON.stringify(r));
  return r.line;
};
const at = (op: SceneOp) => opLine(op);
const P = { ...NO_PLACEMENT, x: 1, y: -2.5, z: 3 };
const T = { ...P, axisX: 0, axisY: 1, axisZ: 0, angle: 90 };

test('each action\'s line', () => {
  assert.equal(line({ type: 'rename', node: ' a1.3 ', name: ' Left bracket ' }), 'rename a a1.3 "Left bracket"');
  assert.equal(line({ type: 'remove', node: 'a1.60' }), 'remove a a1.60');
  assert.equal(line({ type: 'instantiate', of: 'a1.4', under: '', at: NO_PLACEMENT, name: '' }), 'instantiate a a1.4');
  assert.equal(line({ type: 'instantiate', of: 'a1.4', under: 'a2.1', at: T, name: 'Second' }),
    'instantiate a a1.4 under=a2.1 t=(1 -2.5 3) r=(0 1 0 90) name="Second"');
  assert.equal(line({ type: 'move', node: 'a1.7', at: P }), 'move a a1.7 t=(1 -2.5 3)');
  assert.equal(line({ type: 'move', node: 'a1.7', at: NO_PLACEMENT }), 'move a a1.7');
  // (A turn of no angle isn't written, whatever its axis.)
  assert.equal(line({ type: 'move', node: 'a1.7', at: { ...P, axisX: 5, angle: 0 } }), 'move a a1.7 t=(1 -2.5 3)');
  assert.equal(line({ type: 'reparent', node: 'a1.7', under: 'a3.1', at: T }),
    'reparent a a1.7 under=a3.1 t=(1 -2.5 3) r=(0 1 0 90)');
  assert.equal(line({ type: 'reparent', node: 'a1.7', under: ' ', at: NO_PLACEMENT }), 'reparent a a1.7');
  assert.equal(line({ type: 'stretch', part: 'a1.9', mirror: 'y', to: [] }), 'stretch a a1.9 mirror=y');
  assert.equal(line({ type: 'retarget', node: 'a1.7', to: ' a4.1 ' }), 'retarget a a1.7 a4.1');
  assert.equal(line({ type: 'component', name: ' Left "arm" ' }), 'component a "Left \\"arm\\""');
  assert.deepEqual(opLine({ type: 'remove', node: 'a1.60' }, 'c7'), { line: 'remove c7 a1.60' });
  assert.equal(line({ type: 'stretch', part: 'a1.9', scale: [2, 2, 2], to: ['a1.11', 'a1.12'] }),
    'stretch a a1.9 scale=2 to=(a1.11 a1.12)');
  assert.equal(line({ type: 'stretch', part: 'a1.9', scale: [1, 2, 0.5], to: [] }), 'stretch a a1.9 scale=(1 2 0.5)');
  assert.equal(line({ type: 'stretch', part: 'a1.9', scale: [2, 2, 3], to: [] }), 'stretch a a1.9 scale=(2 2 3)');
});

test('what is no operation names the value at fault', () => {
  assert.deepEqual(at({ type: 'rename', node: 'nothing', name: 'x' }), { at: 'node' });
  assert.deepEqual(at({ type: 'rename', node: 'a1.3', name: '  ' }), { at: 'name' });
  assert.deepEqual(at({ type: 'remove', node: '' }), { at: 'node' });
  assert.deepEqual(at({ type: 'instantiate', of: 'x', under: '', at: NO_PLACEMENT, name: '' }), { at: 'of' });
  assert.deepEqual(at({ type: 'instantiate', of: 'a1.4', under: 'root!', at: NO_PLACEMENT, name: '' }),
    { at: 'under' });
  assert.deepEqual(at({ type: 'move', node: 'a1.7', at: { ...P, y: NaN } }), { at: 't' });
  assert.deepEqual(at({ type: 'move', node: 'a1.7', at: { ...P, angle: Infinity } }), { at: 'r' });
  assert.deepEqual(at({ type: 'move', node: 'a1.7', at: { ...P, axisZ: 0, angle: 30 } }), { at: 'r' });
  assert.deepEqual(at({ type: 'reparent', node: 'a1.7', under: 'zz', at: NO_PLACEMENT }), { at: 'under' });
  assert.deepEqual(at({ type: 'stretch', part: 'a1.9', to: [] }), { at: 'scale' });
  assert.deepEqual(at({ type: 'stretch', part: 'a1.9', scale: [1, 0, 1], to: [] }), { at: 'scale' });
  assert.deepEqual(at({ type: 'stretch', part: 'a1.9', scale: [1, NaN, 1], to: [] }), { at: 'scale' });
  assert.deepEqual(at({ type: 'stretch', part: 'a1.9', mirror: 'x', to: ['a1.2', 'no'] }), { at: 'to' });
  assert.deepEqual(at({ type: 'stretch', part: '9', mirror: 'x', to: [] }), { at: 'part' });
  assert.deepEqual(at({ type: 'retarget', node: 'a1.7', to: '' }), { at: 'to' });
  assert.deepEqual(at({ type: 'retarget', node: '?', to: 'a4.1' }), { at: 'node' });
  assert.deepEqual(at({ type: 'component', name: ' ' }), { at: 'name' });
});

test('a new sub-assembly: a group of a component and its placement', () => {
  assert.deepEqual(subAssemblyText(' Arm ', 'a1.3', P),
    { text: 'group g "Arm"\n  component a "Arm"\n  instantiate b a.1 under=a1.3 t=(1 -2.5 3)\nend' });
  assert.deepEqual(subAssemblyText('Arm', '', NO_PLACEMENT),
    { text: 'group g "Arm"\n  component a "Arm"\n  instantiate b a.1\nend' });
  assert.deepEqual(subAssemblyText('Arm', 'a.2', NO_PLACEMENT, ['n0', 'n3']),
    { text: 'group g "Arm"\n  component n0 "Arm"\n  instantiate n3 n0.1 under=a.2\nend' });
  assert.deepEqual(subAssemblyText('', '', NO_PLACEMENT), { at: 'name' });
  assert.deepEqual(subAssemblyText('Arm', 'x', NO_PLACEMENT), { at: 'under' });
  assert.deepEqual(subAssemblyText('Arm', '', { ...P, z: NaN }), { at: 't' });
});

test('a matrix as a dialog\'s numbers', () => {
  // Column-major: a quarter turn about z (x to y), then (10, 20, 30).
  assert.deepEqual(placementChoice([0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 10, 20, 30, 1]),
    { x: 10, y: 20, z: 30, axisX: 0, axisY: 0, axisZ: 1, angle: 90 });
  assert.deepEqual(placementChoice([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 4, 5, 6, 1]), { ...NO_PLACEMENT, x: 4, y: 5,
    z: 6 });
});

test('ids for a text to insert, none the tree has', () => {
  assert.deepEqual(unusedIds(new Set(), 3), ['n0', 'n1', 'n2']);
  assert.deepEqual(unusedIds(new Set(['a1', 'n0', 'n2', 'n3']), 3), ['n1', 'n4', 'n5']);
  assert.deepEqual(unusedIds(new Set(['n0']), 0), []);
});
