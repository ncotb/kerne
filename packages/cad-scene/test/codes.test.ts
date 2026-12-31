import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coded, type Diagnostic, DIAGNOSTIC_MESSAGES, type DiagnosticCode, failedError, FILL_SKIP_WORDS, hasCode,
  INVARIANT_WORDS, InvariantError, JOIN_SKIP_WORDS, type MeshProblem, messageOf, namedIds, problemsWords,
  openEdgesError, zipSkipWords } from '../src/index.ts';

// Each code's message, word for word (the wording under test: nothing reads it back).
test('codes: each builder\'s message from its data', () => {
  assert.equal(messageOf('mesh.facesFailed', { count: 3, faces: [] }), '3 faces failed to mesh');
  assert.equal(messageOf('mesh.facesFailed', { count: 2, faces: [7, 9] }), '2 faces failed to mesh: #7, #9');
  const eleven = Array.from({ length: 11 }, (_, i) => i + 1);
  assert.equal(messageOf('mesh.facesFailed', { count: 11, faces: eleven }),
    '11 faces failed to mesh: #1, #2, #3, #4, #5, #6, #7, #8, #9, #10, ...');
  assert.equal(messageOf('mesh.facesFailed', { count: 10, faces: eleven.slice(0, 10) }),
    '10 faces failed to mesh: #1, #2, #3, #4, #5, #6, #7, #8, #9, #10');
  assert.equal(messageOf('mesh.openEdges', { count: 2, edges: [4, 5] }),
    '2 edges along which the meshes of the faces they join don\'t meet: the mesh is open there');
  assert.equal(messageOf('mesh.causes', { causes: [{ face: 3, status: 'singular', cause: 'a pole' },
    { face: 4, status: 'unsupported' }, { face: 5, status: 'singular', cause: 'a pole' }] }),
  'faces failed to mesh, by cause: singular: a pole 2 (#3, #5); unsupported: cause not given 1 (#4)');
  assert.equal(messageOf('mesh.keptDefects', { defects: [{ entityId: 3, pastLimits: false, what: '2 triangles turned' },
    { entityId: 8, pastLimits: true, what: 'past the limits' }] }),
  'faces kept with defects: 2 (#3 (2 triangles turned), #8 (past the limits))');
  assert.equal(messageOf('mesh.notManifold', { open: 1, misoriented: 0, nonManifold: 2, vertices: 0, faces: [4, 5],
    edges: [{ kind: 'nonManifold', uses: [[4, 2], [5, 1]], on: [] }, { kind: 'nonManifold', uses: [[4, 3]], on: [] },
      { kind: 'nonManifold', uses: [[5, 1]], on: [6, 7] }, { kind: 'misoriented', uses: [[4, 1], [5, 1]], on: [8] }] }),
  'not a closed, oriented manifold over its closed shells: 3 mesh edges (1 used once, 2 used more than twice: on no '
    + 'edge its faces share, used 3 times: twice by #4, once by #5; inside face #4, used 3 times: 3 times by #4; on '
    + 'edge #6 or #7, used 1 times: once by #5; ...); faces #4, #5');
  assert.equal(messageOf('mesh.notManifold', { open: 0, misoriented: 1, nonManifold: 0, vertices: 1, faces: [2],
    edges: [{ kind: 'misoriented', uses: [[2, 1], [3, 1]], on: [9] }] }),
  'not a closed, oriented manifold over its closed shells: 1 mesh edge (1 used twice the same way: on edge #9, by #2 '
    + 'and #3) and 1 vertex whose triangles aren\'t one fan; faces #2');
  assert.equal(messageOf('mesh.notManifold', { open: 8, misoriented: 0, nonManifold: 0, vertices: 0, faces: [21, 23],
    edges: [], apart: 8 }), 'not a closed, oriented manifold over its closed shells: 8 mesh edges (8 used once (8 of '
    + 'them closed only by position, not by the model)); faces #21, #23');
  assert.equal(messageOf('smlib.retried', { retried: 3, improved: 2 }), '3 faces meshed badly in their shells, meshed '
    + 'again alone, unhealed, healed, with shorter edges or larger (2 better so)');
  assert.equal(messageOf('smlib.folded', { count: 4 }),
    '4 triangles SMLib made twice or folded back on themselves removed');
  const unavailable = (kind: 'missing' | 'loadFailed' | 'apiVersion' | 'notNode', reason = '') =>
    messageOf('smlib.nativeUnavailable', { kind, file: 'k.node', reason });
  assert.deepEqual([unavailable('missing'), unavailable('notNode'), unavailable('apiVersion'),
    unavailable('loadFailed', 'bad')], [
    'SMLib meshed with its WebAssembly module, not its native build: no k.node for this platform',
    'SMLib meshed with its WebAssembly module, not its native build: not in Node',
    'SMLib meshed with its WebAssembly module, not its native build: k.node is of another API version: rebuild it '
      + '(build.sh native)',
    'SMLib meshed with its WebAssembly module, not its native build: k.node failed to load (bad)']);
  assert.deepEqual((['missing', 'notNode', 'apiVersion', 'loadFailed'] as const).map((kind) =>
    messageOf('occt.nativeUnavailable', { kind, file: 'o.node', reason: kind === 'loadFailed' ? 'bad' : '' })), [
    'OCCT meshed with its WebAssembly module, not its native build: no o.node for this platform',
    'OCCT meshed with its WebAssembly module, not its native build: not in Node',
    'OCCT meshed with its WebAssembly module, not its native build: o.node is of another API version: rebuild it '
      + '(build.sh native)',
    'OCCT meshed with its WebAssembly module, not its native build: o.node failed to load (bad)']);
  assert.equal(messageOf('smlib.memoryCoarsened', { budget: 2 ** 31, estimate: 1.5 * 2 ** 30, from: 0.1, to: 0.4237 }),
    'SMLib: the part\'s estimated memory passed its budget (2.00 GiB, memoryBudget), so it was meshed at a linear '
    + 'deflection of 0.424 mm, not 0.1 mm (1.50 GiB estimated)');
  assert.equal(messageOf('smlib.memoryRefused', { budget: 2 ** 30, estimate: 3 * 2 ** 30, linearDeflection: 1000 }),
    'SMLib: the part\'s estimated memory (3.00 GiB) passes its budget (1.00 GiB, memoryBudget) even at a linear '
    + 'deflection of 1000 mm, so it was not meshed');
  assert.equal(messageOf('smlib.tessellateStatus', { statuses: [{ status: 1001, count: 1 }], faces: [] }),
    'SMLib\'s tessellator returned status 1001');
  assert.equal(messageOf('smlib.tessellateStatus', { statuses: [{ status: 1001, count: 2 }], faces: [] }),
    'SMLib\'s tessellator returned status 1001 (2 times)');
  assert.equal(coded('warning', 'smlib.tessellateStatus', { statuses: [{ status: 1001, count: 3 },
    { status: 1003, count: 1 }], faces: [17] }).message,
  'SMLib\'s tessellator returned status 1001 (3 times), status 1003: #17');
  assert.equal(namedIds([]), '');
  assert.equal(messageOf('occt.printed', { text: 'ERR StepFile : x', charsLeftOut: 0 }), 'OCCT: ERR StepFile : x');
  assert.equal(messageOf('occt.printed', { text: 'ab', charsLeftOut: 1 }), 'OCCT: ab...');
  assert.equal(messageOf('occt.printedLeftOut', { count: 3 }), 'OCCT: 3 more messages left out');
  assert.equal(messageOf('occt.facesUnmapped', { count: 3 }), '3 faces without a STEP entity id');
  assert.equal(messageOf('occt.curvesUnmapped', { count: 4 }), '4 curves without a STEP entity id');
  assert.equal(messageOf('occt.curvesNoPolygon', { count: 5 }), '5 curves failed to discretize');
  assert.equal(messageOf('tessellation.brepRefused', { count: 1, backend: 'b', formats: ['step', 'iges'] }),
    '1 B-rep part not meshed: the backend (b) takes step, iges, not B-rep models (cad-brep)');
  assert.equal(messageOf('tessellation.brepRefused', { count: 2, backend: 'b', formats: ['step'] }),
    '2 B-rep parts not meshed: the backend (b) takes step, not B-rep models (cad-brep)');
  const fails = 'the analysis target (a face in error, a mesh not a closed manifold where the target says so, or no '
    + 'mesh), so ';
  const none = 'nothing is written (the export refused): ';
  assert.equal(messageOf('target.partsFailing', { target: 'analysis', parts: [{ part: 0, id: 41 }], written: false }),
    `1 part fails ${fails}${none}#41`);
  const parts11 = Array.from({ length: 11 }, (_, i) => (i === 1 ? { part: i } : { part: i, id: 100 + i }));
  assert.equal(messageOf('target.partsFailing', { target: 'analysis', parts: parts11, written: false }),
    `11 parts fail ${fails}${none}#100, #part 1, #102, #103, #104, #105, #106, #107, #108, #109, ...`);
  assert.equal(messageOf('target.partsFailing', { target: 'analysis', parts: parts11.slice(0, 10), written: false }),
    `10 parts fail ${fails}${none}#100, #part 1, #102, #103, #104, #105, #106, #107, #108, #109`);
  assert.equal(messageOf('target.partsFailing', { target: 'analysis', parts: [{ part: 0, id: 41 }], written: true }),
    `1 part fails ${fails}it is written without meshes: #41`);
  assert.equal(messageOf('target.partsFailing', { target: 'analysis', parts: parts11.slice(0, 2), written: true }),
    `2 parts fail ${fails}they are written without meshes: #100, #part 1`);
  assert.equal(messageOf('target.partsFailing', { target: 'analysis', parts: parts11.slice(0, 2), written: true,
    meshes: true }), `2 parts fail ${fails}they are written with their meshes all the same: #100, #part 1`);
  assert.equal(messageOf('target.partsFailing', { target: 'analysis', parts: [{ part: 0, id: 41 }], written: true,
    meshes: false }), `1 part fails ${fails}it is written without meshes: #41`);
  assert.equal(messageOf('pool.oracleFailed', { error: 'E: x' }),
    'the area oracle (cad-oracle) failed to load, cad-scene\'s used: E: x');
  assert.equal(messageOf('pool.measureFailed', { error: 'E: y', code: 'timeout' }),
    'the part\'s face measures not made: E: y');
  assert.equal(messageOf('pool.recordInputsFailed', { error: 'E: y' }),
    'triage records without part size and expected counts: E: y');
  assert.equal(messageOf('pool.judgeFailed', { error: 'E: z' }), 'a mesh from the file not judged: E: z');
});

