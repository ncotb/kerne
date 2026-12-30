import assert from 'node:assert/strict';
import test from 'node:test';
import { analysisFor, type BrepData, PROVENANCE } from '@ncotb/cad-brep';
import { Geometry, init } from '@ncotb/cad-geom';
import { healPart } from '../src/index.ts';
import { trimOvershoots } from '../src/fix/overshoot.ts';
import { healFix } from '@ncotb/cad-scene';
import { dataOf, fixErrors, healedAgain, rounded } from './util.ts';
import { overshoot } from './fixtures.ts';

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

test('trimOvershoot: a T trimmed alike whichever of its two edges comes first at the vertex', () => {
  // B (x = -o) runs on past A's end (-o, 0): B trimmed to start there, at its parameter o, A as it is, the vertex
  // moved there. Forward A comes first at V and runs into B; reversed B comes first, and A's end is the crossing.
  // (B as long as A, and a B of 5, shorter than A's parameter at the crossing.)
  const o = 0.2;
  for (const [reverse, qy] of [[false, 10], [true, 10], [false, 5], [true, 5]] as const) {
    const what = `${reverse ? 'reversed' : 'forward'}, B to y = ${qy}`;
    const r = trimOvershoots(module, overshoot(o, { b: 'throughEnd', reverse, qy }));
    assert.equal(r?.trimmed.length, 1, what);
    const t = r!.trimmed[0]!, m = r!.model, v = row(m.vertex.id, 21), a = row(m.edge.id, 11), b = row(m.edge.id, 12);
    assert.deepEqual([...t.edges].sort(), [11, 12], `${what}: the pair`);
    near(Math.max(t.tails[0], t.tails[1]), o, 1e-9, `${what}: the trimmed tail`);
    assert.ok(Math.min(t.tails[0], t.tails[1]) < 1e-9, `${what}: the other tail ${t.tails}`);
    near(m.vertex.point[3 * v]!, -o, 1e-9, `${what}: x`), near(m.vertex.point[3 * v + 1]!, 0, 1e-9, `${what}: y`);
    near(m.edge.range[2 * a]!, 0, 1e-9, `${what}: A's start`);
    near(m.edge.range[2 * a + 1]!, 10 + o, 1e-9, `${what}: A's end`);
    near(m.edge.range[2 * b]!, o, 1e-9, `${what}: B's start`);
    near(m.edge.range[2 * b + 1]!, qy + o, 1e-9, `${what}: B's end`);
  }
});

test('trimOvershoot: a T whose edge passes the other\'s end off it by more than the uncertainty left, in either order',
  () => {
    // B 2e-6 above A's end (the uncertainty 1e-6); a control at 5e-7.
    for (const reverse of [false, true]) {
      const d = (lift: number) => overshoot(0.2, { b: 'throughEnd', lift, reverse });
      assert.equal(trimOvershoots(module, d(2e-6)), undefined, `${reverse}`);
      assert.equal(trimOvershoots(module, d(5e-7))?.trimmed.length, 1, `control ${reverse}`);
    }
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
