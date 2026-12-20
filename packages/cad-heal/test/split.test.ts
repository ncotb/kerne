import assert from 'node:assert/strict';
import test from 'node:test';
import { type BrepData } from '@ncotb/cad-brep';
import { init } from '@ncotb/cad-geom';
import { healPart } from '../src/index.ts';
import { AGREE, APART, splitVertices } from '../src/fix/split.ts';
import { hasCode, healFix } from '@ncotb/cad-scene';
import { dataOf, fixErrors, healedAgain, rounded } from './util.ts';
import { apart } from './fixtures.ts';

const module = await init();

const errors = (d: BrepData) => fixErrors(d).map((x) => x.message);
const row = (xs: ArrayLike<number>, id: number) => Array.from(xs).indexOf(id);
const pointOf = (d: BrepData, v: number) => Array.from(d.vertex.point.subarray(3 * v, 3 * v + 3));

/** Edge `id`'s start and end vertices' points in d. */
function endsOf(d: BrepData, id: number): number[][] {
  const e = row(d.edge.id, id);
  return [pointOf(d, d.edge.start[e]!), pointOf(d, d.edge.end[e]!)];
}

test('vertexSplit: one vertex for two corners, its joints agreeing at each: the far corner given its own', () => {
  for (const keep of ['A', 'D'] as const) {
    const d = apart({ keep });
    assert.deepEqual(errors(d), []);
    const r = splitVertices(module, d)!;
    assert.ok(r, `found (keep ${keep})`);
    assert.equal(r.split.length, 1);
    const s = r.split[0]!;
    assert.equal(s.vertex, 5);
    assert.equal(s.added, 1);
    assert.equal(s.tolerance, 1);
    assert.ok(Math.abs(s.distance - 1) < 1e-12, `distance ${s.distance}`);
    const m = r.model;
    assert.deepEqual(errors(m), []);
    assert.equal(m.vertex.id.length, d.vertex.id.length + 1);
    // Every corner its own vertex: the left edge from D to A, the top ending at D, the bottom starting at A.
    assert.deepEqual(endsOf(m, 14), [[0, 1, 0], [0, 0, 0]]);
    assert.deepEqual(endsOf(m, 13)[1], [0, 1, 0]);
    assert.deepEqual(endsOf(m, 11)[0], [0, 0, 0]);
    // V kept for the corner at its point; the new one made by the fix, the moved edges said.
    const nv = m.vertex.id.length - 1;
    assert.equal(r.vertexFrom[nv], -1);
    assert.equal(m.vertex.id[nv], 0);
    const v5 = row(m.vertex.id, 5);
    assert.deepEqual(pointOf(m, v5), keep === 'A' ? [0, 0, 0] : [0, 1, 0]);
    assert.deepEqual(s.edges.sort(), keep === 'A' ? [13, 14] : [11, 14]);
    for (let i = 0; i < nv; i++) assert.equal(m.vertex.id[r.vertexFrom[i]!] ?? -1, d.vertex.id[r.vertexFrom[i]!]);
    assert.deepEqual(Array.from(r.edgeFrom), Array.from(d.edge.id, (_, i) => i));
  }
});

test('vertexSplit: the joints at a corner agree within AGREE x the tolerance and the corners are APART x it apart',
  () => {
    // A corner's two ends 1.2 x AGREE apart: its uses don't say where they meet, the vertex left; 0.8 x, split.
    assert.equal(splitVertices(module, apart({ lean: 1.2 * AGREE })), undefined);
    assert.equal(splitVertices(module, apart({ lean: 0.8 * AGREE }))?.split.length, 1);
    // The corners 0.8 x APART apart: one point within the tolerance, left; 1.2 x, split.
    assert.equal(splitVertices(module, apart({ h: 0.8 * APART })), undefined);
    assert.equal(splitVertices(module, apart({ h: 1.2 * APART }))?.split.length, 1);
  });

test('vertexSplit: the tolerance the largest of the vertex\'s and its edges\'', () => {
  // Edges at 1, the part at 0.01: a corner's ends 0.5 x AGREE x 1 apart agree.
  const r = splitVertices(module, apart({ lean: 0.5 * AGREE, edgeTol: 1, uncertainty: 0.01 }));
  assert.equal(r?.split[0]?.tolerance, 1);
  // Edges unset, the part at 0.01: the same ends don't.
  assert.equal(splitVertices(module, apart({ lean: 0.5 * AGREE, uncertainty: 0.01 })), undefined);
});

test('vertexSplit: an unsewn face at a vertex, its joints a group of its own at one point, isn\'t split off', () => {
  const r = splitVertices(module, apart({ sheet: true }))!;
  // (Only D's corner: face 2's edges stay at V with face 1's bottom.)
  assert.equal(r.split.length, 1);
  assert.deepEqual(r.split[0]!.edges.sort(), [13, 14]);
  for (const id of [21, 24]) assert.ok(endsOf(r.model, id).some((p) => p.every((x, k) => x === [0, 0, 0][k])), `${id}`);
  // Face 2's loop not closing at V in topology: its uses don't say where they meet, V left.
  assert.equal(splitVertices(module, apart({ sheet: true, broken: true })), undefined);
  // Face 1's left corners within APART x the tolerance: one point, no split at all.
  assert.equal(splitVertices(module, apart({ sheet: true, h: 0.8 * APART })), undefined);
});

test('vertexSplit: a corner joined through another face\'s loop moves together', () => {
  const r = splitVertices(module, apart({ sewn: true }))!;
  assert.equal(r.split.length, 1);
  assert.deepEqual(r.split[0]!.edges.sort(), [13, 14, 31]);
  assert.deepEqual(errors(r.model), []);
  assert.deepEqual(endsOf(r.model, 31)[1], [0, 1, 0]);
});

test('vertexSplit in healPart: its diagnostic, its switch, no tolerance grown for the gap, healing again', async () => {
  const d = apart({ h: 1.2 });
  const r = await healPart(d, {}, module);
  const said = dataOf(r.diagnostics.find((x) => healFix(x) === 'vertexSplit'), 'heal.vertexSplit');
  assert.deepEqual(rounded(said), { split: [{ vertex: 5, added: 1, distance: 1.2, tolerance: 1, edges: [13, 14] }] });
  assert.ok(r.changed);
  assert.equal(r.model.vertex.id.length, d.vertex.id.length + 1);
  assert.equal(r.diagnostics.find((x) => (hasCode(x, 'heal.tolerancesGrown') && !x.data.afterTopology)
    || (hasCode(x, 'heal.tolerancesGrownSmall') && !x.data.afterTopology)), undefined);
  const off = await healPart(d, { fixes: { vertexSplit: false } }, module);
  assert.equal(off.diagnostics.find((x) => healFix(x) === 'vertexSplit'), undefined);
  assert.equal(off.model.vertex.id.length, d.vertex.id.length);
  // (Without it, V's tolerance grown to cover the far corner.)
  assert.ok(off.model.vertex.tolerance[row(off.model.vertex.id, 5)]! >= 1.2, 'grown');
  assert.ok(!(r.model.vertex.tolerance[row(r.model.vertex.id, 5)]! > 1), 'not grown');
  const again = await healPart(r.model, {}, module, undefined, r.analysis);
  assert.equal(again.changed, false);
  assert.deepEqual(new Uint8Array(again.model.buffer), new Uint8Array(r.model.buffer));
  // With the fix off: the split model healed so, still split.
  const back = await healedAgain(module, r, { fixes: { vertexSplit: false } });
  assert.equal(back.model.vertex.id.length, d.vertex.id.length + 1);
});
