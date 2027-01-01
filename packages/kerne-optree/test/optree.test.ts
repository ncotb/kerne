import assert from 'node:assert/strict';
import { test } from 'node:test';
import { change, copies, emptyOptree, find, fresh, group, insert, isProblem, leaves, list, move, moveBar, needs, num,
  numberOf, orderProblem, parseLine, parseOptree, printOptree, printStatement, printValue, refer, refOf, refsIn, remove,
  renameGroup, str, suppress, ungroup, unmet, word, GROUP_DEPTH, PROBLEM_MESSAGES } from '../src/index.ts';
import type { Node, Operation, Optree, Problem, Statement, Value } from '../src/index.ts';

const w = (text: string): Value => ({ kind: 'word', text });
const s = (text: string): Value => ({ kind: 'string', text });
const l = (...items: Value[]): Value => ({ kind: 'list', items });
const op = (id: string, type: string, args: Value[] = [], named: [string, Value][] = [], suppressed = false):
Operation => ({ kind: 'operation', id, type, suppressed, args, named });
const grp = (id: string, name: string, children: Node[], suppressed = false): Node =>
  ({ kind: 'group', id, name, suppressed, children });
const BAR: Node = { kind: 'bar' };

function frozen<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.values(v)) frozen(k);
  }
  return v;
}
function tree(nodes: Node[], nextId = 100, records: Statement[] = []): Optree {
  return frozen({ version: 1, nextId, nodes, records });
}
function good<T>(r: T | Problem): T {
  assert.ok(!isProblem(r), `refused: ${(r as Problem).code}`);
  return r as T;
}
function refused(r: unknown, code: Problem['code'], data?: object): void {
  assert.ok(isProblem(r), 'not refused');
  assert.equal(r.code, code);
  if (data) assert.deepEqual(r.data, data);
}
const order = (t: Optree): string => leaves(t.nodes).map((x) => x.operation.id).join(' ');

test('a line: type, values, pairs, lists, strings, the suppression mark, a comment', () => {
  assert.deepEqual(parseLine('  -move a3 a2.1 t=(0 -10.5 5e1) name="a \\"b\\" \\\\ \\u00e9\\n" (x (y)) # c "', 1), {
    suppressed: true, type: 'move', args: [w('a3'), w('a2.1'), l(w('x'), l(w('y')))],
    named: [['t', l(w('0'), w('-10.5'), w('5e1'))], ['name', s('a "b" \\ \u00e9\n')]],
  });
  assert.equal(parseLine('', 1), undefined);
  assert.equal(parseLine(' \t # only a comment', 1), undefined);
  assert.deepEqual(parseLine('remove a5 -3', 1), { suppressed: false, type: 'remove', args: [w('a5'), w('-3')],
    named: [] });
  assert.deepEqual(parseLine('x "k"=1', 1), { code: 'optree.syntax', data: { line: 1, column: 6, fault:
    'unexpectedCharacter' }, message: PROBLEM_MESSAGES['optree.syntax']({ line: 1, column: 6, fault:
    'unexpectedCharacter' }) });
});

test('a line: each fault, with where it is', () => {
  const fault = (text: string, f: string, column: number): void => {
    const r = parseLine(text, 7);
    assert.ok(isProblem(r, 'optree.syntax'), text);
    assert.deepEqual(r.data, { line: 7, column, fault: f }, text);
  };
  fault('a "open', 'unterminatedString', 3);
  fault('a "x\\q"', 'badEscape', 5);
  fault('a "x\\u12g4"', 'badEscape', 5);
  fault('a (1 2', 'unclosedList', 3);
  fault('a 1 )', 'strayClose', 5);
  fault('a 1)', 'unexpectedCharacter', 4);
  fault('a (1))', 'unexpectedCharacter', 6);
  fault('a k= 1', 'missingValue', 5);
  fault('a k=', 'missingValue', 5);
  fault('a k=1 k=2', 'repeatedKey', 7);
  fault('1a', 'noType', 1);
  fault('- a', 'noType', 1);
  fault('a b;c', 'unexpectedCharacter', 4);
  fault('a "x""y"', 'unexpectedCharacter', 6);
  fault('a ' + '('.repeat(17) + ')'.repeat(17), 'tooDeep', 19);
  assert.ok(!isProblem(parseLine('a ' + '('.repeat(16) + ')'.repeat(16), 1)));
});

