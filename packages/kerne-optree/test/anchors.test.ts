// Anchor records: read, refused where malformed, written in one order, dropped with their maker, handed to it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { giveSceneIds, type Scene } from '@ncotb/cad-scene';
import { type Anchor, anchorsOf, Executor, parseOptree, PROBLEM_MESSAGES, printOptree, problem, remove,
  withAnchors } from '../src/index.ts';
import type { Optree, Value } from '../src/index.ts';

const w = (text: string): Value => ({ kind: 'word', text });
const s = (text: string): Value => ({ kind: 'string', text });

const TEXT = `kerne 1 next=3
import a1 "f.step"
component a2 "c"
appearance a1.5 hidden
anchor a1.57 kind=part name="bolt"
anchor (a1.3 a2.1) at="faces/face#12" surface=plane
`;

function parsed(text: string): Optree {
  const r = parseOptree(text);
  assert.deepEqual(r.problems, []);
  return r.optree;
}

test('anchors read: a node\'s, and one below a part by its path and at; the text written back as it was', () => {
  const t = parsed(TEXT);
  assert.deepEqual(anchorsOf(t), [
    { names: [{ operation: 'a1', number: 57 }], values: [['kind', w('part')], ['name', s('bolt')]] },
    { names: [{ operation: 'a1', number: 3 }, { operation: 'a2', number: 1 }], at: 'faces/face#12',
      values: [['surface', w('plane')]] },
  ] satisfies Anchor[]);
  assert.equal(printOptree(t), TEXT);
});

test('a malformed anchor is a problem with its line and fault', () => {
  const faults = (line: string) => parseOptree(`kerne 1\n${line}\n`).problems;
  const bad = (fault: 'name' | 'at') => [problem('optree.badAnchor', { line: 2, fault })];
  assert.deepEqual(faults('anchor'), bad('name'));
  assert.deepEqual(faults('anchor x'), bad('name'));
  assert.deepEqual(faults('anchor "a1.2"'), bad('name'));
  assert.deepEqual(faults('anchor a1.2 a1.3'), bad('name'));
  assert.deepEqual(faults('anchor ()'), bad('name'));
  assert.deepEqual(faults('anchor (a1.2 x) at="f"'), bad('name'));
  assert.deepEqual(faults('-anchor a1.2'), bad('name'));
  assert.deepEqual(faults('anchor a1.2 at="f"'), bad('at'));
  assert.deepEqual(faults('anchor (a1.2) k=1'), bad('at'));
  assert.deepEqual(faults('anchor (a1.2) at=f'), bad('at'));
  assert.deepEqual(faults('anchor (a1.2) at="f"'), []);
  assert.deepEqual(parseOptree('kerne 1\ngroup g1 "g"\nanchor a1.1\nend\n').problems,
    [problem('optree.notAtTop', { line: 3, type: 'anchor' })]);
  assert.equal(PROBLEM_MESSAGES['optree.badAnchor']({ line: 4, fault: 'at' }),
    'line 4: an anchor needs at="..." after a list of names, and only there');
  assert.equal(PROBLEM_MESSAGES['optree.badAnchor']({ line: 4, fault: 'name' }), 'line 4: an anchor names no name');
});

test('withAnchors: the tree\'s anchors replaced, after the other records, in one order, each once', () => {
  const t = parsed(TEXT);
  const a = (n: number, v: string): Anchor => ({ names: [{ operation: 'a1', number: n }], values: [['k', w(v)]] });
  const below: Anchor = { names: [{ operation: 'a2', number: 1 }], at: 'edges/edge#2', values: [] };
  const out = withAnchors(t, [a(9, 'y'), below, a(10, 'x'), a(9, 'y')]);
  assert.equal(printOptree(out), `kerne 1 next=3
import a1 "f.step"
component a2 "c"
appearance a1.5 hidden
anchor (a2.1) at="edges/edge#2"
anchor a1.10 k=x
anchor a1.9 k=y
`);
  assert.equal(printOptree(withAnchors(t, [a(10, 'x'), below, a(9, 'y')])), printOptree(out));
  assert.equal(anchorsOf(withAnchors(t, [])).length, 0);
  assert.equal(t.records.length, 3);
});

test('an operation removed takes the anchors naming what it makes', () => {
  const t = remove(parsed(TEXT), 'a2') as Optree;
  assert.deepEqual(anchorsOf(t).map((x) => x.names[0]!.number), [57]);
  assert.deepEqual(anchorsOf(remove(parsed(TEXT), 'a1') as Optree), []);
});

test('a runner is handed the anchors whose last name is its operation\'s', () => {
  const seen: { [id: string]: string[] } = {};
  const empty = (): Scene => {
    const sc: Scene = { unit: 'millimetre', components: [], roots: [], parts: [], materials: [], layers: [],
      overrides: [], properties: {}, diagnostics: [] };
    giveSceneIds(sc);
    return sc;
  };
  const e = new Executor({ runners: {
    import: (op, c) => {
      seen[op.id] = c.anchors.map((x) => `${x.names.map((n) => `${n.operation}.${n.number}`).join(' ')}@${x.at}`);
      return c.graft(empty(), 'root', { t: [0, 0, 0] });
    },
  } });
  e.run(parsed(`kerne 1 next=4
import a1 "f"
import a2 "g"
import a3 "h"
anchor a1.4
anchor (a1.3 a2.1) at="faces/face#1"
anchor a2.7
anchor a1.2
`));
  assert.deepEqual(seen, { a1: ['a1.4@undefined', 'a1.2@undefined'],
    a2: ['a1.3 a2.1@faces/face#1', 'a2.7@undefined'], a3: [] });
});
