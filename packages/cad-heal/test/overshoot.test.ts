import assert from 'node:assert/strict';
import test from 'node:test';
import { analysisFor, type BrepData, PROVENANCE } from '@ncotb/cad-brep';
import { Geometry, init } from '@ncotb/cad-geom';
import { healPart } from '../src/index.ts';
import { trimOvershoots } from '../src/fix/overshoot.ts';
import { healFix } from '@ncotb/cad-scene';
import { dataOf, fixErrors, healedAgain, rounded } from './util.ts';
import { overshoot, TAPER, tapered } from './fixtures.ts';

const module = await init();

const errors = (d: BrepData) => fixErrors(d).map((x) => x.message);
const row = (xs: ArrayLike<number>, id: number) => Array.from(xs).indexOf(id);
const near = (a: number, b: number, eps: number, what: string) => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a}`);

test('trimOvershoot: two bare edges crossing near their vertex trimmed at the crossing, the vertex moved there', () => {
  const d = overshoot(0.2);
  assert.deepEqual(errors(d), []);
  const r = trimOvershoots(module, d)!;
  assert.ok(r, 'found');
  assert.equal(r.trimmed.length, 1);
  assert.equal(r.ungated, 1);
  const t = r.trimmed[0]!;
  assert.deepEqual([t.vertex, t.face, ...t.edges], [21, 1, 11, 12]);
  near(t.moved, 0.1 * Math.SQRT2, 1e-9, 'moved');
  near(t.tails[0], 0.2, 1e-9, 'tail A'), near(t.tails[1], 0.2, 1e-9, 'tail B');
  near(t.tolBefore, 0.2, 0, 'tolerance before');
  // Both curves end at the origin: the tolerance is what's left, under the uncertainty.
  assert.ok(t.tolAfter < 1e-6, `tolerance after ${t.tolAfter}`);
  const m = r.model, v = row(m.vertex.id, 21), a = row(m.edge.id, 11), b = row(m.edge.id, 12);
  for (let k = 0; k < 3; k++) near(m.vertex.point[3 * v + k]!, 0, 1e-9, `vertex ${k}`);
  near(m.vertex.tolerance[v]!, t.tolAfter, 0, 'the vertex row\'s tolerance');
  // A ends at the origin (its parameter 10), B starts there (its parameter 0.2); rows unchanged.
  assert.deepEqual([m.edge.range[2 * a], m.edge.range[2 * b + 1]], [0, 10.2]);
  near(m.edge.range[2 * a + 1]!, 10, 1e-9, 'A\'s end'), near(m.edge.range[2 * b]!, 0.2, 1e-9, 'B\'s start');
  assert.deepEqual(r.edges.sort(), [a, b].sort());
  assert.deepEqual(r.dropped, []);
  for (const tb of ['vertex', 'edge', 'coedge', 'loop', 'face'] as const) {
    assert.equal(m[tb].id.length, d[tb].id.length, tb);
  }
  assert.deepEqual(errors(m), []);
  // The given model untouched.
  near(d.vertex.point[3 * v]!, -0.1, 0, 'given vertex');
  assert.equal(d.edge.range[2 * a + 1], 10.2);
});

test('trimOvershoot: uses\' p-curves trimmed with their edges, at the edge\'s parameter (their tolerance reaching '
  + 'the vertex) and at their own', () => {
  for (const kind of ['edge', 'own'] as const) {
    const d = overshoot(0.2, { pcurve: kind, ...(kind === 'edge' ? { tolE: 0.2 } : {}) });
    const r = trimOvershoots(module, d)!;
    assert.equal(r?.trimmed.length, 1, kind);
    assert.deepEqual(r.dropped, [], kind);
    const m = r.model, g = new Geometry(module, new Uint8Array(m.buffer));
    try {
      const a = row(m.edge.id, 11), b = row(m.edge.id, 12);
      const ca = row(m.coedge.edge, a), cb = row(m.coedge.edge, b);
      const want = kind === 'edge' ? [[0, 10], [0.2, 10.2]] : [[0, 10 / 10.2], [0.2 / 10.2, 1]];
      for (const [c, w] of [[ca, want[0]!], [cb, want[1]!]] as const) {
        near(m.coedge.range[2 * c]!, w[0]!, 1e-9, `${kind} ${c} start`);
        near(m.coedge.range[2 * c + 1]!, w[1]!, 1e-9, `${kind} ${c} end`);
      }
      // The face API's (u, v) at the uses' ends at the vertex: the origin.
      const pa = g.evalCoedge(ca, [m.coedge.range[2 * ca + 1]!], 0);
      const pb = g.evalCoedge(cb, [m.coedge.range[2 * cb]!], 0);
      for (const p of [pa, pb]) {
        assert.equal(p.status, 'ok');
        near(Math.hypot(p.values[0]!, p.values[1]!), 0, 1e-7, `${kind} (u, v) at the vertex`);
      }
    } finally {
      g.dispose();
    }
    assert.deepEqual(errors(m), [], kind);
  }
});

test('trimOvershoot: a loop not in trouble (p-curves meeting at the vertex in (u, v)) left, counted ungated', () => {
  const r = trimOvershoots(module, overshoot(0.2, { pcurve: 'snapped' }))!;
  assert.ok(r, 'a candidate');
  assert.equal(r.trimmed.length, 0);
  assert.equal(r.ungated, 1);
});

test('trimOvershoot: one edge through the other\'s end (a T) trimmed alone, to that end', () => {
  const r = trimOvershoots(module, overshoot(0.2, { b: 'throughEnd' }))!;
  assert.equal(r?.trimmed.length, 1);
  const t = r.trimmed[0]!, m = r.model, v = row(m.vertex.id, 21), a = row(m.edge.id, 11), b = row(m.edge.id, 12);
  assert.ok(t.tails[0] < 1e-9, `A's tail ${t.tails[0]}`);
  near(t.tails[1], 0.2, 1e-9, 'B\'s tail');
  near(m.vertex.point[3 * v]!, -0.2, 1e-9, 'x'), near(m.vertex.point[3 * v + 1]!, 0, 1e-9, 'y');
  near(m.edge.range[2 * a + 1]!, 10.2, 1e-9, 'A\'s end');
  near(m.edge.range[2 * b]!, 0.2, 1e-9, 'B\'s start');
});

