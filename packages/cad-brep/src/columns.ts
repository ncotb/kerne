// The column format both cad-brep buffers share (the model's, layout.ts; the analysis's, analysis-layout.ts): the
// magic (4 bytes), the column count (uint32), then per column its byte offset and its element count (uint32 each),
// then the columns in the layout's order, each 8-byte aligned, zeros between them. Little-endian (typed arrays use the
// platform's order, and every platform we run on is little-endian; this module refuses others).

import type { ColumnType } from './layout.ts';

if (new Uint8Array(new Uint16Array([1]).buffer)[0] !== 1) throw new Error('cad-brep needs a little-endian platform');

/** A layout's tables: each a list of columns, [name, type, values per row]. */
export type TableSpecs = Record<string, readonly (readonly [string, ColumnType, number])[]>;

/** A format: its magic, its tables in buffer order, and the table that must have exactly one row. */
export interface ColumnLayout<T extends TableSpecs = TableSpecs> {
  /** The first four bytes of its buffers. */
  readonly magic: string;
  /** Its tables, in buffer order. */
  readonly tables: T;
  /** The table with exactly one row. */
  readonly single: keyof T & string;
}

/** One column of a layout: its table, name, element type and values per row. */
export interface ColumnOf<T extends string> {
  /** Its table. */
  table: T;
  /** Its name in the table. */
  column: string;
  /** Its element type. */
  type: ColumnType;
  /** Values per row. */
  width: number;
}

/** The typed array a column of a type is viewed as. */
export type ArrayOf<T extends ColumnType> = T extends 'u8' ? Uint8Array : T extends 'i32' ? Int32Array
  : T extends 'u32' ? Uint32Array : Float64Array;
/** A layout's tables as typed views: `d.edge.curve`. */
export type TablesOf<T extends TableSpecs> = { [N in keyof T]: { [C in T[N][number] as C[0]]: ArrayOf<C[1]> } };

/** Each column type's bytes per value. */
export const BYTES: Record<ColumnType, number> = { u8: 1, i32: 4, u32: 4, f64: 8 };

/** Every column of a layout's tables, in buffer order. */
export function columnsOf<T extends TableSpecs>(tables: T): ColumnOf<keyof T & string>[] {
  return Object.entries(tables).flatMap(([table, cols]) =>
    cols.map(([column, type, width]) => ({ table: table as keyof T & string, column, type, width })));
}

/** A buffer's header length for a number of columns: magic and count, then an offset and a count per column. */
export const headerBytes = (columns: number) => 8 + 8 * columns;

/**
 * What's wrong with a buffer that isn't a model's or an analysis's (`tooShort` under its header, `magic`, `columns`
 * their count, `columnFit` a column past the buffer or misaligned, `columnWidth` not whole rows, `tableRows` a
 * table's columns of different rows, `single` not one row of its single table), or an analysis not of its model
 * (`otherModel` its hash, `analysisRows` a table's rows, `traceRows` its trace's coedges); `refused`, a native
 * reader's refusal (cad_brep.h's, which says no more).
 */
export type BrepFormatCode = keyof BrepFormatData;

/** The native reader that refused a buffer (its method where it has several). */
export type BrepReader = 'KerneTessellator.expectedCounts' | 'KerneTessellator.partSize' | 'cad-oracle' | 'cad-geom';

/** Each code's data: what its words state. */
export interface BrepFormatData {
  /** The buffer's length in bytes, under its header's. */
  tooShort: { bytes: number };
  /** The buffer's first four bytes, and the format's. */
  magic: { magic: string; want: string };
  /** The header's column count, and the format's. */
  columns: { count: number; want: number };
  /** A column whose values, `count` from byte `offset`, run past the buffer or aren't aligned. */
  columnFit: { table: string; column: string; count: number; offset: number };
  /** A column whose `count` values aren't whole rows of `width`. */
  columnWidth: { table: string; column: string; count: number; width: number };
  /** A table whose columns hold these different row counts. */
  tableRows: { table: string; rows: number[] };
  /** The table that must have exactly one row, and hasn't. */
  single: { table: string };
  /** An analysis whose model hash isn't the model buffer's. */
  otherModel: Record<string, never>;
  /** An analysis table with `rows` rows where the model's table has `want`. */
  analysisRows: { table: string; rows: number; want: number };
  /** An analysis trace row naming coedge `coedge` of a model with `coedges`. */
  traceRows: { row: number; coedge: number; coedges: number };
  /** A native reader's refusal. */
  refused: { reader: BrepReader };
}

