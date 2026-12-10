import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { coded, type DiagnosticCode, type DiagnosticData, idsNamed, type Named, type NamedKind } from '../src/index.ts';

const of = (kind: NamedKind) => (...ids: number[]): Named[] => ids.map((id) => ({ kind, id }));
const face = of('face'), edge = of('edge'), vertex = of('vertex'), shell = of('shell'), curve = of('curve');
const coedge = of('coedge'), point = of('point'), entity = of('entity');
const row = (id: number, r = 0) => ({ id, row: r });
const ce = (c: number, e: number) => ({ coedge: c, edge: e });
const target = { name: 'rendering', minAngle: 10 };

/**
 * Each code's data and the entities it names, written from the data's meaning: each once, in the data's order; ids
 * 0 (rows without one) none.
 */
const CASES: { [C in DiagnosticCode]: [DiagnosticData[C], Named[]][] } = {
  'mesh.facesFailed': [[{ count: 2, faces: [7, 9] }, face(7, 9)]],
  'kerne.unsplit': [[{ faces: [3, 0, 4] }, face(3, 4)]],
  'kerne.unsettled': [[{ faces: [5] }, face(5)]],
  'kerne.capped': [[{ faces: [6, 7] }, face(6, 7)]],
  'kerne.refused': [[{ faces: [2, 8], triangles: 3, poleSlivers: 0, by: { normalSpread: 3 } }, face(2, 8)]],
  'kerne.thinTriangles': [[{ faces: [4], triangles: 1, byDegrees: [1, 0, 0, 0, 0, 0], area: 1, boundary: 0, frozen: 0,
    floor: 0, beside: 0, exempt: 0 }, face(4)]],
  'kerne.curvesLeftOut': [[{ curves: [9, 0, 2] }, curve(9, 2)]],
  'kerne.curvesUnconverged': [[{ curves: [5] }, curve(5)]],
  'kerne.ringBlocked': [[{ faces: [{ face: 3, rounds: 1 }, { face: 4, rounds: 2 }] }, face(3, 4)]],
  'kerne.overBudget': [[{ face: 7, expected: 10, budget: 5 }, face(7)]],
  'kerne.memoryCapped': [[{ faces: [{ face: 3, from: 2, to: 1 }], budget: 1 }, face(3)]],
  'kerne.graded': [[{ faces: [{ face: 2, stretch: 1.5 }] }, face(2)]],
  'kerne.splitsDropped': [[{ faces: [{ face: 6, count: 1 }] }, face(6)]],
  'kerne.sampled': [[{ faces: [1] }, face(1)]],
  'kerne.fanned': [[{ faces: [4, 7] }, face(4, 7)]],
  'kerne.stripped': [[{ faces: [{ face: 8, width: 0.1 }] }, face(8)]],
  'kerne.curled': [[{ faces: [5] }, face(5)]],
  'kerne.projections': [[{ within: 1, past: 1, byInversion: 0 }, []]],
  'kerne.loosened': [[{ faces: [3] }, face(3)]],
  'kerne.traceFallbacks': [[{ samples: [{ edge: 4, t: 0, distance: 0, kind: 'k', why: 'w' }, { edge: 6, t: 1,
    distance: 0, kind: 'k', why: 'w' }], local: 0 }, edge(4, 6)]],
  'kerne.tangles': [[{ tangles: [{ edge: 7, lo: 0, hi: 1, reach: 0, faces: [1, 2] }] }, [...edge(7), ...face(1, 2)]]],
  'kerne.folded': [[{ folds: 2, faces: [1] }, face(1)]],
  'kerne.holesOnly': [[{ faces: [6] }, face(6)]],
  'kerne.againstSense': [[{ faces: [0, 3] }, face(3)]],
  'mesh.openEdges': [[{ count: 2, edges: [4, 5] }, edge(4, 5)], [{ count: 2 }, []]],
  'mesh.notManifold': [[{ open: 0, misoriented: 1, nonManifold: 1, vertices: 0, faces: [2, 3],
    edges: [{ kind: 'misoriented', uses: [[2, 1], [3, 1]], on: [9] },
      { kind: 'nonManifold', uses: [[4, 3]], on: [] }] },
  [...face(2, 3), ...edge(9), ...face(4)]]],
  'mesh.causes': [[{ causes: [{ face: 3, status: 's' }, { face: 5, status: 's' }] }, face(3, 5)]],
  'mesh.keptDefects': [[{ defects: [{ entityId: 3, pastLimits: false, what: 'x' }, { entityId: 8, pastLimits: true,
    what: 'y', offSurface: { kind: 'vertex', id: 12, distance: 1 } }] }, [...face(3, 8), ...vertex(12)]]],
  'mesh.joined': [[{ edges: [1, 2] }, edge(1, 2)]],
  'mesh.zipped': [[{ edges: [1], faces: [5, 6] }, [...edge(1), ...face(5, 6)]]],
  'mesh.manyFaces': [[{ edges: [{ edge: 4, polylines: 3, gap: 0.1 }] }, edge(4)]],
  'mesh.filled': [[{ faces: [1, 2], wide: [2, 3], folded: [4] }, face(1, 2, 3, 4)]],
  'mesh.turned': [[{ shells: [7, null, 8] }, shell(7, 8)]],
  'mesh.shellsTurned': [[{ count: 2 }, []]],
  'mesh.degenerate': [[{ count: 2 }, []]],
  'mesh.areaOff': [[{ faces: [3] }, face(3)]],
  'mesh.measuresReplaced': [[{ count: 2, beyond: 1 }, []]],
  'mesh.wiresMissing': [[{ curves: [5], points: [6], backend: 'b' }, [...curve(5), ...point(6)]]],
  'mesh.partFailed': [[{ backend: 'b', kind: 'k', reason: 'r' }, []]],
  'build.warning': [[{ builder: 'b', kind: 'k', ids: [31, 32], reason: 'r' }, entity(31, 32)]],
  'mesh.outlineFailed': [[{ error: 'x' }, []]],
  'tessellation.failed': [[{ error: 'x', errorCode: 'cpuTimeout', timeoutMs: 5 }, []]],
  'face.verdict': [[{ face: 4, target, error: true, by: 'b', findings: [] }, face(4)]],
  'face.noTriangles': [[{ face: 5, by: ['b'], target }, face(5)]],
  'target.summary': [[{ target, withheld: [1], warned: [2], errors: [{ criterion: 'a', faces: [3, 1] }],
    warnings: [{ criterion: 'b', faces: [4] }] }, face(1, 2, 3, 4)]],
  'fallback.part': [[{ primary: 'p', fallback: 'f', problems: [{ kind: 'notManifold', shells: { open: 1,
    misoriented: 0, nonManifold: 0, vertices: 0, faces: [6], edges: [] } }, { kind: 'said', text: 't',
    code: 'mesh.facesFailed', data: { count: 1, faces: [9] } }], wires: { curves: [3], points: [4] } },
  [...face(6, 9), ...curve(3), ...point(4)]], [{ primary: 'p', fallback: 'f' }, []]],
  'fallback.faces': [[{ primary: 'p', fallback: 'f', target: 't', problems: [{ kind: 'open', count: 2 }],
    faces: [3, 4] }, face(3, 4)]],
  'fallback.face': [[{ face: 7, primary: 'p', fallback: 'f', problems: [{ kind: 'said', text: 't',
    code: 'brep.vertexPoint', data: { row: 1, id: 41 } }] }, [...face(7), ...vertex(41)]]],
  'fallback.wire': [[{ kind: 'point', id: 8, primary: 'p', fallback: 'f' }, point(8)]],
  'fallback.noBetter': [[{ primary: 'p', fallback: 'f', problems: [{ kind: 'threw', error: 'x' },
    { kind: 'said', text: 't' }] }, []]],
  'fallback.failedToo': [[{ fallback: 'f', error: 'x' }, []]],
  'smlib.retried': [[{ retried: 1, improved: 1 }, []]],
  'smlib.folded': [[{ count: 1 }, []]],
  'smlib.tessellateStatus': [[{ statuses: [{ status: 1001, count: 2 }], faces: [5, 6] }, face(5, 6)],
    [{ statuses: [{ status: 1001, count: 1 }], faces: [] }, []]],
  'occt.printed': [[{ text: 't', charsLeftOut: 5 }, []]],
  'occt.printedLeftOut': [[{ count: 1 }, []]],
  'cache.cachedFailure': [[{ at: 'a' }, []]],
  'heal.facesTurned': [[{ faces: 3, shells: [row(4), row(0, 2)] }, shell(4)]],
  'heal.edgeTwiceLeft': [[{ shell: row(5), why: 'noTurning' }, shell(5)]],
  'heal.sensesFlipped': [[{ faces: [row(6), row(7)], inClosed: 1, inSheets: 1 }, face(6, 7)]],
  'heal.sensesLeft': [[{ faces: [row(6)], why: 'alone' }, face(6)]],
  'heal.shellsTurned': [[{ shells: [{ shell: row(8), by: 'both', volume: 1 }] }, shell(8)]],
  'heal.shellDisagrees': [[{ shell: row(0, 2), volume: 1, side: 'inside' }, []]],
  'heal.shellOrientedBy': [[{ shell: row(9), by: 'volume', why: 'winds' }, shell(9)]],
  'heal.shellShares': [[{ shell: row(9) }, shell(9)]],
  'heal.tightCaught': [[{ faces: [row(10)], fit: 0.1, tightest: 0.01 }, face(10)]],
  'heal.tightLeft': [[{ faces: [row(10)], fit: 0.1 }, face(10)]],
  'heal.strayPoleKept': [[{ count: 1 }, []]],
  'heal.strayPoles': [[{ moves: [{ curve: row(11), pole: 2, out: 3 }], size: 1, far: 2, span: 0.1 }, curve(11)]],
  'heal.trimOvershoot': [[{ trimmed: [{ face: 12, edges: [13, 14], vertex: 15, moved: 0.1, tails: [0.1, 0.2],
    tolBefore: 0.1, tolAfter: 0.2 }], dropped: 0 }, [...face(12), ...edge(13, 14), ...vertex(15)]]],
  'heal.looseSide': [[{ faces: [row(16)], how: 'undecided' }, face(16)]],
  'heal.vertexSplit': [[{ split: [{ vertex: 17, added: 1, distance: 0.1, tolerance: 0.01, edges: [18, 0] }] },
    [...vertex(17), ...edge(18)]]],
  'heal.vertexOnEdge': [[{ touched: [{ kind: 'split', face: 19, other: 20, vertex: 21, gap: 0 }, { kind: 'merged',
    face: 19, other: 22, vertex: 23, gap: 0 }], pcurvesDropped: 0 },
  [...face(19), ...edge(20), ...vertex(21, 22, 23)]]],
  'heal.poleClose': [[{ closed: [{ face: 24, edge: 25, distances: [0, 0], offSurface: [0], tolerance: 0.1 }] },
    [...face(24), ...edge(25)]]],
  'heal.shortEdgeCollapse': [[{ collapsed: [{ edge: 26, length: 0.001 }], vertices: 1, removed: [27] },
    [...edge(26), ...face(27)]]],
  'heal.loopsSettled': [[{ turned: [row(28)], reversed: [row(29)], alone: [row(30)] }, face(28, 29, 30)]],
  'heal.loopsLeft': [[{ faces: [row(31)] }, face(31)]],
  'heal.loopWound': [[{ face: 32, winding: 2, edge: 33 }, [...face(32), ...edge(33)]]],
  'heal.faceLeft': [[{ fix: 'f', face: 34, why: { kind: 'noEdgeAlone' } }, face(34)],
    [{ fix: 'f', face: 34, why: { kind: 'edgeMovedFar', edge: 35, length: 1, moved: 2 } }, [...face(34), ...edge(35)]],
    [{ fix: 'f', face: 34, why: { kind: 'crossesInUv', face: 36 } }, face(34, 36)],
    [{ fix: 'f', face: 34, why: { kind: 'edgesEach', edges: 2 } }, face(34)]],
  'heal.segmentJoin': [[{ face: 35, loops: 1, turned: 0, moved: 0, gap: 0, tolerance: 0.1 }, face(35)]],
  'heal.sliverRemoved': [[{ face: 36, length: 1, width: 0.01, tolerance: 0.1, sides: [37, 38], ends: [39], moved: 0,
    grown: null }, [...face(36), ...edge(37, 38), ...vertex(39)]]],
  'heal.flatPieceDropped': [[{ faces: [51, 52], area: 2, volume: 0, tolerance: 0.01 }, face(51, 52)]],
  'heal.coincidentEdges': [[{ merged: [{ face: 40, edges: [41, 42], length: 1, distance: 0, tolerance: 0.1,
    grown: null, onImages: false }], removed: [43], pcurvesDropped: 0, part: 0.1 }, [...face(40), ...edge(41, 42),
    ...face(43)]]],
  'heal.tracesKept': [[{ count: 1, grown: 0, worst: 0, examples: [ce(44, 45)] }, [...coedge(44), ...edge(45)]]],
  'heal.tracesBare': [[{ count: 1, why: 'fitShort', examples: [ce(44, 45)] }, [...coedge(44), ...edge(45)]]],
  'heal.tracesStopped': [[{ count: 1, examples: [{ ...ce(44, 45), at: 0, stop: 's' }] },
    [...coedge(44), ...edge(45)]]],
  'heal.pcurvesMade': [[{ count: 1, fix: 'f', worst: 0, examples: [ce(46, 47)] }, [...coedge(46), ...edge(47)]]],
  'heal.pcurvesNotMade': [[{ count: 1, fix: 'f', why: 'notMade', examples: [ce(46, 47)] },
    [...coedge(46), ...edge(47)]]],
  'heal.pcurvesOnPlane': [[{ count: 1, worst: 0, examples: [ce(46, 47)] }, [...coedge(46), ...edge(47)]]],
  'heal.pcurvesNotOnPlane': [[{ count: 1, why: 'not3d', examples: [ce(46, 47)] }, [...coedge(46), ...edge(47)]]],
  'heal.pcurvesReparam': [[{ count: 1, examples: [ce(46, 47)] }, [...coedge(46), ...edge(47)]]],
  'heal.pcurvesToRange': [[{ count: 1, examples: [ce(46, 47)] }, [...coedge(46), ...edge(47)]]],
  'heal.pcurvesReparamKind': [[{ count: 1, examples: [ce(46, 47)] }, [...coedge(46), ...edge(47)]]],
  'heal.pcurvesUndecided': [[{ count: 1, examples: [ce(46, 47)] }, [...coedge(46), ...edge(47)]]],
  'heal.pcurvesOnDomain': [[{ count: 1, fix: 'f', past: 0, moved: 0, examples: [ce(46, 47)] },
    [...coedge(46), ...edge(47)]]],
  'heal.pcurvesReplaced': [[{ replaced: 1, dropped: 0, worstGiven: 0, worstNew: 0, examples: [ce(46, 47), ce(48, 47)] },
    [...coedge(46), ...edge(47), ...coedge(48)]]],
  'heal.pcurvesKept': [[{ count: 1, why: 'notNearer', examples: [ce(46, 47)] }, [...coedge(46), ...edge(47)]]],
  'heal.pcurvesKeptSmall': [[{ count: 1, small: 0, why: 'notNearer', examples: [ce(46, 47)] },
    [...coedge(46), ...edge(47)]]],
  'heal.tolerancesGrownSmall': [[{ growths: [{ kind: 'edge', id: 49, start: 0.1, grown: 0.2, fixes: ['f'],
    error: false }, { kind: 'vertex', id: 50, start: 0.1, grown: 0.3, fixes: ['f'], error: false }], within: 1,
  factor: 1.5, growers: ['f'] }, [...edge(49), ...vertex(50)]]],
  'heal.tolerancesGrown': [[{ growths: [{ kind: 'vertex', id: 50, start: 0.1, grown: 3, fixes: ['f'], error: true }],
    factor: 1.5, errorRatio: 10, sizeShare: 0.1, size: 10, growers: ['f'] }, vertex(50)]],
  'heal.failed': [[{ error: 'x' }, []], [{ timeoutMs: 5, cpu: true }, []]],
  'import.danglingRefs': [[{ ids: [60, 61] }, entity(60, 61)]],
  'import.noLengthUnit': [[{}, []]],
  'import.styleContext': [[{}, []]],
  'import.brep': [[{ problem: { kind: 'faceOuters' }, count: 3, ids: [62, 63] }, face(62, 63)],
    [{ problem: { kind: 'missing', what: 'conic' }, count: 1, ids: [64] }, curve(64)],
    [{ problem: { kind: 'unsupported', what: 'shell', types: ['X'] }, count: 1, ids: [65] }, shell(65)],
    [{ problem: { kind: 'unsupported', what: 'toString', types: ['X'] }, count: 1, ids: [65] }, entity(65)],
    [{ problem: { kind: 'seams', count: 4 }, count: 1, ids: [] }, []],
    [{ nestedRepaired: { edge: 66, element: 67, curve: 68, vertices: [69, 70] } },
      [...coedge(66, 67), ...edge(68), ...vertex(69, 70)]],
    [{ text: 't', from: { code: 'brep.faceSegmentNoEnds', data: { id: 71 } } }, face(71)],
    [{ text: 't' }, []]],
  'import.step': [[{ text: 't', code: 'step.duplicateId', data: { id: 72 } }, entity(72)],
    [{ text: 't', code: 'step.syntax', data: {} }, []]],
  'import.drawing': [[{}, []]],
  'import.tessellationUnread': [[{ type: 't', curved: false }, []]],
  'import.tessellated': [[{ kind: 'faceNoCoordinates' }, []]],
  'import.annotations': [[{ count: 2, representations: [73, 74] }, entity(73, 74)]],
  'import.tessellationBeside': [[{ breps: 1 }, []]],
  'import.tessellationClaimed': [[{}, []]],
  'import.styleByContext': [[{ kind: 'notChain' }, []]],
  'import.emptyAssemblies': [[{ count: 1 }, []]],
  'import.stretchesBaked': [[{ placements: 1, parts: 1, components: 1 }, []]],
  'import.brepNotStretched': [[{}, []]],
  'import.brepStretched': [[{ text: 't', code: 'brep.curve2Refused', data: { row: 1, id: 77, why: 'conicMirrored' } },
    curve(77)], [{ text: 't', code: 'brep.copyPath', data: { row: 1, first: 0, count: 1 } }, []]],
  'import.materialsMerged': [[{ part: 'p' }, []]],
  'import.texturesIgnored': [[{}, []]],
  'import.geometryUnread': [[{ type: 'Geometry' }, []]],
  'import.shearKept': [[{ name: 'g' }, []]],
  'import.shearDropped': [[{ node: 1 }, []]],
  'import.instancesMissing': [[{ name: 'i' }, []]],
  'import.filesMissing': [[{ files: ['a.bin'] }, []]],
  'import.notJson': [[{ error: 'e' }, []]],
  'import.notThreejs': [[{}, []]],
  'import.notGltf': [[{ error: 'e' }, []]],
  'import.gltfLog': [[{ text: 't' }, []]],
  'import.srgbColours': [[{ generator: 'g' }, []]],
  'import.instancesNotRestored': [[{}, []]],
  'export.stepWrite': [
    [{ problem: 'edgeRange', count: 7, ids: [9, 10, 11, 12, 13, 14] }, edge(9, 10, 11, 12, 13, 14)],
    [{ problem: 'coedgeInternal', count: 2, ids: [6], part: 1, partName: 'p' }, coedge(6)],
    [{ problem: 'faceNoLoops', count: 1, ids: [23], writing: true }, face(23)],
    [{ problem: 'unequalPcurve', count: 2, ids: [40] }, curve(40)],
    [{ problem: 'vertexTolerance', count: 1, ids: [1] }, vertex(1)],
    [{ problem: 'shellOpen', count: 1, ids: [50] }, [{ kind: 'body', id: 50 }]],
    [{ problem: 'noItems', count: 1, ids: [] }, []],
  ],
  'export.rootMissing': [[{ component: 3 }, []]],
  'export.partNotWritten': [[{ part: 2, name: 'mesh', ap214Mesh: true }, []]],
  'export.meshesAp214': [[{}, []]],
  'export.partNoMesh': [[{ part: 1, name: 'b' }, []]],
  'export.topWrapped': [[{ moved: true }, []]],
  'export.faceMaterialMissing': [[{ part: 1, face: 30 }, face(30)]],
  'export.overrideUnplaced': [[{ path: [0, 2], ref: 1 }, []]],
  'export.overrideFaceMissing': [[{ part: 3, face: 8 }, face(8)]],
};

