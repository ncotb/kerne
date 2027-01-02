// The optree pane's rows and edits: expectations written by hand from the tree's text; each edit made by the
// session's own applyEdits and the tree it gives compared as text.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Outcome } from '@ncotb/kerne-optree';
import { parseOptree, printOptree, problem, type Optree } from '@ncotb/kerne-optree/text';
import { applyEdits, isEditFault, type TreeEdit } from '@ncotb/kerne-session';
import { allSuppressed, barEdit, gapPlace, intoPlace, linesOf, moveEdit, movesEdit, operationText, optreeRows, topmost }
  from '../src/optree-rows.ts';

const H = 'ab'.repeat(32);
const tree = (body: string): Optree => {
  const p = parseOptree(`kerne 1 next=20\n${body}`);
  assert.deepEqual(p.problems, []);
  return p.optree;
};
// a1; group g2 { a3; -a4; group g5 { a6 } }; a7; bar; a8; -group g9 { a10 }
const T = tree(`import a1 "one.step" size=1 sha256=${H}
group g2 "Sub"
  component a3 "C"
  -component a4 "D"
  group g5 "Inner"
    component a6 "E"
  end
end
component a7 "F"
rollback
component a8 "G"
-group g9 "Off"
  component a10 "H"
end
`);
const body = (t: Optree) => printOptree(t).split('\n').slice(1).map((l) => l.trim().split(' ').slice(0, 2).join(' '))
  .filter(Boolean).join('; ');
const edited = (t: Optree, e: TreeEdit | undefined): string => {
  assert.ok(e, 'an edit');
  const r = applyEdits(t, [e]);
  assert.ok(!isEditFault(r), JSON.stringify(r));
  return body(r);
};
const ran = (id: string): Outcome => ({ operation: id, status: 'ran', diagnostics: [], references: [] });
const key = (rows: ReturnType<typeof optreeRows>) => rows.map((r) => `${'.'.repeat(r.depth)}${r.id || 'BAR'}`
  + `:${r.state}`).join(' ');

test('the tree as this test reads it', () => {
  assert.equal(body(T), 'import a1; group g2; component a3; -component a4; group g5; component a6; end; end; '
    + 'component a7; rollback; component a8; -group g9; component a10; end');
});

test('rows: order, depth, place and state', () => {
  const failed: Outcome = { operation: 'a3', status: 'failed', diagnostics: [], references: [],
    problem: problem('optree.needs', { operation: 'a3', needs: 'a7' }) };
  const rows = optreeRows(T, [ran('a1'), failed, ran('a6')]);
  // (a7 runs and no outcome names it: unrun. a4 suppressed; what's below the bar rolled back, suppressed or not.)
  assert.equal(key(rows), 'a1:ran g2:failed .a3:failed .a4:suppressed .g5:ran ..a6:ran a7:unrun BAR:ran '
    + 'a8:rolledBack g9:rolledBack .a10:rolledBack');
  const by = new Map(rows.map((r) => [r.id, r]));
  assert.deepEqual([by.get('a6')!.parent, by.get('a6')!.index, by.get('a6')!.depth], ['g5', 0, 2]);
  assert.deepEqual([by.get('g5')!.parent, by.get('g5')!.index, by.get('g5')!.children], ['g2', 2, 1]);
  assert.deepEqual([by.get('a7')!.parent, by.get('a7')!.index], [undefined, 2]);
  assert.deepEqual([by.get('')!.kind, by.get('')!.index, by.get('')!.implied], ['bar', 3, undefined]);
  assert.equal(by.get('a3')!.problem?.code, 'optree.needs');
  assert.equal(by.get('a1')!.problem, undefined);
  // (An earlier run's failure of what no longer runs isn't the row's.)
  const stale = optreeRows(T, [{ ...failed, operation: 'a4' }]).find((r) => r.id === 'a4')!;
  assert.deepEqual([stale.state, stale.problem], ['suppressed', undefined]);
  assert.deepEqual([by.get('a1')!.type, by.get('a1')!.text], ['import', 'one.step']);
  assert.deepEqual([by.get('g2')!.type, by.get('g2')!.text], ['group', 'Sub']);
  assert.equal(by.get('a3')!.text, '"C"');
});

