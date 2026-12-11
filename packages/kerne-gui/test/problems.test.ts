import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coded, type Diagnostic } from '@ncotb/cad-scene';
import { meshedByOf } from '../src/model-load.ts';
import { cacheRunText, faceCausesOf, meshedByText, problemCounts, problemIds, problemRows, targetWarning } from
  '../src/problems.ts';

// A fixture's diagnostic in its own words: import.step's message is its text.
const said = (severity: 'error' | 'warning' | 'info', text: string) =>
  coded(severity, 'import.step', { text, code: 'step.referenceBeyond', data: {} });

test('problem rows: one kind, in order; the source\'s id', () => {
  const src = (id: number) => ({ format: 'step', id });
  const d: Diagnostic[] = [
    { ...said('warning', 'w1'), source: src(12) },
    { ...said('info', 'i') },
    { ...said('error', 'e1') },
    { ...said('warning', 'w2') },
    { ...said('error', 'e2'), source: src(7) },
  ];
  assert.deepEqual(problemRows(d), [['error', 'e1'], ['error #7', 'e2']]);
  assert.deepEqual(problemRows(d, 'error'), problemRows(d));
  assert.deepEqual(problemRows(d, 'warning'), [['warning #12', 'w1'], ['warning', 'w2']]);
  assert.deepEqual(problemRows([{ ...said('info', 'i') }, { ...said('warning', 'w') }]), []);
  assert.deepEqual(problemRows([{ ...said('info', 'i') }], 'warning'), []);
});

test('problem counts: errors then warnings, each only when there are some, singular for one', () => {
  const d = (e: number, w: number): Diagnostic[] => [
    ...Array.from({ length: w }, () => ({ ...said('warning', 'w') })),
    { ...said('info', 'i') },
    ...Array.from({ length: e }, () => ({ ...said('error', 'e') }))];
  assert.equal(problemCounts(d(12, 3)), '12 errors, 3 warnings');
  assert.equal(problemCounts(d(12, 0)), '12 errors');
  assert.equal(problemCounts(d(0, 3)), '3 warnings');
  assert.equal(problemCounts(d(1, 1)), '1 error, 1 warning');
  assert.equal(problemCounts(d(0, 0)), '');
});

test('problem rows: a failed-faces error\'s causes on a line after its message, from its own part\'s mesh.causes, '
  + 'grouped by cause with their faces; other errors as they are; two columns always', () => {
  const src = (id: number) => ({ format: 'step', id });
  const cause = (face: number, status: string, words: string) => ({ face, status, cause: words });
  const d: Diagnostic[] = [
    { ...said('error', 'part failed to build'), source: src(9) },
    { ...coded('error', 'mesh.facesFailed', { count: 3, faces: [445, 446, 447] }), source: src(453) },
    { ...said('error', 'part timed out'), source: src(453) },
    { ...coded('info', 'mesh.causes', { causes: [cause(445, 'noConvergence', 'meshed past its deflection'),
      cause(446, 'singular', 'a seam\'s side'), cause(447, 'noConvergence', 'meshed past its deflection')] }),
    source: src(453) },
    // Another part's causes, an error of a part without any, and one in the same words without the code.
    { ...coded('info', 'mesh.causes', { causes: [cause(12, 'invalidModel', 'x')] }), source: src(11) },
    { ...coded('error', 'mesh.facesFailed', { count: 1, faces: [30] }), source: src(29) },
    { ...said('error', '1 faces failed to mesh: #12'), source: src(11) },
  ];
  const m = (i: number) => d[i]!.message;
  assert.deepEqual(problemRows(d), [['error #9', m(0)],
    ['error #453', `${m(1)}\nnoConvergence: meshed past its deflection (#445, #447); singular: a seam's side (#446)`],
    ['error #453', m(2)], ['error #29', m(5)], ['error #11', m(6)]]);
  // Without causes (another backend's failures): the messages alone.
  assert.deepEqual(problemRows(d.filter((x) => x.severity === 'error')).map((r) => r[1]), [0, 1, 2, 5, 6].map(m));
  assert.deepEqual([...faceCausesOf(d)], [[445, 'noConvergence: meshed past its deflection'],
    [446, 'singular: a seam\'s side'], [447, 'noConvergence: meshed past its deflection'], [12, 'invalidModel: x']]);
});

test('the target\'s warnings, by code: listed apart, not counted; the other warnings as before', () => {
  const src = (id: number) => ({ format: 'step', id });
  const target = { name: 'rendering', minAngle: 0.1 };
  const finding = [{ criterion: 'crit-smallest-angle' as const, value: 0.01, limit: 0.1 }];
  const d: Diagnostic[] = [
    { ...coded('warning', 'target.summary', { target, withheld: [], warned: [1, 2], errors: [],
      warnings: [{ criterion: 'crit-smallest-angle', faces: [1, 2] }] }), source: src(3812) },
    { ...coded('warning', 'face.verdict', { face: 64, target, error: false, by: 'tess-kerne', findings: finding }),
      source: src(64) },
    { ...said('warning', 'reference beyond the largest instance id'), source: src(69) },
    // (An error under the target is an error.)
    { ...coded('error', 'face.noTriangles', { face: 65, by: ['tess-kerne'], target }), source: src(65) },
    { ...coded('error', 'face.verdict', { face: 67, target, error: true, by: 'tess-kerne', findings: finding }),
      source: src(67) },
    // (The target's words without its code: another warning.)
    { ...said('warning', 'face #66: folded (tess-kerne\'s mesh, under the rendering target)') },
    { ...coded('warning', 'fallback.faces', { primary: 'tess-kerne', fallback: 'smlib', target: 'rendering',
      problems: [{ kind: 'pastLimits', count: 1 }], faces: [70] }), source: src(70) },
  ];
  assert.deepEqual(d.map(targetWarning), [true, true, false, false, false, false, true]);
  assert.equal(problemCounts(d), '2 errors, 2 warnings');
  assert.deepEqual(problemRows(d, 'warning'), [['warning #69', d[2]!.message], ['warning', d[5]!.message]]);
  assert.deepEqual(problemRows(d, 'target').map((r) => r[0]), ['warning #3812', 'warning #64', 'warning #70']);
  assert.deepEqual(problemIds(d, 'target'), [3812, 64, 70]);
  assert.equal(problemCounts(d.slice(0, 2)), '');
});

