import assert from 'node:assert/strict';
import test from 'node:test';
import { NearestPoints, nearestOnPolyline, WithinBoxes } from '../src/nearest.ts';

type V3 = [number, number, number];

// The scan nearestOnPolyline stands for, written out: each segment in order, the first of equal distances kept.
function scan(P: readonly V3[], q: V3) {
  let best: { i: number; s: number; d: number; at: V3; l: number } | undefined;
  for (let i = 0; i + 1 < P.length; i++) {
    const a = P[i]!, b = P[i + 1]!, ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
    const l2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
    const s = l2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * ab[0] + (q[1] - a[1]) * ab[1] + (q[2] - a[2]) * ab[2])
      / l2)) : 0;
    const at: V3 = [a[0] + s * ab[0], a[1] + s * ab[1], a[2] + s * ab[2]];
    const d = Math.hypot(q[0] - at[0], q[1] - at[1], q[2] - at[2]);
    if (d < (best?.d ?? Infinity)) best = { i, s, d, at, l: Math.sqrt(l2) };
  }
  return best;
}

// A deterministic generator, so a failure names its case.
function rng(seed: number) {
  let x = seed >>> 0;
  return () => { x = (Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0; return x / 2 ** 32; };
}

const same = (P: readonly V3[], q: V3, what: string) => assert.deepEqual(nearestOnPolyline(P, q), scan(P, q), what);

test('nearestOnPolyline: as the scan on long polylines, near them and far (each tree level, leaves part full)', () => {
  const r = rng(1);
  for (const [n, scale] of [[33, 1], [40, 1e-3], [257, 100], [1000, 1e4], [4097, 1]] as const) {
    // A wandering curve, as an edge's polyline.
    const P: V3[] = [[0, 0, 0]];
    for (let i = 0; i < n; i++) {
      const p = P[P.length - 1]!;
      P.push([p[0] + scale * (r() - 0.3), p[1] + scale * (r() - 0.5), p[2] + scale * (r() - 0.5) * 0.1]);
    }
    for (let k = 0; k < 300; k++) {
      // Near a point of it (a face's boundary along the edge) or anywhere around it.
      const p = P[Math.floor(r() * P.length)]!, w = k % 3 ? 0.01 * scale : 30 * scale;
      same(P, [p[0] + w * (r() - 0.5), p[1] + w * (r() - 0.5), p[2] + w * (r() - 0.5)], `n ${n} k ${k}`);
    }
  }
});

test('nearestOnPolyline: between equal distances the first segment, wherever the tree finds it', () => {
  // A polyline doubling back over itself (each point twice, the second pass later along it) and a closed loop.
  const out: V3[] = Array.from({ length: 50 }, (_, i) => [i, 0, 0]);
  const back = [...out, ...out.slice(0, -1).reverse(), ...out.slice(1)];
  const loop: V3[] = Array.from({ length: 101 }, (_, i) => [Math.cos(i * Math.PI / 50), Math.sin(i * Math.PI / 50), 0]);
  loop[100] = loop[0]!;
  for (let x = 0; x < 49; x += 0.5) {
    same(back, [x, 1, 0], `back x ${x}`);
    // (On it: distance 0 on three passes.)
    same(back, [x, 0, 0], `back on x ${x}`);
  }
  // Its centre: every segment the same distance as near as the arithmetic gives.
  same(loop, [0, 0, 0], 'the loop\'s centre');
  same(loop, [0, 0, 5], 'above the loop\'s centre');
  same(loop, [1, 0, 0], 'the loop\'s first point, its last too');
  // A near point not first along the polyline: the tree visits the nearer subtree first.
  const r = rng(7);
  for (let k = 0; k < 200; k++) same(back, [49 * r(), 0.001 * r(), 0], `back near ${k}`);
});

test('nearestOnPolyline: segments of no length, a polyline of one repeated point, coordinates not finite', () => {
  const P: V3[] = [];
  for (let i = 0; i < 40; i++) P.push([Math.floor(i / 3), 0, 0]);
  for (let x = -1; x < 15; x += 0.25) same(P, [x, 0.5, 0], `stuttering x ${x}`);
  const one: V3[] = Array.from({ length: 40 }, () => [1, 2, 3] as V3);
  same(one, [0, 0, 0], 'one point');
  // A NaN or infinite point: those segments never nearest (the scan's comparisons fail), the others as the scan's.
  const bad: V3[] = Array.from({ length: 64 }, (_, i) => [i, 0, 0]);
  bad[10] = [NaN, 0, 0]; bad[40] = [Infinity, 0, 0];
  for (const x of [5, 10, 10.5, 30, 40, 40.2, 63]) same(bad, [x, 0.1, 0], `bad x ${x}`);
  same(bad, [NaN, 0, 0], 'q NaN');
  assert.equal(nearestOnPolyline(bad, [NaN, 0, 0]), undefined);
  same(bad, [Infinity, 0, 0], 'q infinite');
  same(Array.from({ length: 40 }, () => [NaN, NaN, NaN] as V3), [0, 0, 0], 'all NaN');
});

test('nearestOnPolyline: large coordinates, a query far off them, a polyline far from the origin', () => {
  const r = rng(3);
  const P: V3[] = Array.from({ length: 300 }, (_, i) => [1e6 + i * 1e-3 + 1e-4 * r(), 2e6, -3e6 + 1e-4 * r()]);
  for (let k = 0; k < 200; k++) {
    const p = P[Math.floor(r() * P.length)]!;
    same(P, [p[0] + 1e-4 * (r() - 0.5), p[1] + 1e-4 * (r() - 0.5), p[2]], `far from the origin ${k}`);
  }
  same(P, [-1e9, 0, 0], 'a query far off');
  same(P, [1e6 + 0.15, 2e6 + 1e7, -3e6], 'a query far off, beside it');
});

// The scan NearestPoints stands for: each point in order, a strictly nearer one kept.
function scanPoints(P: readonly V3[], q: V3): number {
  let best = -1, bd = Infinity;
  P.forEach((p, i) => { const d = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); if (d < bd) best = i, bd = d; });
  return best;
}

