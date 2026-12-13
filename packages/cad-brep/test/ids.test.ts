import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BrepBuilder, brepFromJson, brepToJson, decode, ID_TABLES, largestId, openBrep, validateBrep, withFreshIds }
  from '../src/index.ts';

// Two points' curves and a plane, as items: the first curve given #5, the rest none.
function model(firstFreshId?: number) {
  const b = new BrepBuilder({ uncertainty: 1e-6 }, firstFreshId === undefined ? {} : { firstFreshId });
  b.addItem({ kind: 'curve', ref: b.addCurve({ kind: 'line', point: [0, 0, 0], direction: [1, 0, 0], magnitude: 1,
    id: 5 }) });
  b.addItem({ kind: 'curve', ref: b.addCurve({ kind: 'line', point: [0, 1, 0], direction: [1, 0, 0],
    magnitude: 1 }) });
  b.addItem({ kind: 'surface', ref: b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1],
    xDir: [1, 0, 0] } }) });
  return b;
}

test('fresh ids: one above the largest, in table then row order; items their rows\'; none without', () => {
  const d = model().finish();
  assert.deepEqual([...d.curve.id], [5, 6]);
  assert.deepEqual([...d.surface.id], [7]);
  assert.deepEqual([...d.item.id], [5, 6, 7]);
  assert.deepEqual(validateBrep(d).filter((x) => x.code === 'brep.noId'), []);
  // A model none of whose rows lacks one: itself, nothing given.
  const again = withFreshIds(d);
  assert.equal(again.model, d);
  assert.deepEqual([again.given, again.left], [0, 0]);
});

test('fresh ids: from firstFreshId where it\'s above the largest, else one above the largest', () => {
  assert.deepEqual([...model(500).finish().curve.id], [5, 500]);
  assert.deepEqual([...model(3).finish().curve.id], [5, 6]);
  const d = openBrep(model().finish().buffer.slice(0));
  d.surface.id[0] = 0;
  const r = withFreshIds(d, 900);
  assert.deepEqual([r.model.surface.id[0], r.given, r.left], [900, 1, 0]);
  // The input as it was.
  assert.equal(d.surface.id[0], 0);
});

test('fresh ids: above the copy table\'s ids and sources, which no row may have', () => {
  for (const [copy, fresh] of [[{ id: 40, source: 5 }, 41], [{ id: 6, source: 41 }, 42]] as const) {
    const b = model();
    b.addCopy({ ...copy, path: [] });
    const d = b.finish();
    assert.deepEqual([...d.curve.id, ...d.surface.id], [5, fresh, fresh + 1], JSON.stringify(copy));
    assert.equal(largestId(d), fresh + 1);
  }
});

test('fresh ids: none past 2^32 - 1; those left without one said by validation', () => {
  const b = model();
  b.addItem({ kind: 'point', point: [0, 0, 0], id: 0xfffffffe });
  const d = openBrep(b.finish().buffer.slice(0));
  // (Every id cleared but the point's, its 2^32 - 2: one fresh id left, 2^32 - 1, the first curve's and its item's;
  // then none.)
  for (const t of ID_TABLES) d[t].id.forEach((x, k) => { if (x !== 0xfffffffe) d[t].id[k] = 0; });
  const r = withFreshIds(d);
  assert.deepEqual([r.given, r.left], [2, 4]);
  assert.equal(r.model.curve.id[0], 0xffffffff);
  // The counter saturated: it bounds no id.
  assert.equal(r.model.part.nextId[0], 0xffffffff);
  assert.deepEqual(validateBrep(r.model).filter((x) => x.code === 'brep.idPastCounter'), []);
  assert.deepEqual(validateBrep(r.model).filter((x) => x.code === 'brep.noId').map((x) => x.data),
    [{ table: 'curve', row: 1 }, { table: 'surface', row: 0 }, { table: 'item', row: 1 }, { table: 'item', row: 2 }]);
});

test('the counter: one above every id given, kept by rebuilds and JSON, raised where it lags, never below it', () => {
  const d = model().finish();
  assert.equal(d.part.nextId[0], 8);
  assert.equal(model(500).finish().part.nextId[0], 502);
  // A rebuild from the decoded part, or from JSON, keeps it: a row added then takes no id below it.
  const b = new BrepBuilder({ ...decode.part(d), nextId: 40 });
  b.addItem({ kind: 'curve', ref: b.addCurve({ kind: 'line', point: [0, 0, 0], direction: [0, 1, 0], magnitude: 1 }) });
  assert.deepEqual([...b.finish().curve.id], [40]);
  assert.equal(brepFromJson(brepToJson(d)).part.nextId[0], 8);
  // A counter above the largest id: fresh ids from it, and it raised past them.
  const ahead = openBrep(d.buffer.slice(0));
  ahead.part.nextId[0] = 1000;
  ahead.surface.id[0] = 0;
  const r = withFreshIds(ahead);
  assert.deepEqual([r.model.surface.id[0], r.model.part.nextId[0]], [1000, 1001]);
  // A counter lagging behind the ids (none missing): raised, nothing given; validation says each id past it.
  const behind = openBrep(d.buffer.slice(0));
  behind.part.nextId[0] = 6;
  assert.deepEqual(validateBrep(behind).filter((x) => x.code === 'brep.idPastCounter').map((x) => x.data),
    [{ table: 'curve', row: 1, id: 6, next: 6 }, { table: 'surface', row: 0, id: 7, next: 6 },
      { table: 'item', row: 1, id: 6, next: 6 }, { table: 'item', row: 2, id: 7, next: 6 }]);
  const raised = withFreshIds(behind);
  assert.deepEqual([raised.given, raised.model.part.nextId[0]], [0, 8]);
});

test('the counter above every id: JSON keeps it; a baked or instanced model takes its fresh ids from it, or the floor',
  () => {
  const d = openBrep(model().finish().buffer.slice(0));
  d.part.nextId[0] = 1000;
  assert.equal(brepFromJson(brepToJson(d)).part.nextId[0], 1000);
  const line = { kind: 'line' as const, point: [0, 0, 0], direction: [1, 0, 0], magnitude: 1 };
  const MOVE = [1, 0, 0, 0, 1, 0, 0, 0, 1, 5, 0, 0];
  // A transformed item (baked: no copy, its curve drawn once) given no id: from the counter, or the floor.
  for (const [part, options, want] of [[{ nextId: 900 }, {}, 900], [{}, { firstFreshId: 700 }, 700]] as const) {
    const b = new BrepBuilder(part, options);
    b.addItem({ kind: 'curve', ref: b.addCurve({ ...line, id: 5 }) });
    b.addItem({ kind: 'curve', ref: b.addCurve(line), transform: MOVE });
    assert.deepEqual([...b.finish().curve.id].sort((x, y) => x - y), [5, want], JSON.stringify([part, options]));
  }
  // An item drawn twice (itself, then an instance of it): its curve reached at two transforms, each draw a copy of
  // #5, their fresh ids from the counter.
  const b = new BrepBuilder({ nextId: 900 });
  const item = b.addItem({ kind: 'curve', ref: b.addCurve({ ...line, id: 5 }), id: 6 });
  b.addItem({ kind: 'instance', ref: item, transform: MOVE, id: 7 });
  const copies = b.finish().copy;
  assert.deepEqual([[...copies.id], [...copies.source]], [[900, 901], [5, 5]]);
});
