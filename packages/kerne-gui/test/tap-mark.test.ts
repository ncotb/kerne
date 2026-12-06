import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOUBLE_TAP_RANGE, TAP_MARK_MS, TAP_MARK_RANGE, tapSettings } from '../src/tap-mark.ts';

test("taps' settings: the defaults, waiting off in pages for checks; what's remembered, each part checked alone",
  () => {
  assert.deepEqual(tapSettings(null, ''), { marks: true, markMs: TAP_MARK_MS, wait: true, limitMs: 400 });
  assert.deepEqual(tapSettings(null, '?check&url=x', 350), { marks: true, markMs: TAP_MARK_MS, wait: false,
    limitMs: 350 });
  assert.equal(tapSettings(null, '?checked').wait, true);
  const all = { marks: false, markMs: 1200, wait: false, limitMs: 600 };
  assert.deepEqual(tapSettings(JSON.stringify(all), ''), all);
  // A remembered choice wins over the page's default.
  assert.equal(tapSettings('{"wait":true}', '?check').wait, true);
  // Malformed or out of range, that part's default; the rest kept.
  assert.deepEqual(tapSettings('{"marks":"no","markMs":50,"wait":1,"limitMs":600}', ''),
    { marks: true, markMs: TAP_MARK_MS, wait: true, limitMs: 600 });
  for (const [k, lo, hi] of [['markMs', ...TAP_MARK_RANGE], ['limitMs', ...DOUBLE_TAP_RANGE]] as const) {
    assert.equal(tapSettings(JSON.stringify({ [k]: lo }), '')[k], lo, `${k} ${lo}`);
    assert.equal(tapSettings(JSON.stringify({ [k]: hi }), '')[k], hi, `${k} ${hi}`);
    for (const bad of [lo - 1, hi + 1, null, '500', Infinity]) {
      assert.notEqual(tapSettings(JSON.stringify({ [k]: bad }), '')[k], bad, `${k} ${bad}`);
    }
  }
  for (const s of ['not json', '[1]', 'null', '7', '"x"']) {
    assert.deepEqual(tapSettings(s, ''), { marks: true, markMs: TAP_MARK_MS, wait: true, limitMs: 400 }, s);
  }
});
