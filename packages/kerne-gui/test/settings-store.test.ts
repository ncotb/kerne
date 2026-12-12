import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fits, readSettings, remembered, settingPath, SETTINGS_KEY, writeSettings } from '../src/settings-store.ts';

test('remembered: the control changed, and those remembered before that the change moved; each forgotten at its ' +
  'default; values set otherwise and never remembered left out; paths no control has kept', () => {
  const defaults = new Map<string, unknown>([['Theme', 'auto'], ['Device', 'auto'], ['B-Rep Meshing/Profile', 'medium'],
    ['B-Rep Meshing/Heal B-reps', true], ['Appearances/Edge lines', 'fat'], ['Axes', true]]);
  const now = (o: Record<string, unknown>) => new Map([...defaults, ...Object.entries(o)]);
  // The theme set: only it.
  assert.deepEqual(remembered({}, now({ Theme: 'dark' }), defaults, 'Theme'), { Theme: 'dark' });
  // Set back to its default: forgotten.
  assert.deepEqual(remembered({ Theme: 'dark' }, now({}), defaults, 'Theme'), {});
  // Device set to a tablet, its profile and edge lines following: Device remembered, and the profile remembered before
  // now the tablet's; the edge lines, never remembered, left to follow Device again on the next load.
  assert.deepEqual(remembered({ 'B-Rep Meshing/Profile': 'fine' }, now({ Device: 'tablet',
    'B-Rep Meshing/Profile': 'coarse', 'Appearances/Edge lines': 'thin' }), defaults, 'Device'),
  { Device: 'tablet', 'B-Rep Meshing/Profile': 'coarse' });
  // The address's healing off (not remembered) stays out when another setting changes.
  assert.deepEqual(remembered({}, now({ 'B-Rep Meshing/Heal B-reps': false, Axes: false }), defaults, 'Axes'),
    { Axes: false });
  // A button (no value of its own) moving remembered values back to their defaults: forgotten.
  assert.deepEqual(remembered({ Theme: 'light', 'B-Rep Meshing/Profile': 'fine' }, now({ Theme: 'light' }), defaults,
    'B-Rep Meshing/Defaults'), { Theme: 'light' });
  // Kept: a path no control has (another build's).
  assert.deepEqual(remembered({ 'Old/Thing': 3 }, now({ Axes: false }), defaults, 'Axes'),
    { 'Old/Thing': 3, Axes: false });
});

test('fits: the type of its default, one of its choices, within its range, a colour as #rrggbb', () => {
  assert.equal(fits('dark', { default: 'auto', options: ['auto', 'light', 'dark'] }), true);
  assert.equal(fits('blue', { default: 'auto', options: ['auto', 'light', 'dark'] }), false);
  assert.equal(fits(true, { default: false }), true);
  for (const bad of ['true', 1, null, undefined, {}]) assert.equal(fits(bad, { default: false }), false, String(bad));
  assert.equal(fits(500, { default: 500, min: 100, max: 3000 }), true);
  assert.equal(fits(100, { default: 500, min: 100, max: 3000 }), true);
  for (const bad of [99, 3001, NaN, Infinity, '500']) {
    assert.equal(fits(bad, { default: 500, min: 100, max: 3000 }), false, String(bad));
  }
  assert.equal(fits(0.0001, { default: 0.1 }), true);
  assert.equal(fits('#12abEF', { default: '#ffffff', color: true }), true);
  for (const bad of ['red', '#12345', '#1234567', 0xffffff]) {
    assert.equal(fits(bad, { default: '#ffffff', color: true }), false, String(bad));
  }
});

test('read and write: one key, JSON; nothing remembered removes it; unreadable or malformed reads as nothing', () => {
  const store = new Map<string, string>();
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k) } });
  try {
    assert.deepEqual(readSettings(), {});
    writeSettings({ Theme: 'dark', 'B-Rep Meshing/Profile': 'fine' });
    assert.equal(store.get(SETTINGS_KEY), '{"Theme":"dark","B-Rep Meshing/Profile":"fine"}');
    assert.deepEqual(readSettings(), { Theme: 'dark', 'B-Rep Meshing/Profile': 'fine' });
    // Settings moved since: read at their new paths, one remembered at its new path too winning.
    store.set(SETTINGS_KEY, JSON.stringify({ 'Ambient Occlusion/AO quality': 'Low', 'B-Rep Meshing/Heal B-reps': false,
      'B-Rep Healing/Heal B-reps': true, 'B-Rep Meshing/tess-kerne/Min angle (degrees)': 5, Theme: 'dark' }));
    assert.deepEqual(readSettings(), { 'Lighting/AO quality': 'Low', 'B-Rep Healing/Heal B-reps': true,
      'B-Rep Meshing/Min triangle corner (degrees)': 5, Theme: 'dark' });
    writeSettings({});
    assert.equal(store.has(SETTINGS_KEY), false);
    for (const bad of ['{', 'null', '[1]', '7', '"x"']) {
      store.set(SETTINGS_KEY, bad);
      assert.deepEqual(readSettings(), {}, bad);
    }
  } finally {
    if (old) Object.defineProperty(globalThis, 'localStorage', old);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
  // No storage at all: nothing, and writing throws nothing.
  assert.deepEqual(readSettings(), {});
  writeSettings({ Theme: 'dark' });
});

test('settingPath: a setting moved at its new path; the rest, and paths like a moved one\'s, as they are', () => {
  const cases: [string, string][] = [
    ['Ambient Occlusion/Ambient occlusion', 'Lighting/Ambient occlusion'],
    ['B-Rep Meshing/Heal B-reps', 'B-Rep Healing/Heal B-reps'],
    ['B-Rep Meshing/Healing fixes/strayPole', 'B-Rep Healing/Healing fixes/strayPole'],
    ['B-Rep Meshing/tess-kerne/Min angle (degrees)', 'B-Rep Meshing/Min triangle corner (degrees)'],
    ['B-Rep Meshing/tess-kerne/Debugging/Keep faces that would fail', 'B-Rep Meshing/Keep faces that would fail'],
    ['B-Rep Meshing/Profile', 'B-Rep Meshing/Profile'], ['Lighting/Headlight', 'Lighting/Headlight'],
    ['Touch behaviours', 'Interaction/Touch behaviours'], ['Shortcut hints', 'Interaction/Shortcut hints'],
    ['Selected details', 'Interaction/Selected details'], ['Look and fit', 'Interaction/Look and fit'],
    ['Axes', 'Interaction/Axes'], ['Cube', 'Interaction/Cube'], ['Tap marks', 'Interaction/Tap marks'],
    ['Tap mark ms', 'Interaction/Tap mark ms'], ['Wait for double tap', 'Interaction/Wait for double tap'],
    ['Limit ms', 'Interaction/Limit ms'], ['Confirm before leaving', 'Interaction/Confirm before leaving'],
    ['Antialiasing (SMAA)', 'Lighting/Antialiasing (SMAA)'],
    ['B-Rep Meshing/Heal B-reps again', 'B-Rep Meshing/Heal B-reps again'], ['Interaction/Axes', 'Interaction/Axes'],
    ['Axes again', 'Axes again'], ['Layout', 'Layout'],
    ['Lighting/Antialiasing (SMAA)', 'Lighting/Antialiasing (SMAA)'],
  ];
  for (const [old, now] of cases) assert.equal(settingPath(old), now, old);
});
