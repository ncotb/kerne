// The entities a diagnostic names, read from its code's data (never its words): what a viewer selects or lists for
// it. One extractor per code, the record exhaustive over DiagnosticCode, so a code without one fails to typecheck. A
// diagnostic carried in another's data (import.brep's and import.brepStretched's cad-brep diagnostics, import.step's
// step-parser one, a fallback problem's error) names what the carried one does. Ids are the model's: a part's B-rep
// ids, or for the importers' codes the file's instance ids (a 3MF file's resource ids, objects' and property groups',
// of the model part the diagnostic's path names); 0 (no id) names nothing.

import { brepNamed, type BrepDiagnosticCode, BREP_NAMED, type BrepDiagnosticData, named, type Named,
  type NamedKind } from '@ncotb/cad-brep';
import type { DiagnosticCode, DiagnosticData, MeshProblem } from './codes.ts';
import type { CoedgeRef, HealGrowth, Row } from './heal-codes.ts';
import type { StepWriteProblem } from './export-codes.ts';
import type { BrepProblem } from './import-codes.ts';
import type { Diagnostic } from './scene.ts';
import { readHeld } from './detail-match.ts';

export type { Named, NamedKind };

const many = (kind: NamedKind, ids: readonly (number | null)[]): Named[] => ids.flatMap((id) => named(kind, id ?? 0));
const rows = (kind: NamedKind, rs: readonly Row[]): Named[] => rs.flatMap((r) => named(kind, r.id));
const coedges = (xs: readonly CoedgeRef[]): Named[] => xs.flatMap((x) => [...named('coedge', x.coedge),
  ...named('edge', x.edge)]);
const examples = (x: { examples: readonly CoedgeRef[] }) => coedges(x.examples);
const growths = (x: { growths: readonly HealGrowth[] }) => x.growths.flatMap((g) => named(g.kind, g.id));
const none = () => [];
/** The entity a held detail's key names (detail-match.ts's readHeld): a face, edge or vertex, or an item. */
const heldNamed = (detail: string): Named[] => {
  const h = readHeld(detail);
  return h ? named(h.kind === 'curve' || h.kind === 'point' ? 'item' : h.kind, h.id) : [];
};

/** What a carried diagnostic (a code and data, its own package's) names: cad-brep's, step-parser's, or ours. */
function carried(code: string | undefined, data: unknown): Named[] {
  if (code === undefined) return [];
  if (Object.hasOwn(BREP_NAMED, code)) {
    return brepNamed(code as BrepDiagnosticCode, data as BrepDiagnosticData[BrepDiagnosticCode]);
  }
  if (code === 'step.duplicateId') return named('entity', (data as { id: number }).id);
  if (Object.hasOwn(NAMED, code)) return namedBy(code as DiagnosticCode, data as DiagnosticData[DiagnosticCode]);
  return [];
}

/** What a mesh's problems name: the faces and edges a manifold defect is at, a carried error's. */
const problems = (ps: readonly MeshProblem[] | undefined): Named[] => (ps ?? []).flatMap((p) =>
  (p.kind === 'notManifold' ? NAMED['mesh.notManifold'](p.shells) : p.kind === 'said' ? carried(p.code, p.data) : []));