test('values print in one form and read back', () => {
  assert.equal(printValue(l(w('a1.2'), s('q"\\\n\t\u00e9\u{1f600} ~'), l())),
    '(a1.2 "q\\"\\\\\\n\\t\\u00e9\\ud83d\\ude00 ~" ())');
  for (const n of [0, -0, 1, -1.5, 1e21, 1e-7, 0.1 + 0.2, 123456789.125, Number.MAX_VALUE, Number.MIN_VALUE]) {
    const v = num(n);
    assert.equal(numberOf(v), n === 0 ? 0 : n);
    assert.ok(!Object.is(numberOf(v), -0));
    const back = parseLine('x ' + printValue(v), 1) as Statement;
    assert.deepEqual(back.args, [v]);
  }
  assert.equal(printValue(num(-0)), '0');
  assert.throws(() => num(Infinity), RangeError);
  assert.throws(() => word('a b'), RangeError);
  assert.throws(() => word(''), RangeError);
  assert.equal(numberOf(w('a1')), undefined);
  assert.equal(numberOf(s('1')), undefined);
  assert.equal(numberOf(w('1.')), 1);
  assert.deepEqual(list([str('a')]), l(s('a')));
});

test('a statement prints its pairs in the order given, the others after as they stand', () => {
  const st: Statement = { suppressed: true, type: 'move', args: [w('a1')],
    named: [['z', w('1')], ['r', w('2')], ['y', w('3')], ['t', w('4')]] };
  assert.equal(printStatement(st), '-move a1 z=1 r=2 y=3 t=4');
  assert.equal(printStatement(st, ['t', 'r', 'missing']), '-move a1 t=4 r=2 z=1 y=3');
});

const TEXT = `kerne 1 next=12
import a1 "bracket.step" size=182734 edges=(30 0.001)
group g1 "Left arm"
  instantiate a2 a1.12 t=(0 0 50) name="arm"
  group g2 ""
    -move a3 a2.1 t=(0 10 50)
  end
  rollback
  -group g3 "later"
    remove a5 a1.60
  end
end
fancy a7 a5.1 (a1.2 "a1.3")
appearance a1.57 hidden
appearance a2.1 alpha=0.3
`;

const TREE: Optree = { version: 1, nextId: 12, nodes: [
  op('a1', 'import', [s('bracket.step')], [['size', w('182734')], ['edges', l(w('30'), w('0.001'))]]),
  grp('g1', 'Left arm', [
    op('a2', 'instantiate', [w('a1.12')], [['t', l(w('0'), w('0'), w('50'))], ['name', s('arm')]]),
    grp('g2', '', [op('a3', 'move', [w('a2.1')], [['t', l(w('0'), w('10'), w('50'))]], true)]),
    BAR,
    grp('g3', 'later', [op('a5', 'remove', [w('a1.60')])], true),
  ]),
  op('a7', 'fancy', [w('a5.1'), l(w('a1.2'), s('a1.3'))]),
], records: [
  { suppressed: false, type: 'appearance', args: [w('a1.57'), w('hidden')], named: [] },
  { suppressed: false, type: 'appearance', args: [w('a2.1')], named: [['alpha', w('0.3')]] },
] };

test('a text reads as its tree and the tree prints as the text', () => {
  const r = parseOptree(TEXT);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.optree, TREE);
  assert.equal(printOptree(TREE), TEXT);
});

test('indentation, blank lines, comments and line ends mean nothing; printing is canonical', () => {
  const messy = TEXT.split('\n').map((x, i) => (i % 2 ? '\t ' : '') + x.trim() + (i % 3 ? '  # note' : ''))
    .join('\r\n\r\n') + '# the end';
  const r = parseOptree(messy);
  assert.deepEqual(r.problems, []);
  assert.equal(printOptree(r.optree), TEXT);
});

test('printing: key orders by type, comments made one ASCII line', () => {
  const t = tree([op('a1', 'move', [w('a0.1')], [['r', w('1')], ['t', w('2')]]), op('a2', 'other', [], [['r', w('1')],
    ['t', w('2')]])], 3);
  const text = printOptree(t, { order: (type) => (type === 'move' ? ['t', 'r'] : []),
    comment: (o) => (o.id === 'a1' ? 'arm/cl\u00e4mp\nx' : undefined) });
  assert.equal(text, 'kerne 1 next=3\nmove a1 a0.1 t=2 r=1  # arm/cl\\u00e4mp\\u000ax\nother a2 r=1 t=2\n');
  assert.deepEqual(parseOptree(text).optree.nodes, [op('a1', 'move', [w('a0.1')], [['t', w('2')], ['r', w('1')]]),
    t.nodes[1]]);
});

