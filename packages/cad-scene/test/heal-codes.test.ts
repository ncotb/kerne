import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coded, DIAGNOSTIC_MESSAGES, type FaceLeftWhy, HEAL_MESSAGES, healFix, messageOf, type PcurveWhy,
  type TraceWhy } from '../src/index.ts';

// Healing's wording, word for word, from data written out (cad-heal's tests check the data its fixes give).
test('heal codes: each builder\'s message from its data', () => {
  const ce0 = (coedge: number, edge: number) => ({ coedge, edge });
  const pinned = new Set<string>(), ex = [1, 2, 3, 4, 5].map((k) => ({ coedge: 20 + k, edge: 10 + k })), a = [ex[0]!];
  const m: typeof messageOf = (code, data) => (pinned.add(code), messageOf(code, data));
  assert.equal(m('heal.tracesKept', { count: 7, grown: 2, worst: 0.0123456, examples: ex }), 'edgeTolerance: 7 '
    + 'coedges\' curves traced onto their surfaces (the grid not bounding them within the tolerance) given the '
    + 'trace\'s p-curve, 2 of them with their edges\' tolerances grown to cover it (up to 0.0123 mm): coedge #21 '
    + '(edge #11), coedge #22 (edge #12), coedge #23 (edge #13), coedge #24 (edge #14), coedge #25 (edge #15), 2 more');
  assert.equal(m('heal.tracesBare', { count: 1, why: 'stopped', examples: a }), 'edgeTolerance: 1 coedges\' '
    + 'curves traced onto their surfaces left without a p-curve (stopped): coedge #21 (edge #11)');
  assert.equal(m('heal.tracesStopped', { count: 2, examples: [{ ...ex[0]!, at: 1.25, stop: 'jump' }] }),
    'edgeTolerance: 2 traces stopped before their curves\' ends: coedge #21 (edge #11) at t = 1.25000 (jump), 1 more');
  assert.equal(m('heal.pcurvesUndecided', { count: 1, examples: a }), '1 written p-curves left past a side of '
    + 'their surfaces\' domains (whether the surface closes there not evaluated): coedge #21 (edge #11)');
  assert.equal(m('heal.shellDisagrees', { shell: { id: 0, row: 2 }, volume: 1.5, side: 'inside' }), 'orientShells: '
    + 'shell row 2 left as built: its exact volume (1.50000) and point classification (inside) disagree on which way '
    + 'it faces');
  assert.equal(m('heal.shellShares', { shell: { id: 9, row: 0 } }), 'orientShells: shell #9 faces the wrong way but '
    + 'shares faces with another shell: left as built');
  assert.equal(m('heal.shellOrientedBy', { shell: { id: 9, row: 0 }, by: 'volume', why: 'noClearOffset' }),
    'orientShells: shell #9 oriented by its exact volume alone (point classification unsure: no offset clear of the '
    + 'shell\'s other faces)');
  assert.equal(m('heal.shellOrientedBy', { shell: { id: 9, row: 0 }, by: 'volume' }), 'orientShells: shell #9 '
    + 'oriented by its exact volume alone (point classification unsure: unknown)');
  assert.equal(m('heal.shellOrientedBy', { shell: { id: 9, row: 0 }, by: 'side', why: { kind: 'areaUntrusted',
    face: 3 } }), 'orientShells: shell #9 oriented by point classification alone (its exact volume unsure: face row '
    + '3\'s area isn\'t trusted)');
  assert.equal(m('heal.shellOrientedBy', { shell: { id: 9, row: 0 }, by: 'side' }), 'orientShells: shell #9 '
    + 'oriented by point classification alone (its exact volume unsure: unknown)');
  assert.equal(m('heal.failed', { error: 'lost' }), 'healing failed (lost): the model as imported');
  assert.equal(m('heal.failed', { error: 'gone', pool: 'workerLost', job: 'healJob' }), 'healing failed (gone): the '
    + 'model as imported');
  // Tolerances: the worst named the error with the largest ratio to its start, not a warning's larger one; the most
  // grown apart; each fix's edges and vertices counted.
  const grow = (kind: 'edge' | 'vertex', id: number, start: number, grown: number, fixes: string[], error = false) =>
    ({ kind, id, start, grown, fixes, startFrom: 'own' as const, error });
  const growers = ['edgeTolerance', 'vertexTolerance', 'pcurveEnds'];
  assert.equal(m('heal.tolerancesGrown', { growths: [grow('edge', 1, 1e-9, 1.0001e-3, ['edgeTolerance']),
    grow('edge', 2, 20, 200, ['edgeTolerance'], true), grow('vertex', 3, 1, 30, ['vertexTolerance', 'pcurveEnds'],
      true), grow('edge', 4, 100, 300, ['pcurveEnds']), grow('edge', 5, 290, 310, ['edgeTolerance'])], factor: 1.1,
  errorRatio: 5, sizeShare: 0.01, size: 900, gapFloor: 1, growers }), 'tolerances grown: 4 edges and 1 vertex '
    + '(edgeTolerance 3 edges, vertexTolerance 1 vertex, pcurveEnds 1 edge and 1 vertex), each to 1.1 times what\'s '
    + 'measured; 2 errors (past 5 x its starting tolerance and 0.01 x the part\'s size of 900 mm), the worst 30.0 x '
    + 'its starting tolerance (vertex #3: 1.00 mm to 30.0 mm); the largest growth 200 mm (edge #4)');
  // No errors: the largest ratio, then the most grown.
  assert.equal(m('heal.tolerancesGrown', { growths: [grow('edge', 7, 1, 3, ['edgeTolerance']), grow('edge', 8, 1e-3, 1,
    ['edgeTolerance'])], factor: 1.1, errorRatio: 5, sizeShare: 0.01, size: 1e6, gapFloor: 1, growers }),
  'tolerances grown: 2 edges (edgeTolerance 2 edges), each to 1.1 times what\'s measured; the largest 1.00e+3 x its '
    + 'starting tolerance (edge #8: 0.00100 mm to 1.00 mm); the largest growth 2.00 mm (edge #7)');
  // Growths covering a gap (no error by the size): counted, the largest named; one gap said in the singular.
  const gapped = (g: ReturnType<typeof grow>) => ({ ...g, gap: true as const });
  assert.equal(m('heal.tolerancesGrown', { growths: [gapped(grow('vertex', 9, 0.015, 1.5, ['vertexTolerance'])),
    gapped(grow('edge', 7, 0.02, 4.02, ['edgeTolerance'])), grow('edge', 8, 0.015, 0.9, ['edgeTolerance'])],
  factor: 1.1, errorRatio: 5, sizeShare: 0.01, size: 2610, gapFloor: 1, growers }), 'tolerances grown: 2 edges and 1 '
    + 'vertex (edgeTolerance 2 edges, vertexTolerance 1 vertex), each to 1.1 times what\'s measured; the largest 201 x '
    + 'its starting tolerance (edge #7: 0.0200 mm to 4.02 mm); the largest growth 4.00 mm (edge #7); 2 cover a gap '
    + '(past 1.00 mm and 5 x its starting tolerance), the largest 4.02 mm (edge #7)');
  assert.equal(m('heal.tolerancesGrown', { growths: [grow('edge', 8, 0.015, 0.9, ['edgeTolerance']),
    gapped(grow('vertex', 9, 0.015, 1.5, ['vertexTolerance']))], factor: 1.1, errorRatio: 5, sizeShare: 0.01,
  size: 2610, gapFloor: 1, growers }).endsWith('; 1 covers a gap (past 1.00 mm and 5 x its starting tolerance), the '
    + 'largest 1.50 mm (vertex #9)'), true);
  assert.equal(m('heal.tolerancesGrownSmall', { growths: [grow('edge', 1, 1e-6, 1e-3, ['edgeTolerance']),
    grow('vertex', 2, 1e-6, 4e-4, ['vertexTolerance'])], within: 1e-3, factor: 1.1, growers }), 'tolerances grown '
    + 'within 0.00100 mm: 1 edge and 1 vertex (edgeTolerance 1 edge, vertexTolerance 1 vertex), each to 1.1 times '
    + 'what\'s measured; the largest 0.00100 mm (edge #1, from 1.00e-6 mm)');
  assert.equal(m('heal.failed', { timeoutMs: 9, cpu: true, last: 'step' }), 'healing timed out after 9 ms of CPU '
    + 'time (last: step): the model as imported');
  assert.equal(m('heal.failed', { timeoutMs: 8, cpu: false }), 'healing timed out after 8 ms: the model as imported');
  assert.equal(m('heal.loopsLeft', { faces: [{ id: 4, row: 0 }] }), 'loopSense: 1 face whose loops run against its '
    + 'sense left as built (the neighbours disagree, or none can say and the shared edges agree): #4');
  assert.equal(m('heal.boundsCapped', { passes: 8, faces: [{ id: 4, row: 0 }, { id: 0, row: 2 }] }), 'loopSense: still '
    + 'settling faces against their sense after 8 passes, stopped; 2 faces beside the last settled not read again, '
    + 'which healing the result may settle: #4, row 2');
  assert.equal(m('heal.sensesLeft', { faces: [{ id: 1, row: 0 }, { id: 0, row: 5 }], why: 'unconfirmed' }),
    'orientShells: 2 faces whose loops\' signed sum runs against their sense left as built (their winding in 3D '
    + 'can\'t confirm it): #1, row 5');
  assert.equal(m('heal.tolerancesGrownSmall', { growths: [{ kind: 'vertex', id: 3, start: 1e-6, grown: 2e-4,
    fixes: ['vertexTolerance'], startFrom: 'own', error: false }], within: 0.001, factor: 1.1, growers,
    afterTopology: true }),
  'after the topology fixes: tolerances grown within 0.00100 mm: 1 vertex (vertexTolerance 1 vertex), each to 1.1 '
    + 'times what\'s measured; the largest 2.00e-4 mm (vertex #3, from 1.00e-6 mm)');
  // Rows without an id (0) said so, not as #0.
  assert.equal(m('heal.tolerancesGrownSmall', { growths: [{ kind: 'vertex', id: 0, start: 1e-6, grown: 2e-4,
    fixes: ['vertexTolerance'], startFrom: 'own', error: false }], within: 0.001, factor: 1.1, growers }),
  'tolerances grown within 0.00100 mm: 1 vertex (vertexTolerance 1 vertex), each to 1.1 times what\'s measured; the '
    + 'largest 2.00e-4 mm (vertex without an id, from 1.00e-6 mm)');
  assert.equal(m('heal.tracesBare', { count: 2, why: 'stopped', examples: [ce0(0, 11), ce0(21, 0)] }),
    'edgeTolerance: 2 coedges\' curves traced onto their surfaces left without a p-curve (stopped): coedge without '
      + 'an id (edge #11), coedge #21 (edge without an id)');
  assert.equal(m('heal.tolerancesGrown', { growths: [{ kind: 'edge', id: 7, start: 0.001, grown: 1,
    fixes: ['edgeTolerance', 'pcurveEnds'], startFrom: 'own', error: true }, { kind: 'vertex', id: 2, start: 0.01,
    grown: 0.02, fixes: ['vertexTolerance'], startFrom: 'own', error: false }], factor: 1.1, errorRatio: 5,
    sizeShare: 0.01, size: 10, gapFloor: 1, growers }),
  'tolerances grown: 1 edge and 1 vertex (edgeTolerance 1 edge, vertexTolerance 1 vertex, pcurveEnds 1 edge), each to '
    + '1.1 times what\'s measured; 1 error (past 5 x its starting tolerance and 0.01 x the part\'s size of 10.0 mm), '
    + 'the worst 1.00e+3 x its starting tolerance (edge #7: 0.00100 mm to 1.00 mm); the largest growth 0.999 mm '
    + '(edge #7)');
  // The rest, each from one sample (its data as a test of cad-heal's gave, rounded).
  assert.equal(m('heal.coincidentEdges', { merged: [{ face: 1, edges: [11, 12], length: 1.079, distance: 0.025,
    tolerance: 0.25, grown: null, onImages: true }], removed: [], pcurvesDropped: 0, part: 0.000001 }),
    'coincidentEdges: 1 stretch of consecutive edges within their tolerance of each other merged, up to 1.08 mm long '
    + '(face #1\'s #11 and #12 (1.08 mm, within 0.025 of 0.25)); 1 of them by their images on the face retracing '
    + 'each other (the curves apart)');
  assert.equal(m('heal.faceLeft', { fix: 'sliverCollapse', face: 2, why: { kind: 'crossesInUv', face: 3 } }),
    'sliverCollapse: face #2 left (face #3 would cross itself in (u, v))');
  assert.equal(m('heal.facesTurned', { faces: 1, shells: [{ id: 0, row: 0 }] }), 'orientShells: 1 face of 1 shell '
    + 'turned to agree with their shells\' other faces (an edge used twice the same way): row 0');
  assert.equal(m('heal.loopWound', { face: 1, winding: -1, edge: 11 }), 'loopSense: face #1\'s loops wound -1.00 '
    + 'times round its surface\'s period, bounding no region: edge #11 taken the other way round its curve');
  assert.equal(m('heal.loopsSettled', { turned: [], reversed: [{ id: 1, row: 0 }], alone: [] }), 'loopSense: 1 face '
    + 'whose loops ran against its sense (a seam use\'s side or a jump along a pole line, cad-geom\'s loopSense) '
    + 'settled by its neighbours; loops reversed, the sense kept (the neighbours agreeing with it): #1');
  assert.equal(m('heal.looseSide', { faces: [{ id: 1, row: 0 }], how: 'undecided' }), 'looseSide: 1 loose face on '
    + 'spheres or tori with one loop left on the side its loop says (no neighbour with a region of its own decides): '
    + '#1');
  assert.equal(m('heal.pcurvesKept', { count: 1, examples: [{ coedge: 21, edge: 11 }], why: 'notNearer' }),
    'pcurveReplace: 1 p-curves off their edges\' curves kept (the projection not nearer): coedge #21 (edge #11)');
  assert.equal(m('heal.pcurvesKeptSmall', { count: 1, examples: [{ coedge: 41, edge: 31 }], small: 0.001,
    why: 'notNearer' }), 'pcurveReplace: 1 p-curves off their edges\' curves by at most 0.00100 mm kept (the '
    + 'projection not nearer): coedge #41 (edge #31)');
  assert.equal(m('heal.pcurvesMade', { count: 1, examples: [{ coedge: 21, edge: 11 }], fix: 'pcurveMissingOnElementary',
    worst: 0 }), 'pcurveMissingOnElementary: 1 p-curves made by projecting their edges\' curves (off by up to 0.00 '
    + 'mm): coedge #21 (edge #11)');
  assert.equal(m('heal.pcurvesNotMade', { count: 1, examples: [{ coedge: 81, edge: 71 }],
    fix: 'pcurveMissingOnElementary', why: 'severalPieces' }), 'pcurveMissingOnElementary: 1 coedges left without a '
    + 'p-curve (the projection several pieces): coedge #81 (edge #71)');
  assert.equal(m('heal.pcurvesNotOnPlane', { count: 1, examples: [{ coedge: 25, edge: 11 }],
    why: 'conicReversed' }), 'pcurveMissingOnPlane: 1 coedges on planes left without a '
    + 'p-curve (a conic turning the other way in (u, v)): coedge #25 (edge #11)');
  assert.equal(m('heal.pcurvesOnPlane', { count: 2, examples: [{ coedge: 41, edge: 31 }, { coedge: 42, edge: 32 }],
    worst: 0 }), 'pcurveMissingOnPlane: 2 p-curves made on planes, their edges\' curves\' images by the planes\' '
    + 'maps (the curves off their planes by up to 0.00 mm): coedge #41 (edge #31), coedge #42 (edge #32)');
  assert.equal(m('heal.pcurvesReparam', { count: 1, examples: [{ coedge: 21, edge: 11 }] }), 'pcurveReparam: 1 '
    + 'p-curves given their edges\' curves\' parameter (theirs an affine function of it): coedge #21 (edge #11)');
  assert.equal(m('heal.pcurvesReparamKind', { count: 1, examples: [{ coedge: 61, edge: 51 }] }), 'pcurveReparam: 1 '
    + 'p-curves parameterized as an affine function of their edges\' curves not reparameterized (a kind other than a '
    + 'line or B-spline), so replaced where they can be: coedge #61 (edge #51)');
  assert.equal(m('heal.pcurvesReplaced', { replaced: 0, dropped: 1, worstGiven: 0, worstNew: 0,
    examples: [{ coedge: 61, edge: 51 }] }), 'pcurveReplace: 0 p-curves replaced by their edges\' curves projected, 1 '
    + 'on planes dropped (the projection nearer: the given ones up to 0.00 mm off, the projections up to 0.00 mm): '
    + 'coedge #61 (edge #51)');
  assert.equal(m('heal.pcurvesToRange', { count: 1, examples: [{ coedge: 22, edge: 13 }] }), 'pcurveReparam: 1 '
    + 'p-curves\' edges\' ranges put on their domains (apart from them by rounding): coedge #22 (edge #13)');
  assert.equal(m('heal.poleClose', { closed: [{ face: 1, edge: 11, distances: [0.7998, 0.7998], offSurface: [0.007999,
    0.007999], tolerance: 1 }, { face: 2, edge: 12, distances: [0.7998, 0.7998], offSurface: [0.007999, 0.007999],
    tolerance: 1 }] }), 'poleClose: 2 faces whose one loop was left open at a pole closed through it by two lines: '
    + 'face #1 (edge #11, its ends 0.80 and 0.80 mm from the pole, the lines at most 0.0080 mm off the surface, at a '
    + 'tolerance of 1.0 mm); face #2 (edge #12, its ends 0.80 and 0.80 mm from the pole, the lines at most 0.0080 mm '
    + 'off the surface, at a tolerance of 1.0 mm)');
  assert.equal(m('heal.lineOnVertices', { edges: [{ edge: { id: 79, row: 3 }, kind: 'line', off: 2.39,
    tolerance: 0.00001 }] }), 'lineOnVertices: 1 edge whose line lay off its faces while its vertices lay on them '
    + 'given the line through its vertices: #79 (a line, 2.4 mm off at a tolerance of 0.000010 mm)');
  const six = [1, 2, 3, 4, 5, 6].map((k) => ({ edge: { id: k === 2 ? 0 : 10 + k, row: k }, kind: 'circle' as const,
    off: 0.93, tolerance: 0.005 }));
  assert.equal(m('heal.curveFromFaces', { edges: six }), 'curveFromFaces: 6 edges whose curve lay off its faces '
    + 'while its vertices lay on them given the curve its two faces meet in: #11 (a circle, 0.93 mm off at a '
    + 'tolerance of 0.0050 mm), row 2 (a circle, 0.93 mm off at a tolerance of 0.0050 mm), #13 (a circle, 0.93 mm '
    + 'off at a tolerance of 0.0050 mm), #14 (a circle, 0.93 mm off at a tolerance of 0.0050 mm), #15 (a circle, '
    + '0.93 mm off at a tolerance of 0.0050 mm); 1 more');
  assert.equal(m('heal.segmentJoin', { face: 1, loops: 1, turned: 0, moved: 2, gap: 0, tolerance: 0.01 }),
    'segmentJoin: face #1\'s boundary segments joined in the order and senses they meet in (1 loop, 0 uses turned, 2 '
    + 'moved; the widest join 0.0 mm, within 0.010)');
  assert.equal(m('heal.loopsReversed', { faces: [{ id: 21, row: 0 }], loops: [{ id: 30, row: 1 }] }),
    'loopsReversed: 1 loop of 1 face reversed (every edge of it used the same way as a neighbour uses it, another '
    + 'loop of its face agreeing with its neighbours and winding the same way in (u, v); the senses kept): #21');
  assert.equal(m('heal.loopsHeld', { loops: [{ face: { id: 21, row: 0 }, loop: { id: 30, row: 1 },
    partner: { id: 31, row: 2 }, area: 80.55, partnerArea: -45.31, bound: 2.5e-12, why: 'opposite' }] }),
  'loopsReversed: 1 loop used the same way as a neighbour uses it held (another loop of its face agreeing with its '
    + 'neighbours, but not winding the same way): #21 (loop #30 80.5 against #31 -45.3, within 2.5e-12: the two wind '
    + 'opposite ways already)');
  assert.equal(m('heal.sensesFlipped', { faces: [{ id: 21, row: 0 }], inClosed: 1, inSheets: 0 }), 'orientShells: 1 '
    + 'face\'s sense flipped to their loops\' (the loops ran against it, the neighbours agreeing with the loops; 1 '
    + 'in closed shells, 0 in sheets): #21');
  assert.equal(m('heal.shellsTurned', { shells: [{ shell: { id: 0, row: 0 }, by: 'both', volume: -64 }] }),
    'orientShells: 1 shell of solids facing the wrong way turned (row 0: by its exact volume and point '
    + 'classification, volume -64.0000)');
  assert.equal(m('heal.edgeSew', { sewn: [{ edge: 5, other: 6, gap: 0.002, tolerance: 0.01 }, { edge: 7, other: 8,
    gap: 0.0041, tolerance: 0.01 }], unsewn: [9, 0], apart: [[10, 11]], joined: [{ body: 1, bodies: [2, 3] }],
  made: [[20, 21]], shells: 3, closed: 2, solids: 1 }), 'edgeSew: 2 pairs of free edges sewn (the widest gap '
    + '0.0041 mm), 2 sheet bodies joined into 1, 1 body made of loose faces; 3 shells re-formed, 2 closed, 1 body made '
    + 'solids; 2 edges left with several candidates: #9, one without an id; 1 pair left whose vertices would spread '
    + 'past their tolerances: #10');
  assert.equal(m('heal.edgeSew', { sewn: [{ edge: 5, other: 6, gap: 0, tolerance: 0.01 }], unsewn: [], apart: [],
    joined: [], made: [], shells: 1, closed: 0, solids: 0 }), 'edgeSew: 1 pair of free edges sewn (the widest gap '
    + '0.0 mm); 1 shell re-formed, 0 closed, 0 bodies made solids');
  assert.equal(m('heal.shortEdgeCollapse', { collapsed: [{ edge: 16, length: 0.03 }, { edge: 17, length: 0.03 },
    { edge: 15, length: 0.04243 }], vertices: 2, removed: [2] }), 'shortEdgeCollapse: 3 edges shorter than the '
    + 'tolerance collapsed, 2 vertices merged, the longest 0.042 mm: #16 (0.030 mm), #17 (0.030 mm), #15 (0.042 mm); '
    + '1 face left with no area removed: #2');
  assert.equal(m('heal.poleEdgeDrop', { dropped: [{ edge: 1090, length: 0 }, { edge: 1098, length: 0 }], vertices: 2,
    removed: [] }), 'poleEdgeDrop: 2 edges on a curve that is one point at a pole of their faces dropped, 2 vertices '
    + 'merged: #1090 (0.0 mm), #1098 (0.0 mm)');
  assert.equal(m('heal.surfaceFace', { surfaces: [55, 93], faces: [400, 401] }), 'surfaceFace: 2 bare surfaces made '
    + 'faces over their natural bounds, to be sewn: #55 as #400, #93 as #401');
  assert.equal(m('heal.poleEdgeDrop', { dropped: [{ edge: 5, length: 0.001 }], vertices: 0, removed: [7] }),
    'poleEdgeDrop: 1 edge on a curve that is one point at a pole of its faces dropped, 0 vertices merged: #5 '
    + '(0.0010 mm); 1 face left with no area removed: #7');
  assert.equal(m('heal.sliverRemoved', { face: 2, length: 10, width: 0.1, tolerance: 0.2, sides: [13, 16], ends: [15,
    17], moved: 0.1, grown: null }), 'sliverCollapse: face #2 removed (10.0 mm long, 0.10 mm wide at most, its '
    + 'tolerance 0.20 mm): edge #16 made #13, #15, #17 collapsed; edges\' ends moved up to 0.10 mm');
  assert.equal(m('heal.flatPieceDropped', { faces: [473, 474], area: 392.4, volume: -0.0651, tolerance: 0.0508 }),
    'flatPieceDrop: a detached piece of a shell whose faces lie on each other, facing opposite ways, within the '
    + 'tolerance (0.051 mm), enclosing no volume (0.065 mm^3 over 392 mm^2), dropped: 2 faces (#473, #474)');
  assert.equal(m('heal.flatPieceDropped', { faces: [0, ...Array.from({ length: 11 }, (_, k) => 10 + k)], area: 2,
    volume: 0, tolerance: 0.01 }), 'flatPieceDrop: a detached piece of a shell whose faces lie on each other, '
    + 'facing opposite ways, within the tolerance (0.010 mm), enclosing no volume (0.0 mm^3 over 2.00 mm^2), '
    + 'dropped: 12 faces (one without an id, #10, #11, #12, #13, #14, #15, #16, #17, #18, 2 more)');
  assert.equal(m('heal.finDropped', { faces: [561, 17153], root: [[3089, 455], [192, 463]], bands: [], width: 6.7e-5,
    moved: 6.7e-5, tolerance: 0.01 }), 'finDrop: a fin of faces #561 and #17153, lying on each other within the '
    + 'tolerance (0.010 mm), dropped; its root\'s 2 edge pairs merged (up to 0.000067 mm apart, edges\' ends moved up '
    + 'to 0.000067 mm)');
  assert.equal(m('heal.finDropped', { faces: [1, 2], root: [[3, 4]], bands: [5, 6], width: 0.001, moved: 0,
    tolerance: 0.01 }), 'finDrop: a fin of faces #1 and #2, lying on each other within the tolerance (0.010 mm), '
    + 'dropped; its root\'s 1 edge pair merged (up to 0.0010 mm apart, edges\' ends moved up to 0.0 mm), 2 band faces '
    + 'removed with it (#5, #6)');
  assert.equal(m('heal.finLeft', { faces: [1, 2], why: { kind: 'rootUnpaired', edge: 7 } }),
    'finDrop: a fin of faces #1 and #2 left: its root\'s edge #7 has no coincident edge of the other face');
  assert.equal(m('heal.finLeft', { faces: [1, 2], why: { kind: 'rootApart', edges: [7, 8], apart: 0.5 } }),
    'finDrop: a fin of faces #1 and #2 left: its root\'s edges #7 and #8 lie 0.50 mm apart, past the tolerance');
  assert.equal(m('heal.finLeft', { faces: [1, 2], why: { kind: 'named', face: 2 } }),
    'finDrop: a fin of faces #1 and #2 left: an item names face #2');
  assert.equal(m('heal.finLeft', { faces: [1, 2], why: { kind: 'shellEmptied' } }),
    'finDrop: a fin of faces #1 and #2 left: it would leave its shell with no faces');
  assert.equal(m('heal.finLeft', { faces: [1, 2], why: { kind: 'edgeMovedFar', edge: 7, length: 0.1, moved: 0.05 } }),
    'finDrop: a fin of faces #1 and #2 left: an edge at its root (#7, 0.10 mm) would have its end moved 0.050 mm');
  assert.equal(m('heal.strayPoles', { moves: [{ curve: { id: 0, row: 0 }, pole: 1, out: 2020 }], size: 2, far: 1000,
    span: 0.0001 }), 'strayPole: 1 poles of 1 curves moved onto their neighbours\' common point (each over 1000 x '
    + 'the part\'s size of 2.00 mm outside it, acting on under 0.0001 of its curve\'s knot range; up to 2.02e+3 mm '
    + 'out): curve row 0 pole 1 (2.02e+3 mm out)');
  assert.equal(m('heal.tightCaught', { faces: [{ id: 9, row: 0 }], fit: 0.0025, tightest: 0.00025 }), 'pcurveTight: '
    + '1 face whose bare uses\' projections at the face API\'s tolerance bound almost nothing in (u, v) where their '
    + 'exact feet bound a region given p-curves fitted within 0.0025 mm, down to 0.00025 mm where that collapses '
    + 'them too: #9');
  assert.equal(m('heal.trimOvershoot', { trimmed: [{ face: 1, edges: [11, 12], vertex: 21, moved: 0.1414, tails: [0.2,
    0.2], tolBefore: 0.2, tolAfter: 6.35e-15 }], dropped: 0 }), 'trimOvershoot: 1 pair of consecutive edges crossing '
    + 'near their vertex trimmed at the crossing, the vertex moved there, up to 0.141 mm (face #1\'s #11 and #12 at '
    + '#21 (moved 0.141 mm, tails 0.20 and 0.20, tolerance 0.200 -> 6.35e-15))');
  assert.equal(m('heal.vertexOnEdge', { touched: [{ kind: 'split', face: 1, other: 11, vertex: 21, gap: 0 }],
    pcurvesDropped: 0 }), 'vertexOnEdge: loops of one face meeting at a point to rounding made to share a vertex '
    + 'there: 1 edge split at a vertex of another loop of the face lying on it (face #1\'s #11 at #21 (0.0 mm))');
  assert.equal(m('heal.cornerSplit', { split: [{ vertex: 21, faces: [1, 2, 3, 0], edges: [11, 12, 13, 14],
    moved: [0.025, 0.02501], tails: [0.0114, 0.025, 0.0114, 0.025], length: 0.05, offFaces: 0.0012,
    tolerance: 0.00132, tolBefore: 0.0275, tolAfter: [1e-15, 1e-15] }], dropped: 2 }), 'cornerSplit: 1 vertex '
    + 'standing for two corners split at them, the edges crossing there trimmed and the stretch between made a new '
    + 'edge (#21 between face #1 and face #2 (corners 0.0250 and 0.0250 mm from it, a new edge 0.0500 mm long in face '
    + '#3 and face without an id, tolerance 0.0013)); 2 trimmed uses\' p-curves dropped (not at their edge\'s '
    + 'parameter and not trimmable)');
  // Rows without an id (0) said so, in every builder that names faces, edges or vertices.
  assert.equal(m('heal.vertexOnEdge', { touched: [{ kind: 'split', face: 0, other: 0, vertex: 0, gap: 0 }],
    pcurvesDropped: 0 }), 'vertexOnEdge: loops of one face meeting at a point to rounding made to share a vertex '
    + 'there: 1 edge split at a vertex of another loop of the face lying on it (face without an id\'s one without an '
    + 'id at one without an id (0.0 mm))');
  assert.equal(m('heal.trimOvershoot', { trimmed: [{ face: 0, edges: [0, 12], vertex: 0, moved: 0.1414, tails: [0.2,
    0.2], tolBefore: 0.2, tolAfter: 0.3 }], dropped: 0 }), 'trimOvershoot: 1 pair of consecutive edges crossing near '
    + 'their vertex trimmed at the crossing, the vertex moved there, up to 0.141 mm (face without an id\'s one without '
    + 'an id and #12 at one without an id (moved 0.141 mm, tails 0.20 and 0.20, tolerance 0.200 -> 0.300))');
  assert.equal(m('heal.poleClose', { closed: [{ face: 0, edge: 0, distances: [0.7998, 0.7998], offSurface: [0.007999,
    0.007999], tolerance: 1 }] }), 'poleClose: 1 face whose one loop was left open at a pole closed through it by two '
    + 'lines: face without an id (edge without an id, its ends 0.80 and 0.80 mm from the pole, the lines at most '
    + '0.0080 mm off the surface, at a tolerance of 1.0 mm)');
  assert.equal(m('heal.coincidentEdges', { merged: [{ face: 0, edges: [0, 12], length: 1.079, distance: 0.025,
    tolerance: 0.25, grown: null, onImages: false }], removed: [], pcurvesDropped: 0, part: 0.000001 }),
  'coincidentEdges: 1 stretch of consecutive edges within their tolerance of each other merged, up to 1.08 mm long '
    + '(face without an id\'s one without an id and #12 (1.08 mm, within 0.025 of 0.25))');
  assert.equal(m('heal.vertexSplit', { split: [{ vertex: 5, added: 1, distance: 1.2, tolerance: 1, edges: [13,
    14] }] }), 'vertexSplit: 1 vertex whose uses meet at points apart, each given a vertex of its own: #5 (a vertex '
    + '1.20 mm from it at a tolerance of 1.00, for #13, #14)');
  assert.equal(m('heal.edgeTwiceLeft', { shell: { id: 4, row: 1 },
    why: 'noTurning' }), 'orientShells: shell #4 uses an edge twice the '
    + 'same way, left as built: no turning of its faces uses every edge once each way');
  assert.equal(m('heal.tightLeft', { faces: [{ id: 3, row: 0 }, { id: 0, row: 2 }], fit: 0.0123 }), 'pcurveTight: 2 '
    + 'faces whose bare uses\' projections collapse their loop in (u, v) even fitted within 0.0123 mm left as they '
    + 'are: #3, row 2');
  assert.equal(m('heal.pcurvesOnDomain', { count: 2, examples: [{ coedge: 21, edge: 11 }, { coedge: 22, edge: 12 }],
    fix: 'pcurveMissingOnFreeForm', past: 0.25, moved: 1 }), 'pcurveMissingOnFreeForm: 2 of its p-curves put on '
    + 'their surfaces\' domains (poles past a side by up to 0.250 in (u, v), moving them up to 1.00 mm, which their '
    + 'edges\' tolerances cover): coedge #21 (edge #11), coedge #22 (edge #12)');
  // Every healing code is one of the union's, with its builder, and pinned above.
  for (const k of Object.keys(HEAL_MESSAGES) as 'heal.failed'[]) {
    assert.equal(DIAGNOSTIC_MESSAGES[k], HEAL_MESSAGES[k], k);
    assert.ok(pinned.has(k), `${k} pinned`);
  }
});

