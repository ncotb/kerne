import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Coincident, facesByVertex } from '../src/coincident.ts';

test('coincident: the vertices at a position, in the order they came; -0 and 0 one, every NaN one', () => {
  const c = new Coincident();
  c.add(0, 1, 2, 3);
  c.add(1, 1, 2, 4);
  c.add(2, 1, 2, 3);
  c.add(3, -0, 0, 0);
  c.add(4, 0, -0, 0);
  c.add(5, NaN, 0, 0);
  c.add(6, -NaN, 0, 0);
  // (Single precision: 0.1 and its float32 one.)
  c.add(7, 0.1, 0, 0);
  c.add(8, Math.fround(0.1), 0, 0);
  assert.deepEqual([c.at(0), c.at(2), c.at(1), c.at(3), c.at(5), c.at(7)],
    [[0, 2], [0, 2], [1], [3, 4], [5, 6], [7, 8]]);
  assert.deepEqual(c.at(9), []);
  assert.deepEqual(c.at(1e6), []);
});

test('coincident: clear takes every vertex at a position away; added again, at the end', () => {
  const c = new Coincident();
  for (let v = 0; v < 4; v++) c.add(v, 5, 5, 5);
  c.add(4, 6, 6, 6);
  c.clear(1);
  assert.deepEqual([c.at(0), c.at(3), c.at(4)], [[], [], [4]]);
  c.clear(0);
  // Moved: two onto another's position, two back onto their own.
  c.add(2, 6, 6, 6);
  c.add(0, 6, 6, 6);
  c.add(3, 5, 5, 5);
  c.add(1, 5, 5, 5);
  assert.deepEqual([c.at(4), c.at(1)], [[4, 2, 0], [3, 1]]);
  // A vertex taken away is nowhere, whatever comes to its position after.
  c.clear(4);
  c.add(5, 6, 6, 6);
  assert.deepEqual([c.at(4), c.at(0), c.at(5)], [[], [], [5]]);
});

test('coincident: grown past its first sizes; few probes on a grid of round coordinates', () => {
  const c = new Coincident(), n = 60;
  let v = 0;
  for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) c.add(v++, x, y, 1);
  for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) c.add(v++, x, y, 1);
  // (Vertices added out of order and far apart.)
  c.add(5 * v, 0, 0, 1);
  for (let k = 0; k < n * n; k++) assert.deepEqual(c.at(k), k ? [k, k + n * n] : [0, n * n, 5 * v]);
  assert.deepEqual(c.at(5 * v), [0, n * n, 5 * v]);
  assert.ok(c.probes < 2 * n * n, `${c.probes}`);
});

test('coincident: facesByVertex, each vertex\'s faces once, in the faces\' order', () => {
  const tris = new Map([[30, [0, 1, 2, 2, 1, 3]], [10, [3, 1, 4]], [20, [4, 4, 5]], [40, []]]);
  const { from, list } = facesByVertex(tris, 7);
  const of = (v: number) => Array.from(list.subarray(from[v]!, from[v + 1]!));
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(of), [[30], [30, 10], [30], [30, 10], [10, 20], [20], []]);
});