const REFUSED: Record<BrepReader, string> = {
  'KerneTessellator.expectedCounts': 'KerneTessellator.expectedCounts: not a cad-brep model',
  'KerneTessellator.partSize': 'KerneTessellator.partSize: not a cad-brep model',
  'cad-oracle': 'cad-oracle: not a B-rep model buffer',
  'cad-geom': 'cad-geom: not a B-rep buffer (cad-brep\'s format)',
};

/** Each code's words from its data. */
export const BREP_FORMAT_MESSAGES: { [C in BrepFormatCode]: (x: BrepFormatData[C]) => string } = {
  tooShort: (x) => `${x.bytes} bytes: too short`,
  magic: (x) => `magic ${JSON.stringify(x.magic)}, not ${x.want}`,
  columns: (x) => `${x.count} columns, not ${x.want}`,
  columnFit: (x) => `${x.table}.${x.column}: ${x.count} values at byte ${x.offset} don't fit`,
  columnWidth: (x) => `${x.table}.${x.column}: ${x.count} values, not rows of ${x.width}`,
  tableRows: (x) => `${x.table}: columns of ${x.rows.join(', ')} rows`,
  single: (x) => `not one ${x.table} row`,
  otherModel: () => 'an analysis of another model (its hash isn\'t the model buffer\'s SHA-256)',
  analysisRows: (x) => `analysis ${x.table}: ${x.rows} rows, the model's ${x.want}`,
  traceRows: (x) => `analysis trace row ${x.row}: coedge ${x.coedge} (${x.coedges} coedges)`,
  refused: (x) => REFUSED[x.reader],
};

/**
 * A buffer that isn't one (a model's or an analysis's), `code` saying how and `data` what (its message made from
 * them, for people). Thrown: a bug of whoever made it.
 */
export class BrepFormatError<C extends BrepFormatCode = BrepFormatCode> extends Error {
  /** What's wrong, as a code. */
  readonly code: C;
  /** The code's data: the values its message states. */
  readonly data: BrepFormatData[C];

  constructor(code: C, data: BrepFormatData[C]) {
    super((BREP_FORMAT_MESSAGES[code] as (x: BrepFormatData[C]) => string)(data));
    this.name = 'BrepFormatError';
    this.code = code;
    this.data = data;
  }
}

/**
 * A row referred to before it was added (a builder's: `table` its table, `index` the reference, `count` the rows
 * added so far). Thrown: a bug of the caller.
 */
export class NotAddedError extends RangeError {
  /** The table referred to. */
  readonly table: string;
  /** The row index referred to. */
  readonly index: number;
  /** The rows added to the table so far. */
  readonly count: number;

  constructor(message: string, table: string, index: number, count: number) {
    super(message);
    this.name = 'NotAddedError';
    this.table = table;
    this.index = index;
    this.count = count;
  }
}

const makeView = (type: ColumnType, buffer: ArrayBuffer, offset: number, count: number) =>
  type === 'u8' ? new Uint8Array(buffer, offset, count)
    : type === 'i32' ? new Int32Array(buffer, offset, count)
      : type === 'u32' ? new Uint32Array(buffer, offset, count) : new Float64Array(buffer, offset, count);

/**
 * Views of a buffer of `layout`, as `{ table: { column: view } }` with the buffer. Checks the header: the magic, the
 * column count, each column inside the buffer past the header, 8-byte aligned and whole rows, the columns of a table
 * (but `pool`, whose arrays are independent) of equal rows, the single table of one row. Not the content. A
 * Uint8Array that isn't its whole buffer is copied first.
 */