test('heal codes: each reason kind in its words', () => {
  const faceLeft: [FaceLeftWhy, string][] = [
    [{ kind: 'edgesEach', edges: 2 }, '2 edges each make it bound a region taken the other way'],
    [{ kind: 'noEdgeAlone' }, 'no edge of it alone on a closed curve makes it bound a region taken the other way'],
    [{ kind: 'itemNames' }, 'an item names it'], [{ kind: 'shellsOnlyFace' }, 'its shell\'s only face'],
    [{ kind: 'endsMerge' }, 'its ends would merge into one vertex'],
    [{ kind: 'edgeMovedFar', edge: 7, length: 0.123, moved: 0.0456 }, 'an edge at it (#7, 0.12 mm) would have its '
      + 'end moved 0.046 mm'],
    [{ kind: 'crossesInUv', face: 3 }, 'face #3 would cross itself in (u, v)'],
    [{ kind: 'edgeMovedFar', edge: 0, length: 0.123, moved: 0.0456 }, 'an edge at it (one without an id, 0.12 mm) '
      + 'would have its end moved 0.046 mm'],
    [{ kind: 'crossesInUv', face: 0 }, 'face without an id would cross itself in (u, v)'],
    [{ kind: 'sidesNotEvaluated' }, 'its sides\' points not evaluated'],
    [{ kind: 'sidesUvNotFound' }, 'its sides\' (u, v) not found'],
    [{ kind: 'surfaceNotEvaluated' }, 'its surface between the sides not evaluated'],
    [{ kind: 'surfaceFar', distance: 0.0789 }, 'its surface 0.079 mm from its sides between them'],
  ];
  for (const [why, words] of faceLeft) {
    assert.equal(messageOf('heal.faceLeft', { fix: 'sliverCollapse', face: 1, why }),
      `sliverCollapse: face #1 left (${words})`);
  }
  const ex = [{ coedge: 21, edge: 11 }];
  const pcurve: [PcurveWhy, string][] = [['notMade', 'not made'], ['severalPieces', 'several pieces'],
    ['noModelForm', 'no model form'], ['onAnotherRange', 'on another range'], ['notNearer', 'not nearer'],
    ['not3d', 'not a 3D curve'], ['noMap', 'no map given'], ['lineSquare', 'a line square to the plane'],
    ['conicReversed', 'a conic turning the other way in (u, v)'],
    ['noPointImage', 'a kind with no point-by-point image (trimmed, composite, offset)']];
  for (const [why, words] of pcurve) {
    assert.equal(messageOf('heal.pcurvesNotOnPlane', { count: 1, examples: ex, why }), 'pcurveMissingOnPlane: 1 '
      + `coedges on planes left without a p-curve (${words}): coedge #21 (edge #11)`);
  }
  const trace: [TraceWhy, string][] = [['notMade', 'not made'], ['severalPieces', 'several pieces'],
    ['noModelForm', 'no model form'], ['onAnotherRange', 'on another range'], ['stopped', 'stopped'],
    ['fitShort', 'its fit short of the tolerance'], [{ projection: 'notOnSurface' }, 'projection notOnSurface']];
  for (const [why, words] of trace) {
    assert.equal(messageOf('heal.tracesBare', { count: 1, examples: ex, why }), 'edgeTolerance: 1 coedges\' curves '
      + `traced onto their surfaces left without a p-curve (${words}): coedge #21 (edge #11)`);
  }
  assert.equal(messageOf('heal.edgeTwiceLeft', { shell: { id: 4, row: 1 }, why: 'sharedFace' }), 'orientShells: shell '
    + '#4 uses an edge twice the same way, left as built: a face to turn is another shell\'s too');
});

test('heal codes: healFix names the fix from the code, or from the data where several fixes say it', () => {
  assert.equal(healFix(coded('warning', 'heal.strayPoles', { moves: [{ curve: { id: 1, row: 0 }, pole: 2, out: 3 }],
    size: 1, far: 1000, span: 1e-4 })), 'strayPole');
  assert.equal(healFix(coded('warning', 'heal.pcurvesMade', { fix: 'pcurveMissingOnFreeForm', count: 1, worst: 0,
    examples: [] })), 'pcurveMissingOnFreeForm');
  assert.equal(healFix(coded('info', 'heal.faceLeft', { fix: 'sliverCollapse', face: 3, why: { kind: 'itemNames' } })),
    'sliverCollapse');
  assert.equal(healFix(coded('info', 'heal.tracesStopped', { count: 1, examples: [] })), 'edgeTolerance');
  // None for what no single fix says, nor for another package's code or a diagnostic without one.
  assert.equal(healFix(coded('error', 'heal.failed', { error: 'x' })), undefined);
  assert.equal(healFix(coded('error', 'mesh.facesFailed', { count: 1, faces: [] })), undefined);
  assert.equal(healFix({ message: 'strayPole: 3 stray poles moved by an earlier healing kept' } as never), undefined);
});