test('the next id is above every id read, whatever the header says', () => {
  assert.equal(parseOptree('kerne 1\nx a41\ngroup g7 ""\nend\nx b9\nx plain\n').optree.nextId, 42);
  assert.equal(parseOptree('kerne 1 next=3\nx a41\n').optree.nextId, 42);
  assert.equal(parseOptree('kerne 1 next=90\nx a41\n').optree.nextId, 90);
  assert.equal(parseOptree('kerne 1\n').optree.nextId, 1);
  assert.deepEqual(parseOptree('kerne 1\n').optree, emptyOptree());
});

test('what is wrong with a text, by code', () => {
  const codes = (text: string): [string, object][] => parseOptree(text).problems.map((p) => [p.code, p.data]);
  assert.deepEqual(codes(''), [['optree.noHeader', { line: 1 }]]);
  assert.deepEqual(codes('\n\nmove a1\n'), [['optree.noHeader', { line: 3 }]]);
  assert.deepEqual(parseOptree('move a1\n').optree.nodes, [op('a1', 'move')]);
  assert.deepEqual(codes('kerne 2\nmove a1\n'), [['optree.version', { line: 1, version: '2', reads: 1 }]]);
  assert.deepEqual(parseOptree('kerne 2\nmove a1\n').optree.nodes, []);
  assert.deepEqual(codes('kerne 1\nmove\nmove A1\nmove "a1"\nmove a1.2\ngroup\n'), [2, 3, 4, 5].map((line) =>
    ['optree.badId', { line, type: 'move' }]).concat([['optree.badId', { line: 6, type: 'group' }]]));
  assert.deepEqual(codes('kerne 1\nmove a1\ngroup a1 ""\nend\nmove a1\n'), [
    ['optree.repeatedId', { line: 3, id: 'a1' }], ['optree.strayEnd', { line: 4 }],
    ['optree.repeatedId', { line: 5, id: 'a1' }]]);
  assert.deepEqual(codes('kerne 1\ngroup g1\nend\ngroup g2 "a" "b"\nend\ngroup g3 "a" k=1\nend\ngroup g4 name\nend\n'),
    [['optree.badGroup', { line: 2, id: 'g1' }], ['optree.badGroup', { line: 4, id: 'g2' }],
      ['optree.badGroup', { line: 6, id: 'g3' }], ['optree.badGroup', { line: 8, id: 'g4' }]]);
  assert.deepEqual(codes('kerne 1\nend\n'), [['optree.strayEnd', { line: 2 }]]);
  assert.deepEqual(codes('kerne 1\ngroup g1 ""\ngroup g2 ""\n'), [['optree.unclosedGroup', { id: 'g2' }],
    ['optree.unclosedGroup', { id: 'g1' }]]);
  assert.deepEqual(codes('kerne 1\nrollback\ngroup g1 ""\nrollback\nend\n'), [['optree.repeatedBar', { line: 4 }]]);
  assert.deepEqual(codes('kerne 1\ngroup g1 ""\nappearance a1.1 hidden\nend\n'),
    [['optree.notAtTop', { line: 3, type: 'appearance' }]]);
  assert.deepEqual(codes('kerne 1\nmove a1 "x\n'), [['optree.syntax', { line: 2, column: 9, fault:
    'unterminatedString' }]]);
  const deep = (n: number): string => 'kerne 1\n' + Array.from({ length: n }, (_, i) => `group g${i + 1} ""\n`).join('')
    + 'end\n'.repeat(n);
  assert.deepEqual(codes(deep(GROUP_DEPTH)), []);
  assert.deepEqual(codes(deep(GROUP_DEPTH + 1))[0], ['optree.tooDeep', { line: GROUP_DEPTH + 2, limit: GROUP_DEPTH }]);
});

