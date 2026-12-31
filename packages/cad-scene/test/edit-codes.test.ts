// The scene editor's message builders (edit-codes.ts): the only test that pins their words.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coded, DIAGNOSTIC_MESSAGES, EDIT_MESSAGES } from '../src/index.ts';

test('the editor\'s codes: each builder\'s message from its data, in the one table', () => {
  const words: [ReturnType<typeof coded>, string][] = [
    [coded('error', 'edit.notFound', { id: 7 }), 'no node 7 to edit'],
    [coded('error', 'edit.wrongKind', { id: 4, kind: 'part', wanted: ['component', 'occurrence'] }),
      'node 4 is a part, not a component or occurrence'],
    [coded('error', 'edit.cycle', { component: 3, under: 5 }),
      'component 3 under node 5: a component containing itself'],
    [coded('error', 'edit.notRigid', { transform: [2] }), 'a placement that isn\'t a rotation and a translation'],
    [coded('error', 'edit.notStretch', { stretch: [1] }),
      'a stretch that isn\'t an invertible linear map without translation'],
  ];
  for (const [d, message] of words) assert.equal(d.message, message, d.code);
  assert.deepEqual(Object.keys(EDIT_MESSAGES).sort(), words.map(([d]) => d.code).sort());
  for (const k of Object.keys(EDIT_MESSAGES)) assert.ok(Object.hasOwn(DIAGNOSTIC_MESSAGES, k), k);
});