test('codes: coded gives the code, its data and the builder\'s message; hasCode tells the code', () => {
  const d = coded('error', 'mesh.facesFailed', { count: 1, faces: [4] });
  assert.deepEqual(d, { severity: 'error', message: '1 faces failed to mesh: #4', code: 'mesh.facesFailed',
    data: { count: 1, faces: [4] } });
  assert.ok(hasCode(d, 'mesh.facesFailed') && !hasCode(d, 'mesh.openEdges'));
  assert.ok(!hasCode({ severity: 'error', message: '1 faces failed to mesh: #4' } as { code?: DiagnosticCode },
    'mesh.facesFailed'));
  // A scene's diagnostic narrowed: its source still there to read (a type check: typecheck fails without it).
  const placed: Diagnostic = { ...d, source: { format: 'step', id: 7 } };
  assert.equal(hasCode(placed, 'mesh.facesFailed') ? placed.source?.id : undefined, 7);
  // Lists whole in the data, whatever the message names.
  const twelve = Array.from({ length: 12 }, (_, i) => 100 + i);
  assert.deepEqual(failedError(twelve).data, { count: 12, faces: twelve });
  assert.deepEqual(openEdgesError(twelve).data, { count: 12, edges: twelve });
  assert.deepEqual(openEdgesError(3).data, { count: 3 });
  // Every code has a builder (healing's: heal-codes.test.ts; the importers': import-codes.test.ts; the exporters':
  // export-codes.test.ts; tess-kerne's: kerne-codes.test.ts; the scene editor's: edit-codes.test.ts).
  assert.deepEqual(Object.keys(DIAGNOSTIC_MESSAGES).filter((k) => !/^(heal|import|export|kerne|edit)\./.test(k))
    .sort(), ['appearance.firstOfSeveral', 'appearance.malformed', 'appearance.noMatch', 'appearance.otherModel',
    'appearance.unwritable',
    'appearance.version', 'build.warning', 'face.noTriangles', 'face.verdict', 'fallback.faces',
    'fallback.failedToo', 'fallback.noBetter', 'fallback.part', 'fallback.wire', 'mesh.areaOff',
    'mesh.causes', 'mesh.degenerate', 'mesh.facesFailed', 'mesh.filled', 'mesh.joined', 'mesh.keptDefects',
    'mesh.manyFaces', 'mesh.measuresReplaced', 'mesh.notManifold', 'mesh.openEdges', 'mesh.outlineFailed',
    'mesh.partFailed',
    'mesh.shellsTurned', 'mesh.timeLimitRaised', 'mesh.turned', 'mesh.wiresMissing', 'mesh.zipped',
    'occt.curvesNoPolygon',
    'occt.curvesUnmapped', 'occt.facesUnmapped', 'occt.nativeUnavailable', 'occt.printed', 'occt.printedLeftOut',
    'pool.judgeFailed',
    'pool.measureFailed',
    'pool.oracleFailed', 'pool.recordInputsFailed',
    'smlib.folded', 'smlib.memoryCoarsened', 'smlib.memoryRefused', 'smlib.nativeUnavailable', 'smlib.retried',
    'smlib.tessellateStatus',
    'target.partsFailing', 'target.summary',
    'tessellation.brepRefused', 'tessellation.failed']);
});