test('names: which words are one, and what an operation needs', () => {
  assert.deepEqual(refOf('a1.57'), { operation: 'a1', number: 57 });
  assert.deepEqual(refOf('xy9z.1'), { operation: 'xy9z', number: 1 });
  for (const no of ['a1', 'a1.0', 'a1.05', '1.5', 'A1.5', 'a1.5.6', 'a1.', '.5', 'a1.5x', 'a1.-5', 'a_1.5']) {
    assert.equal(refOf(no), undefined, no);
  }
  const o = op('a7', 'fancy', [w('a5.1'), l(w('a1.2'), s('a9.3'), l(w('a5.4')))], [['k', w('a7.1')], ['j', w('b2.1')]]);
  assert.deepEqual(refsIn(o).map((r) => `${r.operation}.${r.number}`), ['a5.1', 'a1.2', 'a5.4', 'a7.1', 'b2.1']);
  assert.deepEqual(needs(o), ['a5', 'a1', 'b2']);
});

test('leaves: the order, and which run under the bar and suppression', () => {
  assert.deepEqual(leaves(TREE.nodes).map((x) => [x.operation.id, x.runs, x.rolledBack, x.suppressed]), [
    ['a1', true, false, false], ['a2', true, false, false], ['a3', false, false, true],
    ['a5', false, true, true], ['a7', false, true, false]]);
  const t = tree([grp('g1', '', [op('a1', 'x'), grp('g2', '', [op('a2', 'x')])], true), op('a3', 'x')]);
  assert.deepEqual(leaves(t.nodes).map((x) => x.runs), [false, false, true]);
});

test('unmet: operations that run and name something not made before them', () => {
  const t = tree([op('a1', 'x', [w('a9.1')]), op('a2', 'x', [w('a4.1'), w('a3.1')]), op('a3', 'x', [], [], true),
    op('a4', 'x', [w('a3.2')], [], true), op('a5', 'x', [w('a1.1'), w('a3.1')]), BAR, op('a6', 'x'),
    op('a7', 'x', [w('a6.1')]), op('a8', 'x', [w('a8.1')])]);
  assert.deepEqual(unmet(t), [{ operation: 'a1', needs: 'a9', why: 'missing' },
    { operation: 'a2', needs: 'a4', why: 'after' }, { operation: 'a2', needs: 'a3', why: 'after' },
    { operation: 'a5', needs: 'a3', why: 'notRun' }]);
  assert.deepEqual(unmet(good(moveBar(t))), [{ operation: 'a1', needs: 'a9', why: 'missing' },
    { operation: 'a2', needs: 'a4', why: 'after' }, { operation: 'a2', needs: 'a3', why: 'after' },
    { operation: 'a5', needs: 'a3', why: 'notRun' }]);
});

// a1 makes; a2 names a1; a3 names a2; a4 names nothing; a5 names a1 and a4.
const chain = (): Optree => tree([op('a1', 'make'), op('a2', 'use', [w('a1.1')]),
  grp('g1', 'g', [op('a3', 'use', [w('a2.1')]), op('a4', 'make')]), op('a5', 'use', [l(w('a1.2'), w('a4.1'))])]);

test('insert: at a place, refused on the wrong side of what it needs or what needs it', () => {
  const t = chain();
  const fresh1 = op('a50', 'use', [w('a2.1')]);
  assert.equal(order(good(insert(t, [fresh1], { index: 2 }))), 'a1 a2 a50 a3 a4 a5');
  assert.equal(order(good(insert(t, [fresh1], { parent: 'g1', index: 2 }))), 'a1 a2 a3 a4 a50 a5');
  assert.equal(order(good(insert(t, [fresh1], { index: 4 }))), 'a1 a2 a3 a4 a5 a50');
  refused(insert(t, [fresh1], { index: 1 }), 'optree.needs', { operation: 'a50', needs: 'a2' });
  refused(insert(t, [fresh1], { index: 0 }), 'optree.needs', { operation: 'a50', needs: 'a2' });
  refused(insert(t, [fresh1], { index: 5 }), 'optree.badPlace', { parent: undefined, index: 5 });
  refused(insert(t, [fresh1], { index: -1 }), 'optree.badPlace');
  refused(insert(t, [fresh1], { index: 0.5 }), 'optree.badPlace');
  refused(insert(t, [fresh1], { parent: 'g9', index: 0 }), 'optree.badPlace', { parent: 'g9', index: 0 });
  refused(insert(t, [fresh1], { parent: 'a1', index: 0 }), 'optree.badPlace');
  assert.equal(order(good(insert(t, [op('a51', 'use', [w('a99.1')])], { index: 0 }))), 'a51 a1 a2 a3 a4 a5');
  const pair = [op('a60', 'make'), grp('g60', 'p', [op('a61', 'use', [w('a60.1'), w('a4.1')])])];
  assert.equal(order(good(insert(t, pair, { index: 3 }))), 'a1 a2 a3 a4 a60 a61 a5');
  refused(insert(t, pair, { index: 2 }), 'optree.needs', { operation: 'a61', needs: 'a4' });
  assert.equal(order(t), 'a1 a2 a3 a4 a5');
});

