import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decode, encode, isProblem, keyOrder, matrixOf, parseOptree, placementOf, printOptree, stretchMatrix }
  from '../src/index.ts';
import type { Operation, Placement } from '../src/index.ts';

/** The first operation of a text's tree. */
function line(text: string): Operation {
  const r = parseOptree('kerne 1\n' + text + '\n');
  assert.deepEqual(r.problems, []);
  return r.optree.nodes[0] as Operation;
}
const printed = (op: Operation): string => printOptree({ version: 1, nextId: 1, nodes: [op], records: [] },
  { order: keyOrder }).split('\n')[1]!;

/** A point through a column-major 4 by 4. */
function apply(m: ArrayLike<number>, p: number[]): number[] {
  return [0, 1, 2].map((r) => m[r]! * p[0]! + m[4 + r]! * p[1]! + m[8 + r]! * p[2]! + m[12 + r]!);
}
function near(a: ArrayLike<number>, b: ArrayLike<number>, eps: number, what = ''): void {
  assert.equal(a.length, b.length, what);
  for (let i = 0; i < a.length; i++) assert.ok(Math.abs(a[i]! - b[i]!) <= eps, `${what} [${i}] ${a[i]} != ${b[i]}`);
}

test('each type: a line read as its parameters, and written back as the line', () => {
  const cases: [string, object][] = [
    ['component a1 "Left arm"', { type: 'component', params: { name: 'Left arm' } }],
    ['instantiate a2 a1.12', { type: 'instantiate', params: { of: { operation: 'a1', number: 12 }, under: 'root',
      placement: { t: [0, 0, 0] } } }],
    ['instantiate a2 a1.12 under=a7.1 t=(0 -1.5 50) r=(0 0 2 90) name=""', { type: 'instantiate', params: {
      of: { operation: 'a1', number: 12 }, under: { operation: 'a7', number: 1 },
      placement: { t: [0, -1.5, 50], r: [0, 0, 2, 90] }, name: '' } }],
    ['rename a4 a1.57 "Clamp"', { type: 'rename', params: { node: { operation: 'a1', number: 57 }, name: 'Clamp' } }],
    ['remove a5 a1.60', { type: 'remove', params: { node: { operation: 'a1', number: 60 } } }],
    ['reparent a6 a3.1 under=a2.1 r=(1 0 0 180)', { type: 'reparent', params: { node: { operation: 'a3', number: 1 },
      under: { operation: 'a2', number: 1 }, placement: { t: [0, 0, 0], r: [1, 0, 0, 180] } } }],
    ['reparent a6 a3.1', { type: 'reparent', params: { node: { operation: 'a3', number: 1 }, under: 'root',
      placement: { t: [0, 0, 0] } } }],
    ['move a7 a3.1 t=(0 10 50)', { type: 'move', params: { node: { operation: 'a3', number: 1 },
      placement: { t: [0, 10, 50] } } }],
    ['stretch a8 a1.20 mirror=y', { type: 'stretch', params: { part: { operation: 'a1', number: 20 },
      stretch: { kind: 'mirror', axis: 'y' }, to: [] } }],
    ['stretch a8 a1.20 scale=2.5 to=(a1.33 a1.34)', { type: 'stretch', params: { part: { operation: 'a1', number: 20 },
      stretch: { kind: 'scale', factor: 2.5 },
      to: [{ operation: 'a1', number: 33 }, { operation: 'a1', number: 34 }] } }],
    ['stretch a8 a1.20 scale=(1 2 1)', { type: 'stretch', params: { part: { operation: 'a1', number: 20 },
      stretch: { kind: 'scales', factors: [1, 2, 1] }, to: [] } }],
    ['stretch a8 a1.20 m=(1 0 0 0.5 1 0 0 0 1)', { type: 'stretch', params: { part: { operation: 'a1', number: 20 },
      stretch: { kind: 'matrix', m: [1, 0, 0, 0.5, 1, 0, 0, 0, 1] }, to: [] } }],
    ['retarget a9 a1.33 a8.1', { type: 'retarget', params: { node: { operation: 'a1', number: 33 },
      to: { operation: 'a8', number: 1 } } }],
  ];
  for (const [text, want] of cases) {
    const op = line(text), got = decode(op);
    assert.deepEqual(got, want, text);
    const g = got as { type: 'move'; params: never };
    assert.equal(printed(encode(op.id, g.type, g.params)), text, text);
  }
  assert.equal(printed(encode('a1', 'move', { node: { operation: 'a3', number: 1 }, placement: { t: [1, 0, 0] } },
    true)), '-move a1 a3.1 t=(1 0 0)');
  assert.equal(printed(line('move a1 a2.1 r=(0 0 1 5) t=(1 2 3)')), 'move a1 a2.1 t=(1 2 3) r=(0 0 1 5)');
  assert.deepEqual(decode(line('reparent a6 a3.1 under=root')), decode(line('reparent a6 a3.1')));
  assert.equal(printed(line('instantiate a2 a1.1 name="n" r=(0 0 1 5) t=(1 2 3) under=root')),
    'instantiate a2 a1.1 under=root t=(1 2 3) r=(0 0 1 5) name="n"');
});

