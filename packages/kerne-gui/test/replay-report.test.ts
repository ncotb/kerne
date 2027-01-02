import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RecordedEvent } from '../src/recorder.ts';
import { type Divergence, divergenceText, isStep, replayed } from '../src/replay-report.ts';

test('replayed: steps, not events', () => {
  assert.equal(replayed({ steps: 342, applied: 342 }), 'replayed all 342 steps');
  assert.equal(replayed({ steps: 5, applied: 4 }), 'replayed 4 of 5 steps');
  assert.equal(replayed({ steps: 5, applied: 2, aborted: { kind: 'stopped' } }), 'replay stopped after 2 of 5 steps');
});

test('divergences in words: each kind as the notice and kerne-gui replay say it', () => {
  const at = { event: 7, type: 'pick', t: 1200 };
  const camera = { position: [0, 0, 1] as [number, number, number], target: [0, 0, 0] as [number, number, number],
    up: [0, 1, 0] as [number, number, number], height: 2 };
  const said: [Divergence, string][] = [
    [{ kind: 'fileNotGiven', at, name: 'a.stp', size: 12 }, 'event 7 (pick, 1200 ms): a.stp (12 bytes) wasn\'t given'],
    [{ kind: 'noControl', at, path: 'View/Gone' }, 'event 7 (pick, 1200 ms): no control View/Gone'],
    [{ kind: 'noNode', at, path: 'asm/nut' }, 'event 7 (pick, 1200 ms): no node at asm/nut'],
    [{ kind: 'detected', at, now: { outcome: 'detected', parts: 2, segments: 40 }, recorded: { outcome: 'detected',
      parts: 1, segments: 30 } }, 'event 7 (pick, 1200 ms): detected 40 edge segments on 2 parts, recorded detected '
      + '30 edge segments on 1 part'],
    [{ kind: 'detected', at, now: { outcome: 'stopped', parts: 3 }, recorded: { outcome: 'noModel' } },
      'event 7 (pick, 1200 ms): stopped after 3 parts, recorded noModel'],
    [{ kind: 'ran', at, now: ['a1', 'a4'], recorded: [] }, 'event 7 (pick, 1200 ms): failed a1, a4, recorded nothing'],
    [{ kind: 'ran', at, now: [], recorded: ['a2'] }, 'event 7 (pick, 1200 ms): failed nothing, recorded a2'],
    [{ kind: 'viewSize', at, width: 800, height: 600, recordedWidth: 640, recordedHeight: 480 },
      'event 7 (pick, 1200 ms): the view is 800x600, recorded 640x480: the pick is at the recorded pixel'],
    [{ kind: 'picked', at, x: 10, y: 20.25, path: null, recorded: 'asm/nut' },
      'event 7 (pick, 1200 ms): at (10.0, 20.3) picked nothing, recorded asm/nut'],
    [{ kind: 'state', at, problem: { kind: 'noNode', path: 'asm/bolt' } },
      'event 7 (pick, 1200 ms): no node at asm/bolt'],
    [{ kind: 'end', key: 'caps', now: false, recorded: true }, 'the end: caps is false, recorded true'],
    [{ kind: 'endCamera', now: camera, recorded: camera }, `the end: the camera is ${JSON.stringify(camera)}, recorded `
      + JSON.stringify(camera)],
  ];
  for (const [d, words] of said) assert.equal(divergenceText(d), words, JSON.stringify(d));
});

test('isStep: what replay acts on, and what it keeps only for reading', () => {
  const ev = (e: object) => ({ t: 0, ...e }) as RecordedEvent;
  const steps = [{ type: 'load', files: [] }, { type: 'edit', edits: [] }, { type: 'scene', action: 'new' },
    { type: 'control', path: 'View/Zoom selected' },
    { type: 'select', source: 'tree', paths: [] }, { type: 'select', source: 'id', paths: [] },
    { type: 'api', method: 'view', args: [] }, { type: 'camera' }, { type: 'state' },
    { type: 'pick', x: 0, y: 0, add: false, path: null }, { type: 'appearance', path: 'a', override: {} },
    { type: 'detection', detection: { angle: 10, grid: 0.001 } },
    { type: 'exportMeshing', meshing: {} },
    { type: 'detect', detection: { angle: 10, grid: 0.001 }, selectionOnly: false },
    { type: 'select', source: 'list', paths: [] },
    { type: 'select', source: 'double', paths: [] }, { type: 'look', dir: [1, 0, 0], up: [0, 0, 1] },
    // (Settings' Device, and where older recordings had it; a setting of the view's.)
    { type: 'control', path: 'Settings/Device' }, { type: 'control', path: 'File/Device' },
    { type: 'control', path: 'B-Rep Meshing/Device' }, { type: 'control', path: 'Settings/Axes' },
    { type: 'control', path: 'Settings/Interaction/Axes' },
    { type: 'control', path: 'Settings/B-Rep Meshing/Profile' }, { type: 'control', path: 'View/Render edges' },
    { type: 'control', path: 'View/Mesh edge detection...' },
    { type: 'control', path: 'View/Section/Cut along X' }].map(ev);
  const others = [{ type: 'ran', failed: [] }, { type: 'control', path: 'File/Open file...' },
    { type: 'control', path: 'File/Theme' },
    { type: 'control', path: 'File/Devices' }, { type: 'control', path: 'Settings/Theme' },
    { type: 'control', path: 'Settings/Layout' }, { type: 'control', path: 'Settings/Touch behaviours' },
    { type: 'control', path: 'Settings/Shortcut hints' }, { type: 'control', path: 'Settings/Reset to defaults' },
    { type: 'control', path: 'Settings/Interaction/Touch behaviours' },
    { type: 'control', path: 'Settings/Interaction/Shortcut hints' },
    { type: 'control', path: 'Selection/Select by ID...' },
    // (View's buttons that change nothing shown, or need the user's gesture; File's in older recordings.)
    { type: 'control', path: 'View/Screenshot...' }, { type: 'control', path: 'View/Link to this view...' },
    { type: 'control', path: 'View/Enter fullscreen' }, { type: 'control', path: 'View/Exit fullscreen' },
    { type: 'control', path: 'View/Enter full screen' }, { type: 'control', path: 'File/Screenshot...' },
    // (Older recordings' tree folding, which recordings don't otherwise keep.)
    { type: 'control', path: 'View/Expand all' }, { type: 'control', path: 'Tree/Collapse all' },
    { type: 'select', source: 'pick', paths: [] }, { type: 'select', source: 'api', paths: [] },
    { type: 'status', text: '', error: false }, { type: 'pointer' }, { type: 'wheel' }, { type: 'resize' }].map(ev);
  assert.deepEqual(steps.map(isStep), steps.map(() => true));
  assert.deepEqual(others.map(isStep), others.map(() => false));
});
