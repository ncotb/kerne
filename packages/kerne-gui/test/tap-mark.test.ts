import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TAP_MARK_MS, tapDefaults } from '../src/tap-mark.ts';

test("taps' defaults: waiting off in pages for checks", () => {
  assert.deepEqual(tapDefaults(''), { marks: true, markMs: TAP_MARK_MS, wait: true, limitMs: 400 });
  assert.deepEqual(tapDefaults('?check&url=x', 350), { marks: true, markMs: TAP_MARK_MS, wait: false, limitMs: 350 });
  assert.equal(tapDefaults('?checked').wait, true);
});
