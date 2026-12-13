// What the wrapper's diag says (native/smlib_tess.cpp's smlib_diag) as diagnostics: SMLib's counts and ids, the
// builder's warnings by kind (native/smlib_build.cpp's warn, said here in words), a whole part's failure by return
// code. Nothing reads the words back: the kinds, ids and fields are the data.

import type { Diagnostic, SmlibStats } from '@ncotb/cad-scene';
import { coded } from '@ncotb/cad-scene';

/** A whole part's failure (mesh.partFailed's kind) by the wrapper's return code. */
export const FAILURE_KINDS: Readonly<Record<number, string>> = { [-3]: 'exception', [-5]: 'builder',
  [-6]: 'outOfMemory' };

type Fields = Record<string, string | number>;

/** The builder's refusals (the diag's error at -5) in words. */
const REFUSALS: Readonly<Record<string, string>> = { notModel: 'not a cad-brep buffer of this version' };

/** The builder's own warnings in words, whatever they left out (the words say it). */
const WARNINGS: Readonly<Record<string, (f: Fields) => string>> = {
  curveItemSelfRef: () => 'curve items referring to themselves (left out)',
  trimmedSelfRef: () => 'trimmed curves referring to themselves (left out)',
  trimUnplaceable: () => 'trimmed curves without trims SMLib can place (left out)',
  curveItemKind: (f) => `${f.curveKind} curve items (left out: unbounded or not built)`,
  mixedVertexLoops: () => 'loops mixing edges with and without vertices (faces left out)',
  segmentUnbounded: () => 'curve-bounded faces\' segments on curves without bounds of their own (faces left out)',
  internalExternal: () => 'internal and external coedges (left out)',
  vertexLoopsOpen: () => 'faces with only vertex loops on surfaces that aren\'t closed (left out)',
  shellNotBuilt: (f) => `shells SMLib couldn't build (status ${f.status})`,
  naturalNotMade: () => 'natural-bounds faces SMLib couldn\'t make (left out)',
};

/** Why an edge's curve or a face's surface wasn't built, in words; the warning says what that left out. */
const GEOMETRY: Readonly<Record<string, (f: Fields) => string>> = {
  edgeNoCurve: () => 'edges without a 3D curve',
  edgeNoVertices: () => 'edges without vertices',
  lineNoDirection: () => 'lines of no direction',
  lineNoLength: () => 'line edges of no length',
  lineRefused: () => 'lines SMLib refused',
  circleRefused: () => 'circles SMLib refused',
  ellipseRefused: () => 'ellipses SMLib refused',
  curveRefused: (f) => `${f.curveKind} curves SMLib refused`,
  bsplineVerticesOff: () => 'B-spline edges whose vertices SMLib can\'t place on their curve',
  bsplineNoLength: () => 'B-spline edges of no length',
  bsplineSeamRefused: () => 'B-spline edges across a seam SMLib refused',
  bsplineCurveRefused: () => 'B-spline curves SMLib refused',
  conicNoSize: () => 'conics of no size',
  conicOutOfOrder: () => 'hyperbola and parabola edges whose vertices aren\'t in order on their curve',
  conicArcRefused: () => 'hyperbola and parabola arcs SMLib refused',
  edgeCurveKind: (f) => `${f.curveKind} edge curves`,
  faceNoBounds: (f) => `${f.surfaceKind} faces without bounds`,
  surfaceKind: (f) => `${f.surfaceKind} surfaces`,
  surfaceRefused: (f) => `${f.surfaceKind} surfaces SMLib refused`,
  domainRefused: (f) => `${f.surfaceKind} faces whose domain SMLib refused`,
  revolutionRefused: () => 'revolutions SMLib refused',
  spindleNoBounds: () => 'spindle tori without bounds',
  spindleNoExtent: () => 'spindle torus faces of no extent',
  spindleRefused: () => 'spindle tori SMLib refused',
  surfaceSelfRef: () => 'surfaces referring to themselves',
  bsplineSurfaceRefused: () => 'B-spline surfaces SMLib refused',
  naturalOnTrimmed: (f) => `natural-bounds faces on trimmed ${f.surfaceKind} surfaces`,
  noBoundaryPoints: () => 'faces with no boundary points',
  offsetRefused: (f) => `offsets of ${f.surfaceKind} surfaces SMLib refused`,
  extrusionNoBounds: () => 'extrusions without bounds',
  extrusionSelfRef: () => 'extrusions of curves referring to themselves',
  extrusionAlongItself: () => 'extrusions of lines along themselves',
  extrusionConicInPlane: () => 'extrusions of conics within their plane',
  extrusionCurveKind: (f) => `extrusions of ${f.curveKind} curves`,
  extrusionRefused: () => 'extrusions SMLib refused',
  revolutionSelfRef: () => 'revolutions of curves referring to themselves',
  revolutionLineNoBounds: () => 'revolutions of lines without bounds',
  revolutionLineNoDirection: () => 'revolutions of lines of no direction',
  revolutionCurveKind: (f) => `revolutions of ${f.curveKind} curves`,
};

