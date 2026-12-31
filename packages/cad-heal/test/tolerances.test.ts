// measure.ts's tolerances on vertices with non-finite coordinates: left out of the part's box, so its size and the
// part's tolerance stay what the finite vertices make them (tolerance.cpp's rule, the face API's).
import assert from 'node:assert/strict';
import test from 'node:test';
import { tolerances } from '../src/measure.ts';

/** The rows tolerances reads: vertex points (x, y, z triples), no stated tolerances, the given uncertainty. */
const rows = (points: number[], uncertainty = NaN) => ({ part: { uncertainty: Float64Array.of(uncertainty) } as never,
  vertex: { point: Float64Array.from(points), tolerance: new Float64Array(points.length / 3).fill(NaN) },
  edge: { tolerance: Float64Array.of(NaN) } });

test('a vertex with a NaN or infinite coordinate is left out of the box and the size', () => {
  // The finite vertices span (0, 0, 0) to (3e4, 4e4, 12e4): size 1.3e5, so the part's tolerance is 1e-9 x it.
  const t = tolerances(rows([0, 0, 0, 0, NaN, 0, 3e4, 4e4, 12e4, 0, 0, Infinity, -Infinity, 1, 1]));
  assert.ok(Math.abs(t.size - 1.3e5) < 1e-6, String(t.size));
  assert.ok(Math.abs(t.part - 1.3e-4) < 1e-15, String(t.part));
  assert.deepEqual(t.lo, [0, 0, 0]);
  assert.deepEqual(t.hi, [3e4, 4e4, 12e4]);
  assert.equal(t.edge(0), t.part);
  assert.equal(t.vertex(1), t.part);
});

test('no finite vertex: size 0 and the part tolerance the uncertainty or its default', () => {
  const none = tolerances(rows([NaN, 0, 0, 0, Infinity, 0]));
  assert.equal(none.size, 0);
  assert.equal(none.part, 1e-5);
  assert.equal(tolerances(rows([NaN, NaN, NaN], 0.01)).part, 0.01);
});

test('an uncertainty of 0 or below is none: the part tolerance its default, as tolerance.cpp has it', () => {
  for (const u of [0, -1, -0, NaN, Infinity]) assert.equal(tolerances(rows([0, 0, 0, 1, 0, 0], u)).part, 1e-5, `${u}`);
  assert.equal(tolerances(rows([0, 0, 0, 1, 0, 0], 2e-5)).part, 2e-5);
});