test('move: up no further than what it needs, down no further than what needs it', () => {
  const t = chain();
  assert.equal(order(good(move(t, 'a4', { index: 0 }))), 'a4 a1 a2 a3 a5');
  assert.equal(order(good(move(t, 'a4', { index: 3 }))), 'a1 a2 a3 a4 a5');
  refused(move(t, 'a4', { index: 4 }), 'optree.neededBy', { operation: 'a4', neededBy: 'a5' });
  refused(move(t, 'a2', { index: 0 }), 'optree.needs', { operation: 'a2', needs: 'a1' });
  refused(move(t, 'a2', { index: 2 }), 'optree.neededBy', { operation: 'a2', neededBy: 'a3' });
  refused(move(t, 'a2', { parent: 'g1', index: 1 }), 'optree.neededBy', { operation: 'a2', neededBy: 'a3' });
  assert.equal(order(good(move(t, 'a2', { parent: 'g1', index: 0 }))), 'a1 a2 a3 a4 a5');
  assert.deepEqual(find(good(move(t, 'a2', { parent: 'g1', index: 0 })), 'a2')?.place, { parent: 'g1', index: 0 });
  refused(move(t, 'a1', { index: 1 }), 'optree.neededBy', { operation: 'a1', neededBy: 'a2' });
  refused(move(t, 'a5', { index: 2 }), 'optree.needs', { operation: 'a5', needs: 'a4' });
  assert.equal(order(good(move(t, 'a5', { parent: 'g1', index: 2 }))), 'a1 a2 a3 a4 a5');
  refused(move(t, 'g1', { index: 0 }), 'optree.needs', { operation: 'a3', needs: 'a2' });
  refused(move(t, 'g1', { index: 3 }), 'optree.neededBy', { operation: 'a4', neededBy: 'a5' });
  assert.equal(order(good(move(t, 'g1', { index: 2 }))), 'a1 a2 a3 a4 a5');
  refused(move(t, 'zz', { index: 0 }), 'optree.unknownNode', { id: 'zz' });
  refused(move(t, 'a4', { index: 9 }), 'optree.badPlace');
});

test('move: a group not into itself; the bar stays where a group leaves', () => {
  const t = tree([grp('g1', 'a', [op('a1', 'x'), grp('g2', 'b', [BAR, op('a2', 'x')])]), op('a3', 'x'),
    grp('g3', 'c', [])]);
  refused(move(t, 'g1', { parent: 'g1', index: 0 }), 'optree.intoItself', { id: 'g1' });
  refused(move(t, 'g1', { parent: 'g2', index: 0 }), 'optree.intoItself', { id: 'g1' });
  const m = good(move(t, 'g2', { parent: 'g3', index: 0 }));
  assert.deepEqual(m.nodes, [grp('g1', 'a', [op('a1', 'x'), BAR]), op('a3', 'x'),
    grp('g3', 'c', [grp('g2', 'b', [op('a2', 'x')])])]);
  assert.deepEqual(leaves(m.nodes).map((x) => x.runs), [true, false, false]);
  const up = good(move(t, 'a3', { parent: 'g2', index: 0 }));
  assert.deepEqual(leaves(up.nodes).map((x) => [x.operation.id, x.runs]), [['a1', true], ['a3', true], ['a2', false]]);
});

test('the bar: moved, and taken away', () => {
  const t = chain();
  const b = good(moveBar(t, { parent: 'g1', index: 1 }));
  assert.deepEqual(leaves(b.nodes).map((x) => x.runs), [true, true, true, false, false]);
  const c = good(moveBar(b, { index: 0 }));
  assert.deepEqual(leaves(c.nodes).map((x) => x.runs), [false, false, false, false, false]);
  assert.equal(c.nodes.filter((n) => n.kind === 'bar').length, 1);
  assert.deepEqual(good(moveBar(c)).nodes, t.nodes);
  refused(moveBar(t, { index: 9 }), 'optree.badPlace');
});

