import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coded, hasCode, KERNE_MESSAGES, type KerneDiagnosticData, messageOf } from '../src/index.ts';

const eleven = Array.from({ length: 11 }, (_, i) => i + 1);

/** Every tess-kerne code with data, and the words its builder gives: the wording, pinned. */
const WORDS: { [C in keyof KerneDiagnosticData]: [KerneDiagnosticData[C], string][] } = {
  'kerne.unsplit': [[{ faces: [3, 4] }, '2 faces still wanting their edges split when the rounds ran out']],
  'kerne.unsettled': [[{ faces: [3] }, '1 faces with a seam whose side in (u, v) their neighbours didn\'t settle']],
  'kerne.capped': [[{ faces: [3, 4, 5] }, '3 faces failed with refinement stopped at their point cap']],
  'kerne.refused': [
    [{ faces: [3, 4], triangles: 9, poleSlivers: 0, by: { normalSpread: 9 } }, '2 faces meshed with triangles their '
      + 'criteria still refuse: 9 triangles, 0 of them slivers in a pole\'s fan; by why: normals apart 9'],
    [{ faces: [3], triangles: 5, poleSlivers: 2, by: { normalFacet: 1, deviationClosedForm: 4 } }, '1 faces meshed '
      + 'with triangles their criteria still refuse: 5 triangles, 2 of them slivers in a pole\'s fan; by why: '
      + 'deviation in closed form 4, a normal against the facet 1'],
    [{ faces: [3], triangles: 1, poleSlivers: 1, by: {} }, '1 faces meshed with triangles their criteria still '
      + 'refuse: 1 triangles, 1 of them slivers in a pole\'s fan'],
    // (Every criterion, given in another order: said in criteria.h's.)
    [{ faces: [3], triangles: 21, poleSlivers: 0, by: { normalSpread: 6, normalFacet: 5, deviationNearPole: 4,
      deviationBounded: 3, deviationSampled: 2, deviationClosedForm: 1 } }, '1 faces meshed with triangles their '
      + 'criteria still refuse: 21 triangles, 0 of them slivers in a pole\'s fan; by why: deviation in closed form 1, '
      + 'deviation sampled 2, deviation bounded 3, deviation near a pole 4, a normal against the facet 5, normals '
      + 'apart 6'],
  ],
  'kerne.thinTriangles': [[{ faces: [3, 4], triangles: 7, byDegrees: [1, 0, 2, 0, 3, 1], area: 0.0123456,
    boundary: 2, frozen: 1, floor: 0, beside: 3, exempt: 4 }, '2 faces with triangles under the minimum angle: 7 '
    + 'triangles (by degrees: under 1 1, 1-2 0, 2-5 2, 5-8 0, 8-10 3, 10 and up 1), 0.01235 mm^2; every corner on the '
    + 'boundary 2, an edge frozen 1, within the floor 0, refused beside a segment within the size 3; exempt (the '
    + 'boundary\'s own angle, between two of its segments) 4']],
  'kerne.curvesLeftOut': [[{ curves: [9, 0] }, '2 wireframe curves left out, or a composite\'s segments (unbounded, '
    + 'or not made): #9, no id']],
  'kerne.curvesUnconverged': [[{ curves: [0, 5] }, '2 wireframe curves sampled past the deflection where refinement '
    + 'ran out: no id, #5']],
  'kerne.ringBlocked': [[{ faces: [{ face: 3, rounds: 2 }, { face: 8, rounds: 5 }] }, '2 faces with refinement '
    + 'blocked by a fixed ring segment: #3 (2 rounds), #8 (5 rounds)']],
  'kerne.overBudget': [[{ face: 7, expected: 5_266_210.4, budget: 200_000 }, 'face #7: meshed with long, thin '
    + 'triangles, as an even mesh of it would take about 5,266,210 triangles, past the free-form budget of 200,000 '
    + '(freeFormStretchBudget); it will likely miss the smallest angle. A screw thread, say: defeature it, or raise '
    + 'the budget for a slow, heavy tessellation']],
  'kerne.analysisRefused': [[{ size: 1234 }, 'tess-kerne meshed the part without its analysis (healing\'s '
    + 'p-curves and tolerances): its 1,234 bytes are not an analysis buffer']],
  'kerne.nativeUnavailable': [
    [{ kind: 'missing', file: 'tess_kerne-linux-x64.node', reason: '' }, 'tess-kerne meshed with its WebAssembly '
      + 'module, not its native build: no tess_kerne-linux-x64.node for this platform'],
    [{ kind: 'loadFailed', file: 'a.node', reason: 'bad' }, 'tess-kerne meshed with its WebAssembly module, not its '
      + 'native build: a.node failed to load (bad)'],
    [{ kind: 'apiVersion', file: 'a.node', reason: '' }, 'tess-kerne meshed with its WebAssembly module, not its '
      + 'native build: a.node is of another API version: rebuild it (build.sh native)'],
    [{ kind: 'notNode', file: 'a.node', reason: '' }, 'tess-kerne meshed with its WebAssembly module, not its '
      + 'native build: not in Node'],
  ],
  'kerne.memoryCapped': [
    [{ faces: [{ face: 3, from: 200_000, to: 1_500 }, { face: 9, from: 200_000, to: 0 }], budget: 2 ** 31 }, '2 faces '
      + 'whose point cap was lowered to fit the part\'s memory budget (2.00 GiB, memoryBudget), refined only to it: #3 '
      + '(1,500 triangles, not 200,000), #9 (0 triangles, not 200,000). Defeature them, mesh at a lower stretch cap, '
      + 'or raise the budget where there is the memory'],
    [{ faces: [{ face: 4, from: 10, to: 5 }], budget: 2 ** 29 }, '1 face whose point cap was lowered to fit the '
      + 'part\'s memory budget (0.50 GiB, memoryBudget), refined only to it: #4 (5 triangles, not 10). Defeature '
      + 'them, mesh at a lower stretch cap, or raise the budget where there is the memory'],
  ],
  'kerne.graded': [[{ faces: [{ face: 2, stretch: 1.5 }] }, '1 elementary faces whose size metric expected more '
    + 'triangles than the budget meshed at a larger stretch cap (elementaryStretchBudget): #2 (1.5)']],
  'kerne.thinTiltDropped': [
    [{ faces: [{ face: 3, bounded: 43905, unbounded: 6530, restored: false }] },
      '1 face meshed without the thin facets\' tilt bound, '
      + 'refining under it having grown them past the budget (thinTiltBudget): #3 (43,905 triangles under it, 6,530 '
      + 'without)'],
    [{ faces: [{ face: 3, bounded: 9.6, unbounded: 4, restored: false },
      { face: 8, bounded: 30, unbounded: 12, restored: true }] }, '2 faces meshed without the thin facets\' tilt '
      + 'bound, refining under it having grown them past the budget (thinTiltBudget): #3 (10 triangles under it, 4 '
      + 'without), #8 (30 triangles under it, 12 without; given it back after the rounds, over its patch without it)']],
  'kerne.splitsDropped': [[{ faces: [{ face: 2, count: 3 }, { face: 6, count: 1 }] }, '2 faces with split requests '
    + 'dropped (no edge\'s, crease\'s or ring\'s segment): #2 (3), #6 (1)']],
  'kerne.sampled': [[{ faces: [1, 2] }, '2 faces meshed with their deviation from the surface sampled, not bounded '
    + '(their surfaces\' derivative bounds not yet tight)']],
  'kerne.byInversion': [[{ faces: [{ face: 5, triangles: 1234 }] }, '1 face with triangles accepted by their '
    + 'distance from the surface by inversion, their deviation\'s sample or bound past the deflection: #5 (1,234)'],
  [{ faces: [{ face: 2, triangles: 3 }, { face: 9, triangles: 10 }] }, '2 faces with triangles accepted by their '
    + 'distance from the surface by inversion, their deviation\'s sample or bound past the deflection: #2 (3), '
    + '#9 (10)']],
  'kerne.fanned': [[{ faces: [4, 7] }, '2 faces smaller than the part\'s tolerance fanned from their boundary\'s '
    + 'samples, not meshed, their triangles not judged (fanUnderTolerance): #4, #7']],
  'kerne.stripped': [[{ faces: [{ face: 4, width: 0.000123 }] }, '1 faces narrower than the part\'s tolerance zipped '
    + 'between two sides of their boundary, not meshed, their triangles not judged (fanUnderTolerance): #4 '
    + '(0.00012 mm wide)']],
  'kerne.curled': [[{ faces: [5] }, '1 faces overlapping themselves, a loop crossing itself in 3D past the part\'s '
    + 'tolerance, meshed as its two loops, the curl covered twice (meshCurls): #5']],
  'kerne.projections': [[{ within: 10, past: 2, byInversion: 1 }, '13 uses without p-curves: 10 projected within '
    + '0.05 x the deflection, 2 past it (the curve farther off its surface), 1 by inversion (no projection ok)']],
  'kerne.loosened': [
    [{ faces: [3, 4] }, '2 faces whose boundary crossed itself in (u, v), their uses projected past 0.05 x the '
      + 'deflection fitted again at their edges\' tolerance: faces 3, 4'],
    [{ faces: eleven }, '11 faces whose boundary crossed itself in (u, v), their uses projected past 0.05 x the '
      + 'deflection fitted again at their edges\' tolerance: faces 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, ...'],
  ],
  'kerne.traceFallbacks': [
    [{ samples: [{ edge: 4, t: 0.5, distance: 0.01, kind: 'k', why: 'no root' }], local: 30 }, '1 samples of uses '
      + 'traced sample by sample fell back on the global search (30 traced locally): edge 4 at 0.5 (0.01 off): no '
      + 'root'],
    [{ samples: Array.from({ length: 6 }, (_, i) => ({ edge: i, t: 1, distance: 2, kind: 'k', why: 'w' })),
      local: 0 }, '6 samples of uses traced sample by sample fell back on the global search (0 traced locally): edge '
      + '0 at 1 (2 off): w; edge 1 at 1 (2 off): w; edge 2 at 1 (2 off): w; edge 3 at 1 (2 off): w; edge 4 at 1 (2 '
      + 'off): w; ...'],
  ],
  'kerne.tangles': [
    [{ tangles: [{ edge: 7, lo: 0.25, hi: 0.5, reach: 0.003, faces: [1, 2] }] }, '1 tangle of edges whose curve '
      + 'crosses itself beyond its tolerance stepped over (its samples between the crossings dropped, every face '
      + 'using it the same; stepOverTangles: false to keep them): edge #7 over t 0.25 to 0.5 (faces #1, #2), the '
      + 'mesh up to 0.003 mm from the curve'],
    [{ tangles: Array.from({ length: 6 }, () => ({ edge: 1, lo: 0, hi: 1, reach: 2, faces: [3] })) }, '6 tangles of '
      + 'edges whose curve crosses itself beyond its tolerance stepped over (its samples between the crossings '
      + 'dropped, every face using it the same; stepOverTangles: false to keep them): '
      + Array(5).fill('edge #1 over t 0 to 1 (faces #3), the mesh up to 2 mm from the curve').join('; ') + '; ...'],
  ],
  'kerne.folded': [[{ folds: 4, faces: [1, 2] }, '4 boundary folds repaired in 2 faces (a point convex in (u, v) '
    + 'turning the other way in 3D, its (u, v) moved onto its neighbours\' chord within the face\'s tolerance)']],
  'kerne.holesOnly': [
    [{ faces: [6] }, '1 faces bounded by holes only, meshed as their surface\'s natural extent less them: faces 6'],
    [{ faces: eleven }, '11 faces bounded by holes only, meshed as their surface\'s natural extent less them: faces '
      + '1, 2, 3, 4, 5, 6, 7, 8, 9, 10, ...'],
  ],
  'kerne.segmentCut': [
    [{ faces: [4, 8], disagreements: [0, 0] }, '2 faces whose winding loops no line crosses once each, cut along an '
      + 'iso-line\'s span between two adjacent crossings: faces 4, 8'],
    [{ faces: [4, 8], disagreements: [0, 3] }, '2 faces whose winding loops no line crosses once each, cut along an '
      + 'iso-line\'s span between two adjacent crossings: faces 4, 8; the tests of the face between them disagreed in '
      + 'faces 8'],
  ],
  'kerne.againstSense': [[{ faces: [0, 3] }, '2 faces with a loop against the face\'s sense (a seam use\'s side, or '
    + 'a jump along a pole line, by the face\'s sense contradicts its loop: cad-geom\'s loopSense), meshed as the '
    + 'face\'s sense has it: faces 0, 3']],
};

test('kerne codes: every code\'s builder gives its words from its data', () => {
  assert.deepEqual(Object.keys(WORDS).sort(), Object.keys(KERNE_MESSAGES).sort());
  for (const [code, cases] of Object.entries(WORDS) as [keyof KerneDiagnosticData, [never, string][]][]) {
    for (const [data, words] of cases) {
      assert.equal(messageOf(code, data), words, code);
      const d = coded('warning', code, data);
      assert.ok(hasCode(d, code) && d.data === data && d.message === words);
    }
  }
});
