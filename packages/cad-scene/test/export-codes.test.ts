import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coded, EXPORT_MESSAGES, type ExportDiagnosticData, hasCode, messageOf, type StepWriteProblem }
  from '../src/index.ts';

/** Every exporter code with data, each case of each, and the words its builder gives: the wording, pinned. */
const WORDS: { [C in keyof ExportDiagnosticData]: [ExportDiagnosticData[C], string][] } = {
  'export.stepWrite': [
    [{ problem: 'edgeRange', count: 1, ids: [] }, 'edge parameter ranges (not written: STEP has none)'],
    [{ problem: 'edgeRange', count: 3, ids: [77] },
      '3 x edge parameter ranges (not written: STEP has none) (#77, ...)'],
    [{ problem: 'edgeUnset', count: 2, ids: [4, 9] }, '2 x an edge with neither a curve nor a p-curve (written unset) '
      + '(#4, #9)'],
    [{ problem: 'edgeRange', count: 12, ids: [9, 10, 11, 12, 13, 14, 15] }, '12 x edge parameter ranges (not written: '
      + 'STEP has none) (#9, #10, #11, #12, #13, ...)'],
    [{ problem: 'faceNoLoops', count: 1, ids: [5], part: 2, partName: 'plate' }, 'part 2 (plate): a face without loops '
      + '(written with none: STEP needs at least one) (#5)'],
    [{ problem: 'faceNoLoops', count: 1, ids: [], writing: true }, 'writing STEP: a face without loops (written with '
      + 'none: STEP needs at least one)'],
  ],
  'export.rootMissing': [[{ component: 3 }, 'a root placing component 3, which the scene doesn\'t have; left out']],
  'export.partNotWritten': [
    [{ part: 2, name: 'mesh', why: 'ap214' }, 'part 2 (mesh) not written: it has no B-rep, and AP214 has no '
      + 'tessellated geometry for its mesh'],
    [{ part: 3, name: 'y', why: 'meshesNotAsked' }, 'part 3 (y) not written: it has no B-rep, and meshes weren\'t '
      + 'asked for'],
    [{ part: 4, name: 'x', why: 'nothingToDraw' }, 'part 4 (x) not written: it has nothing to draw (no export mesh, '
      + 'or nothing of it asked for)'],
  ],
  'export.meshesAp214': [[{}, 'B-rep parts\' meshes not written: AP214 has no tessellated geometry']],
  'export.partNoMesh': [[{ part: 1, name: 'b' }, 'part 1 (b) has no mesh to write beside its B-rep (not meshed)']],
  'export.recordsUnkeyed': [[{ part: 1, name: 'b' },
    'part 1 (b): its mesh\'s records name a face not in its shells; records not written']],
  'export.topWrapped': [
    [{ moved: true }, 'the top of the tree is moved, which STEP can\'t say without a parent: written inside one '
      + 'assembly'],
    [{ moved: false }, 'the top of the tree is styled per placement, which STEP can\'t say without a parent: written '
      + 'inside one assembly'],
  ],
  'export.faceMaterialMissing': [[{ part: 1, face: 30 }, 'part 1: a face material for face #30, which it doesn\'t '
    + 'have']],
  'export.overrideUnplaced': [
    [{ path: [0, 2] }, 'an override at 0/2 that STEP can\'t place; left out'],
    [{ path: [], ref: 1 }, 'an override at the top (part reference 1) that STEP can\'t place; left out'],
  ],
  'export.overrideFaceMissing': [[{ part: 3, face: 8 }, 'an override\'s face #8 of part 3, which isn\'t written']],
  'export.notManifold': [
    [{ part: 3, name: 'p', problems: [{ kind: 'boundary', edges: 2 }, { kind: 'insideOut' }], sourceClosed: true,
      surface: true }, 'part \'p\' is not a closed, oriented manifold (2 boundary edges, inside out (negative '
      + 'volume)), though the source says it\'s closed; written as a surface object'],
    [{ part: 3, name: 'q', problems: [], sourceClosed: false, surface: false },
      'part \'q\' is not a closed, oriented manifold (an open shell in the source); left out'],
    [{ part: 3, name: 'r', problems: [{ kind: 'fewTriangles', triangles: 2 }], surface: false },
      'part \'r\' is not a closed, oriented manifold (2 triangles (a solid needs 4)); left out'],
  ],
  'export.hiddenLeftOut': [
    [{ count: 1, format: '3MF' }, '1 hidden part instance left out (3MF has no visibility)'],
    [{ count: 2, format: 'glTF' }, '2 hidden part instances left out (glTF has no visibility without '
      + 'KHR_node_visibility)'],
    [{ count: 3, format: 'STL' }, '3 hidden part instances left out (STL has no visibility)'],
  ],
  'export.transparentOpaque': [[{ count: 1 }, '1 transparent material written opaque (colorgroup colours are opaque)'],
    [{ count: 2 }, '2 transparent materials written opaque (colorgroup colours are opaque)']],
  'export.degenerateDropped': [
    [{ triangles: 1, parts: 1 }, '1 degenerate triangle dropped from 1 part mesh (two corners at one position)'],
    [{ triangles: 3, parts: 2 }, '3 degenerate triangles dropped from 2 part meshes (two corners at one position)'],
  ],
  'export.weldedByPosition': [[{ parts: 1 }, '1 part mesh joined by position, not by the model\'s topology'],
    [{ parts: 2 }, '2 part meshes joined by position, not by the model\'s topology']],
  'export.manifoldLeftOut': [[{ notByTopology: [3], notManifold: [] }, 'EXT_mesh_manifold left out of 1 part whose '
    + 'vertices are one by position, not by the model'], [{ notByTopology: [], notManifold: [0, 4] },
    'EXT_mesh_manifold left out of 2 parts not an oriented 2-manifold'], [{ notByTopology: [1, 2], notManifold: [5] },
    'EXT_mesh_manifold left out of 2 parts whose vertices are one by position, not by the model and 1 part not an '
    + 'oriented 2-manifold']],
};

