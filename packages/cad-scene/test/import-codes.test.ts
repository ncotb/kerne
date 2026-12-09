import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type BrepProblem, brepProblemWords, coded, hasCode, IMPORT_MESSAGES, type ImportDiagnosticData,
  messageOf } from '../src/index.ts';

const eleven = Array.from({ length: 11 }, (_, i) => i + 1);

/** Every importer code with data, each kind of each, and the words its builder gives: the wording, pinned. */
const WORDS: { [C in keyof ImportDiagnosticData]: [ImportDiagnosticData[C], string][] } = {
  'import.danglingRefs': [[{ ids: [7] }, '1 reference to an instance the file doesn\'t define: #7'],
    [{ ids: eleven }, '11 references to instances the file doesn\'t define: #1, #2, #3, #4, #5, #6, #7, #8, #9, #10, '
      + '...']],
  'import.noLengthUnit': [[{}, 'representation without a length unit; read as millimetres']],
  'import.styleContext': [[{}, 'context-dependent style whose context is not a chain of occurrence placements']],
  'import.brep': [
    [{ text: 'a seam', from: { code: 'step.x' } }, 'B-rep model: a seam'],
    [{ problem: { kind: 'negativeRadius' }, count: 1, ids: [24] },
      'B-rep model: a negative radius (read as its absolute value) (#24)'],
    [{ problem: { kind: 'missing', what: 'edge' }, count: 7, ids: [1, 2, 3, 4, 5] },
      'B-rep model: 7 x an edge missing from the file (#1, #2, #3, #4, #5, ...)'],
    [{ problem: { kind: 'missing', what: 'curve' }, count: 2, ids: [1, 2] },
      'B-rep model: 2 x a curve missing from the file (#1, #2)'],
    [{ problem: { kind: 'unsupported', what: 'surface', types: ['A', 'B'] }, count: 1, ids: [3] },
      'B-rep model: an unsupported surface (A+B) (#3)'],
    [{ problem: { kind: 'seams', count: 2 }, count: 1, ids: [] },
      'B-rep model: 2 seams whose two p-curves on one face couldn\'t be told apart (neither use has one)'],
    [{ nestedRepaired: { edge: 5, element: 6, curve: 7, vertices: [8, 9] } }, 'B-rep model: oriented edge #5\'s '
      + 'edge_element is an oriented edge (#6; Part 42\'s wr1) and its loop doesn\'t chain there: edge curve #7, the '
      + 'one no oriented edge uses joining the gap\'s vertices #8 and #9, used in its place (repairNestedEdges)'],
  ],
  'import.step': [[{ text: 'reference beyond', code: 'step.referenceBeyond', data: {} }, 'reference beyond']],
  'import.drawing': [[{}, 'a two-dimensional drawing; not imported']],
  'import.tessellationUnread': [
    [{ type: 'A', curved: false }, 'tessellated geometry with A, which isn\'t read; left out'],
    [{ type: 'CUBIC_BEZIER_TRIANGULATED_FACE', curved: true }, 'tessellated geometry with '
      + 'CUBIC_BEZIER_TRIANGULATED_FACE (curved triangles), which isn\'t read; left out'],
  ],
  'import.tessellated': [
    [{ kind: 'indexOutside', index: 9, points: 3 }, 'index 9 outside its coordinates list (3 points); skipped'],
    [{ kind: 'indexOutsidePn', index: 9, of: 4 }, 'index 9 outside pnindex (4); skipped'],
    [{ kind: 'faceNoCoordinates' }, 'tessellated face without coordinates; skipped'],
    [{ kind: 'repeatedCorner', triangles: 1 }, '1 triangle with a repeated corner; skipped'],
    [{ kind: 'repeatedCorner', triangles: 2 }, '2 triangles with a repeated corner; skipped'],
    [{ kind: 'edgeNoCoordinates' }, 'tessellated edge without coordinates; skipped'],
  ],
  'import.annotations': [
    [{ count: 1, representations: [104] }, '1 annotation item (graphical PMI: text, callouts, annotation '
      + 'occurrences) in 1 representation not imported: #104'],
    [{ count: 2, representations: eleven }, '2 annotation items (graphical PMI: text, callouts, annotation '
      + 'occurrences) in 11 representations not imported: #1, #2, #3, #4, #5, #6, #7, #8, #9, #10, ...'],
  ],
  'import.tessellationBeside': [[{ breps: 2 }, 'a tessellation beside 2 B-rep parts, none of which it links to; kept '
    + 'as a part of its own']],
  'import.tessellationClaimed': [[{}, 'a tessellation claimed by B-rep parts of two products; kept as a part of its '
    + 'own']],
  'import.styleByContext': [
    [{ kind: 'notChain' }, 'context-dependent style whose context does not start at a root or is not a chain'],
    [{ kind: 'notOccurrence' },
      'presentation style by context whose context is not one occurrence\'s placement shape'],
    [{ kind: 'asOcct' }, 'presentation style by context read as its occurrence\'s style, as OCCT writes them'],
  ],
  'import.emptyAssemblies': [[{ count: 1 }, 'an empty assembly (nothing drawn beneath) left out'],
    [{ count: 3 }, '3 empty assemblies (nothing drawn beneath) left out']],
  'import.stretchesBaked': [[{ placements: 4, parts: 2, components: 1 }, '4 placements mirrored, scaled or sheared: '
    + 'their stretches baked into 2 copies of parts and 1 of components']],
  'import.brepNotStretched': [[{}, 'placed sheared or scaled unevenly, which its B-rep can\'t hold exactly: its exact '
    + 'geometry left out']],
  'import.brepStretched': [[{ text: 'a torus turned', code: 'brep.x' }, 'a torus turned']],
  'import.materialsMerged': [[{ part: 'p' }, 'part \'p\': several materials and no face ids; drawn in one']],
  'import.texturesIgnored': [[{}, 'textures are not supported: ignored']],
  'import.geometryUnread': [[{ type: 'Geometry' }, 'geometries of type Geometry: not read']],
  'import.shearKept': [[{ name: 'g' }, '\'g\': its matrix has a shear, which three.js\'s own loader drops (its '
    + 'matrixAutoUpdate isn\'t false): read with it'], [{ name: '' }, 'an object: its matrix has a shear, which '
    + 'three.js\'s own loader drops (its matrixAutoUpdate isn\'t false): read with it']],
  'import.shearDropped': [[{ node: 1 }, 'node 1: its matrix has a shear, which glTF doesn\'t allow (a node\'s matrix '
    + 'must be a translation, rotation and scale): read without it'], [{ node: 0, name: 's' }, 'node \'s\': its '
    + 'matrix has a shear, which glTF doesn\'t allow (a node\'s matrix must be a translation, rotation and scale): '
    + 'read without it']],
  'import.instancesMissing': [[{ name: 'i' }, '\'i\': instanced mesh without instance matrices: read once']],
  'import.filesMissing': [[{ files: ['a.bin', 'b.bin'] }, 'files not given: a.bin, b.bin']],
  'import.notJson': [[{ error: 'Unexpected end' }, 'not JSON: Unexpected end']],
  'import.notThreejs': [[{}, 'no object: not three.js JSON (Object Scene format)']],
  'import.notGltf': [[{ error: 'bad' }, 'not glTF, or not readable: bad']],
  'import.gltfLog': [[{ text: 'odd' }, 'glTF reader: odd']],
  'import.srgbColours': [[{ generator: 'W' }, 'colours read as sRGB: W writes them so (glTF\'s are linear)']],
  'import.instancesNotRestored': [[{}, 'the root\'s nodes and the tree disagree: instances not restored']],
};

