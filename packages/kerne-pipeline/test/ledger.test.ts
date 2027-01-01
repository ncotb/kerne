// An import's ledger (ledger.ts): carryIds' report, the anchors of a fragment's nodes, the matching against anchors,
// the anchors a save writes, a key split. Expectations by hand from cad-scene's placedScene, whose ids (giveSceneIds'
// order) are: materials red 1, green 2; layer 3; parts a 4 (STEP #10), b 5; component asm 6 (#20) with its
// placements of a 7 (at x 10) and b 8 (at x 20); component top 9 with its occurrence of asm 10 (#30, at y 5); the
// roots top 11 and asm 12; the root part b 13; nextId 14.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Scene, sceneNodes } from '@ncotb/cad-scene';
import { type Anchor, list, num, parseOptree, str, type Value, word } from '@ncotb/kerne-optree';
import { placedScene } from '../../cad-scene/test/unplaced.ts';
import { anchorsOfFragment, anchorsToSave, carryAnchors, carryIds, type Fragment, splitKey } from '../src/index.ts';

const ids = (s: Scene) => [...sceneNodes(s)].map((n) => n.node.id);
const w = (t: string): Value => word(t);
const ref = (operation: string, number: number) => ({ operation, number });
const renumbered = (scene: Scene): Scene => {
  for (const { node } of sceneNodes(scene)) node.id = 1000 + (node.id ?? 0);
  return scene;
};
const AT20 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 20, 0, 0, 1];

test('carryIds\' ledger: each tier\'s ids ascending, the ids lost; no candidates', () => {
  const next = renumbered(placedScene());
  const r = carryIds(next, placedScene(), true);
  assert.deepEqual(r.ledger, { carried: [{ tier: 'source', numbers: Int32Array.of(4, 6, 10) },
    { tier: 'path', numbers: Int32Array.of(1, 2, 3, 5, 7, 8, 9, 11, 12, 13) }], lost: new Int32Array(0),
  candidateAt: new Int32Array(0), candidates: new Int32Array(0) });
  // b renamed, from other bytes: b and its two placements lost (named by it, placed by it), fresh ids for the new.
  const renamed = renumbered(placedScene());
  renamed.parts[1]!.name = 'bb';
  const r2 = carryIds(renamed, placedScene(), false);
  assert.deepEqual(r2.ledger.carried, [{ tier: 'path', numbers: Int32Array.of(1, 2, 3, 4, 6, 7, 9, 10, 11, 12) }]);
  assert.deepEqual(r2.ledger.lost, Int32Array.of(5, 8, 13));
  assert.deepEqual(ids(renamed), [1, 2, 3, 4, 14, 6, 7, 15, 9, 10, 11, 12, 16]);
});

/** The anchors of asm's placement of b, with what matching it needs: b, asm. */
const bInAsm = (source: boolean): Anchor[] => [
  { names: [ref('a1', 5)], values: [['kind', w('part')], ['name', str('b')]] },
  { names: [ref('a1', 6)], values: [['kind', w('component')], ['name', str('asm')],
    ...(source ? [['format', str('step')], ['entity', num(20)]] as [string, Value][] : [])] },
  { names: [ref('a1', 8)], values: [['kind', w('partRef')], ['name', str('b')], ['parent', w('a1.6')],
    ['target', w('a1.5')], ['t', list(AT20.map(num))]] },
];

test('anchorsOfFragment: the nodes named, their parents and targets with them; by source only where asked', () => {
  assert.deepEqual(anchorsOfFragment('a1', placedScene(), [8, 99], true), bInAsm(true));
  assert.deepEqual(anchorsOfFragment('a1', placedScene(), [8], false), bInAsm(false));
  // A root occurrence: its parent the root; its target top, placed nowhere else needed.
  assert.deepEqual(anchorsOfFragment('a1', placedScene(), [11], false), [
    { names: [ref('a1', 9)], values: [['kind', w('component')], ['name', str('top')]] },
    { names: [ref('a1', 11)], values: [['kind', w('occurrence')], ['name', str('top')], ['parent', w('root')],
      ['target', w('a1.9')], ['t', list([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1].map(num))]] },
  ]);
  assert.deepEqual(anchorsOfFragment('a1', placedScene(), [], true), []);
});