test('codes: the appearance file\'s messages from their data', () => {
  const m = messageOf;
  assert.equal(m('appearance.malformed', { at: '', reason: 'json' }), 'the appearance file isn\'t JSON');
  assert.equal(m('appearance.malformed', { at: 'kerne', reason: 'notAppearance' }),
    'the appearance file isn\'t an appearance file (no "kerne": "appearance") at kerne');
  assert.equal(m('appearance.malformed', { at: 'overrides', reason: 'notList' }),
    'the appearance file has no list of overrides at overrides');
  assert.equal(m('appearance.malformed', { at: 'overrides[1].hidden', reason: 'type' }),
    'the appearance file has a value of the wrong type at overrides[1].hidden');
  assert.equal(m('appearance.malformed', { at: 'overrides[0].alpha', reason: 'range' }),
    'the appearance file has an alpha outside 0 to 1 at overrides[0].alpha');
  assert.equal(m('appearance.malformed', { at: 'overrides[0].colour', reason: 'unknown' }),
    'the appearance file has a field it doesn\'t take at overrides[0].colour');
  assert.equal(m('appearance.version', { version: '2', supported: [1] }),
    'the appearance file\'s version 2 isn\'t read (only 1)');
  assert.equal(m('appearance.otherModel', { name: 'm.stp' }), 'the appearance file was made on m.stp, not this one: '
    + 'its keys may name other nodes, or none');
  assert.equal(m('appearance.otherModel', {}), 'the appearance file was made on another model, not this one: its keys '
    + 'may name other nodes, or none');
  assert.equal(m('appearance.noMatch', { key: 'A/B:3' }), 'appearance: A/B:3 names no node of the model, its override '
    + 'left out');
  assert.equal(m('appearance.firstOfSeveral', { key: 'A/B', segment: 'B', count: 3 }),
    'appearance: A/B: B is the first of 3 of that name (B:2 the second)');
  assert.equal(m('appearance.unwritable', { what: 'faceHidden', count: 1 }), '1 hidden face written shown: the '
    + 'formats have no hiding of one face of a placed part');
  assert.equal(m('appearance.unwritable', { what: 'faceHidden', count: 2 }), '2 hidden faces written shown: the '
    + 'formats have no hiding of one face of a placed part');
  assert.equal(m('appearance.unwritable', { what: 'triangleEdges', count: 1 }), 'triangle edges aren\'t written: the '
    + 'formats have no such setting');
});