/** Each B-rep problem's words where they're its own (the rest: WORDS above). */
const BREP: [BrepProblem, string][] = [
  [{ kind: 'idZero' }, 'an instance #0 in the model (its row without a source id: the model\'s ids start at 1)'],
  [{ kind: 'lineIncomplete' }, 'a line without its point or direction'],
  [{ kind: 'conicNoPlacement' }, 'a conic without its placement'],
  [{ kind: 'unequalScale', what: 'conic' }, 'a conic p-curve on a surface whose parameters scale unequally to radians '
    + 'and millimetres (no exact form; left out)'],
  [{ kind: 'unequalScale', what: 'offset' }, 'an offset p-curve on a surface whose parameters scale unequally to '
    + 'radians and millimetres (no exact form; left out)'],
  [{ kind: 'bsplineNoDegree' }, 'a B-spline without its degree or poles'],
  [{ kind: 'bsplineWeights' }, 'a rational B-spline with weights not one per pole'],
  [{ kind: 'polylineNoPoints' }, 'a polyline without its points'],
  [{ kind: 'trimmedNoBasis' }, 'a trimmed curve whose basis can\'t be read'],
  [{ kind: 'compositeSegment' }, 'a composite curve with a segment that can\'t be read'],
  [{ kind: 'compositeEmpty' }, 'a composite curve without segments'],
  [{ kind: 'compositeMixed' }, 'a composite curve of 2D and 3D segments'],
  [{ kind: 'offsetCurveIncomplete' }, 'an offset curve without its basis or distance'],
  [{ kind: 'offsetCurveNoReference' }, 'a 3D offset curve without its reference direction'],
  [{ kind: 'knotsMultiplicities' }, 'a B-spline whose knots and multiplicities differ'],
  [{ kind: 'knotsFolded' }, 'a B-spline with repeated knot values (folded into one, multiplicities summed)'],
  [{ kind: 'noKnots' }, 'a B-spline without knots'],
  [{ kind: 'implicitKnots', form: 'uniform' }, 'a uniform B-spline whose poles don\'t fit its degree'],
  [{ kind: 'implicitKnots', form: 'quasi' }, 'a quasi-uniform B-spline whose poles don\'t fit its degree'],
  [{ kind: 'implicitKnots', form: 'bezier' }, 'a bezier B-spline whose poles don\'t fit its degree'],
  [{ kind: 'surfaceNoPlacement' }, 'a surface without its placement'],
  [{ kind: 'negativeRadius' }, 'a negative radius (read as its absolute value)'],
  [{ kind: 'torusNegativeMajor' },
    'a torus with a negative major radius (read with its absolute value, its faces turned over)'],
  [{ kind: 'bsplineSurfaceGrid' }, 'a B-spline surface without its degrees or a grid of poles'],
  [{ kind: 'bsplineSurfaceWeights' }, 'a rational B-spline surface with weights not one per pole'],
  [{ kind: 'extrusionIncomplete' }, 'an extrusion without its curve or axis'],
  [{ kind: 'revolutionIncomplete' }, 'a surface of revolution without its curve or axis'],
  [{ kind: 'offsetSurfaceNoBasis' }, 'an offset surface without its basis'],
  [{ kind: 'trimmedSurfaceNoBasis' }, 'a trimmed surface without its basis'],
  [{ kind: 'sweptIncomplete' }, 'a swept surface missing a part'],
  [{ kind: 'pcurveOnTurnedTorus' }, 'a p-curve on a torus with a negative major radius (not read)'],
  [{ kind: 'pcurveNoCurve' }, 'a p-curve without its curve'],
  [{ kind: 'pcurveNot2d' }, 'a p-curve whose curve isn\'t 2D'],
  [{ kind: 'missing', what: 'vertex' }, 'a vertex missing from the file'],
  [{ kind: 'vertexNoPoint' }, 'a vertex without a 3D point'],
  [{ kind: 'edgeNot3d' }, 'an edge whose curve isn\'t 3D (left out)'],
  [{ kind: 'edgeIncomplete' }, 'an edge with neither a curve nor both its vertices (left out)'],
  [{ kind: 'nestedUnjoined' }, 'an oriented edge whose edge_element is an oriented edge (Part 42\'s wr1), its loop '
    + 'not chaining there and no single unused edge curve joining the gap (read as the file gives it)'],
  [{ kind: 'loopEdgeUnread' }, 'a loop with an edge that can\'t be read (the loop left out)'],
  [{ kind: 'edgePcurves' }, 'an edge with more than two p-curves on one surface (none used)'],
  [{ kind: 'loopEmpty' }, 'an empty edge loop (left out)'],
  [{ kind: 'vertexLoopNoVertex' }, 'a vertex loop without its vertex (left out)'],
  [{ kind: 'polyLoopNoPoints' }, 'a poly loop without its points'],
  [{ kind: 'faceNoSurface' }, 'a face whose surface can\'t be read (left out)'],
  [{ kind: 'faceOuters' }, 'a face with more than one outer bound (kept: Part 42 allows one)'],
  [{ kind: 'boundedNoSurface' }, 'a curve-bounded surface whose surface can\'t be read (left out)'],
  [{ kind: 'boundedBoundary' }, 'a curve-bounded surface with a boundary that can\'t be read (left out)'],
  [{ kind: 'bodyEmpty' }, 'a body with no member that can be read (left out)'],
  [{ kind: 'pointNot3d' }, 'a point that isn\'t 3D'],
  [{ kind: 'pcurveItem' }, 'a p-curve among a representation\'s items (not in the B-rep model)'],
  [{ kind: 'curve2dItem' }, 'a 2D curve among a 3D representation\'s items'],
  [{ kind: 'tessellatedItem' }, 'tessellated geometry (not in the B-rep model)'],
  [{ kind: 'itemNotInModel', types: ['A', 'B'] }, 'an item not in the B-rep model (A+B)'],
  [{ kind: 'seams', count: 1 }, 'a seam whose two p-curves on one face couldn\'t be told apart (neither use has one)'],
];

test('import codes: every code\'s builder gives its words from its data, each B-rep problem\'s too', () => {
  assert.deepEqual(Object.keys(WORDS).sort(), Object.keys(IMPORT_MESSAGES).sort());
  for (const [code, cases] of Object.entries(WORDS) as [keyof ImportDiagnosticData, [never, string][]][]) {
    for (const [data, words] of cases) {
      assert.equal(messageOf(code, data), words, code);
      const d = coded('warning', code, data);
      assert.ok(hasCode(d, code) && d.data === data && d.message === words);
    }
  }
  for (const [problem, words] of BREP) assert.equal(brepProblemWords(problem), words);
  // Every B-rep problem's kind among them.
  const kinds = new Set(BREP.map(([x]) => x.kind));
  for (const k of ['missing', 'unsupported'] as const) kinds.add(k);
  assert.equal(kinds.size, 52);
});
