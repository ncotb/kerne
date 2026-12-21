// The exporters' diagnostic codes: each code's data and the builder of its message, part
// of the one union in codes.ts. Ids are the B-rep model's own (its rows' source ids); parts and faces the scene's.

/** Each problem the STEP writer meets in a part's B-rep model, in words. */
const STEP_WRITE_WORDS = {
  unequalPcurve: 'a conic or offset p-curve on a surface whose parameters scale unequally to the unit written (left '
    + 'out: no exact form)',
  edgeTolerance: 'edge tolerances (not written: STEP has none per entity)',
  edgeRange: 'edge parameter ranges (not written: STEP has none)',
  edgeNoVertex: 'an edge without its start or end vertex (written unset)',
  pcurvesMany: 'an edge with p-curves on more than two surfaces (the first two written)',
  pcurvesNo3d: 'an edge with p-curves and no 3D curve (written as a surface curve with its curve unset)',
  edgeUnset: 'an edge with neither a curve nor a p-curve (written unset)',
  coedgeInternal: 'internal coedges (written as forward)',
  coedgeExternal: 'external coedges (written as forward)',
  coedgeRange: 'coedge parameter ranges (not written: STEP has none)',
  faceTolerance: 'face tolerances (not written: STEP has none per entity)',
  faceTurned: 'a curve-bounded face used reversed (written as it is)',
  faceNoLoops: 'a face without loops (written with none: STEP needs at least one)',
  faceBothWays: 'a face used both ways (written twice, turned over the second time, with new ids)',
  faceAgainstSense: 'a curve-bounded face against its surface\'s sense (written with it)',
  faceVertexLoop: 'a curve-bounded face with a vertex loop (the loop left out)',
  looseEdgeRange: 'a loose face\'s edge whose range can\'t be told (its segment written untrimmed)',
  segmentUnset: 'a curve-bounded face\'s boundary segment with neither a 3D curve nor a p-curve it can be written '
    + 'with (written unset)',
  shellOpen: 'a solid with a shell its edges don\'t close (written as a closed shell)',
  noItems: 'a model with no items (an empty representation)',
  vertexTolerance: 'vertex tolerances (not written: STEP has none per entity)',
} as const;

/** A problem the STEP writer meets in a part's B-rep model (step-export's geometry), by kind. */
export type StepWriteProblem = keyof typeof STEP_WRITE_WORDS;

/** How many of a problem's ids its message names; the data holds them all. */
export const WRITE_IDS_NAMED = 5;

/**
 * What keeps a welded mesh from being a closed, oriented manifold of positive volume (mesh.ts's manifoldProblems):
 * edges on one triangle (`boundary`), on more than two (`nonManifold`) or on two the same way (`misoriented`); fewer
 * than 4 triangles; or, closed and oriented, a negative volume (`insideOut`).
 */
export type ManifoldProblem = { kind: 'boundary' | 'nonManifold' | 'misoriented'; edges: number }
  | { kind: 'nonManifoldVertices'; vertices: number } | { kind: 'fewTriangles'; triangles: number }
  | { kind: 'insideOut' };

const EDGE_KIND_WORDS = { boundary: 'boundary', nonManifold: 'non-manifold', misoriented: 'misoriented' } as const;

/** A manifold problem in words. */
export function manifoldWords(p: ManifoldProblem): string {
  if (p.kind === 'fewTriangles') return `${p.triangles} triangles (a solid needs 4)`;
  if (p.kind === 'insideOut') return 'inside out (negative volume)';
  if (p.kind === 'nonManifoldVertices') {
    return `${p.vertices} non-manifold ${p.vertices === 1 ? 'vertex' : 'vertices'} (more than one fan)`;
  }
  return `${p.edges} ${EDGE_KIND_WORDS[p.kind]} ${p.edges === 1 ? 'edge' : 'edges'}`;
}