/** What a geometry warning left out, in words. */
const LEFT: Readonly<Record<string, string>> = { curveItems: 'curve items', faces: 'faces',
  facesWithoutLoops: 'faces without loops', looseSurfaces: 'loose surfaces', wireEdges: 'wire edges' };

/** A warning's words: its kind's, or for a kind this table doesn't know (a newer module), the kind itself. */
function warningWords(kind: string, left: string, f: Fields): string {
  const own = WARNINGS[kind];
  if (own) return own(f);
  const g = GEOMETRY[kind];
  return `${g ? g(f) : kind} (${LEFT[left] ?? left} left out)`;
}

const FIELD_KEYS = new Set(['kind', 'left', 'ids']);

/** The builder's warnings (the diag's `builder`) as build.warning diagnostics. */
export function builderWarnings(builder: unknown): Diagnostic[] {
  return (Array.isArray(builder) ? builder : []).map((w: unknown) => {
    const o = w as Record<string, unknown>;
    const kind = String(o.kind), left = String(o.left);
    const fields: Fields = {};
    for (const [k, v] of Object.entries(o)) {
      if (!FIELD_KEYS.has(k)) fields[k] = typeof v === 'number' ? v : String(v);
    }
    return coded('warning', 'build.warning', { builder: 'SMLib builder', kind, left,
      ids: Array.isArray(o.ids) ? o.ids.map(Number) : [], ...(Object.keys(fields).length ? { fields } : {}),
      reason: warningWords(kind, left, fields) });
  });
}

/** A whole part's failure (rc != 0) as its mesh.partFailed error. */
export function partFailed(rc: number, diag: Record<string, unknown>): Diagnostic {
  const kind = FAILURE_KINDS[rc] ?? `rc ${rc}`, error = String(diag.error);
  const reason = rc === -5 ? REFUSALS[error] ?? error
    : rc === -6 ? 'out of memory'
    : error === 'exception' ? (diag.what === undefined ? 'exception' : `exception: ${String(diag.what)}`)
    : error;
  return coded('error', 'mesh.partFailed', { backend: rc === -5 ? 'SMLib builder' : 'SMLib', kind, reason });
}

const ids = (x: unknown): number[] => (Array.isArray(x) ? x.map(Number) : []);

/** A meshed part's stats and the diagnostics they make: its faces failed and left out, its open edges, the retry and
 * the folds, with their ids. */
export function meshDiagnostics(diag: Record<string, unknown>): { stats: SmlibStats; diagnostics: Diagnostic[] } {
  const stats: SmlibStats = { failures: Number(diag.failures ?? 0), leftOut: Number(diag.leftOut ?? 0),
    retried: Number(diag.retried ?? 0), improved: Number(diag.improved ?? 0),
    remeasured: Number(diag.remeasured ?? 0), remeasuredFine: Number(diag.remeasuredFine ?? 0),
    folded: Number(diag.folded ?? 0), unjoined: Number(diag.unjoined ?? 0) };
  const diagnostics: Diagnostic[] = [];
  const failed = stats.failures + stats.leftOut;
  if (failed) {
    diagnostics.push(coded('error', 'mesh.facesFailed', { count: failed,
      faces: [...ids(diag.failedFaces), ...ids(diag.leftOutFaces)] }));
  }
  if (stats.retried) {
    diagnostics.push(coded('info', 'smlib.retried', { retried: stats.retried, improved: stats.improved }));
  }
  if (stats.folded) diagnostics.push(coded('info', 'smlib.folded', { count: stats.folded }));
  if (stats.unjoined) {
    diagnostics.push(coded('error', 'mesh.openEdges', { count: stats.unjoined,
      edges: ids(diag.unjoinedEdges) }));
  }
  // (SmApiTessellate's statuses other than success: [status, calls] pairs; the faces meshed alone among them.)
  const statuses = Array.isArray(diag.tessStatuses)
    ? (diag.tessStatuses as unknown[][]).map(([status, count]) => ({ status: Number(status), count: Number(count) }))
    : [];
  if (statuses.length) {
    diagnostics.push(coded('warning', 'smlib.tessellateStatus', { statuses, faces: ids(diag.tessStatusFaces) }));
  }
  return { stats, diagnostics };
}