test('rows: no outcomes, folded groups, a tree without a bar, a stale outcome', () => {
  assert.equal(key(optreeRows(T, undefined, new Set(['g2', 'g9']))),
    'a1:unrun g2:unrun a7:unrun BAR:ran a8:rolledBack g9:rolledBack');
  // (Folded away, what a group holds still gives its state.)
  const failed: Outcome = { operation: 'a6', status: 'failed', diagnostics: [], references: [] };
  const folded = optreeRows(T, [failed], new Set(['g2']));
  assert.equal(folded.find((r) => r.id === 'g2')!.state, 'failed');
  assert.equal(folded.find((r) => r.id === 'g2')!.folded, true);
  const none = tree('component a1 "A"\n-group g2 "G"\n  component a3 "B"\nend\ngroup g4 "Empty"\nend\n');
  const rows = optreeRows(none, [ran('a1'), ran('a3')]);
  // (a3's outcome is an earlier run's: the tree says it is suppressed.)
  assert.equal(key(rows), 'a1:ran g2:suppressed .a3:suppressed g4:ran BAR:ran');
  assert.deepEqual([rows.at(-1)!.implied, rows.at(-1)!.index, rows.at(-1)!.parent], [true, 3, undefined]);
  assert.equal(key(optreeRows(tree(''), undefined)), 'BAR:ran');
  // (A bar inside a group: what follows it there and after the group is rolled back, the group itself mixed.)
  const inside = tree('group g1 "G"\n  component a2 "A"\n  rollback\n  component a3 "B"\nend\ncomponent a4 "C"\n');
  assert.equal(key(optreeRows(inside, [ran('a2')])), 'g1:ran .a2:ran .BAR:ran .a3:rolledBack a4:rolledBack');
});

test('an operation\'s text', () => {
  const t = tree(`import a1 "a b.step" url="https://x/y" size=1 sha256=${H}\ninstantiate a2 a1.1 under=root\n`);
  assert.equal(operationText(t.nodes[0] as never), 'a b.step');
  assert.equal(operationText(t.nodes[1] as never), 'a1.1 under=root');
});

test('places: a gap above a row, past the end, into a group', () => {
  const rows = optreeRows(T, undefined);
  const at = (id: string) => rows.findIndex((r) => r.id === id);
  assert.deepEqual(gapPlace(T, rows, at('a1')), { index: 0 });
  assert.deepEqual(gapPlace(T, rows, at('a4')), { parent: 'g2', index: 1 });
  assert.deepEqual(gapPlace(T, rows, at('a6')), { parent: 'g5', index: 0 });
  assert.deepEqual(gapPlace(T, rows, at('')), { index: 3 });
  assert.deepEqual(gapPlace(T, rows, rows.length), { index: 6 });
  assert.deepEqual(intoPlace(rows[at('g2')]!), { parent: 'g2', index: 3 });
  assert.deepEqual(intoPlace(rows[at('g5')]!), { parent: 'g5', index: 1 });
});

test('moves: the place as the tree stands, the edit as the session counts it', () => {
  const rows = optreeRows(T, undefined);
  const gap = (id: string) => gapPlace(T, rows, rows.findIndex((r) => r.id === id));
  // Down within the top level: a1 to above a7.
  assert.equal(edited(T, moveEdit(T, 'a1', gap('a7'))), 'group g2; component a3; -component a4; group g5; '
    + 'component a6; end; end; import a1; component a7; rollback; component a8; -group g9; component a10; end');
  // Up: a7 to above a1.
  assert.equal(edited(T, moveEdit(T, 'a7', gap('a1'))), 'component a7; import a1; group g2; component a3; '
    + '-component a4; group g5; component a6; end; end; rollback; component a8; -group g9; component a10; end');
  // Into a group, at its end; and out of one.
  assert.equal(edited(T, moveEdit(T, 'a7', intoPlace(rows.find((r) => r.id === 'g5')!))), 'import a1; group g2; '
    + 'component a3; -component a4; group g5; component a6; component a7; end; end; rollback; component a8; '
    + '-group g9; component a10; end');
  assert.equal(edited(T, moveEdit(T, 'a6', gap('a1'))), 'component a6; import a1; group g2; component a3; '
    + '-component a4; group g5; end; end; component a7; rollback; component a8; -group g9; component a10; end');
  // Within a group, down: a3 to its group's end.
  assert.equal(edited(T, moveEdit(T, 'a3', intoPlace(rows.find((r) => r.id === 'g2')!))), 'import a1; group g2; '
    + '-component a4; group g5; component a6; end; component a3; end; component a7; rollback; component a8; '
    + '-group g9; component a10; end');
  // From the top level into a group past its own index there: the group's count is its own.
  assert.equal(edited(T, moveEdit(T, 'a1', intoPlace(rows.find((r) => r.id === 'g2')!))), 'group g2; component a3; '
    + '-component a4; group g5; component a6; end; import a1; end; component a7; rollback; component a8; '
    + '-group g9; component a10; end');
  // To the very end.
  assert.equal(edited(T, moveEdit(T, 'a1', gapPlace(T, rows, rows.length))), 'group g2; component a3; '
    + '-component a4; group g5; component a6; end; end; component a7; rollback; component a8; -group g9; '
    + 'component a10; end; import a1');
});