const each = (f: (code: DiagnosticCode, data: never, want: Named[]) => void) => {
  for (const [code, cases] of Object.entries(CASES) as [DiagnosticCode, [never, Named[]][]][]) {
    for (const [data, want] of cases) f(code, data, want);
  }
};

test('idsNamed: each code\'s entities from its data, carried diagnostics\' too; each once; none where an id is 0',
  () => {
    const wrong: string[] = [];
    each((code, data, want) => {
      const got = idsNamed(coded('warning', code, data));
      if (!isDeepStrictEqual(got, want)) wrong.push(`${code} ${JSON.stringify(data)}: ${JSON.stringify(got)}`);
    });
    assert.deepEqual(wrong, []);
  });

test('idsNamed: none for a diagnostic without a code', () => {
  assert.deepEqual(idsNamed({ severity: 'warning', message: 'face #3', source: { format: 'step', id: 3 } }), []);
});

// An independent check: every #id the builder's words name is among the ids named. The words of the carried
// diagnostics (import.step's, import.brep's text) are the fixtures' own, so they name none.
test('idsNamed: every #id the builder\'s words name is named', () => {
  const missed: string[] = [];
  each((code, data) => {
    const d = coded('warning', code, data), ids = new Set(idsNamed(d).map((x) => x.id));
    for (const m of d.message.matchAll(/#(\d+)/g)) if (!ids.has(Number(m[1]))) missed.push(`${code}: #${m[1]}`);
  });
  assert.deepEqual(missed, []);
});