test('NearestPoints: as the scan, ties to the first wherever the tree holds them; NaN and infinite distances none',
  () => {
    let seed = 7;
    const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32);
    // A grid, many points at equal distances from a query on it; each point twice, its copy later.
    const grid: V3[] = [];
    for (let x = 0; x < 9; x++) for (let y = 0; y < 7; y++) for (let z = 0; z < 5; z++) grid.push([x, y, z]);
    const shuffled = grid.map((p) => [rnd(), p] as const).sort((a, b) => a[0] - b[0]).map(([, p]) => p);
    const twice = [...shuffled, ...shuffled.map((p): V3 => [...p])];
    for (const P of [shuffled, twice]) {
      const t = new NearestPoints(P);
      for (let k = 0; k < 400; k++) {
        const q: V3 = k % 2 ? [Math.round(rnd() * 16) / 2 - 2, Math.round(rnd() * 12) / 2, Math.round(rnd() * 8) / 2]
          : [rnd() * 12 - 2, rnd() * 9 - 1, rnd() * 7 - 1];
        assert.equal(t.nearest(q), scanPoints(P, q), `${q}`);
      }
    }
    // Far from the origin, a query far off.
    const far = Array.from({ length: 300 }, (): V3 => [1e7 + rnd(), -1e7 + rnd(), rnd() * 1e-3]);
    const tf = new NearestPoints(far);
    for (const q of [[1e7, -1e7, 0], [0, 0, 0], [1e7 + 0.5, -1e7 + 0.5, 1e9]] as V3[]) {
      assert.equal(tf.nearest(q), scanPoints(far, q));
    }
    // Coordinates not finite: never the nearest; none at all where no distance is finite.
    const odd: V3[] = [[NaN, 0, 0], [Infinity, 0, 0], [3, 0, 0], [2, 0, 0], [2, 0, 0], ...grid.slice(0, 20)];
    assert.equal(new NearestPoints(odd).nearest([2.4, 0, 0]), 3);
    assert.equal(new NearestPoints([[NaN, 0, 0], [Infinity, 1, 1]]).nearest([0, 0, 0]), -1);
    assert.equal(new NearestPoints([]).nearest([0, 0, 0]), -1);
  });

test('NearestPoints: its work per query grows with the log of the points, not with them (a tree, split along the axis '
  + 'they spread most)', () => {
  // Points along z alone: a tree split along x would hold them in no order.
  const work = (n: number) => {
    const P = Array.from({ length: n }, (_, i): V3 => [0, 0, (i * 37) % n]), t = new NearestPoints(P);
    for (let k = 0; k < 100; k++) {
      const q: V3 = [0.3, 0, (k * 7.3) % n];
      assert.equal(t.nearest(q), scanPoints(P, q));
    }
    return t.visited;
  };
  const w1 = work(1000), w16 = work(16000);
  // (And few per query: of 16000 points, under 100 nodes and points for each of the 100.)
  assert.ok(w16 < 3 * w1 && w16 < 100 * 100, `${w1} ${w16}`);
});

test('WithinBoxes: an item within the distance found as by a scan of them all, its work per query growing with the '
  + 'log of the items (a tree, split along the axis they spread most), boxes not finite never passed over', () => {
  let seed = 11;
  const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32);
  // Unit boxes along z alone, out of order: each item's distance from a point its box's.
  const boxesOf = (n: number) => {
    const b = new Float64Array(6 * n);
    for (let i = 0; i < n; i++) {
      const z = 3 * ((i * 37) % n);
      b.set([0, 0, z, 1, 1, z + 1], 6 * i);
    }
    return b;
  };
  const gap = (b: Float64Array, i: number, q: V3) => Math.hypot(...[0, 1, 2].map((c) => Math.max(b[6 * i + c]! - q[c]!,
    0, q[c]! - b[6 * i + 3 + c]!)));
  const work = (n: number) => {
    const b = boxesOf(n), t = new WithinBoxes(b);
    for (let k = 0; k < 100; k++) {
      const q: V3 = [rnd() * 2, rnd() * 2, rnd() * 3 * n], w = rnd() * 1.5;
      assert.equal(t.some(q, w, (i) => gap(b, i, q) <= w), Array.from({ length: n }, (_, i) => i)
        .some((i) => gap(b, i, q) <= w), `${q} ${w}`);
    }
    return t.visited;
  };
  const w1 = work(1000), w16 = work(16000);
  assert.ok(w16 < 3 * w1 && w16 < 100 * 100, `${w1} ${w16}`);
  // A box with a coordinate not a number: tried wherever the query is.
  const odd = boxesOf(40);
  odd[6 * 7] = NaN;
  const tried: number[] = [];
  new WithinBoxes(odd).some([0, 0, 1e6], 1, (i) => (tried.push(i), false));
  // (With the others in its leaf.)
  assert.ok(tried.includes(7) && tried.length <= 8, `${tried}`);
  assert.equal(new WithinBoxes(new Float64Array(0)).some([0, 0, 0], Infinity, () => true), false);
});
