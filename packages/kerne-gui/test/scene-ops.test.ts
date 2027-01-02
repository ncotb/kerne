// The scene tree's actions as lines: expectations written from kerne-optree's README's table of lines.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keptPlace, NO_PLACEMENT, opLine, type PlacementChoice, placementChoice, subAssemblyText, unusedIds,
  type SceneOp } from '../src/scene-ops.ts';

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

// A choice's matrix, by Rodrigues' formula (written here, not taken from the code under test), column-major.
const matrixOf = (c: PlacementChoice): number[] => {
  const l = Math.hypot(c.axisX, c.axisY, c.axisZ) || 1, [x, y, z] = [c.axisX / l, c.axisY / l, c.axisZ / l];
  const a = c.angle * Math.PI / 180, k = Math.cos(a), s = Math.sin(a), v = 1 - k;
  return [k + x * x * v, y * x * v + z * s, z * x * v - y * s, 0,
    x * y * v - z * s, k + y * y * v, z * y * v + x * s, 0,
    x * z * v + y * s, y * z * v - x * s, k + z * z * v, 0, c.x, c.y, c.z, 1];
};
const times = (a: number[], b: number[]): number[] => {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[4 * c + r]! += a[4 * k + r]! * b[4 * c + k]!;
  }
  return out;
};

test('keptPlace: a node\'s place under another, its place in the world kept', () => {
  // By hand: under a frame at (10 0 0) turned a quarter about z, a node at (10 5 0) unturned is at (5 0 0) in it,
  // turned a quarter back.
  const quarter = { ...NO_PLACEMENT, x: 10, angle: 90 };
  const k = keptPlace(matrixOf(quarter), matrixOf({ ...NO_PLACEMENT, x: 10, y: 5 }));
  assert.ok(Math.abs(k.x - 5) < 1e-9 && Math.abs(k.y) < 1e-9 && Math.abs(k.z) < 1e-9, JSON.stringify(k));
  assert.ok(Math.abs(Math.abs(k.angle) - 90) < 1e-9 && Math.sign(k.angle) * Math.sign(k.axisZ) === -1 &&
    Math.abs(k.axisX) < 1e-9 && Math.abs(k.axisY) < 1e-9, JSON.stringify(k));
  // Over frames of every kind: the frame times the place kept is the node's matrix.
  const frames: PlacementChoice[] = [NO_PLACEMENT, quarter, { x: -3, y: 7, z: 2.5, axisX: 1, axisY: 2, axisZ: -2,
    angle: 37 }, { x: 100, y: 0, z: -40, axisX: 0, axisY: 1, axisZ: 0, angle: 180 }, { x: 0.5, y: 0.25, z: 8, axisX: -1,
    axisY: 1, axisZ: 1, angle: -121 }];
  for (const u of frames) {
    for (const n of frames) {
      const back = times(matrixOf(u), matrixOf(keptPlace(matrixOf(u), matrixOf(n)))), want = matrixOf(n);
      for (let i = 0; i < 16; i++) {
        assert.ok(Math.abs(back[i]! - want[i]!) < 1e-9, JSON.stringify([u, n, i, back, want]));
      }
    }
  }
});