/** Each STEP writer problem and its words. */
const PROBLEMS: [StepWriteProblem, string][] = [
  ['unequalPcurve', 'a conic or offset p-curve on a surface whose parameters scale unequally to the unit written '
    + '(left out: no exact form)'],
  ['edgeTolerance', 'edge tolerances (not written: STEP has none per entity)'],
  ['edgeRange', 'edge parameter ranges (not written: STEP has none)'],
  ['edgeNoVertex', 'an edge without its start or end vertex (written unset)'],
  ['pcurvesMany', 'an edge with p-curves on more than two surfaces (the first two written)'],
  ['pcurvesNo3d', 'an edge with p-curves and no 3D curve (written as a surface curve with its curve unset)'],
  ['edgeUnset', 'an edge with neither a curve nor a p-curve (written unset)'],
  ['coedgeInternal', 'internal coedges (written as forward)'],
  ['coedgeExternal', 'external coedges (written as forward)'],
  ['coedgeRange', 'coedge parameter ranges (not written: STEP has none)'],
  ['faceTolerance', 'face tolerances (not written: STEP has none per entity)'],
  ['faceTurned', 'a curve-bounded face used reversed (written as it is)'],
  ['faceNoLoops', 'a face without loops (written with none: STEP needs at least one)'],
  ['faceBothWays', 'a face used both ways (written twice, turned over the second time, with new ids)'],
  ['faceAgainstSense', 'a curve-bounded face against its surface\'s sense (written with it)'],
  ['faceVertexLoop', 'a curve-bounded face with a vertex loop (the loop left out)'],
  ['looseEdgeRange', 'a loose face\'s edge whose range can\'t be told (its segment written untrimmed)'],
  ['segmentUnset', 'a curve-bounded face\'s boundary segment with neither a 3D curve nor a p-curve it can be written '
    + 'with (written unset)'],
  ['shellOpen', 'a solid with a shell its edges don\'t close (written as a closed shell)'],
  ['noItems', 'a model with no items (an empty representation)'],
  ['vertexTolerance', 'vertex tolerances (not written: STEP has none per entity)'],
];

test('export codes: every code\'s builder gives its words from its data, each STEP writer problem\'s too', () => {
  assert.deepEqual(Object.keys(WORDS).sort(), Object.keys(EXPORT_MESSAGES).sort());
  for (const [code, cases] of Object.entries(WORDS) as [keyof ExportDiagnosticData, [never, string][]][]) {
    for (const [data, words] of cases) {
      assert.equal(messageOf(code, data), words, code);
      const d = coded('warning', code, data);
      assert.ok(hasCode(d, code) && d.data === data && d.message === words);
    }
  }
  for (const [problem, words] of PROBLEMS) {
    assert.equal(messageOf('export.stepWrite', { problem, count: 1, ids: [] }), words, problem);
  }
  assert.equal(new Set(PROBLEMS.map(([p]) => p)).size, 21);
});