test('a type that is not one of these is not decoded', () => {
  assert.equal(decode(line('import a1 "x.step"')), undefined);
  assert.equal(decode(line('toString a1')), undefined);
  assert.deepEqual(keyOrder('import'), []);
  assert.deepEqual(keyOrder('constructor'), []);
});

test('values that are not a type\'s: which, and what is wrong', () => {
  const bad = (text: string, at: string, fault: string): void => {
    const r = decode(line(text));
    assert.ok(isProblem(r, 'optree.badOperation'), text);
    assert.deepEqual(r.data, { operation: 'a1', type: text.split(' ')[0], at, fault }, text);
  };
  bad('component a1', 'name', 'missing');
  bad('component a1 name', 'name', 'notString');
  bad('component a1 "a" "b"', 'values', 'unknown');
  bad('component a1 "a" k=1', 'k', 'unknown');
  bad('instantiate a1', 'of', 'missing');
  bad('instantiate a1 "a2.1"', 'of', 'notName');
  bad('instantiate a1 a2', 'of', 'notName');
  bad('instantiate a1 a2.1 under=top', 'under', 'notName');
  bad('instantiate a1 a2.1 name=arm', 'name', 'notString');
  bad('instantiate a1 a2.1 t=(1 2)', 't', 'notNumber');
  bad('instantiate a1 a2.1 t=(1 2 x)', 't', 'notNumber');
  bad('instantiate a1 a2.1 t=5', 't', 'notNumber');
  bad('instantiate a1 a2.1 r=(0 0 1)', 'r', 'notNumber');
  bad('move a1 a2.1 r=(0 0 0 90)', 'r', 'zeroAxis');
  bad('move a1 a2.1 under=a3.1', 'under', 'unknown');
  bad('move a1', 'node', 'missing');
  bad('rename a1 a2.1', 'name', 'missing');
  bad('rename a1 a2.1 "a" "b"', 'values', 'unknown');
  bad('remove a1 root', 'node', 'notName');
  bad('reparent a1 a2.1 name="x"', 'name', 'unknown');
  bad('stretch a1 a2.1', 'stretch', 'missing');
  bad('stretch a1 a2.1 mirror=x scale=2', 'stretch', 'conflict');
  bad('stretch a1 a2.1 mirror=w', 'mirror', 'unknown');
  bad('stretch a1 a2.1 scale=(1 2)', 'scale', 'notNumber');
  bad('stretch a1 a2.1 m=(1 0 0 0 1 0 0 0)', 'm', 'notNumber');
  bad('stretch a1 a2.1 scale=2 to=a3.1', 'to', 'notName');
  bad('stretch a1 a2.1 scale=2 to=(a3.1 x)', 'to', 'notName');
  bad('retarget a1 a2.1', 'to', 'missing');
});

test('a placement\'s matrix: turns by the right hand, then the translation; quarter turns exact', () => {
  const z90 = matrixOf({ t: [10, 20, 30], r: [0, 0, 5, 90] });
  assert.deepEqual(Array.from(z90), [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 10, 20, 30, 1]);
  assert.deepEqual(apply(z90, [1, 0, 0]), [10, 21, 30]);
  assert.deepEqual(apply(matrixOf({ t: [0, 0, 0], r: [1, 0, 0, -90] }), [0, 1, 0]), [0, 0, -1]);
  assert.deepEqual(apply(matrixOf({ t: [0, 0, 0], r: [0, 1, 0, 180] }), [1, 2, 3]), [-1, 2, -3]);
  assert.deepEqual(apply(matrixOf({ t: [0, 0, 0], r: [0, 1, 0, 450] }), [0, 0, 1]), [1, 0, 0]);
  assert.deepEqual(Array.from(matrixOf({ t: [1, 2, 3] })), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 2, 3, 1]);
  // A third of a turn about the cube's diagonal takes x to y to z.
  near(apply(matrixOf({ t: [0, 0, 0], r: [1, 1, 1, 120] }), [1, 0, 0]), [0, 1, 0], 1e-15);
  near(apply(matrixOf({ t: [0, 0, 0], r: [1, 1, 1, 120] }), [0, 1, 0]), [0, 0, 1], 1e-15);
  near(apply(matrixOf({ t: [0, 0, 0], r: [0, 0, 1, 30] }), [1, 0, 0]), [Math.sqrt(3) / 2, 0.5, 0], 1e-15);
  assert.throws(() => matrixOf({ t: [0, 0, 0], r: [0, 0, 0, 1] }), RangeError);
  assert.throws(() => matrixOf({ t: [0, NaN, 0] }), RangeError);
});