test('remove: a node with what is in it, the records naming what it made, the bar left behind', () => {
  const rec = (a: string): Statement => ({ suppressed: false, type: 'appearance', args: [w(a), w('hidden')],
    named: [] });
  const t = tree([op('a1', 'make'), grp('g1', 'g', [op('a2', 'make'), BAR, grp('g2', 'h', [op('a3', 'make')])]),
    op('a4', 'use', [w('a2.1')])], 9, [rec('a1.1'), rec('a2.5'), { suppressed: false, type: 'appearance',
    args: [w('a1.2')], named: [['like', l(w('a3.1'))]] }, rec('a4.1')]);
  const r = good(remove(t, 'g1'));
  assert.deepEqual(r.nodes, [op('a1', 'make'), BAR, op('a4', 'use', [w('a2.1')])]);
  assert.deepEqual(r.records, [rec('a1.1'), rec('a4.1')]);
  const one = good(remove(t, 'a3'));
  assert.equal(order(one), 'a1 a2 a4');
  assert.equal(one.records.length, 3);
  assert.equal(good(remove(t, 'a4')).records.length, 3);
  refused(remove(t, 'a9'), 'optree.unknownNode', { id: 'a9' });
});

test('change, suppress, rename a group', () => {
  const t = chain();
  const c = good(change(t, op('a3', 'other', [w('a1.9')], [['k', w('1')]], true)));
  assert.deepEqual(find(c, 'a3'), { node: op('a3', 'other', [w('a1.9')], [['k', w('1')]], true),
    place: { parent: 'g1', index: 0 } });
  refused(change(t, op('a3', 'use', [w('a4.1')])), 'optree.needs', { operation: 'a3', needs: 'a4' });
  refused(change(t, op('a4', 'use', [w('a5.1')])), 'optree.needs', { operation: 'a4', needs: 'a5' });
  refused(change(t, op('a9', 'use')), 'optree.unknownNode');
  refused(change(t, op('g1', 'use')), 'optree.unknownNode');
  const sup = good(suppress(t, 'g1', true));
  assert.deepEqual(leaves(sup.nodes).map((x) => x.runs), [true, true, false, false, true]);
  assert.equal(good(suppress(t, 'a1', false)), t);
  assert.deepEqual(leaves(good(suppress(sup, 'g1', false)).nodes).map((x) => x.runs), [true, true, true, true, true]);
  refused(suppress(t, 'zz', true), 'optree.unknownNode');
  assert.equal((find(good(renameGroup(t, 'g1', 'new')), 'g1')?.node as { name: string }).name, 'new');
  refused(renameGroup(t, 'a1', 'new'), 'optree.unknownNode');
});

test('refer: every operation\'s word that is the name, lists included, written the other; the rest shared', () => {
  const t = chain();
  const a = good(refer(t, 'a1.1', 'a1.3'));
  assert.deepEqual(a.nodes[1], op('a2', 'use', [w('a1.3')]));
  // What holds no such word is the given tree's own; the given tree unchanged (frozen).
  assert.deepEqual([a.nodes[0] === t.nodes[0], a.nodes[2] === t.nodes[2], a.nodes[3] === t.nodes[3]],
    [true, true, true]);
  assert.deepEqual(t.nodes[1], op('a2', 'use', [w('a1.1')]));
  // In a list, inside a group's operation.
  const b = good(refer(t, 'a4.1', 'a1.7'));
  assert.deepEqual(b.nodes[3], op('a5', 'use', [l(w('a1.2'), w('a1.7'))]));
  const c = good(refer(t, 'a2.1', 'a1.9'));
  assert.deepEqual(c.nodes[2], grp('g1', 'g', [op('a3', 'use', [w('a1.9')]), op('a4', 'make')]));
  // Whole names only: a word containing it, a string of it, untouched; a pair's value and a list in a list written.
  const d = tree([op('a1', 'make'), op('a6', 'use', [w('a1.10'), s('a1.1'), w('a1.1')],
    [['k', w('a1.1')], ['m', l(l(w('a1.1'), w('x')))], ['n', s('a1.1')]])], 100,
  [{ suppressed: false, type: 'look', args: [w('a1.1')], named: [] }]);
  const e = good(refer(d, 'a1.1', 'a1.2'));
  assert.deepEqual(e.nodes[1], op('a6', 'use', [w('a1.10'), s('a1.1'), w('a1.2')],
    [['k', w('a1.2')], ['m', l(l(w('a1.2'), w('x')))], ['n', s('a1.1')]]));
  // Records are the host's: untouched.
  assert.equal(e.records, d.records);
  // Nothing naming it, or the same name: the tree itself.
  assert.equal(refer(t, 'a1.5', 'a1.6'), t);
  assert.equal(refer(t, 'a1.1', 'a1.1'), t);
});