test('codes: the mesh notes\' and the tessellation\'s messages from their data', () => {
  const m = messageOf;
  assert.equal(m('mesh.joined', { edges: [4] }), '1 edge joined exactly: the meshes of the faces it joins made to '
    + 'share their points along it');
  assert.equal(m('mesh.joined', { edges: [4, 5] }), '2 edges joined exactly: the meshes of the faces they join made '
    + 'to share their points along them');
  assert.equal(m('mesh.zipped', { edges: [4, 5], faces: [21] }), '2 edges zipped: a face\'s mesh from the other '
    + 'backend made again along them to meet the neighbours\' points (#21)');
  const eleven = Array.from({ length: 11 }, (_, i) => i + 1);
  assert.equal(m('mesh.zipped', { edges: [4], faces: eleven }), '1 edge zipped: faces\' meshes from the other '
    + 'backend made again along it to meet the neighbours\' points (#1, #2, #3, #4, #5, #6, #7, #8, #9, #10, ...)');
  assert.equal(m('mesh.manyFaces', { edges: [{ edge: 11, polylines: 1, gap: 0 }, { edge: 12, polylines: 3,
    gap: 0.25 }] }), '2 open edges of three or more faces not zipped (not a manifold in the model: left to the '
    + 'join): #11 (1 polyline), #12 (its 3 polylines up to 0.250 apart)');
  assert.equal(m('mesh.filled', { faces: [5], wide: [], folded: [] }), '1 face no backend meshed filled from its '
    + 'neighbours\' points along its edges (narrower than the deflection): #5');
  assert.equal(m('mesh.filled', { faces: [5, 6], wide: [5], folded: [5, 6] }), '2 faces no backend meshed filled '
    + 'from their neighbours\' points along their edges (narrower than the deflection, or than its tolerance: #5): '
    + '#5, #6; their rim\'s sides crossing within their tolerance, a triangle of the fill turned over: #5, #6');
  assert.equal(m('mesh.turned', { shells: [3, null] }), '2 shells of solids facing into the material turned over in '
    + 'the mesh (its volume of the wrong sign: the source gives them facing the wrong way; the B-rep keeps the '
    + 'source\'s orientation): #3, ...');
  assert.equal(m('mesh.turned', { shells: [null] }), '1 shell of solids facing into the material turned over in the '
    + 'mesh (its volume of the wrong sign: the source gives it facing the wrong way; the B-rep keeps the source\'s '
    + 'orientation)');
  assert.equal(m('mesh.turned', { shells: [3], healed: 'x' }), '1 shell of solids meshed by x facing into the '
    + 'material, against the healed model\'s orientation, turned over in the mesh: #3');
  assert.equal(m('mesh.shellsTurned', { count: 1 }), '1 closed shell turned over (inside out, and inside no other '
    + 'shell)');
  assert.equal(m('mesh.degenerate', { count: 2 }), '2 degenerate triangles dropped (two corners at one position)');
  assert.equal(m('mesh.areaOff', { faces: [5] }), '1 face meshed short of or over its measured area: #5');
  assert.equal(m('mesh.measuresReplaced', { count: 1, beyond: 0.01 }), '1 face\'s measured area replaced by the '
    + 'area oracle\'s (the backend\'s more than 1% off, or unsound)');
  assert.equal(m('mesh.wiresMissing', { curves: [4], points: [5, 6], backend: 'b' }), '1 wireframe curve (#4) and 2 '
    + 'points (#5, #6) not meshed by b (left out of its result)');
  assert.equal(m('tessellation.failed', { error: 'e' }), 'tessellation failed: e');
  assert.equal(m('tessellation.failed', { error: 'e', errorCode: 'timeout', timeoutMs: 200 }),
    'tessellation failed: e');
  assert.equal(m('mesh.outlineFailed', { error: 'e' }), 'outlining the faces that failed: e');
  assert.equal(m('build.warning', { builder: 'SMLib builder', kind: 'k', ids: [], reason: 'r' }), 'SMLib builder: r');
  assert.equal(m('mesh.timeLimitRaised', { backend: 'b', fromMs: 120_000, toMs: 1_237_500, cpu: true,
    expected: 9_900_000, msPerTriangle: 0.125 }), 'b: the part\'s time limit raised from 120 s to 1237.5 s of CPU time '
    + 'for its 9,900,000 expected triangles');
  assert.equal(m('mesh.timeLimitRaised', { backend: 'b', fromMs: 1000, toMs: 2000, cpu: false, expected: 8,
    msPerTriangle: 250 }), 'b: the part\'s time limit raised from 1 s to 2 s for its 8 expected triangles');
  assert.equal(m('mesh.partFailed', { backend: 'tess-kerne', kind: 'notModel', reason: 'no faces' }),
    'tess-kerne: no faces');
});

