import assert from 'node:assert/strict';
import test from 'node:test';
import { init, ORACLE_WHY_WORDS, type OracleWhy, shellVolumeWhyWords, WHYS } from '../src/index.ts';

test('WHYS: the module\'s numbering of oracle.h\'s Why, name for name, every one', async () => {
  const x = (await init()).exports as unknown as { _co_why_name(k: number): number; UTF8ToString(p: number): string };
  const names: string[] = [];
  for (let k = 0; ; k++) {
    const name = x.UTF8ToString(x._co_why_name(k));
    if (!name) break;
    names.push(name);
  }
  assert.deepEqual(names, [...WHYS]);
});

// The words, pinned (nothing reads them back).
test('ORACLE_WHY_WORDS and shellVolumeWhyWords: each kind\'s words', () => {
  assert.equal(ORACLE_WHY_WORDS.noPcurve, 'a coedge without a p-curve');
  assert.equal(ORACLE_WHY_WORDS.boundaryError, 'the boundary\'s error past the limit');
  assert.equal(ORACLE_WHY_WORDS.winds, 'a loop winds a period the method has no term for');
  assert.equal(ORACLE_WHY_WORDS.bothSidesSame, 'the points off both sides of the face on the same side of the shell');
  assert.equal(ORACLE_WHY_WORDS.notMeasured, 'not measured');
  assert.equal(ORACLE_WHY_WORDS.noClassification, 'no point classification');
  assert.equal(ORACLE_WHY_WORDS.noFaceWithLoops, 'no face with loops');
  // Every module kind but none has words, and none is empty.
  for (const w of WHYS.slice(1) as OracleWhy[]) assert.ok(ORACLE_WHY_WORDS[w], w);
  assert.equal(shellVolumeWhyWords({ kind: 'notClosed' }), 'the shell isn\'t closed');
  assert.equal(shellVolumeWhyWords({ kind: 'areaUntrusted', face: 3 }), 'face row 3\'s area isn\'t trusted');
  assert.equal(shellVolumeWhyWords({ kind: 'momentsFailed', face: 4 }), 'face row 4\'s moments failed');
  assert.equal(shellVolumeWhyWords({ kind: 'signUnsure', margin: 10 }), '|V| within 10 x its error');
});