test('carryAnchors: the anchored numbers go to the nodes they describe; the others fresh above them', () => {
  const next = renumbered(placedScene());
  const r = carryAnchors(next, 'a1', bInAsm(true));
  assert.deepEqual(ids(next), [9, 10, 11, 12, 5, 6, 13, 8, 14, 15, 16, 17, 18]);
  assert.equal(next.nextId, 19);
  assert.deepEqual(r.ledger.carried, [{ tier: 'source', numbers: Int32Array.of(6) },
    { tier: 'path', numbers: Int32Array.of(5, 8) }]);
  assert.deepEqual(r.ledger.lost, new Int32Array(0));
  // Without its source: asm by its name.
  const plain = renumbered(placedScene());
  assert.deepEqual(carryAnchors(plain, 'a1', bInAsm(false)).ledger.carried,
    [{ tier: 'path', numbers: Int32Array.of(5, 6, 8) }]);
  // An anchor nothing matches: lost, the fresh numbers above it; another operation's left out.
  const gone = renumbered(placedScene());
  const r3 = carryAnchors(gone, 'a1', [...bInAsm(true), { names: [ref('a1', 40)], values: [['kind', w('part')],
    ['name', str('zz')]] }, { names: [ref('a2', 50)], values: [['kind', w('part')], ['name', str('a')]] }]);
  assert.deepEqual(r3.ledger.lost, Int32Array.of(40));
  assert.equal(ids(gone)[0], 41);
  // Anchored numbers in another order than the nodes': each tier's ascending all the same.
  const swapped = renumbered(placedScene());
  const r7 = carryAnchors(swapped, 'a1', [{ names: [ref('a1', 30)], values: [['kind', w('part')], ['name', str('a')]] },
    { names: [ref('a1', 20)], values: [['kind', w('part')], ['name', str('b')]] }]);
  assert.deepEqual(ids(swapped).slice(3, 5), [30, 20]);
  assert.deepEqual(r7.ledger.carried, [{ tier: 'path', numbers: Int32Array.of(20, 30) }]);
  // A placement whose parent isn't anchored: not matched by where it is.
  const alone = renumbered(placedScene());
  const r4 = carryAnchors(alone, 'a1', [bInAsm(false)[2]!]);
  assert.deepEqual([r4.ledger.carried, r4.ledger.lost], [[], Int32Array.of(8)]);
  // By its transform where its name can't tell: b renamed in the file, its placement in asm still at x 20.
  const moved = renumbered(placedScene());
  moved.components[0]!.parts[1]!.name = 'other';
  const r5 = carryAnchors(moved, 'a1', bInAsm(false));
  assert.deepEqual(r5.ledger.carried, [{ tier: 'path', numbers: Int32Array.of(5, 6) },
    { tier: 'placement', numbers: Int32Array.of(8) }]);
});

test('splitKey: the leading stable names, then the detail', () => {
  assert.deepEqual(splitKey('a1.6/a1.9/faces/face#2'), { names: [ref('a1', 6), ref('a1', 9)],
    detail: 'faces/face#2' });
  assert.deepEqual(splitKey('a1.6/a2.1'), { names: [ref('a1', 6), ref('a2', 1)], detail: '' });
  assert.deepEqual(splitKey('top/asm'), { names: [], detail: 'top/asm' });
});

test('anchorsToSave: what the tree, its records and the keys name, from the latest fragments; the rest kept', () => {
  const tree = parseOptree(['kerne 1 next=5', 'import a1 "f.step"', 'rename a2 a1.5 "x"', 'rename a3 a1.99 "y"',
    'import a4 "g.step"', 'appearance a1.7 hidden', ''].join('\n')).optree;
  const f: Fragment = { scene: placedScene(), partKeys: [], unhealed: [] };
  const fragments = { latest: (op: string) => (op === 'a1' ? f : undefined), latestSource: () => undefined };
  const earlier: Anchor[] = [
    { names: [ref('a1', 99)], values: [['kind', w('part')], ['name', str('gone')]] },
    { names: [ref('a1', 98)], values: [['kind', w('part')], ['name', str('unheld')]] },
    { names: [ref('a1', 5)], values: [['kind', w('part')], ['name', str('stale')]] },
    { names: [ref('a4', 1)], values: [['kind', w('part')], ['name', str('g')]] },
  ];
  const out = anchorsToSave(tree, ['a1.11/a1.10/faces/face#1'], fragments, earlier);
  const names = out.map((a) => `${a.names[0]!.operation}.${a.names[0]!.number}`);
  // a1: b (a2), asm's placement of a (the record) with asm and a, top's root and its occurrence of asm (the key)
  // with top; the lost a1.99 as it was; a4's, no fragment at hand, as it was.
  assert.deepEqual(names, ['a1.4', 'a1.5', 'a1.6', 'a1.7', 'a1.9', 'a1.10', 'a1.11', 'a1.99', 'a4.1']);
  assert.deepEqual(out[1], { names: [ref('a1', 5)], values: [['kind', w('part')], ['name', str('b')]] });
  assert.equal(out[7], earlier[0]);
});