test('codes: the verdicts\' and the fallback\'s messages from their data', () => {
  const m = messageOf, target = { name: 'rendering', minAngle: Math.PI / 18 };
  // (Problems as carried words: problemsWords's own words are pinned below.)
  const x: MeshProblem[] = [{ kind: 'said', text: 'x', code: 'c', data: {} }];
  assert.equal(m('face.verdict', { face: 3, target, error: true, by: 'a', findings: [{ criterion: 'crit-distance',
    value: 0.5, limit: 0.1 }, { criterion: 'crit-manifold', value: 1 },
    { criterion: 'crit-area', value: 0.9, limit: 1, ratio: 0.1 }],
  fallback: { by: 'b', criteria: ['crit-complete', 'crit-area'] } }),
    'face #3: up to 0.5 mm off its surface, past 0.1; 1 edge not manifold or not sewn; its mesh\'s area 0.9 '
    + 'against 1 (10 % short) (a\'s mesh; an error under the rendering target\'s limits, so withheld); the '
    + 'fallback\'s (b) mesh of it is in error too (no triangles, its area off the measured area)');
  assert.equal(m('face.verdict', { face: 3, target, error: true, by: 'a', findings: [{ criterion: 'crit-distance',
    value: 0.5, limit: 0.1, sampled: true }, { criterion: 'crit-angle', value: 45, limit: 15,
    sampled: true }] }),
    'face #3: up to 0.5 mm off its surface where sampled, past 0.1; its normals up to 45 deg off where sampled, '
    + 'past 15 (a\'s mesh; an error under the rendering target\'s limits, so withheld)');
  assert.equal(m('face.verdict', { face: 3, target, error: true, by: 'a', findings: [{ criterion:
    'crit-edge-distance', value: 0.3, limit: 0.1, sampled: true, edge: 12 }, { criterion: 'crit-edge-distance',
    value: 0.2, limit: 0.1 }], fallback: { by: 'b', criteria: ['crit-edge-distance'] } }),
    'face #3: its edge #12 up to 0.3 mm off its curve where sampled, past 0.1; its edge up to 0.2 mm off its curve, '
    + 'past 0.1 (a\'s mesh; an error under the rendering target\'s limits, so withheld); the fallback\'s (b) mesh of '
    + 'it is in error too (an edge off its curve past the linear deflection)');
  assert.equal(m('face.verdict', { face: 3, target, error: true, by: 'a', findings: [{ criterion: 'crit-manifold',
    value: 2 }], kept: true }),
    'face #3: 2 edges not manifold or not sewn (a\'s mesh; an error under the rendering target\'s limits, kept as '
    + 'asked)');
  assert.equal(m('face.noTriangles', { face: 3, by: ['a', 'b'], target }), 'face #3: no triangles (neither a nor b '
    + 'meshed it)');
  assert.equal(m('face.noTriangles', { face: 3, by: ['a'], target, fallback: { by: 'b',
    criteria: ['crit-distance'] } }),
    'face #3: no triangles (a didn\'t mesh it); the fallback\'s (b) mesh of it is in error too (off its surface past '
    + 'the linear deflection)');
  assert.equal(m('face.noTriangles', { face: 3, by: ['a'], target, fallback: { by: 'b', criteria: [] } }),
    'face #3: no triangles (a didn\'t mesh it)');
  const seven = [3, 4, 5, 6, 7, 8, 9];
  assert.equal(m('target.summary', { target, withheld: [1, 2], warned: seven,
    errors: [{ criterion: 'crit-complete', faces: [1, 2] }],
    warnings: [{ criterion: 'crit-smallest-angle', faces: seven }, { criterion: 'crit-distance', faces: [3] }] }),
    '2 faces withheld as errors under the rendering target\'s limits (no triangles 2); 7 faces warned of under the '
    + 'rendering target\'s limits (a triangle angle under 10 deg 7: #3, #4, #5, #6, #7, ... (2 more); off its '
    + 'surface past the linear deflection 1)');
  assert.equal(m('target.summary', { target: { ...target, maxEdge: 0.1 }, withheld: [], warned: [3], errors: [],
    warnings: [{ criterion: 'crit-longest-edge', faces: [3] }, { criterion: 'crit-complete', faces: [3] }] }),
    '1 face warned of under the rendering target\'s limits (an edge longer than 10 % of the part\'s size 1: #3; '
    + 'meshed only by the sliver fill 1)');
  assert.equal(m('target.summary', { target, withheld: [], kept: [1, 2], warned: [],
    errors: [{ criterion: 'crit-complete', faces: [1, 2] }], warnings: [] }),
    '2 faces in error under the rendering target\'s limits kept as asked (no triangles 2)');
  assert.equal(m('fallback.part', { primary: 'a', fallback: 'b', problems: x, wires: { curves: [4], points: [] } }),
    'meshed by the fallback backend (b), since a\'s mesh had problems: x; 1 wireframe curve (#4) left out of a\'s '
    + 'result');
  assert.equal(m('fallback.part', { primary: 'a', fallback: 'b', wires: { curves: [], points: [5] } }),
    'meshed by the fallback backend (b), 1 point (#5) left out of a\'s result');
  assert.equal(m('fallback.faces', { primary: 'a', fallback: 'b', target: 'rendering', problems: x, faces: [1,
    2] }), '2 faces meshed by the fallback backend (b) under the rendering target, since a\'s mesh had problems: x: '
    + '#1, #2');
  assert.equal(m('fallback.wire', { kind: 'curve', id: 4, primary: 'a', fallback: 'b' }), 'wireframe curve #4 meshed '
    + 'by the fallback backend (b), which a\'s result left out');
  assert.equal(m('fallback.wire', { kind: 'point', id: 5, primary: 'a', fallback: 'b' }), 'point #5 meshed by the '
    + 'fallback backend (b), which a\'s result left out');
  assert.equal(m('fallback.noBetter', { primary: 'a', fallback: 'b', problems: x, target: 'rendering' }),
    'the fallback backend (b) did no better than a under the rendering target (x), so a\'s mesh is kept');
  assert.equal(m('fallback.failedToo', { fallback: 'b', error: 'e' }), 'the fallback backend (b) failed too: e');
});