test('refer: refused where either isn\'t a name, or an operation rewritten would stand before the maker', () => {
  const t = chain();
  refused(refer(t, 'x', 'a1.1'), 'optree.notName', { at: 'from', text: 'x' });
  refused(refer(t, 'a1.1', 'a1.0'), 'optree.notName', { at: 'to', text: 'a1.0' });
  refused(refer(t, 'a1.1', 'A1.2'), 'optree.notName', { at: 'to', text: 'A1.2' });
  refused(refer(t, 'a1', 'a1.2'), 'optree.notName', { at: 'from', text: 'a1' });
  // a2 names a1.1; a4, after it, makes the new name.
  refused(refer(t, 'a1.1', 'a4.1'), 'optree.needs', { operation: 'a2', needs: 'a4' });
  // The maker itself holds the name too (so it would name what it makes), and a2, before it, as well: refused,
  // though both are rewritten.
  const both = tree([op('a1', 'make'), op('a2', 'use', [w('a1.1')]), op('a3', 'make', [w('a1.1')])]);
  refused(refer(both, 'a1.1', 'a3.1'), 'optree.needs', { operation: 'a2', needs: 'a3' });
  const self = tree([op('a1', 'make'), op('a3', 'make', [w('a1.1')])]);
  refused(refer(self, 'a1.1', 'a3.1'), 'optree.needs', { operation: 'a3', needs: 'a3' });
  // After the maker: taken. No operation makes it: taken (unresolved when run, as change allows).
  const after = tree([op('a1', 'make'), op('a3', 'make'), op('a2', 'use', [w('a1.1')])]);
  assert.deepEqual(good(refer(after, 'a1.1', 'a3.2')).nodes[2], op('a2', 'use', [w('a3.2')]));
  assert.deepEqual(good(refer(t, 'a1.1', 'a99.1')).nodes[1], op('a2', 'use', [w('a99.1')]));
});

test('fresh ids, group and ungroup', () => {
  const t = tree([op('a1', 'x'), op('a2', 'x'), BAR, op('a3', 'x'), grp('g1', 'g', [op('a4', 'x'), op('a5', 'x')],
    true), op('a6', 'x')], 20);
  assert.deepEqual(fresh(t, 'operation'), { optree: { ...t, nextId: 21 }, id: 'a20' });
  assert.equal(fresh(t, 'group').id, 'g20');
  const g = good(group(t, ['a3', 'a2'], 'two'));
  assert.equal(g.id, 'g20');
  assert.equal(g.optree.nextId, 21);
  assert.deepEqual(g.optree.nodes.slice(0, 3), [op('a1', 'x'), grp('g20', 'two', [op('a2', 'x'), BAR, op('a3', 'x')]),
    t.nodes[4]]);
  assert.deepEqual(good(group(t, ['a5'], 'in')).optree.nodes[4], grp('g1', 'g', [op('a4', 'x'),
    grp('g20', 'in', [op('a5', 'x')])], true));
  refused(group(t, ['a1', 'a3'], 'gap'), 'optree.notNeighbours', { ids: ['a1', 'a3'] });
  refused(group(t, ['a3', 'a4'], 'two parents'), 'optree.notNeighbours');
  refused(group(t, ['a1', 'a5'], 'two parents, the slots of two neighbours'), 'optree.notNeighbours');
  refused(group(t, ['a1', 'a1'], 'twice'), 'optree.notNeighbours');
  refused(group(t, [], 'none'), 'optree.notNeighbours');
  refused(group(t, ['a1', 'zz'], 'x'), 'optree.unknownNode', { id: 'zz' });
  const u = good(ungroup(t, 'g1'));
  assert.deepEqual(u.nodes.slice(4), [op('a4', 'x', [], [], true), op('a5', 'x', [], [], true), op('a6', 'x')]);
  assert.deepEqual(good(ungroup(g.optree, 'g20')).nodes, t.nodes);
  refused(ungroup(t, 'a1'), 'optree.unknownNode');
});