/** A B-rep problem's entities' kind, by what reading it met. */
const PROBLEM_KIND: { readonly [K in Exclude<BrepProblem['kind'], 'missing' | 'unsupported'>]: NamedKind } = {
  idZero: 'entity', lineIncomplete: 'curve', conicNoPlacement: 'curve', bsplineNoDegree: 'curve',
  bsplineWeights: 'curve', polylineNoPoints: 'curve', trimmedNoBasis: 'curve', compositeSegment: 'curve',
  compositeEmpty: 'curve', compositeMixed: 'curve', offsetCurveIncomplete: 'curve', offsetCurveNoReference: 'curve',
  knotsMultiplicities: 'entity', knotsFolded: 'entity', noKnots: 'entity', surfaceNoPlacement: 'surface',
  negativeRadius: 'surface', torusNegativeMajor: 'surface', bsplineSurfaceGrid: 'surface',
  bsplineSurfaceWeights: 'surface', extrusionIncomplete: 'surface', revolutionIncomplete: 'surface',
  offsetSurfaceNoBasis: 'surface', trimmedSurfaceNoBasis: 'surface', sweptIncomplete: 'surface',
  pcurveOnTurnedTorus: 'curve', pcurveNoCurve: 'curve', pcurveNot2d: 'curve', vertexNoPoint: 'vertex',
  edgeNot3d: 'edge', edgeIncomplete: 'edge', nestedUnjoined: 'coedge', loopEdgeUnread: 'loop', edgePcurves: 'edge',
  loopEmpty: 'loop', loopNotChained: 'loop', vertexLoopNoVertex: 'loop', polyLoopNoPoints: 'loop',
  faceNoSurface: 'face', faceOuters: 'face', boundedNoSurface: 'surface', boundedBoundary: 'surface', bodyEmpty: 'body',
  pointNot3d: 'point', pcurveItem: 'item', curve2dItem: 'item', tessellatedItem: 'item', unequalScale: 'curve',
  implicitKnots: 'entity', itemNotInModel: 'item', seams: 'edge',
};
/** A missing or unsupported entity's kind, by what it was read as (`what`). */
const WHAT_KIND: Readonly<Record<string, NamedKind>> = { conic: 'curve', curve: 'curve', surface: 'surface',
  vertex: 'vertex', edge: 'edge', loop: 'loop', face: 'face', shell: 'shell' };
const problemKind = (p: BrepProblem): NamedKind => (p.kind === 'missing' || p.kind === 'unsupported'
  ? (Object.hasOwn(WHAT_KIND, p.what) ? WHAT_KIND[p.what]! : 'entity') : PROBLEM_KIND[p.kind]);

/** A STEP writer problem's entities' kind, by what the writer met it on (none: a model without items). */
const WRITE_KIND: { readonly [K in Exclude<StepWriteProblem, 'noItems'>]: NamedKind } = {
  unequalPcurve: 'curve', edgeTolerance: 'edge', edgeRange: 'edge', edgeNoVertex: 'edge', pcurvesMany: 'edge',
  pcurvesNo3d: 'edge', edgeUnset: 'edge', coedgeInternal: 'coedge', coedgeExternal: 'coedge', coedgeRange: 'coedge',
  faceTolerance: 'face', faceTurned: 'face', faceNoLoops: 'face', faceBothWays: 'face', faceAgainstSense: 'face',
  faceVertexLoop: 'face', looseEdgeRange: 'edge', segmentUnset: 'edge', shellOpen: 'body',
  vertexTolerance: 'vertex',
};