test('problemsWords: each kind of a mesh\'s problems in words, joined', () => {
  const shells = { open: 2, misoriented: 0, nonManifold: 0, vertices: 0, faces: [21], edges: [] };
  const cases: [MeshProblem, string][] = [
    [{ kind: 'threw', error: 'boom', errorCode: 'timeout', timeoutMs: 5 }, 'failed: boom'],
    [{ kind: 'noTriangles' }, 'no triangles'],
    [{ kind: 'faces', how: 'failed', count: 1 }, '1 face without triangles'],
    [{ kind: 'faces', how: 'failed', count: 2 }, '2 faces without triangles'],
    [{ kind: 'faces', how: 'partly', count: 1 }, '1 face meshed only in part'],
    [{ kind: 'faces', how: 'excess', count: 1 }, '1 face meshed over its area'],
    [{ kind: 'faces', how: 'excess', count: 3 }, '3 faces meshed over their area'],
    [{ kind: 'pastLimits', count: 1 }, '1 face kept with a defect past the backend\'s limits'],
    [{ kind: 'open', count: 1 }, 'open along 1 edge'],
    [{ kind: 'open', count: 4 }, 'open along 4 edges'],
    [{ kind: 'notManifold', shells }, messageOf('mesh.notManifold', shells)],
    [{ kind: 'target', count: 1, on: 'error', target: 'rendering' }, '1 face in error under the rendering target'],
    [{ kind: 'target', count: 2, on: 'warn', target: 'analysis' }, '2 faces missing a true limit under the analysis '
      + 'target'],
    [{ kind: 'said', text: 'it broke', code: 'c', data: {} }, 'it broke'],
  ];
  for (const [p, w] of cases) assert.equal(problemsWords([p]), w, p.kind);
  assert.equal(problemsWords(cases.slice(1, 3).map(([p]) => p)), 'no triangles; 1 face without triangles');
  assert.equal(problemsWords([]), '');
});