test('a placement\'s matrix against a quaternion\'s, over many axes and angles', () => {
  let seed = 7;
  const rnd = (): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let k = 0; k < 500; k++) {
    const axis = [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5], deg = (rnd() - 0.5) * 800, n = Math.hypot(...axis);
    const h = deg * Math.PI / 360, qw = Math.cos(h), q = axis.map((a) => a / n * Math.sin(h));
    const p = [rnd(), rnd(), rnd()];
    // p' = p + 2 w (q x p) + 2 q x (q x p)
    const cross = (a: number[], b: number[]): number[] => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!,
      a[0]! * b[1]! - a[1]! * b[0]!];
    const qp = cross(q, p), qqp = cross(q, qp);
    const want = p.map((x, i) => x + 2 * qw * qp[i]! + 2 * qqp[i]!);
    const m = matrixOf({ t: [0, 0, 0], r: [axis[0]!, axis[1]!, axis[2]!, deg] });
    near(apply(m, p), want, 1e-14, `axis ${axis} angle ${deg}`);
  }
});

test('a matrix as a placement: read back, and written round where that is the same matrix', () => {
  assert.deepEqual(placementOf(matrixOf({ t: [1, 2, 3] })), { t: [1, 2, 3] });
  assert.deepEqual(placementOf(matrixOf({ t: [1, 2, 3], r: [0, 0, 7, 90] })), { t: [1, 2, 3], r: [0, 0, 1, 90] });
  assert.deepEqual(placementOf(matrixOf({ t: [0, 0, 0], r: [0, 0, 1, -90] })), { t: [0, 0, 0], r: [0, 0, -1, 90] });
  assert.deepEqual(placementOf(matrixOf({ t: [0, 0, 0], r: [0, 3, 0, 180] })), { t: [0, 0, 0], r: [0, 1, 0, 180] });
  assert.deepEqual(placementOf(matrixOf({ t: [0, 0, 0], r: [1, 0, 0, 30] })), { t: [0, 0, 0], r: [1, 0, 0, 30] });
  assert.deepEqual(placementOf(matrixOf({ t: [0, 0, 0], r: [0, 0, 1, 360] })), { t: [0, 0, 0] });
  let seed = 11;
  const rnd = (): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let k = 0; k < 600; k++) {
    const axis: [number, number, number] = [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5];
    const deg = k % 3 === 0 ? 180 - rnd() * 1e-5 * (k % 2) : k % 3 === 1 ? rnd() * 1e-4 : (rnd() - 0.5) * 720;
    const p: Placement = { t: [rnd() * 100, -rnd(), rnd() * 1e6], r: [axis[0], axis[1], axis[2], deg] };
    const m = matrixOf(p), back = placementOf(m);
    if (back.r) {
      assert.ok(back.r[3] > 0 && back.r[3] <= 180, `angle ${back.r[3]}`);
      near([Math.hypot(back.r[0], back.r[1], back.r[2])], [1], 1e-11, 'axis length');
    }
    near(matrixOf(back), m, k % 3 === 2 ? 1e-14 : 2e-9, `axis ${axis} angle ${deg}`);
    assert.deepEqual(back.t, p.t);
  }
});

test('a stretch\'s linear map', () => {
  assert.deepEqual(stretchMatrix({ kind: 'mirror', axis: 'x' }), [-1, 0, 0, 0, 1, 0, 0, 0, 1]);
  assert.deepEqual(stretchMatrix({ kind: 'mirror', axis: 'y' }), [1, 0, 0, 0, -1, 0, 0, 0, 1]);
  assert.deepEqual(stretchMatrix({ kind: 'mirror', axis: 'z' }), [1, 0, 0, 0, 1, 0, 0, 0, -1]);
  assert.deepEqual(stretchMatrix({ kind: 'scale', factor: 2 }), [2, 0, 0, 0, 2, 0, 0, 0, 2]);
  assert.deepEqual(stretchMatrix({ kind: 'scales', factors: [1, 2, 3] }), [1, 0, 0, 0, 2, 0, 0, 0, 3]);
  const m = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  assert.deepEqual(stretchMatrix({ kind: 'matrix', m }), m);
  assert.notEqual(stretchMatrix({ kind: 'matrix', m }), m);
});