test('trimOvershoot: none where the tails are within the uncertainty, the curves end together, the crossing is '
  + 'past the vertex\'s tolerance, or another edge at the vertex ends past its own of it', () => {
  assert.equal(trimOvershoots(module, overshoot(5e-7)), undefined, 'tails within');
  // Each tail 8e-7, under the uncertainty, their ends 1.13e-6 apart, past it.
  assert.equal(trimOvershoots(module, overshoot(8e-7)), undefined, 'tails within, ends apart');
  // A lens: the curves end together at A's end, having crossed at the origin.
  assert.equal(trimOvershoots(module, overshoot(0.2, { b: 'lens' })), undefined, 'a lens');

  // The crossing 0.141 from V, its tolerance 0.15 (each end 0.141 from it): a control, then 0.13.
  assert.equal(trimOvershoots(module, overshoot(0.2, { tolV: 0.15 }))?.trimmed.length, 1, 'control');
  assert.equal(trimOvershoots(module, overshoot(0.2, { tolV: 0.13 })), undefined, 'past V\'s tolerance');
  // D starts 0.85 from the crossing, its tolerance 0.06.
  assert.equal(trimOvershoots(module, overshoot(0.2, { extra: 'tight' })), undefined, 'another edge');
  // B 0.01 above A where they'd cross.
  assert.equal(trimOvershoots(module, overshoot(0.2, { lift: 0.01 })), undefined, 'apart');
});