// The skip reasons' words (joinEdges', fillFaces', zipFaces'), pinned: nothing reads them back.
test('skip reasons: each kind\'s words, a zip\'s band\'s with it', () => {
  assert.equal(JOIN_SKIP_WORDS.cornersApart, 'the faces\' corners apart by more than the corner distance');
  assert.equal(JOIN_SKIP_WORDS.stillOpen, 'joined, still open');
  assert.equal(FILL_SKIP_WORDS.widerThanTolerance, 'wider than the deflection and its tolerance');
  assert.equal(FILL_SKIP_WORDS.rimManyPoints, 'its rim of too many points');
  assert.equal(zipSkipWords({ kind: 'manyFaces' }), 'an open edge of three or more faces');
  assert.equal(zipSkipWords({ kind: 'bandNotZipped', band: 'closedRun' }), 'its band not zipped (a closed run)');
  assert.equal(zipSkipWords({ kind: 'bandNotZipped' }), 'its band not zipped ()');
  assert.equal(zipSkipWords({ kind: 'neitherZipped', band: 'ringFacesNoWay' }), 'neither its band (a ring whose band '
    + 'faces no way throughout) nor its loop (no triangle facing the face\'s way) zipped');
});

// InvariantError: no input reaches its guards (joinEdges' and zipFaces'), so its class, code and words alone.
test('InvariantError: its code and id, its words', () => {
  const e = new InvariantError('openEdgeNoPolyline', 9);
  assert.deepEqual([e instanceof Error, e.name, e.code, e.id], [true, 'InvariantError', 'openEdgeNoPolyline', 9]);
  assert.equal(e.message, 'invariant broken: an open edge (openEdges) without a polyline (#9)');
  assert.equal(INVARIANT_WORDS.runNoPolyline, 'a zip run\'s coedge, open or free, without a polyline');
  assert.equal(INVARIANT_WORDS.segmentNoTriangle,
    'a face\'s boundary segment along a joined edge on none of its triangles');
});