export function openColumns<T extends TableSpecs>(layout: ColumnLayout<T>, input: ArrayBuffer | Uint8Array):
  TablesOf<T> & { readonly buffer: ArrayBuffer } {
  const columns = columnsOf(layout.tables), header = headerBytes(columns.length);
  const buffer = input instanceof ArrayBuffer ? input
    : input.byteLength === input.buffer.byteLength && input.buffer instanceof ArrayBuffer
      // (A copy: a Node Buffer's slice is a view, its buffer the whole pool readFileSync filled.)
      ? input.buffer : new Uint8Array(input).buffer;
  if (buffer.byteLength < header) throw new BrepFormatError('tooShort', { bytes: buffer.byteLength });
  const head = new DataView(buffer);
  const magic = String.fromCharCode(...new Uint8Array(buffer, 0, 4));
  if (magic !== layout.magic) throw new BrepFormatError('magic', { magic, want: layout.magic });
  const n = head.getUint32(4, true);
  if (n !== columns.length) throw new BrepFormatError('columns', { count: n, want: columns.length });
  const d: Record<string, Record<string, ArrayLike<number>>> = {};
  columns.forEach((c, k) => {
    const offset = head.getUint32(8 + 8 * k, true), count = head.getUint32(12 + 8 * k, true);
    if (offset % 8 || offset < header || offset + count * BYTES[c.type] > buffer.byteLength) {
      throw new BrepFormatError('columnFit', { table: c.table, column: c.column, count, offset });
    }
    if (count % c.width) {
      throw new BrepFormatError('columnWidth', { table: c.table, column: c.column, count, width: c.width });
    }
    (d[c.table] ??= {})[c.column] = makeView(c.type, buffer, offset, count);
  });
  for (const t of Object.keys(layout.tables)) {
    if (t === 'pool') continue;
    const rows = columns.filter((c) => c.table === t).map((c) => d[t]![c.column]!.length / c.width);
    if (rows.some((r) => r !== rows[0])) {
      throw new BrepFormatError('tableRows', { table: t, rows });
    }
  }
  if (tableRows(layout, d, layout.single) !== 1) {
    throw new BrepFormatError('single', { table: layout.single });
  }
  return Object.assign(d, { buffer }) as unknown as TablesOf<T> & { readonly buffer: ArrayBuffer };
}

/** The number of rows in a table of opened or given columns (for `pool`, the length of its first array). */
export function tableRows(layout: { readonly tables: TableSpecs },
  d: Record<string, Record<string, ArrayLike<number>>>, table: string): number {
  const [name, , width] = layout.tables[table]![0]!;
  return d[table]![name]!.length / width;
}

const LIMITS: Record<ColumnType, [number, number]> = { u8: [0, 255], i32: [-(2 ** 31), 2 ** 31 - 1],
  u32: [0, 2 ** 32 - 1], f64: [-Infinity, Infinity] };
const SAME: Record<ColumnType, abstract new (...a: never[]) => unknown> = { u8: Uint8Array, i32: Int32Array,
  u32: Uint32Array, f64: Float64Array };

/**
 * The buffer of `layout` holding each column's values, `values(column)` (an array of the column's type is copied as
 * it is; any other array's values must be numbers the type holds exactly, else RangeError: a caller's bug). The same
 * values give the same bytes. Opening the result is the caller's (it checks rows).
 */
export function writeColumns<T extends TableSpecs>(layout: ColumnLayout<T>,
  values: (c: ColumnOf<keyof T & string>) => ArrayLike<number>): ArrayBuffer {
  const columns = columnsOf(layout.tables);
  const align = (n: number) => (n + 7) & ~7;
  let size = headerBytes(columns.length);
  const placed = columns.map((c) => {
    const xs = values(c), offset = size;
    if (!(xs instanceof SAME[c.type])) {
      const [lo, hi] = LIMITS[c.type];
      for (let i = 0; i < xs.length; i++) {
        const x = xs[i]!;
        if (typeof x !== 'number' || (c.type !== 'f64' && !(Number.isInteger(x) && x >= lo && x <= hi))) {
          throw new RangeError(`${c.table}.${c.column}[${i}] = ${x}: not a ${c.type}`);
        }
      }
    }
    size = align(size + xs.length * BYTES[c.type]);
    return { c, xs, offset };
  });
  if (size > 2 ** 32 - 1) throw new RangeError(`${size} bytes: more than a uint32 offset reaches`);
  const buffer = new ArrayBuffer(size);
  const bytes = new Uint8Array(buffer), head = new DataView(buffer);
  for (let k = 0; k < 4; k++) bytes[k] = layout.magic.charCodeAt(k);
  head.setUint32(4, columns.length, true);
  placed.forEach(({ c, xs, offset }, k) => {
    head.setUint32(8 + 8 * k, offset, true);
    head.setUint32(12 + 8 * k, xs.length, true);
    makeView(c.type, buffer, offset, xs.length).set(xs);
  });
  return buffer;
}
