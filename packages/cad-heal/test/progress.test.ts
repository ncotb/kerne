import assert from 'node:assert/strict';
import test from 'node:test';
import { type HealProgress, healProgressWords, healSceneProgressWords } from '../src/index.ts';

// The builders' own test: the only place their words are pinned.
test('healProgressWords: each kind of progress in words', () => {
  const words: [HealProgress, string][] = [
    [{ fix: 'strayPole' }, 'strayPole'],
    [{ fix: 'orientShells' }, 'orientShells'],
    [{ fix: 'loopSense', stage: 'faceBounds', flagged: false }, 'loopSense: face bounds'],
    [{ fix: 'loopSense', stage: 'faceBounds', flagged: true }, 'loopSense: face bounds (the faces flagged)'],
    [{ fix: 'orientShells', stage: 'faces' }, 'orientShells: faces'],
    [{ fix: 'orientShells', stage: 'faces', done: 3, total: 8 }, 'orientShells: faces, 3 of 8 measured'],
    [{ fix: 'orientShells', stage: 'shells' }, 'orientShells: shells'],
    [{ fix: 'orientShells', stage: 'shells', done: 0 }, 'orientShells: shells, 0 faces\' measures asked'],
    [{ stage: 'curves', done: 200, total: 960, face: 7, coedge: 1234, edge: 56 },
      'curves: coedge 200 of 960 (face 7, coedge #1234 (edge #56))'],
    [{ stage: 'ranges' }, 'ranges and vertexTolerance'],
    [{ stage: 'judging' }, 'judging measures'],
    [{ stage: 'judging', done: 4, total: 6 }, 'judging measures: 4 of 6 faces'],
    [{ stage: 'finishing' }, 'the healed model and its analysis']];
  for (const [p, w] of words) assert.equal(healProgressWords(p), w);
});

test('healSceneProgressWords: the part, then where healing is in it', () => {
  assert.equal(healSceneProgressWords({ part: 3, parts: 12 }), 'part 3 of 12');
  assert.equal(healSceneProgressWords({ part: 3, parts: 12, at: { fix: 'orientShells', stage: 'faces' } }),
    'part 3 of 12: orientShells: faces');
});