test('a failed face\'s cause: its backend\'s, else the target\'s error on it, its message', () => {
  const src = (id: number) => ({ format: 'step', id });
  const target = { name: 'rendering', minAngle: 0.1 };
  const verdict = (face: number, error: boolean) => coded(error ? 'error' : 'warning', 'face.verdict',
    { face, target, error, by: 'smlib',
      findings: [{ criterion: 'crit-smallest-angle' as const, value: 0.01, limit: 0.1 }] });
  const d: Diagnostic[] = [
    { ...coded('info', 'mesh.causes', { causes: [{ face: 65, status: 'invalidModel', cause: 'an edge not sampled' }] }),
      source: src(62) },
    { ...coded('error', 'face.noTriangles', { face: 65, by: ['tess-kerne'], target }), source: src(65) },
    { ...verdict(70, true), source: src(70) },
    { ...coded('error', 'face.noTriangles', { face: 73, by: ['tess-kerne', 'smlib'], target }), source: src(73) },
    // (A warning, and an error in the target's words without its code: no cause.)
    { ...verdict(72, false), source: src(72) },
    { ...said('error', 'face #71: no triangles'), source: src(71) },
  ];
  assert.deepEqual([...faceCausesOf(d)], [[65, 'invalidModel: an edge not sampled'], [70, d[2]!.message],
    [73, d[3]!.message]]);
});

test('whose meshes: by each level\'s meshedBy, the primary\'s, the fallback\'s whole, or the primary\'s with some of '
  + 'its faces; the backends by the tessellator\'s info', () => {
  const by = (faces: number[], whole?: true) => ({ primary: 'tess-kerne', fallback: 'smlib', faces,
    ...(whole ? { whole } : {}) });
  const info = { name: 'tess-kerne+smlib', backends: { primary: 'tess-kerne', fallback: 'smlib' } };
  assert.deepEqual(meshedByOf(info, [by([]), by([1, 2], true), by([3], true), by([4]), by([5, 6]), undefined]), {
    primary: 'tess-kerne', fallback: 'smlib', parts: { primary: 2, fallback: 2, mixed: 2 } });
  // (A fallback's whole without faces, all failed: still the fallback's.)
  assert.deepEqual(meshedByOf(info, [by([], true)]).parts, { primary: 0, fallback: 1, mixed: 0 });
  // No fallback: the backend's name, every mesh its.
  assert.deepEqual(meshedByOf({ name: 'tess-kerne' }, [undefined, undefined]), { primary: 'tess-kerne',
    parts: { primary: 2, fallback: 0, mixed: 0 } });
});

test("the mesh cache's part in the last meshing in words: each backend's answered and meshed anew, the cached "
  + 'failures said; one backend; no requests, nothing', () => {
  assert.equal(cacheRunText([{ backend: 'tess-kerne', hits: 10, failures: 0, misses: 59 },
    { backend: 'smlib', hits: 2, failures: 1, misses: 3 }]),
  "The last meshing's 74 mesh requests: 12 answered by the mesh cache (10 tess-kerne, 2 smlib), 1 of them cached "
    + 'failures, 62 meshed anew (59 tess-kerne, 3 smlib).');
  assert.equal(cacheRunText([{ backend: 'occt', hits: 0, failures: 0, misses: 1 }]),
    "The last meshing's 1 mesh request: 0 answered by the mesh cache (occt), 1 meshed anew (occt).");
  assert.equal(cacheRunText([{ backend: 'tess-kerne', hits: 0, failures: 0, misses: 0 }]), '');
});

test('whose meshes in words: the counts, each backend named; one part, its; none meshed, nothing', () => {
  assert.equal(meshedByText({ primary: 'tess-kerne', fallback: 'smlib', parts: { primary: 9, fallback: 2, mixed: 1 } }),
    '12 parts meshed: 9 by tess-kerne (the primary backend), 2 by smlib (the fallback backend), 1 by tess-kerne with '
    + 'some of its faces by smlib.');
  assert.equal(meshedByText({ primary: 'tess-kerne', fallback: 'smlib', parts: { primary: 1, fallback: 0, mixed: 3 } }),
    '4 parts meshed: 1 by tess-kerne (the primary backend), 0 by smlib (the fallback backend), 3 by tess-kerne with '
    + 'some of their faces by smlib.');
  assert.equal(meshedByText({ primary: 'tess-kerne', parts: { primary: 1, fallback: 0, mixed: 0 } }),
    '1 part meshed, by tess-kerne (no fallback backend).');
  assert.equal(meshedByText({ primary: 'tess-kerne', fallback: 'smlib', parts: { primary: 0, fallback: 0, mixed: 0 } }),
    '');
});