test('several moved together: in the tree\'s order, at the place', () => {
  const rows = optreeRows(T, undefined);
  const gap = (id: string) => gapPlace(T, rows, rows.findIndex((r) => r.id === id));
  const all = (ids: string[], to: ReturnType<typeof gap>): string => {
    const r = applyEdits(T, movesEdit(T, ids, to));
    assert.ok(!isEditFault(r), JSON.stringify(r));
    return body(r);
  };
  // Down: a1 and a3 (given out of order) to above a7, a1 first.
  assert.equal(all(['a3', 'a1'], gap('a7')), 'group g2; -component a4; group g5; component a6; end; end; '
    + 'import a1; component a3; component a7; rollback; component a8; -group g9; component a10; end');
  // Up: a6 and a7 to above a1.
  assert.equal(all(['a6', 'a7'], gap('a1')), 'component a6; component a7; import a1; group g2; component a3; '
    + '-component a4; group g5; end; end; rollback; component a8; -group g9; component a10; end');
  // Between the two of them: both there, the first moved and the second where it stood after it.
  assert.equal(all(['a1', 'a7'], gap('a7')), 'group g2; component a3; -component a4; group g5; component a6; end; '
    + 'end; import a1; component a7; rollback; component a8; -group g9; component a10; end');
  // A group and a node within it: the group alone, with all of it; into another group.
  assert.equal(all(['g5', 'a6', 'a7'], intoPlace(rows.find((r) => r.id === 'g9')!)), 'import a1; group g2; '
    + 'component a3; -component a4; end; rollback; component a8; -group g9; component a10; group g5; component a6; '
    + 'end; component a7; end');
  // Three into a group's start, one of them from inside it.
  assert.equal(all(['a1', 'a4', 'a7'], gap('a3')), 'group g2; import a1; -component a4; component a7; '
    + 'component a3; group g5; component a6; end; end; rollback; component a8; -group g9; component a10; end');
  // None: within one of them; all there already; nothing known.
  assert.deepEqual(movesEdit(T, ['g2', 'a7'], gap('a6')), []);
  assert.deepEqual(movesEdit(T, ['a3', 'a4'], gap('a3')), []);
  assert.deepEqual(movesEdit(T, ['a3', 'a4'], gap('g5')), []);
  assert.deepEqual(movesEdit(T, ['zz'], gap('a1')), []);
  assert.deepEqual(movesEdit(T, ['a1', 'g2'], gap('a6')), []);
  // Not none: side by side in their group, the place at those indices in another; the same indices in two groups.
  assert.equal(all(['a3', 'a4'], gap('g2')), 'import a1; component a3; -component a4; group g2; group g5; '
    + 'component a6; end; end; component a7; rollback; component a8; -group g9; component a10; end');
  assert.equal(all(['a1', 'a4'], gap('a1')), 'import a1; -component a4; group g2; component a3; group g5; '
    + 'component a6; end; end; component a7; rollback; component a8; -group g9; component a10; end');
  // One alone is moveEdit's.
  assert.deepEqual(movesEdit(T, ['a1'], gap('a7')), [moveEdit(T, 'a1', gap('a7'))]);
});

test('several moved together: the one the tree refuses ends them', () => {
  // a2 places what a1 makes; a1 and a3 dragged below a2: a1's move is refused (a2 needs it), and is the last.
  const t = tree('component a1 "C"\ninstantiate a2 a1.1\ncomponent a3 "D"\n');
  const rows = optreeRows(t, undefined);
  const edits = movesEdit(t, ['a1', 'a3'], gapPlace(t, rows, rows.length));
  assert.deepEqual(edits, [{ op: 'move', id: 'a1', at: { index: 2 } }]);
  assert.ok(isEditFault(applyEdits(t, edits)));
});