/** Each code's entities. */
const NAMED: { readonly [C in DiagnosticCode]: (data: DiagnosticData[C]) => Named[] } = {
  'mesh.facesFailed': (x) => many('face', x.faces),
  'mesh.openEdges': (x) => many('edge', x.edges ?? []),
  'mesh.notManifold': (x) => [...many('face', x.faces), ...x.edges.flatMap((e) => [...many('edge', e.on),
    ...many('face', e.uses.map(([f]) => f))])],
  'mesh.causes': (x) => many('face', x.causes.map((c) => c.face)),
  'mesh.keptDefects': (x) => x.defects.flatMap((k) => [...named('face', k.entityId),
    ...(k.offSurface ? named(k.offSurface.kind, k.offSurface.id) : [])]),
  'mesh.joined': (x) => many('edge', x.edges),
  'mesh.zipped': (x) => [...many('edge', x.edges), ...many('face', x.faces)],
  'mesh.manyFaces': (x) => many('edge', x.edges.map((e) => e.edge)),
  'mesh.filled': (x) => [...many('face', x.faces), ...many('face', x.wide), ...many('face', x.folded)],
  'mesh.turned': (x) => many('shell', x.shells),
  'mesh.shellsTurned': none,
  'mesh.degenerate': none,
  'mesh.areaOff': (x) => many('face', x.faces),
  'mesh.measuresReplaced': none,
  'mesh.wiresMissing': (x) => [...many('curve', x.curves), ...many('point', x.points)],
  'mesh.partFailed': none,
  'mesh.timeLimitRaised': none,
  'build.warning': (x) => many('entity', x.ids),
  'mesh.outlineFailed': none,
  'tessellation.failed': none,
  'face.verdict': (x) => named('face', x.face),
  'face.noTriangles': (x) => named('face', x.face),
  'target.summary': (x) => [...many('face', x.withheld), ...many('face', x.warned),
    ...[...x.errors, ...x.warnings].flatMap((c) => many('face', c.faces))],
  'fallback.part': (x) => [...problems(x.problems), ...many('curve', x.wires?.curves ?? []),
    ...many('point', x.wires?.points ?? [])],
  'fallback.faces': (x) => [...many('face', x.faces), ...problems(x.problems)],
  'fallback.wire': (x) => named(x.kind, x.id),
  'fallback.noBetter': (x) => problems(x.problems),
  'fallback.failedToo': none,
  'smlib.retried': none,
  'smlib.folded': none,
  'smlib.nativeUnavailable': none,
  'smlib.memoryCoarsened': none,
  'smlib.memoryRefused': none,
  'smlib.tessellateStatus': (x) => many('face', x.faces),
  'occt.nativeUnavailable': none,
  'occt.printed': none,
  'occt.printedLeftOut': none,
  'occt.facesUnmapped': none,
  'occt.curvesUnmapped': none,
  'occt.curvesNoPolygon': none,
  'tessellation.brepRefused': none,
  'target.partsFailing': (x) => x.parts.flatMap((p) => (p.id === undefined ? [] : named('entity', p.id))),
  'pool.oracleFailed': none,
  'appearance.malformed': none,
  'appearance.version': none,
  'appearance.noMatch': none,
  'appearance.otherModel': none,
  'appearance.firstOfSeveral': none,
  'appearance.unwritable': none,
  'pool.measureFailed': none,
  'pool.recordInputsFailed': none,
  'pool.judgeFailed': none,
  'kerne.unsplit': (x) => many('face', x.faces),
  'kerne.unsettled': (x) => many('face', x.faces),
  'kerne.capped': (x) => many('face', x.faces),
  'kerne.refused': (x) => many('face', x.faces),
  'kerne.thinTriangles': (x) => many('face', x.faces),
  'kerne.curvesLeftOut': (x) => many('curve', x.curves),
  'kerne.curvesUnconverged': (x) => many('curve', x.curves),
  'kerne.ringBlocked': (x) => many('face', x.faces.map((f) => f.face)),
  'kerne.overBudget': (x) => named('face', x.face),
  'kerne.nativeUnavailable': none,
  'kerne.analysisRefused': none,
  'kerne.memoryCapped': (x) => many('face', x.faces.map((f) => f.face)),
  'kerne.graded': (x) => many('face', x.faces.map((f) => f.face)),
  'kerne.thinTiltDropped': (x) => many('face', x.faces.map((f) => f.face)),
  'kerne.splitsDropped': (x) => many('face', x.faces.map((f) => f.face)),
  'kerne.sampled': (x) => many('face', x.faces),
  'kerne.byInversion': (x) => many('face', x.faces.map((f) => f.face)),
  'kerne.fanned': (x) => many('face', x.faces),
  'kerne.stripped': (x) => many('face', x.faces.map((f) => f.face)),
  'kerne.curled': (x) => many('face', x.faces),
  'kerne.projections': none,
  'kerne.loosened': (x) => many('face', x.faces),
  'kerne.traceFallbacks': (x) => many('edge', x.samples.map((s) => s.edge)),
  'kerne.tangles': (x) => x.tangles.flatMap((t) => [...named('edge', t.edge), ...many('face', t.faces)]),
  'kerne.folded': (x) => many('face', x.faces),
  'kerne.holesOnly': (x) => many('face', x.faces),
  'kerne.segmentCut': (x) => many('face', x.faces),
  'kerne.againstSense': (x) => many('face', x.faces),
  'heal.facesTurned': (x) => rows('shell', x.shells),
  'heal.edgeTwiceLeft': (x) => rows('shell', [x.shell]),
  'heal.sensesFlipped': (x) => rows('face', x.faces),
  'heal.sensesLeft': (x) => rows('face', x.faces),
  'heal.shellsTurned': (x) => rows('shell', x.shells.map((s) => s.shell)),
  'heal.shellDisagrees': (x) => rows('shell', [x.shell]),
  'heal.shellOrientedBy': (x) => rows('shell', [x.shell]),
  'heal.shellShares': (x) => rows('shell', [x.shell]),
  'heal.tightCaught': (x) => rows('face', x.faces),
  'heal.tightLeft': (x) => rows('face', x.faces),
  'heal.strayPoles': (x) => rows('curve', x.moves.map((m) => m.curve)),
  'heal.trimOvershoot': (x) => x.trimmed.flatMap((t) => [...named('face', t.face), ...many('edge', t.edges),
    ...named('vertex', t.vertex)]),
  'heal.cornerSplit': (x) => x.split.flatMap((t) => [...many('face', t.faces), ...many('edge', t.edges),
    ...named('vertex', t.vertex)]),
  'heal.looseSide': (x) => rows('face', x.faces),
  'heal.lineOnVertices': (x) => rows('edge', x.edges.map((e) => e.edge)),
  'heal.curveFromFaces': (x) => rows('edge', x.edges.map((e) => e.edge)),
  'heal.vertexSplit': (x) => x.split.flatMap((s) => [...named('vertex', s.vertex), ...many('edge', s.edges)]),
  'heal.vertexOnEdge': (x) => x.touched.flatMap((t) => [...named('face', t.face),
    ...named(t.kind === 'split' ? 'edge' : 'vertex', t.other), ...named('vertex', t.vertex)]),
  'heal.poleClose': (x) => x.closed.flatMap((c) => [...named('face', c.face), ...named('edge', c.edge)]),
  'heal.edgeSew': (x) => [...many('edge', x.sewn.flatMap((p) => [p.edge, p.other])), ...many('edge', x.unsewn),
    ...many('edge', x.apart.flatMap((p) => [p[0], p[1]])), ...many('body', x.joined.flatMap((j) => [j.body,
      ...j.bodies])), ...many('face', x.made.flat())],
  'heal.shortEdgeCollapse': (x) => [...many('edge', x.collapsed.map((c) => c.edge)), ...many('face', x.removed)],
  'heal.poleEdgeDrop': (x) => [...many('edge', x.dropped.map((c) => c.edge)), ...many('face', x.removed)],
  'heal.surfaceFace': (x) => [...many('surface', x.surfaces), ...many('face', x.faces)],
  'heal.loopsSettled': (x) => [...rows('face', x.turned), ...rows('face', x.reversed), ...rows('face', x.alone)],
  'heal.loopsLeft': (x) => rows('face', x.faces),
  'heal.boundsCapped': (x) => rows('face', x.faces),
  'heal.loopWound': (x) => [...named('face', x.face), ...named('edge', x.edge)],
  'heal.faceLeft': (x) => [...named('face', x.face), ...(x.why.kind === 'edgeMovedFar' ? named('edge', x.why.edge)
    : x.why.kind === 'crossesInUv' ? named('face', x.why.face) : [])],
  'heal.segmentJoin': (x) => named('face', x.face),
  'heal.sliverRemoved': (x) => [...named('face', x.face), ...many('edge', x.sides), ...many('vertex', x.ends)],
  'heal.flatPieceDropped': (x) => many('face', x.faces),
  'heal.finDropped': (x) => [...many('face', x.faces), ...many('edge', x.root.flat()), ...many('face', x.bands)],
  'heal.finLeft': (x) => [...many('face', x.faces), ...(x.why.kind === 'rootUnpaired' || x.why.kind === 'edgeMovedFar'
    ? named('edge', x.why.edge) : x.why.kind === 'rootApart' ? many('edge', x.why.edges) : [])],
  'heal.coincidentEdges': (x) => [...x.merged.flatMap((m) => [...named('face', m.face), ...many('edge', m.edges)]),
    ...many('face', x.removed)],
  'heal.tracesKept': examples,
  'heal.tracesBare': examples,
  'heal.tracesStopped': examples,
  'heal.pcurvesMade': examples,
  'heal.pcurvesNotMade': examples,
  'heal.pcurvesOnPlane': examples,
  'heal.pcurvesNotOnPlane': examples,
  'heal.pcurvesReparam': examples,
  'heal.pcurvesToRange': examples,
  'heal.pcurvesReparamKind': examples,
  'heal.pcurvesUndecided': examples,
  'heal.pcurvesOnDomain': examples,
  'heal.pcurvesReplaced': examples,
  'heal.pcurvesKept': examples,
  'heal.pcurvesKeptSmall': examples,
  'heal.tolerancesGrownSmall': growths,
  'heal.tolerancesGrown': growths,
  'heal.failed': none,
  'import.danglingRefs': (x) => many('entity', x.ids),
  'import.noLengthUnit': none,
  'import.styleContext': none,
  'import.brep': (x) => ('text' in x ? carried(x.from.code, x.from.data)
    : 'nestedRepaired' in x ? [...named('coedge', x.nestedRepaired.edge), ...named('coedge', x.nestedRepaired.element),
      ...named('edge', x.nestedRepaired.curve), ...many('vertex', x.nestedRepaired.vertices)]
      : many(problemKind(x.problem), x.ids)),
  'import.step': (x) => carried(x.code, x.data),
  'import.drawing': none,
  'import.tessellationUnread': none,
  'import.tessellated': none,
  'import.annotations': (x) => many('entity', x.representations),
  'import.tessellationBeside': none,
  'import.tessellationClaimed': none,
  'import.meshRecordsRefused': none,
  'import.styleByContext': none,
  'import.emptyAssemblies': (x) => many('entity', x.ids),
  'import.namesUnmatched': none,
  'import.failed': none,
  'import.badAnchor': (x) => heldNamed(x.detail),
  'import.stretchesBaked': none,
  'import.brepNotStretched': none,
  'import.brepStretched': (x) => carried(x.code, x.data),
  'import.materialsMerged': none,
  'import.texturesIgnored': none,
  'import.shearDropped': none,
  'import.filesMissing': none,
  'import.notGltf': none,
  'import.gltfLog': none,
  'import.manifoldIgnored': none,
  'import.srgbColours': none,
  'import.instancesNotRestored': none,
  'import.notStl': none,
  'import.stlSize': none,
  'import.stlAttributes': none,
  'import.stlText': none,
  'import.objText': none,
  'import.not3mf': none,
  'import.noModel': none,
  'import.relationshipsUnread': none,
  'import.relationshipsNoModel': none,
  'import.modelPartMissing': none,
  'import.modelPartUnread': none,
  'import.noModelElement': none,
  'import.xml': none,
  'import.xmlMore': none,
  'import.unitUnknown': none,
  'import.extensionRequired': none,
  'import.notRead': none,
  'import.idInvalid': none,
  'import.objectTwice': (x) => named('entity', x.object),
  'import.colourBad': none,
  'import.transformBad': (x) => named('entity', x.object),
  'import.meshBad': (x) => named('entity', x.object),
  'import.objectEmpty': (x) => named('entity', x.object),
  'import.objectCycle': (x) => named('entity', x.object),
  'import.referenceSkipped': (x) => (x.why === 'undefined' ? named('entity', x.object) : []),
  'import.noColour': (x) => named('entity', x.group),
  'import.ourFaces': (x) => named('entity', x.object),
  'import.ourTree': none,
  'import.ourProperties': none,
  'import.buildEmpty': none,
  'export.stepWrite': (x) => (x.problem === 'noItems' ? [] : many(WRITE_KIND[x.problem], x.ids)),
  'export.rootMissing': none,
  'export.partNotWritten': none,
  'export.meshesAp214': none,
  'export.partNoMesh': none,
  'export.recordsUnkeyed': none,
  'export.topWrapped': none,
  'export.faceMaterialMissing': (x) => named('face', x.face),
  'export.overrideUnplaced': none,
  'export.overrideFaceMissing': (x) => named('face', x.face),
  'export.notManifold': none,
  'export.hiddenLeftOut': none,
  'export.transparentOpaque': none,
  'export.degenerateDropped': none,
  'export.weldedByPosition': none,
  'export.manifoldLeftOut': none,
  // (Scene nodes' ids, not the model's entities.)
  'edit.notFound': none,
  'edit.wrongKind': none,
  'edit.cycle': none,
  'edit.notRigid': none,
  'edit.notStretch': none,
};

function namedBy<C extends DiagnosticCode>(code: C, data: DiagnosticData[C]): Named[] {
  return (NAMED[code] as (x: DiagnosticData[C]) => Named[])(data);
}

/**
 * The entities a diagnostic names, from its code's data, each once, in the order its data gives them. Not its
 * `source`, which says where it was found.
 */
export function idsNamed(d: Diagnostic): Named[] {
  const out: Named[] = [], seen = new Set<string>();
  for (const x of namedBy(d.code, d.data)) {
    const k = `${x.kind}:${x.id}`;
    if (!seen.has(k)) { seen.add(k); out.push(x); }
  }
  return out;
}
