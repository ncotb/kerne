// What the native builder's part of the wrapper's diag says (native/occt_build.cpp, emitted by occt_tess.cpp) as
// diagnostics: its warnings by kind, each of an entity (said here in words), and a whole part's failure by return
// code. Nothing reads the words back: the kinds, ids and fields are the data.

import type { Diagnostic } from '@ncotb/cad-scene';
import { coded } from '@ncotb/cad-scene';

/** A whole part's failure (mesh.partFailed's kind) by the wrapper's return code (native/occt_tess.cpp). */
export const FAILURE_KINDS: Readonly<Record<number, string>> = { [-1]: 'readFailed', [-2]: 'noShape',
  [-3]: 'occtFailure', [-4]: 'exception', [-5]: 'builder' };

type Fields = Record<string, string>;

/** "a B-spline", "an extrusion" (the builder's kind names). */
const article = (name: string) => `${'aeiou'.includes(name[0] ?? 'a') ? 'an' : 'a'} ${name}`;

/** The builder's warnings in words, after "<entity> #<id>: ". */
const WARNINGS: Readonly<Record<string, (f: Fields) => string>> = {
  curveNoEdge: () => 'no edge along it (unbounded?); left out (as OCCT\'s STEP reader leaves it out)',
  lineMoved: () => 'its line moved through its vertices (as OCCT\'s STEP reader moves it)',
  noLengthLine: () => 'of no length along its curve; a line between its vertices (as OCCT\'s STEP reader makes it)',
  noLengthLeftOut: () => 'of no length, at one vertex; left out (as OCCT\'s STEP reader leaves it out)',
  surfaceNoCounterpart: (f) => `its surface (${article(f.surfaceKind ?? '')}) has no counterpart in OCCT; left out `
    + '(as OCCT\'s STEP reader leaves it out)',
  degenerateTorusAlone: () => 'bounded by its degenerate torus alone: both of the torus\'s parts, which part is meant '
    + '(select_outer) set aside, as OCCT\'s STEP reader sets it aside',
  noNaturalBounds: () => 'no natural bounds on an unbounded surface (as OCCT\'s STEP reader makes none)',
  segmentNotEdge: () => 'a boundary segment that can\'t be made an edge; left out (as OCCT\'s STEP reader leaves it '
    + 'out)',
  surfaceUnbounded: () => 'unbounded; left out (as OCCT\'s STEP reader leaves it out)',
  vertexLoop: (f) => `a vertex loop on a ${f.on} left out (as OCCT's STEP reader leaves it out)`,
  occtFailed: (f) => `OCCT failed on it (${f.what}); left out`,
};

/** What the builder doesn't build yet (a refusal's `unbuilt`) in words. */
const UNBUILT: Readonly<Record<string, (f: Fields) => string>> = {
  bsplineNoPoles: () => 'a B-spline curve with no poles left',
  edgeCurve2d: () => 'an edge whose curve is 2D',
  curveKind: (f) => article(f.curveKind ?? ''),
  trimmedNoTrim: () => 'a trimmed curve without a trim',
  trimmedNoLength: () => 'a trimmed curve of no length',
  pcurveNot2d: () => 'a p-curve that isn\'t 2D',
  pcurveTrimmedByPoints: () => 'a trimmed p-curve trimmed by points',
  pcurveKind: (f) => `a p-curve that is ${article(f.curveKind ?? '')}`,
  pcurveNotAffine: () => 'a p-curve on a surface whose curve has no affine parameterization',
  trimmedBasisNotAffine: () => 'a trimmed surface whose basis\'s curve has no affine parameterization',
  surfaceKind: (f) => article(f.surfaceKind ?? ''),
  edgeNoVertex: () => 'an edge without a vertex',
};

const FIELD_KEYS = new Set(['kind', 'entity', 'ids']);

/** The builder's warnings (the diag's `builder`) as build.warning diagnostics. */
export function builderWarnings(builder: unknown): Diagnostic[] {
  return (Array.isArray(builder) ? builder : []).map((w: unknown) => {
    const o = w as Record<string, unknown>;
    const kind = String(o.kind), entity = String(o.entity), ids = Array.isArray(o.ids) ? o.ids.map(Number) : [];
    const fields: Fields = {};
    for (const [k, v] of Object.entries(o)) if (!FIELD_KEYS.has(k)) fields[k] = String(v);
    const words = WARNINGS[kind]?.(fields) ?? kind;
    return coded('warning', 'build.warning', { builder: 'native builder', kind, entity, ids,
      ...(Object.keys(fields).length ? { fields } : {}), reason: `${entity} #${ids[0] ?? 0}: ${words}` });
  });
}

/**
 * A part whose call aborted inside OCCT (a WebAssembly trap: `abort()`, which no C++ handler can catch) as its
 * mesh.partFailed error. The module's instance is dead after it: OcctTessellator makes a new one.
 */
export function partAborted(): Diagnostic {
  return coded('error', 'mesh.partFailed', { backend: 'OCCT', kind: 'aborted', reason: 'aborted inside OCCT' });
}

/** A whole part's failure (rc != 0) as its mesh.partFailed error. */
export function partFailed(rc: number, diag: Record<string, unknown>): Diagnostic {
  const error = String(diag.error), what = diag.what === undefined ? undefined : String(diag.what);
  let reason = `${error}${what ? `: ${what}` : ''}`;
  if (rc === -5 && error === 'notModel') reason = 'not a cad-brep buffer';
  else if (rc === -5 && error === 'notBuilt') {
    // (Its field, curveKind or surfaceKind, among the diag's.)
    const unbuilt = String(diag.unbuilt);
    reason = `not built yet: ${UNBUILT[unbuilt]?.(diag as Fields) ?? unbuilt}`;
  }
  else if (rc === -5 && error === 'occtFailed') reason = `OCCT: ${what}`;
  return coded('error', 'mesh.partFailed', { backend: rc === -5 ? 'native builder' : 'OCCT',
    kind: FAILURE_KINDS[rc] ?? `rc ${rc}`, reason });
}
