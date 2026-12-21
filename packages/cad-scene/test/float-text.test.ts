import assert from 'node:assert/strict';
import { test } from 'node:test';
import { float32Text, numberText } from '../src/index.ts';

test('float32Text: the shortest decimal that reads back as the same float32', () => {
  assert.equal(float32Text(Math.fround(0.1)), '0.1');
  assert.equal(float32Text(Math.fround(1 / 3)), '0.33333334');
  assert.equal(float32Text(Math.fround(-1e-7)), '-1e-7');
  assert.equal(float32Text(16777216), '16777216');
  const a = new Float32Array(1000);
  for (let i = 0; i < a.length; i++) a[i] = Math.fround(Math.sin(i) * 10 ** ((i % 13) - 6));
  for (const x of a) {
    const s = float32Text(x);
    assert.equal(Math.fround(Number(s)), x);
    // The shortest: one digit fewer doesn't read back.
    const digits = s.replace(/^-|e.*$|\./g, '').replace(/^0+/, '').replace(/0+$/, '').length;
    if (digits > 1) assert.notEqual(Math.fround(Number(x.toPrecision(digits - 1))), x, s);
  }
});

test('numberText: a decimal number in a range of bytes, else NaN', () => {
  const b = (s: string) => new TextEncoder().encode(s);
  const n = (s: string) => numberText(b(s), 0, s.length);
  assert.deepEqual(['1', '-2.5', '+.5', '3.', '1e3', '-1.5E-2', '0'].map(n), [1, -2.5, 0.5, 3, 1000, -0.015, 0]);
  for (const bad of ['', 'x', '1.2.3', '1e', 'e5', '--1', '1 2', '0x10', 'Infinity', 'NaN', '.', '-']) {
    assert.ok(Number.isNaN(n(bad)), bad);
  }
  assert.ok(Number.isNaN(n('1'.repeat(65))));
  assert.equal(n('1'.repeat(64)), Number('1'.repeat(64)));
  // A range within a longer text.
  assert.equal(numberText(b('v 12.5 7'), 2, 6), 12.5);
});