/**
 * Why a placed part isn't written: it has nothing the export draws (no export mesh, or one with nothing of what the
 * options write); it has no B-rep and the STEP export wasn't asked for meshes; or it has no B-rep and AP214 can't hold
 * its mesh.
 */
export type PartNotWrittenWhy = 'nothingToDraw' | 'meshesNotAsked' | 'ap214';

/** Each exporter code's data. */
export interface ExportDiagnosticData {
  /**
   * A problem met writing a part's B-rep model as STEP, said once for all its `count` occurrences: `ids` the model's
   * ids where it has them (all of them; fewer than `count` where some have none). Where an export says it of one of
   * the scene's parts, `part` and `partName`; where a tessellator wrapping the writer says it, `writing`.
   */
  'export.stepWrite': { problem: StepWriteProblem; count: number; ids: number[]; part?: number; partName?: string;
    writing?: true };
  /** A root placing a component the scene doesn't have (left out). */
  'export.rootMissing': { component: number };
  /**
   * A part placed but left out of the output, by `why`: `nothingToDraw`, no export mesh (meshForExport) where the
   * format writes one, or one with nothing of what the options write (curves only, curves not asked);
   * `meshesNotAsked`, no B-rep and the STEP export not asked for meshes; `ap214`, no B-rep and a mesh AP214 can't
   * hold.
   */
  'export.partNotWritten': { part: number; name: string; why: PartNotWrittenWhy };
  /** Meshes asked for beside B-reps, in AP214 (none written). */
  'export.meshesAp214': Record<string, never>;
  /** Meshes asked for beside B-reps, and a part without one. */
  'export.partNoMesh': { part: number; name: string };
  /** Records asked for (meshRecords) with a face they name that has no place in the file's shells: none written. */
  'export.recordsUnkeyed': { part: number; name: string };
  /** The top of the tree placed (`moved`) or styled per placement, written inside one assembly. */
  'export.topWrapped': { moved: boolean };
  /** A face material for a face the part doesn't have (left out). */
  'export.faceMaterialMissing': { part: number; face: number };
  /** An override at `path` (and part reference `ref`) STEP can't place (left out). */
  'export.overrideUnplaced': { path: number[]; ref?: number };
  /** An override's face material for a face of a part that isn't written, or that it doesn't have (left out). */
  'export.overrideFaceMissing': { part: number; face: number };
  /**
   * A part that can't be a 3MF `model` object (3mf-export): its mesh's problems, and `sourceClosed` what the source
   * says of its shell where it says (false: open, itself a reason); `surface`, written as a surface object, else left
   * out.
   */
  'export.notManifold': { part: number; name: string; problems: ManifoldProblem[]; sourceClosed?: boolean;
    surface: boolean };
  /**
   * Hidden part instances left out, the format having no visibility (3MF, STL, OBJ; glTF without
   * KHR_node_visibility).
   */
  'export.hiddenLeftOut': { count: number; format: '3MF' | 'glTF' | 'STL' | 'OBJ' };
  /** Transparent materials written opaque (3MF's colorgroup colours are opaque). */
  'export.transparentOpaque': { count: number };
  /** Degenerate triangles (two corners at one position) dropped from `parts` part meshes (3mf-export). */
  'export.degenerateDropped': { triangles: number; parts: number };
  /**
   * Part meshes whose vertices were joined by exact position, their classes not by the model's topology (Mesh's
   * `splitOfBy` `position` or absent; 3mf-export).
   */
  'export.weldedByPosition': { parts: number };
  /**
   * Parts (indices) whose faces' meshes were written without EXT_mesh_manifold (gltf-export's `manifold`): their
   * vertex classes not the model's topology (`notByTopology`), or merged not an oriented 2-manifold (`notManifold`).
   */
  'export.manifoldLeftOut': { notByTopology: number[]; notManifold: number[] };
}

/** A writer's problem in words, its count and the first of its ids. */
function stepWriteWords({ problem, count, ids }: ExportDiagnosticData['export.stepWrite']): string {
  const named = ids.slice(0, WRITE_IDS_NAMED);
  const idWords = named.length ? ` (#${named.join(', #')}${count > named.length ? ', ...' : ''})` : '';
  return `${count === 1 ? '' : `${count} x `}${STEP_WRITE_WORDS[problem]}${idWords}`;
}

