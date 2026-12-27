import assert from 'node:assert/strict';
import { test } from 'node:test';
import { identity } from '@ncotb/cad-scene';
import { hiddenPlacements } from '../src/hidden.ts';
import { scene, translation } from './fixtures.ts';

test('hiddenPlacements: the parts below a hidden occurrence, by their tree paths', () => {
  // (asm's third child, `hidden`, is hidden by an override: both its parts, the plate and the wire.)
  assert.deepEqual(hiddenPlacements(scene()), [['asm/hidden/plate', { hidden: true }],
    ['asm/hidden/wire', { hidden: true }]]);
});

test('hiddenPlacements: same-named siblings by :k, a hidden part reference, a root part, nothing hidden', () => {
  const s = scene();
  const asm = s.components[0]!;
  // Two more children named `left` (the second and third of that name), the third of them hidden; the sub's wire
  // reference hidden in every placement; a root part, hidden.
  asm.children.push({ component: 1, transform: translation(400, 0, 0), sources: [], properties: {}, name: 'left' },
    { component: 1, transform: translation(500, 0, 0), sources: [], properties: {}, name: 'left' });
  s.overrides = [{ path: [0, 4], visible: false, sources: [] }];
  s.components[1]!.parts[1]!.visible = false;
  s.rootParts = [{ part: 0, transform: identity(), visible: false }];
  const got = hiddenPlacements(s).map(([p]) => p).sort();
  assert.deepEqual(got, ['asm/hidden/wire', 'asm/left/wire', 'asm/left:2/wire', 'asm/left:3/plate',
    'asm/left:3/wire', 'asm/sub/wire', 'plate'].sort());
  const plain = scene();
  plain.overrides = [];
  assert.deepEqual(hiddenPlacements(plain), []);
});
