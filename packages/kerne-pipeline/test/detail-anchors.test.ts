// Detail anchors' values (detail-anchors.ts): the evidence written into an anchor and read back through the text as
// it was, each value's kind checked, a bad one named by its key.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DetailEvidence } from '@ncotb/cad-scene';
import { anchorOf, anchorRecord, parseLine, printStatement, type Statement } from '@ncotb/kerne-optree/text';
import { detailEvidenceOf, evidenceAnchor, readEvidence } from '../src/detail-anchors.ts';

const FACE: DetailEvidence = { detail: 'faces/face#12', tol: 1e-6, pid: 'p "1"', surf: 'plane', sh: 'ab01',
  sv: -0.5, nv: 17, ne: 17, vs: [0.1, 0.2, 1 / 3, 1e21, -2, 5e-324], in: [1, 2, 3], nf: [0, 0, 1] };
const EDGE: DetailEvidence = { detail: 'edges/edge#3', tol: 0.01, crv: 'circle', ends: [1, 0, 0], mid: [-1, 0, 0],
  fs: ['faces/face#1', 'faces/face#2'] };
const MESH: DetailEvidence = { detail: 'faces/face#5', tol: 0, ch: 'ff', kept: true };
const ITEM: DetailEvidence = { detail: 'edges/curve#4', tol: 0.001, crv: 'bspline', ends: [0, 0, 0, 1, 1, 1],
  mid: [0.5, 0.5, 0.5], item: true };

/** An anchor through its line: printed, parsed, read. */
function throughText(s: Statement) {
  const parsed = parseLine(printStatement(s), 1);
  assert.ok(parsed && !('code' in parsed), JSON.stringify(parsed));
  const a = anchorOf(parsed as Statement, 1);
  assert.ok(!('code' in a), JSON.stringify(a));
  return a as Exclude<typeof a, { code: string }>;
}

test('evidence through an anchor\'s line read back as it was: every value, numbers to their last bit', () => {
  const names = [{ operation: 'a1', number: 6 }, { operation: 'a1', number: 9 }];
  for (const e of [FACE, EDGE, MESH, ITEM]) {
    const a = throughText(anchorRecord(evidenceAnchor(names, e)));
    assert.deepEqual(a.names, names);
    assert.equal(a.at, e.detail);
    assert.deepEqual(readEvidence(a), e);
  }
});

test('a value missing or not of its kind: the anchor bad, named by its first such key; others left alone', () => {
  const names = [{ operation: 'a1', number: 9 }];
  const good = evidenceAnchor(names, FACE);
  const swap = (key: string, text: string) => {
    const value = new RegExp(` ${key}=(\\([^)]*\\)|"(?:[^"\\\\]|\\\\.)*"|\\S+)`);
    const line = printStatement(anchorRecord(good)).replace(value, ` ${key}=${text}`);
    return readEvidence(throughText(parseLine(line, 1) as Statement));
  };
  assert.deepEqual(swap('tol', '"x"'), { bad: 'tol' });
  assert.deepEqual(swap('pid', 'word'), { bad: 'pid' });
  assert.deepEqual(swap('surf', '"plane"'), { bad: 'surf' });
  assert.deepEqual(swap('nv', 'many'), { bad: 'nv' });
  assert.deepEqual(swap('vs', '(1 2)'), { bad: 'vs' });
  assert.deepEqual(swap('in', '(1 2 x)'), { bad: 'in' });
  assert.deepEqual(swap('nf', '1'), { bad: 'nf' });
  assert.deepEqual(readEvidence({ names, at: 'faces/face#1', values: [] }), { bad: 'tol' });
  assert.deepEqual(readEvidence({ names, at: 'e', values: [['tol', { kind: 'word', text: '1' }],
    ['fs', { kind: 'list', items: [{ kind: 'word', text: 'f' }] }]] }), { bad: 'fs' });
  assert.deepEqual(readEvidence({ names, at: 'e', values: [['tol', { kind: 'word', text: '1' }],
    ['kept', { kind: 'word', text: 'no' }]] }), { bad: 'kept' });
  // A key it doesn't know is passed over.
  assert.deepEqual(readEvidence({ names, at: 'e', values: [['tol', { kind: 'word', text: '1' }],
    ['later', { kind: 'word', text: 'x' }]] }), { detail: 'e', tol: 1 });
});

test('an import\'s detail anchors by part, in order; node anchors, other imports\' and bad ones apart', () => {
  const a19 = [{ operation: 'a1', number: 9 }], a18 = [{ operation: 'a1', number: 6 }, { operation: 'a1', number: 8 }];
  const anchors = [
    { names: a19, values: [] },
    evidenceAnchor(a19, FACE), evidenceAnchor(a18, EDGE), evidenceAnchor(a19, MESH),
    evidenceAnchor([{ operation: 'a2', number: 9 }], ITEM),
    { names: a19, at: 'faces/face#7', values: [] },
  ];
  const { evidence, bad } = detailEvidenceOf('a1', anchors);
  assert.deepEqual([...evidence], [['a1.9', [FACE, MESH]], ['a1.8', [EDGE]]]);
  assert.deepEqual(bad, [{ part: 'a1.9', detail: 'faces/face#7', key: 'tol' }]);
});
