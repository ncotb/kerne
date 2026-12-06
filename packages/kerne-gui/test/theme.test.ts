import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hexColour, resolveTheme, VIEW_BACKGROUNDS } from '../src/theme.ts';

test('resolveTheme: auto is the system\'s; light and dark are themselves, whatever the system', () => {
  assert.equal(resolveTheme('auto', true), 'light');
  assert.equal(resolveTheme('auto', false), 'dark');
  for (const system of [true, false]) {
    assert.equal(resolveTheme('light', system), 'light');
    assert.equal(resolveTheme('dark', system), 'dark');
  }
});

test('hexColour: #rrggbb', () => {
  assert.equal(hexColour(0x00ff0a), '#00ff0a');
  assert.equal(hexColour(VIEW_BACKGROUNDS.light), '#ffffff');
});