test('copies: new ids, names among the copies following, names outside kept, no bar', () => {
  const t = tree([op('a1', 'make'), grp('g1', 'g', [op('a2', 'make', [w('a1.1')]), BAR,
    op('a3', 'use', [l(w('a2.1'), w('a1.2'))], [['k', w('a2.7')], ['s', s('a2.1')]])])], 10);
  const c = copies(t, [t.nodes[1]!]);
  assert.equal(c.optree.nextId, 13);
  assert.deepEqual(c.nodes, [grp('g10', 'g', [op('a11', 'make', [w('a1.1')]),
    op('a12', 'use', [l(w('a11.1'), w('a1.2'))], [['k', w('a11.7')], ['s', s('a2.1')]])])]);
  const pasted = good(insert(c.optree, c.nodes, { index: 2 }));
  assert.equal(order(pasted), 'a1 a2 a3 a11 a12');
  refused(insert(c.optree, c.nodes, { index: 0 }), 'optree.needs', { operation: 'a11', needs: 'a1' });
  assert.deepEqual(parseOptree(printOptree(pasted)), { optree: pasted, problems: [] });
});

test('edits leave the tree given as it was', () => {
  const t = chain(), before = printOptree(t);
  good(move(t, 'a4', { index: 0 }));
  good(remove(t, 'g1'));
  good(group(t, ['a1', 'a2'], 'x'));
  good(ungroup(t, 'g1'));
  good(moveBar(t, { index: 1 }));
  copies(t, t.nodes);
  assert.equal(printOptree(t), before);
});

test('random trees print and read back the same', () => {
  let seed = 12345;
  const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const text = (): string => Array.from({ length: rnd(6) }, () => 'ab "\\\n\t\u00e9\u4e2d #()=-'[rnd(17)]).join('');
  const value = (depth: number): Value => {
    const k = rnd(depth > 2 ? 3 : 4);
    if (k === 0) return num((rnd(2000) - 1000) / [1, 3, 1000][rnd(3)]!);
    if (k === 1) return s(text());
    if (k === 2) return w(['a1.5', 'root', 'x-y_z', 'a/b:2', '+3'][rnd(5)]!);
    return l(...Array.from({ length: rnd(4) }, () => value(depth + 1)));
  };
  for (let round = 0; round < 200; round++) {
    let id = 0, bar = false;
    const nodes = (depth: number): Node[] => Array.from({ length: rnd(5) }, (): Node => {
      const k = rnd(8);
      if (k === 0 && !bar) { bar = true; return BAR; }
      if (k < 3 && depth < 4) return grp(`g${++id}`, text(), nodes(depth + 1), rnd(4) === 0);
      return op(`a${++id}`, ['move', 'import', 'x1'][rnd(3)]!, Array.from({ length: rnd(3) }, () => value(0)),
        Array.from({ length: rnd(3) }, (_, i): [string, Value] => [`k${i}`, value(0)]), rnd(4) === 0);
    });
    const top = nodes(0);
    const t: Optree = { version: 1, nextId: id + 1 + rnd(3), nodes: top, records: Array.from({ length: rnd(3) },
      (): Statement => ({ suppressed: false, type: 'appearance', args: [value(0)], named: [['k', value(0)]] })) };
    const printed = printOptree(t);
    assert.ok(/^[\x20-\x7e\n]*$/.test(printed), 'not ASCII');
    const back = parseOptree(printed);
    assert.deepEqual(back.problems, []);
    assert.deepEqual(back.optree, t);
    assert.equal(printOptree(back.optree), printed);
  }
});

test('order rules: only the operations placed are judged', () => {
  const t = tree([op('a2', 'use', [w('a1.1')]), op('a1', 'make'), op('a3', 'make')]);
  assert.equal(orderProblem(t, new Set(['a3'])), undefined);
  assert.equal(orderProblem(t, new Set()), undefined);
  refused(orderProblem(t, new Set(['a2'])), 'optree.needs', { operation: 'a2', needs: 'a1' });
  refused(orderProblem(t, new Set(['a1'])), 'optree.neededBy', { operation: 'a1', neededBy: 'a2' });
  assert.equal(orderProblem(t, new Set(['a1', 'a2'])), undefined);
});