/** Each exporter code's message from its data. */
export const EXPORT_MESSAGES: { readonly [C in keyof ExportDiagnosticData]: (data: ExportDiagnosticData[C]) => string }
  = {
    'export.stepWrite': (x) => (x.writing ? 'writing STEP: ' : '')
      + (x.part === undefined ? '' : `part ${x.part} (${x.partName}): `) + stepWriteWords(x),
    'export.rootMissing': ({ component }) => `a root placing component ${component}, which the scene doesn't have; `
      + 'left out',
    'export.partNotWritten': ({ part, name, why }) => `part ${part} (${name}) not written: ${why === 'ap214'
      ? 'it has no B-rep, and AP214 has no tessellated geometry for its mesh' : why === 'meshesNotAsked'
        ? 'it has no B-rep, and meshes weren\'t asked for'
        : 'it has nothing to draw (no export mesh, or nothing of it asked for)'}`,
    'export.meshesAp214': () => 'B-rep parts\' meshes not written: AP214 has no tessellated geometry',
    'export.partNoMesh': ({ part, name }) => `part ${part} (${name}) has no mesh to write beside its B-rep `
      + '(not meshed)',
    'export.recordsUnkeyed': ({ part, name }) => `part ${part} (${name}): its mesh's records name a face not in its `
      + 'shells; records not written',
    'export.topWrapped': ({ moved }) => `the top of the tree is ${moved ? 'moved' : 'styled per placement'}, which `
      + 'STEP can\'t say without a parent: written inside one assembly',
    'export.faceMaterialMissing': ({ part, face }) => `part ${part}: a face material for face #${face}, which it `
      + 'doesn\'t have',
    'export.overrideUnplaced': ({ path, ref }) => `an override at ${path.join('/') || 'the top'}${ref !== undefined
      ? ` (part reference ${ref})` : ''} that STEP can't place; left out`,
    'export.overrideFaceMissing': ({ part, face }) => `an override's face #${face} of part ${part}, which isn't `
      + 'written',
    'export.notManifold': ({ name, problems, sourceClosed, surface }) => `part '${name}' is not a closed, oriented `
      + `manifold (${[...(sourceClosed === false ? ['an open shell in the source'] : []),
        ...problems.map(manifoldWords)].join(', ')})${sourceClosed ? ', though the source says it\'s closed' : ''}; `
      + (surface ? 'written as a surface object' : 'left out'),
    'export.hiddenLeftOut': ({ count: n, format }) => `${n} hidden part ${n === 1 ? 'instance' : 'instances'} left `
      + `out (${format} has no visibility${format === 'glTF' ? ' without KHR_node_visibility' : ''})`,
    'export.transparentOpaque': ({ count: n }) => `${n} transparent ${n === 1 ? 'material' : 'materials'} written `
      + 'opaque (colorgroup colours are opaque)',
    'export.degenerateDropped': ({ triangles: t, parts: p }) => `${t} degenerate ${t === 1 ? 'triangle' : 'triangles'} `
      + `dropped from ${p} part ${p === 1 ? 'mesh' : 'meshes'} (two corners at one position)`,
    'export.weldedByPosition': ({ parts: p }) => `${p} part ${p === 1 ? 'mesh' : 'meshes'} joined by position, `
      + 'not by the model\'s topology',
    'export.manifoldLeftOut': ({ notByTopology: t, notManifold: m }) => 'EXT_mesh_manifold left out of '
      + [t.length ? `${t.length} ${t.length === 1 ? 'part' : 'parts'} whose vertices are one by position, not by the `
        + 'model' : '', m.length ? `${m.length} ${m.length === 1 ? 'part' : 'parts'} not an oriented 2-manifold`
        : ''].filter((x) => x).join(' and '),
  };
