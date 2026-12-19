import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bench, type BenchProgress } from '../src/bench.ts';
import type { NodeModel } from '../src/model.ts';
import { DEFAULT_RENDER, type RenderSettings } from '../src/style.ts';
import type { Viewer } from '../src/viewer.ts';

/** 20 cases (bench.ts's list for a desktop). */
const CASES = 20;

/**
 * A viewer whose every timing is numbered: the k-th timeFrames call's median is time(k) (k by default), its p90
 * 1000 + time(k), its layers k % 3;
 * the cameras timed from, the render settings set, and the opacity overrides, as the model has them, logged.
 */
function fakes(time = (k: number) => k) {
  let calls = 0;
  /** The cameras the timings were taken from. */
  const timedFrom = new Set<string>();
  const shown: RenderSettings = { ...DEFAULT_RENDER, smaa: false };
  const viewer = {
    render: shown, device: 'desktop', model: { name: 'm' },
    setRender(r: RenderSettings) { this.render = r; },
    redraw() {}, frames: { whenIdle: async () => {} }, appearanceChanged() {},
    timeFrames: () => {
      const k = calls++;
      timedFrom.add(viewer.camera);
      return { median: time(k), p90: 1000 + time(k), peeled: k % 3 };
    },
    camera: 'the user\'s', cameraGoal: () => 'the user\'s', loadPose: () => 'the load pose',
    setCamera(c: string) { this.camera = c; },
    renderer: { getContext: () => ({ getExtension: () => null, getParameter: () => 'gpu', RENDERER: 0,
      drawingBufferWidth: 4, drawingBufferHeight: 3 }) },
    display: { traverse() {} },
  };
  let overrides: unknown[] = [{ id: 1, opacity: 0.5 }];
  const model = {
    nodes: [{ id: 1, kind: 'part' }, { id: 2, kind: 'part' }, { id: 3, kind: 'assembly' }],
    overrides: () => overrides, setOverrides: (o: unknown[]) => { overrides = o; }, setOpacity() {},
  };
  return { viewer, model, shown, kept: overrides, timedFrom };
}

/** bench with its waits made immediate (its settle's 50 ms pauses, five a step). */
async function run(rounds: number, progress?: (p: BenchProgress) => void, time?: (k: number) => number) {
  const f = fakes(time);
  const real = globalThis.setTimeout;
  globalThis.setTimeout = ((fn: () => void) => real(fn, 0)) as typeof setTimeout;
  try {
    const r = await bench(f.viewer as unknown as Viewer, f.model as unknown as NodeModel, progress, { rounds,
      frames: 7 });
    return { r, f };
  } finally {
    globalThis.setTimeout = real;
  }
}

test('bench: each case timed once a round, every other round backwards, its times the median of its rounds\'',
  async () => {
  const said: BenchProgress[] = [];
  const { r, f } = await run(3, (p) => said.push(p));
  assert.equal(r.rows.length, CASES);
  assert.deepEqual([r.rounds, r.frames], [3, 7]);
  // Case i timed at calls i, 20 + (19 - i) and 40 + i: the middle, 39 - i.
  r.rows.forEach((x, i) => {
    assert.equal(x.median, 39 - i, x.case);
    assert.equal(x.p90, 1039 - i, x.case);
    assert.equal(x.peeled, Math.max(i % 3, (39 - i) % 3, (40 + i) % 3), x.case);
  });
  // Progress before each step: 60 of them, in order, round by round, the second backwards.
  const names = r.rows.map((x) => x.case);
  assert.deepEqual(said, [...names, ...[...names].reverse(), ...names].map((next, done) =>
    ({ done, of: 3 * CASES, round: Math.floor(done / CASES) + 1, rounds: 3, next })));
  // Timed from the load pose alone; after, the view, settings and overrides as they were.
  assert.deepEqual([...f.timedFrom], ['the load pose']);
  assert.equal(f.viewer.camera, 'the user\'s');
  assert.deepEqual(f.viewer.render, f.shown);
  assert.equal(f.model.overrides(), f.kept);
});

test('bench: an even number of rounds takes the mean of the middle two; one round is that round\'s', async () => {
  const two = await run(2);
  assert.deepEqual(two.r.rows.map((x) => x.median), Array(CASES).fill(19.5));
  const one = await run(1);
  assert.deepEqual(one.r.rows.map((x) => x.median), [...Array(CASES).keys()]);
});

test('bench: the median by value, not by round: rounds timed 5, 1, 3 give 3', async () => {
  const { r } = await run(3, undefined, (k) => [5, 1, 3][Math.floor(k / CASES)]!);
  assert.deepEqual(r.rows.map((x) => [x.median, x.p90]), Array(CASES).fill([3, 1003]));
});
