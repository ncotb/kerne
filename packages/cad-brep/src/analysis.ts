// BrepAnalysis: an analysis buffer (analysis-layout.ts) and typed views of its columns, in the column format
// columns.ts reads and writes; tied to one model buffer by that buffer's SHA-256.

import { ANALYSIS_MAGIC, ANALYSIS_TABLES, type AnalysisTableName } from './analysis-layout.ts';
import { BrepFormatError, type ColumnLayout, type ColumnOf, columnsOf, headerBytes, openColumns, tableRows,
  type TablesOf, writeColumns } from './columns.ts';
import { type BrepData, rowCount } from './data.ts';
import type { TableName } from './layout.ts';
import { sha256Words } from './sha256.ts';

export type AnalysisTables = TablesOf<typeof ANALYSIS_TABLES>;

/** An analysis: the buffer, and its columns as views of it (`a.edge.range[2 * i]`). Read-only by convention. */
export type BrepAnalysis = AnalysisTables & { readonly buffer: ArrayBuffer };

export type AnalysisColumnSpec = ColumnOf<AnalysisTableName>;

/** The analysis's format. */
export const ANALYSIS_LAYOUT: ColumnLayout<typeof ANALYSIS_TABLES> = { magic: ANALYSIS_MAGIC,
  tables: ANALYSIS_TABLES, single: 'analysis' };

/** Every column of an analysis, in buffer order. */
export const ANALYSIS_COLUMNS: readonly AnalysisColumnSpec[] = columnsOf(ANALYSIS_TABLES);
export const ANALYSIS_HEADER_BYTES = headerBytes(ANALYSIS_COLUMNS.length);

/** The tables with a row per model row of the same name, or none. */
export const PER_ENTITY = ['vertex', 'edge', 'coedge', 'face', 'surface', 'shell'] as const satisfies
  readonly (AnalysisTableName & TableName)[];

/**
 * An analysis's values, table by table and column by column (`width` values per row, as plain arrays or typed
 * arrays). A table left out is empty; a table given needs every column.
 */
export type AnalysisRows = {
  [T in AnalysisTableName]?: { [C in (typeof ANALYSIS_TABLES)[T][number] as C[0]]: ArrayLike<number> };
};

/** The number of rows in an analysis's table (for `pool`, the length of `real`). */
export function analysisRowCount(a: BrepAnalysis, table: AnalysisTableName): number {
  return tableRows(ANALYSIS_LAYOUT, a as unknown as Record<string, Record<string, ArrayLike<number>>>, table);
}

/** Views of an analysis buffer. Checks the header, as openBrep does, not the content; not which model it's of. */
export function openAnalysis(input: ArrayBuffer | Uint8Array): BrepAnalysis {
  return openColumns(ANALYSIS_LAYOUT, input);
}

/**
 * The analysis buffer of these values, opened. Throws on a column missing from a table given, a value its column's
 * type doesn't hold, or tables openAnalysis would refuse (unequal rows, not one `analysis` row): the caller's bugs.
 */
export function writeAnalysis(rows: AnalysisRows): BrepAnalysis {
  const given = rows as Record<string, Record<string, ArrayLike<number>> | undefined>;
  for (const t of Object.keys(given)) {
    if (!(t in ANALYSIS_TABLES)) throw new TypeError(`${t}: not an analysis table`);
  }
  const buffer = writeColumns(ANALYSIS_LAYOUT, (c) => {
    const table = given[c.table];
    if (!table) return [];
    const xs = table[c.column];
    if (!xs) throw new TypeError(`${c.table}.${c.column} not given`);
    return xs;
  });
  return openAnalysis(buffer);
}

/** The model buffer's SHA-256 as `analysis.model` holds it: 8 words, big-endian digest order. */
export function modelHash(model: BrepData): Promise<Uint32Array> {
  return sha256Words(new Uint8Array(model.buffer));
}

/**
 * The analysis, opened if it's a buffer, once it's known to be of this model: its `analysis.model` the model buffer's
 * SHA-256, each per-entity table empty or of the model's rows, the trace rows of its coedges in order. Else a
 * BrepFormatError (whoever paired them has a bug: an analysis of another model, or of this one before an edit or
 * healing).
 */
export async function analysisFor(model: BrepData, analysis: BrepAnalysis | ArrayBuffer | Uint8Array):
  Promise<BrepAnalysis> {
  const a = analysis instanceof ArrayBuffer || analysis instanceof Uint8Array ? openAnalysis(analysis) : analysis;
  const hash = await modelHash(model), said = a.analysis.model;
  if (hash.some((w, i) => w !== said[i])) {
    throw new BrepFormatError('otherModel', {});
  }
  for (const t of PER_ENTITY) {
    const n = analysisRowCount(a, t), m = rowCount(model, t);
    if (n !== 0 && n !== m) throw new BrepFormatError('analysisRows', { table: t, rows: n, want: m });
  }
  // The trace rows: of the model's coedges, in increasing order, each once.
  const nc = rowCount(model, 'coedge');
  for (let i = 0, last = -1; i < a.trace.coedge.length; last = a.trace.coedge[i]!, i++) {
    const c = a.trace.coedge[i]!;
    if (!(c > last && c < nc)) {
      throw new BrepFormatError('traceRows', { row: i, coedge: c, coedges: nc });
    }
  }
  return a;
}

/** How a healed model was healed: its analysis's healing row (analysis-layout.ts). */
export interface Healing {
  /**
   * The fixes that ran, a bit per fix in cad-heal's HEAL_FIXES order (bit 0 the first). 0 where healing was turned
   * off on a healed model and put it back as its source: then the source but for `strayPoles` poles.
   */
  readonly fixes: number;
  /** The tolerance (mm) its p-curves for bare uses were fitted at. */
  readonly pcurveFitTolerance: number;
  /** cad-heal's HEAL_VERSION. */
  readonly version: number;
  /** How many of the model's curve rows are the source's (the rest healing's, appended). */
  readonly sourceCurves: number;
  /** How many poles strayPole moved, in this healing or an earlier one (their old places aren't kept). */
  readonly strayPoles: number;
}

/**
 * Whether a model is a healed one, by its analysis (analysisFor: of this model, else a BrepFormatError): its healing
 * row, or undefined where it has no analysis or the analysis has none (not healed). A healing row whose `fixes` is 0
 * is a model put back as its source, not a healed one. The authority on healing: a part's healing time (cad-scene's
 * Brep.healMs) is present exactly where this gives a row whose fixes aren't 0.
 */
export async function healingOf(model: BrepData, analysis: BrepAnalysis | ArrayBuffer | Uint8Array | undefined):
  Promise<Healing | undefined> {
  if (analysis === undefined) return undefined;
  const a = await analysisFor(model, analysis), n = analysisRowCount(a, 'healing');
  if (n === 0) return undefined;
  if (n !== 1) throw new BrepFormatError('analysisRows', { table: 'healing', rows: n, want: 1 });
  const h = a.healing;
  return { fixes: h.fixes[0]!, pcurveFitTolerance: h.pcurveFitTolerance[0]!, version: h.version[0]!,
    sourceCurves: h.sourceCurves[0]!, strayPoles: h.strayPoles[0]! };
}
