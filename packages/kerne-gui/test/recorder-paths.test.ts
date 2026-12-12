import assert from 'node:assert/strict';
import { test } from 'node:test';
import { legacyPath, legacyValue, MESH_AGAIN } from '../src/recorder.ts';

test("older recordings' control paths: where each control is now", () => {
  const cases: [string, string][] = [
    // Into Settings, at its top.
    ['File/Theme', 'Settings/Theme'], ['File/Device', 'Settings/Device'], ['B-Rep Meshing/Device', 'Settings/Device'],
    // Into Settings' Interaction, from elsewhere and from Settings' top.
    ['View/Axes', 'Settings/Interaction/Axes'], ['View/Cube', 'Settings/Interaction/Cube'],
    ['View/Look and fit', 'Settings/Interaction/Look and fit'], ['View/Tap marks', 'Settings/Interaction/Tap marks'],
    ['View/Tap mark ms', 'Settings/Interaction/Tap mark ms'],
    ['Selection/Wait for double tap', 'Settings/Interaction/Wait for double tap'],
    ['Selection/Limit ms', 'Settings/Interaction/Limit ms'],
    ['Selection/Selected details', 'Settings/Interaction/Selected details'],
    ['Selection/Details', 'Settings/Interaction/Selected details'],
    ['Settings/Touch behaviours', 'Settings/Interaction/Touch behaviours'],
    ['Settings/Shortcut hints', 'Settings/Interaction/Shortcut hints'],
    ['Settings/Selected details', 'Settings/Interaction/Selected details'],
    ['Settings/Confirm before leaving', 'Settings/Interaction/Confirm before leaving'],
    ['Settings/Axes', 'Settings/Interaction/Axes'], ['Settings/Limit ms', 'Settings/Interaction/Limit ms'],
    // Into Lighting.
    ['Rendering/Antialiasing (SMAA)', 'Settings/Lighting/Antialiasing (SMAA)'],
    ['Settings/Antialiasing (SMAA)', 'Settings/Lighting/Antialiasing (SMAA)'],
    // Into its folders.
    ['Section/Caps on closed parts', 'Settings/Section/Caps on closed parts'],
    ['Section/Cap style', 'Settings/Section/Cap style'],
    ['Section/Hatch width (pixels)', 'Settings/Section/Hatch width (pixels)'],
    ['Rendering/Appearances/Edge lines', 'Settings/Appearances/Edge lines'],
    ['Rendering/Edge lines', 'Settings/Appearances/Edge lines'],
    ['Rendering/Lighting/Headlight', 'Settings/Lighting/Headlight'],
    ['Rendering/Headlight', 'Settings/Lighting/Headlight'],
    ['Rendering/Ambient Occlusion/AO quality', 'Settings/Lighting/AO quality'],
    ['Rendering/AO quality', 'Settings/Lighting/AO quality'],
    ['Settings/Ambient Occlusion/AO radius (pixels)', 'Settings/Lighting/AO radius (pixels)'],
    ['B-Rep Meshing/Profile', 'Settings/B-Rep Meshing/Profile'],
    ['B-Rep Meshing/Angle (degrees)', 'Settings/B-Rep Meshing/Surface angle (degrees)'],
    ['B-Rep Meshing/Healing fixes/strayPole', 'Settings/B-Rep Healing/Healing fixes/strayPole'],
    ['Settings/B-Rep Meshing/Healing fixes/Fit (mm)', 'Settings/B-Rep Healing/Healing fixes/Fit (mm)'],
    ['Settings/B-Rep Meshing/Heal B-reps', 'Settings/B-Rep Healing/Heal B-reps'],
    ['B-Rep Meshing/tess-kerne/Min angle (degrees)', 'Settings/B-Rep Meshing/Min triangle corner (degrees)'],
    ['Settings/B-Rep Meshing/tess-kerne/Debugging/Keep faces that would fail',
      'Settings/B-Rep Meshing/Keep faces that would fail'],
    // (Reworded, keeping their keys: where they were.)
    ['Settings/Interaction/Limit ms', 'Settings/Interaction/Limit ms'],
    ['Settings/Text encoding (STEP)', 'Settings/Text encoding (STEP)'],
    ['Settings/Lighting/Reset lighting to defaults', 'Settings/Lighting/Reset lighting to defaults'],
    // Elsewhere.
    ['B-Rep Meshing/Mesh again', MESH_AGAIN], ['Tree/Show the tree', 'View/Show the tree'],
    ['Tree/Expand all', 'View/Expand all'], ['Selection/Opacity', 'Selection/Transparency/Opacity'],
    ['Section/Cut along X', 'View/Section/Cut along X'], ['Section/Flip Z', 'View/Section/Flip Z'],
    ['Rendering/Edges', 'View/Render edges'], ['Rendering/Vertices', 'View/Render vertices'],
    ['Rendering/Triangle edges', 'View/Triangle edges'],
    ['Rendering/Mesh edge detection...', 'View/Mesh edge detection...'],
    // Where they were.
    ['View/Section/Cut along X', 'View/Section/Cut along X'], ['View/Render edges', 'View/Render edges'],
    ['File/Export...', 'File/Export...'],
    ['Selection/Pick', 'Selection/Pick'], ['Settings/Theme', 'Settings/Theme'], ['Settings/Layout', 'Settings/Layout'],
    ['Settings/Interaction/Axes', 'Settings/Interaction/Axes'],
  ];
  for (const [old, now] of cases) assert.equal(legacyPath(old), now, old);
});

test('legacyValue: Selected details\' on and off, once a checkbox, as the pulldown takes them; others as they were',
  () => {
  assert.equal(legacyValue('Settings/Interaction/Selected details', true), 'on');
  assert.equal(legacyValue('Settings/Interaction/Selected details', false), 'off');
  assert.equal(legacyValue('Settings/Interaction/Selected details', 'auto'), 'auto');
  assert.equal(legacyValue('View/Render edges', true), true);
});
