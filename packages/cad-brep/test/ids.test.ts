import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BrepBuilder, type BrepData, brepFromJson, brepToJson, decode, ID_TABLES, idEdits, largestId, openBrep,
  validateBrep, withFreshIds } from '../src/index.ts';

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

test('idEdits: an edit keeps ids where every id stays in its table or is fresh, the counter never lowered', () => {
  // Curve #5, a copy row #20 of it, then fresh ids above that: a curve #21 and a plane #22, the counter 23.
  const b = model();
  b.addCopy({ id: 20, source: 5, path: [] });
  const d = b.finish();
  assert.deepEqual([[...d.curve.id], [...d.surface.id], d.part.nextId[0]], [[5, 21], [22], 23]);
  // The edit, then (unless `follow` is false) each item holding its curve's or surface's id given its row's new id.
  const edit = (f: (x: BrepData) => void, follow = true) => {
    const x = openBrep(d.buffer.slice(0));
    f(x);
    for (let k = 0; follow && k < x.item.id.length; k++) {
      x.item.id[k] = (x.item.kind[k] === d.item.kind[2] ? x.surface : x.curve).id[x.item.ref[k]!]!;
    }
    return idEdits(d, x);
  };
  assert.deepEqual(idEdits(d, d), []);
  // Fresh ids (at least the old counter) for rows and copies, the counter raised: kept.
  assert.deepEqual(edit((x) => { x.curve.id[1] = 30; x.copy.id[0] = 31; x.part.nextId[0] = 32; }), []);
  // Two rows of one table trading ids: each id still one its table had; their items not following (holding their
  // rows' ids before) hold a curve's id each as an item's.
  assert.deepEqual(edit((x) => { x.curve.id[0] = 21; x.curve.id[1] = 5; }), []);
  assert.deepEqual(edit((x) => { x.curve.id[0] = 21; x.curve.id[1] = 5; }, false), [
    { kind: 'moved', table: 'item', row: 0, id: 5, was: 'curve' },
    { kind: 'moved', table: 'item', row: 1, id: 21, was: 'curve' }]);
  assert.deepEqual(edit((x) => { x.part.nextId[0] = 22; }), [{ kind: 'counterLowered', before: 23, after: 22 }]);
  // An id below the counter no row had (a removed row's, say), and one another table's row had.
  assert.deepEqual(edit((x) => { x.curve.id[1] = 4; }), [{ kind: 'reused', table: 'curve', row: 1, id: 4 }]);
  assert.deepEqual(edit((x) => { x.surface.id[0] = 21; }),
    [{ kind: 'moved', table: 'surface', row: 0, id: 21, was: 'curve' }]);
  // A copy's id below the counter that wasn't a copy's: one no row had, or a row's (a row's id is no copy's).
  assert.deepEqual(edit((x) => { x.copy.id[0] = 7; }), [{ kind: 'reused', table: 'copy', row: 0, id: 7 }]);
  assert.deepEqual(edit((x) => { x.copy.id[0] = 21; }), [{ kind: 'reused', table: 'copy', row: 0, id: 21 }]);
  // The id just below the counter is no fresh one: the plane's, moved to the curve.
  assert.deepEqual(edit((x) => { x.curve.id[1] = 22; x.surface.id[0] = 30; x.part.nextId[0] = 31; }),
    [{ kind: 'moved', table: 'curve', row: 1, id: 22, was: 'surface' }]);
  // A fresh copy of nothing there was; of a row the edit made, kept; a kept copy whose source is gone, kept.
  assert.deepEqual(edit((x) => { x.copy.id[0] = 40; x.copy.source[0] = 9; x.part.nextId[0] = 41; }),
    [{ kind: 'unsourced', row: 0, id: 40, source: 9 }]);
  assert.deepEqual(edit((x) => {
    x.copy.id[0] = 40; x.copy.source[0] = 33; x.curve.id[1] = 33; x.part.nextId[0] = 41;
  }), []);
  assert.deepEqual(edit((x) => { x.curve.id[0] = 24; x.part.nextId[0] = 25; }), []);
  // An item keeping its old row's id once it names another row holds a curve's id as an item's: moved.
  assert.deepEqual(edit((x) => { x.item.ref[0] = 1; }, false),
    [{ kind: 'moved', table: 'item', row: 0, id: 5, was: 'curve' }]);
  // An item's id of its own: fresh, kept; below the counter and no item's, reused.
  assert.deepEqual(edit((x) => { x.item.id[0] = 30; x.part.nextId[0] = 31; }, false), []);
  assert.deepEqual(edit((x) => { x.item.id[0] = 3; }, false), [{ kind: 'reused', table: 'item', row: 0, id: 3 }]);
  const own = openBrep(d.buffer.slice(0));
  own.item.id[0] = 30, own.part.nextId[0] = 31;
  const moved = openBrep(own.buffer.slice(0));
  moved.item.ref[0] = 1;
  assert.deepEqual(idEdits(own, moved), []);
  // A point's item names no row: its id is its own, held to the rule.
  const pb = new BrepBuilder({ uncertainty: 1e-6 });
  pb.addItem({ kind: 'point', point: [1, 2, 3], id: 3 });
  const p = pb.finish(), q = openBrep(p.buffer.slice(0));
  q.item.id[0] = 2;
  assert.deepEqual(idEdits(p, q), [{ kind: 'reused', table: 'item', row: 0, id: 2 }]);
});