test('trimOvershoot: the vertex\'s tolerance over every end there: another edge\'s, its use\'s, a trimmed use\'s',
  () => {
    // D starts 3 o sqrt 2 from the crossing, within its tolerance 5 o.
    const o = 0.2, loose = trimOvershoots(module, overshoot(o, { extra: 'loose' }))!;
    assert.equal(loose?.trimmed.length, 1);
    near(loose.trimmed[0]!.tolAfter, 1.1 * 3 * o * Math.SQRT2, 1e-9, 'D\'s end');
    // D's use's p-curve starts at (-4 o, -4 o).
    const used = trimOvershoots(module, overshoot(o, { extra: 'used' }))!;
    assert.equal(used?.trimmed.length, 1);
    near(used.trimmed[0]!.tolAfter, 1.1 * 4 * o * Math.SQRT2, 1e-9, 'D\'s use\'s end');
    // B's p-curve from 5e-4 along u to (0, 10), at its edge's parameter (its tolerance reaching V): trimmed at B's
    // new start, o along it.
    const s = 5e-4, shifted = trimOvershoots(module, overshoot(o, { pcurve: 'edge', shift: s, tolE: o }))!;
    assert.equal(shifted?.trimmed.length, 1);
    assert.deepEqual(shifted.dropped, []);
    const L = Math.hypot(s, 10 + o), end = [s - s * o / L, -o + (10 + o) * o / L];
    near(shifted.trimmed[0]!.tolAfter, 1.1 * Math.hypot(end[0]!, end[1]!), 1e-12, 'B\'s use\'s end');
  });

test('trimOvershoot: curves crossing within the edges\' tolerance, past the uncertainty, trimmed; just past the '
  + 'smaller edge tolerance, none', () => {
  // A and B's tolerance 1e-3, the uncertainty 1e-6: B 0.9e-3 above A where they'd cross, then 1.1e-3.
  const r = trimOvershoots(module, overshoot(0.2, { lift: 9e-4 }))!;
  assert.equal(r?.trimmed.length, 1, 'within');
  near(r.trimmed[0]!.distance, 9e-4, 1e-9, 'distance');
  assert.equal(trimOvershoots(module, overshoot(0.2, { lift: 1.1e-3 })), undefined, 'past');
  // The tolerances as healing reads them: B's with no tolerance stated is the uncertainty.
  assert.equal(trimOvershoots(module, overshoot(0.2, { lift: 9e-4, tolE: NaN })), undefined, 'unstated');
});

test('trimOvershoot: a face narrowing to a hundredth of its width, its top past both sides by a fifth of the width '
  + 'in (u, v), crossing them within their tolerance: both corners trimmed, the loop uncrossed', () => {
  const { vt, vs, du } = TAPER, W = (v: number) => 10 - 9.9 * v, lift = 2e-3, d = tapered({ lift });
  assert.deepEqual(errors(d), []);
  // The face API's count of where the loop crosses, touches or overlaps itself.
  const crossings = (m: BrepData) => {
    const g = new Geometry(module, new Uint8Array(m.buffer));
    try {
      const x = g.selfIntersectFace(row(m.face.id, 1), 0);
      assert.equal(x.status, 'ok');
      return x.crossings + x.touches + x.overlaps;
    } finally {
      g.dispose();
    }
  };
  assert.ok(crossings(d) > 0, 'the given loop in trouble');
  const r = trimOvershoots(module, d)!;
  assert.deepEqual(r?.trimmed.map((t) => [t.vertex, t.face]).sort(), [[22, 1], [23, 1]]);
  // Each crossing at the side's (x, y) at the top's v, half the lift up; the side's end a hundredth of the length on.
  const X = [0.5 * W(vt), 10 * vt, lift / 2], V = [(0.5 + du) * W(vt), 10 * vt, lift], S = [0.5 * W(vs), 10 * vs, 0];
  const moved = Math.hypot(V[0]! - X[0]!, V[2]! - X[2]!), side = Math.hypot(S[0]! - X[0]!, S[1]! - X[1]!, lift / 2);
  for (const t of r.trimmed) {
    near(t.distance, lift, 1e-9, `${t.vertex} distance`);
    near(t.moved, moved, 1e-9, `${t.vertex} moved`);
    near(Math.min(t.tails[0], t.tails[1]), side, 1e-9, `${t.vertex} the side's tail`);
    near(Math.max(t.tails[0], t.tails[1]), moved, 1e-9, `${t.vertex} the top's tail`);
    near(t.tolAfter, 1.1 * lift / 2, 1e-9, `${t.vertex} tolerance after`);
  }
  const m = r.model;
  for (const [id, sx] of [[22, 1], [23, -1]] as const) {
    const v = row(m.vertex.id, id);
    near(m.vertex.point[3 * v]!, sx * X[0]!, 1e-9, `${id} x`), near(m.vertex.point[3 * v + 1]!, X[1]!, 1e-9, `${id} y`);
    near(m.vertex.point[3 * v + 2]!, X[2]!, 1e-9, `${id} z`);
  }
  // The top's p-curve from u 1 to 0 at its v.
  const c = row(m.coedge.edge, row(m.edge.id, 13));
  near(m.coedge.range[2 * c]!, du / (1 + 2 * du), 1e-7, 'the top\'s use\'s start');
  near(m.coedge.range[2 * c + 1]!, (1 + du) / (1 + 2 * du), 1e-7, 'the top\'s use\'s end');
  assert.equal(crossings(m), 0, 'the trimmed loop');
  assert.deepEqual(errors(m), []);
});