test('no move: where it stands, into itself, an unknown node', () => {
  const rows = optreeRows(T, undefined);
  const gap = (id: string) => gapPlace(T, rows, rows.findIndex((r) => r.id === id));
  assert.equal(moveEdit(T, 'a1', gap('a1')), undefined);
  assert.equal(moveEdit(T, 'a1', gap('g2')), undefined);
  assert.equal(moveEdit(T, 'a3', gap('a3')), undefined);
  assert.equal(moveEdit(T, 'a3', gap('a4')), undefined);
  assert.equal(moveEdit(T, 'a6', intoPlace(rows.find((r) => r.id === 'g5')!)), undefined);
  assert.equal(moveEdit(T, 'g2', intoPlace(rows.find((r) => r.id === 'g2')!)), undefined);
  assert.equal(moveEdit(T, 'g2', gap('a6')), undefined);
  assert.equal(moveEdit(T, 'g2', intoPlace(rows.find((r) => r.id === 'g5')!)), undefined);
  assert.equal(moveEdit(T, 'zz', gap('a1')), undefined);
  // (Next to where it stands on the other side is a move: a4 above a3.)
  assert.ok(moveEdit(T, 'a4', gap('a3')));
});

test('the bar: moved, taken away at the end, put in where there is none', () => {
  const rows = optreeRows(T, undefined);
  const gap = (id: string) => gapPlace(T, rows, rows.findIndex((r) => r.id === id));
  assert.equal(edited(T, barEdit(T, gap('a1'))), 'rollback; import a1; group g2; component a3; -component a4; '
    + 'group g5; component a6; end; end; component a7; component a8; -group g9; component a10; end');
  assert.equal(edited(T, barEdit(T, gap('g9'))), 'import a1; group g2; component a3; -component a4; group g5; '
    + 'component a6; end; end; component a7; component a8; rollback; -group g9; component a10; end');
  assert.equal(edited(T, barEdit(T, gap('a6'))), 'import a1; group g2; component a3; -component a4; group g5; '
    + 'rollback; component a6; end; end; component a7; component a8; -group g9; component a10; end');
  // At the end: no bar.
  assert.deepEqual(barEdit(T, gapPlace(T, rows, rows.length)), { op: 'bar' });
  assert.equal(edited(T, barEdit(T, gapPlace(T, rows, rows.length))), 'import a1; group g2; component a3; '
    + '-component a4; group g5; component a6; end; end; component a7; component a8; -group g9; component a10; end');
  // Where it stands: above itself, and above the row after it.
  assert.equal(barEdit(T, gap('')), undefined);
  assert.equal(barEdit(T, gap('a8')), undefined);
  // A tree without one.
  const none = tree('component a1 "A"\ncomponent a2 "B"\n');
  const nr = optreeRows(none, undefined);
  assert.equal(barEdit(none, gapPlace(none, nr, 2)), undefined);
  assert.equal(barEdit(none, gapPlace(none, nr, 3)), undefined);
  assert.equal(edited(none, barEdit(none, gapPlace(none, nr, 1))), 'component a1; rollback; component a2');
  // A bar within a group: where it stands, and moved down there.
  const inside = tree('group g1 "G"\n  component a2 "A"\n  rollback\n  component a3 "B"\nend\ncomponent a4 "C"\n');
  assert.equal(barEdit(inside, { parent: 'g1', index: 1 }), undefined);
  assert.equal(barEdit(inside, { parent: 'g1', index: 2 }), undefined);
  assert.equal(edited(inside, barEdit(inside, { parent: 'g1', index: 3 })), 'group g1; component a2; component a3; '
    + 'rollback; end; component a4');
  // A bar last in the top level already, dragged to the end: taken away.
  const last = tree('component a1 "A"\nrollback\n');
  assert.deepEqual(barEdit(last, gapPlace(last, optreeRows(last, undefined), 2)), { op: 'bar' });
});

test('the topmost of some nodes, their lines, and whether all are suppressed', () => {
  assert.deepEqual(topmost(T, ['a6', 'a7', 'g2', 'a3', 'zz', 'a1']), ['a1', 'g2', 'a7']);
  assert.deepEqual(topmost(T, ['a6', 'a3']), ['a3', 'a6']);
  assert.equal(linesOf(T, ['a6', 'g5', 'a8']), 'group g5 "Inner"\n  component a6 "E"\nend\ncomponent a8 "G"\n');
  assert.equal(linesOf(T, ['a4']), '-component a4 "D"\n');
  // (What is copied goes back in as an insert takes it.)
  const r = applyEdits(T, [{ op: 'insert', text: linesOf(T, ['g5']), at: { index: 0 } }]);
  assert.ok(!isEditFault(r));
  assert.match(body(r), /^group g\d+; component a\d+; end; import a1; /);
  assert.equal(allSuppressed(T, ['a4', 'g9']), true);
  assert.equal(allSuppressed(T, ['a4', 'a10']), false);
  assert.equal(allSuppressed(T, []), false);
  assert.equal(allSuppressed(T, ['zz']), false);
});
