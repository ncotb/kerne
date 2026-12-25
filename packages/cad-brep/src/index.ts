// cad-brep: a part's B-rep as one buffer (README.md). The layout is layout.ts (and include/cad_brep.h); an
// analysis of it, a second buffer, analysis-layout.ts (and include/cad_analysis.h).
export * from './layout.ts';
export * from './analysis-layout.ts';
export { ANALYSIS_COLUMNS, type AnalysisColumnSpec, analysisFor, analysisRowCount, type AnalysisRows,
  type AnalysisTables, type BrepAnalysis, type Healing, healingOf, modelHash, openAnalysis, PER_ENTITY, writeAnalysis }
  from './analysis.ts';
export { type BrepData, type BrepTables, BrepFormatError, COLUMNS, type ColumnSpec, openBrep, rowCount, writeBrep }
  from './data.ts';
export { BREP_FORMAT_MESSAGES, type BrepFormatCode, type BrepFormatData, type BrepReader, NotAddedError }
  from './columns.ts';
export { brepSourceOf } from './sources.ts';
export { BrepBuilder, type BuilderOptions, SURFACE_CURVES } from './builder.ts';
export { ID_TABLES, idEdits, type IdEditProblem, largestId, withFreshIds } from './ids.ts';
export { trimAsBasis } from './canonical.ts';
export { transformBrep } from './bake.ts';
export { SIMILARITY_TOLERANCE } from './transform.ts';
export { sha256WordsJs } from './sha256.ts';
/**
 * Rows of a model as plain objects (types.ts), in their canonical forms: for convenience, tests and JSON. They assume
 * a valid buffer (validateBrep).
 */
export * as decode from './decode.ts';
export { type BrepJson, brepFromJson, brepToJson } from './json.ts';
export { type BrepDiagnostic, MAX_DIAGNOSTICS, UNIT_TOLERANCE, validateBrep } from './validate.ts';
export { BREP_MESSAGES, brepDiagnostic, type BrepDiagnosticCode, type BrepDiagnosticData, brepHasCode, brepMessage,
  type CodedBrepDiagnostic, type Curve2Refusal, type GeometryField, type GeometryProblem } from './validate-codes.ts';
export { BREP_NAMED, brepNamed, type Named, named, type NamedKind, tableKind } from './named.ts';
export type * from './types.ts';
export { curveEvaluator, curveEvaluatorOf, type CurveEvaluator, fullKnots, normalAt, surfaceEvaluator,
  type SurfaceEvaluator } from './geometry.ts';