test('trimOvershoot: the tapered face\'s curves just past the smaller of the two edges\' tolerances apart left',
  () => {
    // The sides' tolerance 5e-3, the top's 0.04: 4.5e-3 then 5.5e-3 apart; 5.5e-3 with the sides' 0.0275.
    assert.equal(trimOvershoots(module, tapered({ lift: 4.5e-3 }))?.trimmed.length, 2, 'within');
    assert.equal(trimOvershoots(module, tapered({ lift: 5.5e-3 })), undefined, 'past the sides\'');
    assert.equal(trimOvershoots(module, tapered({ lift: 5.5e-3, tolSide: 0.0275 }))?.trimmed.length, 2,
      'within the sides\' wider');
  });

test('healPart\'s trimOvershoot: said, off by its switch, healed again as it is',
  async () => {
    const d = overshoot(0.2);
    const r = await healPart(d, {}, module);
    const said = r.diagnostics.filter((x) => healFix(x) === 'trimOvershoot');
    assert.equal(said.length, 1);
    const t = dataOf(said[0], 'heal.trimOvershoot');
    assert.deepEqual(rounded(t.trimmed.map((x) => [x.face, x.edges, x.vertex, x.moved])), [[1, [11, 12], 21, 0.141]]);
    assert.ok(r.changed);
    const v = row(r.model.vertex.id, 21);
    near(r.model.vertex.point[3 * v]!, 0, 1e-9, 'moved');
    const a = await analysisFor(r.model, r.analysis!);
    // The trimmed edges' ranges healing's; C's as given.
    const rangeFrom = (id: number) => a.edge.rangeFrom[row(r.model.edge.id, id)];
    assert.deepEqual([rangeFrom(11), rangeFrom(12), rangeFrom(13)], [PROVENANCE.healed, PROVENANCE.healed,
      PROVENANCE.given]);
    const off = await healPart(d, { fixes: { trimOvershoot: false } }, module);
    assert.equal(off.diagnostics.filter((x) => healFix(x) === 'trimOvershoot').length, 0);
    near(off.model.vertex.point[3 * v]!, -0.1, 0, 'not moved');
    // Healing the healed model again: as it is with the same options; with the fix off, healed so, the vertex where
    // the first healing moved it.
    const again = await healPart(r.model, {}, module, undefined, r.analysis);
    assert.equal(again.changed, false);
    const back = await healedAgain(module, r, { fixes: { trimOvershoot: false } });
    near(back.model.vertex.point[3 * row(back.model.vertex.id, 21)]!, 0, 1e-9, 'still moved');
  });
