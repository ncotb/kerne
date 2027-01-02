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
    [{ text: 'a seam', from: { code: 'step.x', data: {} } }, 'B-rep model: a seam'],
    [{ problem: { kind: 'negativeRadius' }, count: 1, ids: [24] },
      'B-rep model: a negative radius (read as its absolute value) (#24)'],
    [{ problem: { kind: 'missing', what: 'edge' }, count: 7, ids: [1, 2, 3, 4, 5] },
      'B-rep model: 7 x an edge missing from the file (#1, #2, #3, #4, #5, ...)'],
    [{ problem: { kind: 'missing', what: 'curve' }, count: 2, ids: [1, 2] },
      'B-rep model: 2 x a curve missing from the file (#1, #2)'],
    // (Every id in the data, the words naming five.)
    [{ problem: { kind: 'missing', what: 'edge' }, count: 7, ids: [1, 2, 3, 4, 5, 6, 7] },
      'B-rep model: 7 x an edge missing from the file (#1, #2, #3, #4, #5, ...)'],
    [{ problem: { kind: 'missing', what: 'edge' }, count: 6, ids: [1, 2, 3, 4, 5, 6] },
      'B-rep model: 6 x an edge missing from the file (#1, #2, #3, #4, #5, ...)'],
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
  'import.meshRecordsRefused': [
    [{ why: 'format' }, 'a mesh\'s records not read (not a form of records this version reads); the mesh kept without '
      + 'them'],
    [{ why: 'recordsVersion' }, 'a mesh\'s records not read (measured by another version of the records); the mesh '
      + 'kept without them'],
    [{ why: 'digest' }, 'a mesh\'s records not read (the mesh or its model changed since they were written); the '
      + 'mesh kept without them'],
    [{ why: 'key' }, 'a mesh\'s records not read (a face the file doesn\'t have, or one given twice); the mesh kept '
      + 'without them'],
    [{ why: 'line' }, 'a mesh\'s records not read (a line that doesn\'t read); the mesh kept without them'],
    [{ why: 'truncated' }, 'a mesh\'s records not read (cut short); the mesh kept without them'],
  ],
  'import.styleByContext': [
    [{ kind: 'notChain' }, 'context-dependent style whose context does not start at a root or is not a chain'],
    [{ kind: 'notOccurrence' },
      'presentation style by context whose context is not one occurrence\'s placement shape'],
    [{ kind: 'asOcct' }, 'presentation style by context read as its occurrence\'s style, as OCCT writes them'],
  ],
  'import.namesUnmatched': [[{ names: ['bolt', 'a b'] }, 'no part or component named "bolt", "a b" to take']],
  'import.failed': [[{ operation: 'a3', error: 'no pool', code: 'noPool' }, 'import a3 couldn\'t be made: no pool']],
  'import.badAnchor': [[{ operation: 'a1', part: 'a1.9', detail: 'faces/face#12', key: 'tol' },
    'import a1: the anchor of a1.9 faces/face#12 has a bad tol; the detail is taken as unanchored']],
  'import.emptyAssemblies': [[{ count: 1, ids: [] }, 'an empty assembly (nothing drawn beneath) left out'],
    [{ count: 2, ids: [4, 9] }, '2 empty assemblies (nothing drawn beneath) left out (#4, #9)'],
    [{ count: 3, ids: [] }, '3 empty assemblies (nothing drawn beneath) left out']],
  'import.stretchesBaked': [[{ placements: 4, parts: 2, components: 1 }, '4 placements mirrored, scaled or sheared: '
    + 'their stretches baked into 2 copies of parts and 1 of components']],
  'import.brepNotStretched': [[{}, 'placed sheared or scaled unevenly, which its B-rep can\'t hold exactly: its exact '
    + 'geometry left out']],
  'import.brepStretched': [[{ text: 'a torus turned', code: 'brep.x' }, 'a torus turned']],
  'import.materialsMerged': [[{ part: 'p' }, 'part \'p\': several materials and no face ids; drawn in one']],
  'import.texturesIgnored': [[{}, 'textures are not supported: ignored']],
  'import.shearDropped': [[{ node: 1 }, 'node 1: its matrix has a shear, which glTF doesn\'t allow (a node\'s matrix '
    + 'must be a translation, rotation and scale): read without it'], [{ node: 0, name: 's' }, 'node \'s\': its '
    + 'matrix has a shear, which glTF doesn\'t allow (a node\'s matrix must be a translation, rotation and scale): '
    + 'read without it']],
  'import.filesMissing': [[{ files: ['a.bin', 'b.bin'] }, 'files not given: a.bin, b.bin']],
  'import.notGltf': [[{ error: 'bad' }, 'not glTF, or not readable: bad']],
  'import.gltfLog': [[{ text: 'odd' }, 'glTF reader: odd']],
  'import.manifoldIgnored': [[{ mesh: 2, why: 'layout' }, 'mesh 2\'s EXT_mesh_manifold set aside (its primitives or '
    + 'merge lists aren\'t as the extension asks): welded by position'], [{ mesh: 0, why: 'range' }, 'mesh 0\'s '
    + 'EXT_mesh_manifold set aside (a merge names a corner or vertex that isn\'t there): welded by position'],
  [{ mesh: 1, why: 'positions' }, 'mesh 1\'s EXT_mesh_manifold set aside (a merge joins two positions): welded by '
    + 'position']],
  'import.srgbColours': [[{ generator: 'W' }, 'colours read as sRGB: W writes them so (glTF\'s are linear)']],
  'import.instancesNotRestored': [[{}, 'the root\'s nodes and the tree disagree: instances not restored']],
  'import.notStl': [[{ size: 12 }, 'not STL: 12 bytes, neither binary STL nor text starting with "solid"']],
  'import.stlSize': [
    [{ count: 5, facets: 3, extraBytes: 0 }, 'the binary STL\'s header says 5 facets, its size holds 3: 3 read'],
    [{ count: 5, facets: 3, extraBytes: 7 },
      'the binary STL\'s header says 5 facets, its size holds 3 and 7 bytes more: 3 read']],
  'import.stlAttributes': [[{ facets: 4, first: 2 },
    '4 facets have attribute bytes (the first facet 2), which some writers use for colours: not read']],
  'import.stlText': [
    [{ problem: 'facet', count: 2, line: 9 }, '2 facets without three vertices, left out (the first at line 9)'],
    [{ problem: 'number', count: 1, line: 3 },
      '1 numbers that don\'t read, their facets left out (the first at line 3)'],
    [{ problem: 'token', count: 4, line: 1 }, '4 words that aren\'t STL\'s, skipped (the first at line 1)'],
    [{ problem: 'end', count: 1, line: 20 }, '1 times the file ended inside a solid (the first at line 20)']],
  'import.objText': [
    [{ problem: 'index', count: 2, line: 7 }, '2 vertex indices out of range, their elements left out (the first at '
      + 'line 7)'],
    [{ problem: 'number', count: 1, line: 3 },
      '1 numbers that don\'t read, their lines left out (the first at line 3)'],
    [{ problem: 'face', count: 3, line: 9 },
      '3 faces of fewer than three vertices or repeating one, left out (the first at line 9)'],
    [{ file: 'a.mtl', problem: 'material', count: 1, line: 2 },
      'a.mtl: 1 materials not defined, their faces without one (the first at line 2)'],
    [{ problem: 'freeForm', count: 5, line: 11 }, '5 free-form statements, not read (the first at line 11)'],
    [{ problem: 'keyword', count: 4, line: 1 }, '4 statements OBJ doesn\'t have, skipped (the first at line 1)']],
  'import.not3mf': [[{ error: 'no zip' }, 'not a 3MF package: no zip']],
  'import.noModel': [[{ path: 'a/b.model' }, 'no model: the package\'s model part a/b.model could not be read']],
  'import.relationshipsUnread': [[{ error: 'bad' }, 'the package\'s relationships could not be read: bad']],
  'import.relationshipsNoModel': [[{ path: '3D/m.model' },
    'the package\'s relationships name no 3D model: 3D/m.model read']],
  'import.modelPartMissing': [[{ path: 'p.model' }, 'model part p.model is not in the package']],
  'import.modelPartUnread': [[{ path: 'p.model', error: 'cut short' },
    'model part p.model could not be read: cut short']],
  'import.noModelElement': [[{ path: 'm' }, 'm: no 3MF model in it (its root element isn\'t a core <model>)']],
  'import.xml': [[{ path: 'm', kind: 'endsInMarkup', at: 12 }, 'm: the document ends inside markup at character 12'],
    [{ path: 'm', kind: 'doctype' }, 'm: a document type declaration, ignored'],
    [{ path: 'm', kind: 'loneLt', at: 3, text: '<' }, 'm: a lone < at character 3: "<"'],
    [{ path: 'm', kind: 'neverEnds', at: 4, text: '<a b="' }, 'm: markup that never ends at character 4: "<a b=\\""'],
    [{ path: 'm', kind: 'malformed', at: 5, text: '<a b>' }, 'm: malformed markup at character 5: "<a b>"']],
  'import.xmlMore': [[{ path: 'm', count: 4 }, 'm: ...']],
  'import.unitUnknown': [[{ path: 'm', unit: 'furlong' }, 'm: unknown unit \'furlong\': read as millimetres']],
  'import.extensionRequired': [
    [{ path: 'm', prefix: 's', namespace: 'u', name: 'slice extension' },
      'm: the file requires the slice extension, which isn\'t read: read without it'],
    [{ path: 'm', prefix: 'q', namespace: 'urn:q' },
      'm: the file requires the extension urn:q, which isn\'t read: read without it'],
    [{ path: 'm', prefix: 'z' },
      'm: the file requires the extension \'z\' (an undeclared prefix), which isn\'t read: read without it']],
  'import.notRead': [
    [{ path: 'm', count: 1, kind: 'textures', element: 'texture2d' },
      'm: textures are not supported: ignored (1 texture2d element)'],
    [{ path: 'm', count: 2, kind: 'textures', element: 'texture2dgroup' },
      'm: textures are not supported: ignored (2 texture2dgroup elements)'],
    [{ path: 'm', count: 1, kind: 'attribute', local: 'thing', namespace: 'urn:x' },
      'm: 1 object with namespace urn:x\'s thing attribute: only its mesh read'],
    [{ path: 'm', count: 2, kind: 'attribute', local: 'slicestackid', namespace: 'u', name: 'slice extension' },
      'm: 2 objects with the slice extension\'s slicestackid attribute: only its mesh read'],
    [{ path: 'm', count: 1, kind: 'element', local: 'x' }, 'm: 1 <x> element of no namespace not read'],
    [{ path: 'm', count: 2, kind: 'element', local: 'y', namespace: 'urn:y' },
      'm: 2 <y> elements of namespace urn:y not read']],
  'import.idInvalid': [[{ path: 'm', element: 'component' }, 'm: a component without a valid objectid: skipped'],
    [{ path: 'm', element: 'build item' }, 'm: a build item without a valid objectid: skipped'],
    [{ path: 'm', element: 'object' }, 'm: an object without a valid id: skipped'],
    [{ path: 'm', element: 'basematerials' }, 'm: a basematerials without a valid id: skipped'],
    [{ path: 'm', element: 'colorgroup' }, 'm: a colorgroup without a valid id: skipped']],
  'import.objectTwice': [[{ path: 'm', object: 3 }, 'm: object 3 defined twice: the first kept']],
  'import.colourBad': [[{ path: 'm', element: 'base', text: 'red' },
    'm: a base whose colour isn\'t #RRGGBB or #RRGGBBAA ("red"): grey'],
  [{ path: 'm', element: 'color' }, 'm: a color whose colour isn\'t #RRGGBB or #RRGGBBAA (undefined): grey']],
  'import.transformBad': [[{ path: 'm', element: 'build item', object: 2, text: '1 2' },
    'm: the build item of object 2\'s transform isn\'t 12 numbers ("1 2"): the identity'],
  [{ path: 'm', element: 'component', object: 4, text: 'x'.repeat(90) },
    `m: the component of object 4's transform isn't 12 numbers ("${'x'.repeat(80)}"): the identity`]],
  'import.meshBad': [[{ path: 'm', object: 1, problem: 'vertices', count: 2 },
    'm: object 1: 2 vertices without three numbers, put at 0'],
  [{ path: 'm', object: 1, problem: 'triangles', count: 3 },
    'm: object 1: 3 triangles without three distinct vertices of the mesh: left out'],
  [{ path: 'm', object: 5, problem: 'gradients', count: 1 },
    'm: object 5: 1 triangles with a property per corner: each given its first corner\'s']],
  'import.objectEmpty': [[{ path: 'm', object: 6 }, 'm: object 6 has no triangles']],
  'import.objectCycle': [[{ path: 'm', object: 7 }, 'm: object 7 contains itself: the inner use skipped']],
  'import.referenceSkipped': [[{ path: 'm', element: 'component', why: 'notRoot', to: '/o.model' },
    'm: a component referring to another model part (/o.model), which only the root model may do: skipped'],
  [{ path: 'm', element: 'build item', why: 'undefined', object: 9 },
    'm: a build item refers to object 9, which isn\'t defined: skipped']],
  'import.noColour': [[{ path: 'm', group: 4, why: 'undefined' }, 'm: property group 4 isn\'t defined: no colour'],
    [{ path: 'm', group: 4, why: 'unread', kind: 'texture2dgroup' },
      'm: colours from texture2dgroup 4 aren\'t read: no colour'],
    [{ path: 'm', group: 4, why: 'noEntry', entry: 8 }, 'm: property group 4 has no entry 8: no colour']],
  'import.ourFaces': [[{ path: 'm', object: 1 },
    'm: object 1: our faces (kerne:faces) don\'t match its triangles: faces by colour']],
  'import.ourTree': [[{ problem: 'notJson', error: 'bad' },
    'our tree metadata (kerne:tree) isn\'t JSON (bad): read as written'],
  [{ problem: 'noRoots' }, 'our tree metadata (kerne:tree) has no roots: read as written'],
  [{ problem: 'unread', count: 2 },
    'our tree metadata (kerne:tree): 2 nodes or placed parts unreadable or naming no build item, left out']],
  'import.ourProperties': [[{}, 'our properties metadata (kerne:properties) unreadable: left out']],
  'import.buildEmpty': [[{}, 'the build has no items: nothing to show']],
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
  [{ kind: 'loopNotChained' }, 'an edge loop whose edges don\'t meet at a shared vertex (read as the file gives it)'],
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
  assert.equal(kinds.size, 53);
});
