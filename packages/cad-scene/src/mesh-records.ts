// A mesh's records as files carry them: its face records (records.ts), the parameters it was made with, its stated
// accuracy and the faces the fallback made or that were withheld. Two forms of the same content: JSON in our glTF and
// 3MF extras, where faces keep their ids, and text for STEP (one attribute per mesh, step-export's chunks), where
// faces are keyed by their position in the file, since a re-import numbers faces by the file's instance ids. Decoding
// is whole or nothing: a file whose records don't decode reads as unmeasured, never as records partly right.

import { edgesFromJson, emptyRecords, RECORDS_VERSION, recordsJson } from './records.ts';
import type { Mesh, StatedAccuracy, TessellationParameters } from './scene.ts';
import { TARGET_NAMES } from './targets.ts';
import type { FaceRecords } from './tessellator.ts';

/** What the records forms carry of a mesh. */
export type MeshRecords = Pick<Mesh, 'tessParams' | 'statedAccuracy' | 'faceTriageRecords' | 'facesFromFallback'
  | 'withheldFaces'>;

/** The text form's version: bumped when its layout changes (RECORDS_VERSION names the records' own values). */
export const MESH_RECORDS_TEXT_VERSION = 1;

/** The first word of the text form, which a reader looks for. */
export const MESH_RECORDS_TAG = 'kerne-mesh-records';

/**
 * The name of the user defined attribute (a GENERAL_PROPERTY) that holds the text form in a STEP file, on the mesh's
 * tessellated solid or shell (step-export's records.ts).
 */
export const MESH_RECORDS_ATTRIBUTE = 'kerne mesh records';

/** Why a text form didn't decode (meshRecordsFromText). */
export type MeshRecordsRefusal =
  /** Not this text form, or of another version of it. */
  | 'format'
  /** Records measured by another RECORDS_VERSION, whose values may differ from this one's. */
  | 'recordsVersion'
  /** Measured on another mesh or model than the file's: the file was edited after it was written. */
  | 'digest'
  /** A face key the file doesn't have, or one given twice. */
  | 'key'
  /** A line that doesn't read as this form's. */
  | 'line'
  /** Ended before its last line. */
  | 'truncated';

/** The records' columns, in the order the text form writes them (every one but `entityId` and `partSize`). */
function columns(): [string, ArrayLike<number> & { constructor: unknown }][] {
  return Object.entries(emptyRecords([], undefined)).filter(([name, col]) => name !== 'entityId'
    && ArrayBuffer.isView(col)) as [string, ArrayLike<number> & { constructor: unknown }][];
}

/** A number as both forms write it: the shortest text that reads back as the same double; NaN as `NaN`. */
const num = (x: number) => (Number.isNaN(x) ? 'NaN' : String(x));

/** A number written by num, or undefined. */
function readNum(s: string): number | undefined {
  if (s === 'NaN') return NaN;
  if (!/^-?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/.test(s)) return undefined;
  const x = Number(s);
  return Number.isFinite(x) ? x : undefined;
}

/** Tessellation parameters from JSON, every field of its type; undefined otherwise. */
export function tessParamsFrom(j: unknown): TessellationParameters | undefined {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return undefined;
  const o = j as Record<string, unknown>;
  const str = (k: string) => typeof o[k] === 'string';
  const pos = (k: string) => typeof o[k] === 'number' && Number.isFinite(o[k]) && (o[k] as number) >= 0;
  if (!str('primaryBackend') || !str('primaryBackendVersion') || !TARGET_NAMES.includes(o.target as never)
    || !pos('deflectionLimitMillimeters') || !pos('surfaceAngleLimitDegrees') || !pos('edgeAngleLimitDegrees')
    || !pos('minTriCornerLimitDegrees') || typeof o.keepFailingFaces !== 'boolean'
    || (o.fallbackBackend !== undefined && !str('fallbackBackend'))
    || (o.fallbackBackendVersion !== undefined && !str('fallbackBackendVersion'))
    || (o.octNormals !== undefined && typeof o.octNormals !== 'boolean')
    || (o.positionStep !== undefined && !(pos('positionStep') && (o.positionStep as number) > 0))) return undefined;
  return { primaryBackend: o.primaryBackend as string,
    ...(o.fallbackBackend !== undefined ? { fallbackBackend: o.fallbackBackend as string } : {}),
    primaryBackendVersion: o.primaryBackendVersion as string,
    ...(o.fallbackBackendVersion !== undefined ? { fallbackBackendVersion: o.fallbackBackendVersion as string } : {}),
    target: o.target as TessellationParameters['target'],
    deflectionLimitMillimeters: o.deflectionLimitMillimeters as number,
    surfaceAngleLimitDegrees: o.surfaceAngleLimitDegrees as number,
    edgeAngleLimitDegrees: o.edgeAngleLimitDegrees as number,
    minTriCornerLimitDegrees: o.minTriCornerLimitDegrees as number, keepFailingFaces: o.keepFailingFaces as boolean,
    ...(o.octNormals !== undefined ? { octNormals: o.octNormals as boolean } : {}),
    ...(o.positionStep !== undefined ? { positionStep: o.positionStep as number } : {}) };
}

/** A stated accuracy from JSON: its fields that are positive numbers; undefined where none is. */
export function statedAccuracyFrom(j: unknown): StatedAccuracy | undefined {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return undefined;
  const o = j as Record<string, unknown>;
  const ok = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x > 0;
  const out: StatedAccuracy = { ...(ok(o.chordal) ? { chordal: o.chordal as number } : {}),
    ...(ok(o.angular) ? { angular: o.angular as number } : {}) };
  return Object.keys(out).length ? out : undefined;
}

/** The value of a column `col` (a typed array of its kind) can hold: integers in its range, else any double. */
function fits(col: unknown, x: number): boolean {
  if (col instanceof Float64Array) return true;
  if (!Number.isInteger(x)) return false;
  if (col instanceof Uint8Array) return x >= 0 && x <= 0xff;
  if (col instanceof Int32Array) return x >= -(2 ** 31) && x < 2 ** 31;
  return x >= 0 && x < 2 ** 32;
}

/**
 * A mesh's records as our extras' JSON: `recordsVersion`, then those it has of `tessParams`, `statedAccuracy`,
 * `records` (recordsJson's columns, faces by id), `facesFromFallback` and `withheldFaces`. meshRecordsFromJson reads
 * it back.
 */
export function meshRecordsJson(m: MeshRecords): Record<string, unknown> {
  const r = m.faceTriageRecords;
  return { recordsVersion: RECORDS_VERSION, ...(m.tessParams ? { tessParams: m.tessParams } : {}),
    ...(m.statedAccuracy ? { statedAccuracy: m.statedAccuracy } : {}),
    ...(r ? { records: recordsJson(r) } : {}),
    ...(m.facesFromFallback ? { facesFromFallback: m.facesFromFallback } : {}),
    ...(m.withheldFaces ? { withheldFaces: m.withheldFaces } : {}) };
}

/**
 * A mesh's records from meshRecordsJson's JSON: undefined where it isn't that, or its records are of another
 * RECORDS_VERSION; else each of its parts that reads whole (records whose columns don't all read are left out, not
 * read in part).
 */
export function meshRecordsFromJson(j: unknown): MeshRecords | undefined {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return undefined;
  const o = j as Record<string, unknown>;
  if (o.recordsVersion !== RECORDS_VERSION) return undefined;
  const ids = (x: unknown) => Array.isArray(x) && x.every((v) => Number.isInteger(v) && v >= 0 && v < 2 ** 32)
    ? Uint32Array.from(x as number[]).sort() : undefined;
  const tessParams = tessParamsFrom(o.tessParams), statedAccuracy = statedAccuracyFrom(o.statedAccuracy);
  const records = recordsFrom(o.records);
  const fallback = o.facesFromFallback === 'all' ? 'all' as const : ids(o.facesFromFallback);
  const withheld = ids(o.withheldFaces);
  return { ...(tessParams ? { tessParams } : {}), ...(statedAccuracy ? { statedAccuracy } : {}),
    ...(records ? { faceTriageRecords: records } : {}),
    ...(fallback ? { facesFromFallback: fallback === 'all' ? fallback : Array.from(fallback) } : {}),
    ...(withheld ? { withheldFaces: Array.from(withheld) } : {}) };
}

/**
 * Records from meshRecordsJson's `records`: every column of this version's, as long as `entityId`, each fitting; its
 * edges where it has them (absent: none, so crit-edge-distance is unchecked).
 */
function recordsFrom(j: unknown): FaceRecords | undefined {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return undefined;
  const o = j as Record<string, unknown>, ids = o.entityId;
  if (!Array.isArray(ids) || !ids.every((x) => Number.isInteger(x) && x > 0 && x < 2 ** 32)) return undefined;
  const out: Record<string, unknown> = { entityId: Uint32Array.from(ids as number[]) };
  const size = o.partSize;
  out.partSize = size === null ? NaN : typeof size === 'number' && Number.isFinite(size) ? size : undefined;
  if (out.partSize === undefined) return undefined;
  for (const [name, col] of columns()) {
    const v = o[name];
    if (!Array.isArray(v) || v.length !== ids.length) return undefined;
    const C = col.constructor as new (n: number) => Float64Array;
    const c = new C(v.length);
    for (let k = 0; k < v.length; k++) {
      const x = v[k] === null && col instanceof Float64Array ? NaN : v[k];
      if (typeof x !== 'number' || (!Number.isNaN(x) && !fits(col, x))) return undefined;
      c[k] = x;
    }
    out[name] = c;
  }
  if (o.edges !== undefined) {
    const edges = edgesFromJson(o.edges);
    if (!edges) return undefined;
    out.edges = edges;
  }
  return out as unknown as FaceRecords;
}

/**
 * A mesh's records as STEP's text form, line by line (each ending `\n`), so a large mesh's never makes one string:
 *
 *     kerne-mesh-records <MESH_RECORDS_TEXT_VERSION>
 *     records <RECORDS_VERSION>
 *     digest <digest>
 *     params <tessParams as JSON>          (where it has them)
 *     stated <statedAccuracy as JSON>      (where it has one)
 *     partSize <number>                    (with records)
 *     columns <name> ...                   (with records: every column but entityId and partSize)
 *     face <key> <value> ...               (a row of records, a value per column)
 *     fallback all | fallback <key>        (the faces the fallback made: all, or one a line)
 *     withheld <key>                       (a face withheld, one a line)
 *     end <rows>
 *
 * Faces are named by `keyOf` (a key without white space: step-export's, the face's position in the file), never by
 * id. `digest` names the mesh and model the records were measured on, as the file holds them (step-parser's
 * graphDigest): a reader whose file gives another reads the records as unmeasured, so an edit anywhere in either after
 * the export makes them so. Numbers as the shortest text that reads back as the same double, NaN as `NaN`.
 * @throws Error where a face has no key.
 */
export function* meshRecordsText(m: MeshRecords, opts: { digest: string; keyOf: (face: number) => string | undefined }):
  Generator<string> {
  const key = (face: number) => {
    const k = opts.keyOf(face);
    if (k === undefined || k === '' || /\s/.test(k)) throw new Error(`no key for face ${face}`);
    return k;
  };
  if (/\s/.test(opts.digest) || !opts.digest) throw new Error('a digest is one word');
  yield `${MESH_RECORDS_TAG} ${MESH_RECORDS_TEXT_VERSION}\n`;
  yield `records ${RECORDS_VERSION}\n`;
  yield `digest ${opts.digest}\n`;
  if (m.tessParams) yield `params ${JSON.stringify(m.tessParams)}\n`;
  if (m.statedAccuracy) yield `stated ${JSON.stringify(m.statedAccuracy)}\n`;
  const r = m.faceTriageRecords;
  let rows = 0;
  if (r) {
    const cols = columns().map(([name]) => [name, (r as unknown as Record<string, ArrayLike<number>>)[name]!] as const);
    yield `partSize ${num(r.partSize)}\n`;
    yield `columns ${cols.map(([name]) => name).join(' ')}\n`;
    for (let k = 0; k < r.entityId.length; k++, rows++) {
      let line = `face ${key(r.entityId[k]!)}`;
      for (const [, c] of cols) line += ` ${num(c[k]!)}`;
      yield `${line}\n`;
    }
  }
  if (m.facesFromFallback === 'all') yield 'fallback all\n';
  else for (const f of m.facesFromFallback ?? []) yield `fallback ${key(f)}\n`;
  for (const f of m.withheldFaces ?? []) yield `withheld ${key(f)}\n`;
  yield `end ${rows}\n`;
}

/**
 * A mesh's records from meshRecordsText's text, given in pieces split anywhere (a STEP file's chunks, in order): the
 * records, the faces named back to ids by `faceOf`, or why not, whole or nothing. `digest` is the file's own for the
 * mesh and model (step-parser's graphDigest), compared with the text's before anything else is read.
 */
export function meshRecordsFromText(pieces: Iterable<string>, opts: { digest: string;
  faceOf: (key: string) => number | undefined }): { ok: true; records: MeshRecords }
  | { ok: false; why: MeshRecordsRefusal } {
  const no = (why: MeshRecordsRefusal) => ({ ok: false as const, why });
  const cols = columns();
  let at = 0, carry = '', done = false, refused: MeshRecordsRefusal | undefined;
  let tessParams: TessellationParameters | undefined, statedAccuracy: StatedAccuracy | undefined;
  let partSize: number | undefined, haveColumns = false;
  const ids: number[] = [], values: number[][] = cols.map(() => []);
  const seen = new Set<number>();
  let fallback: 'all' | number[] | undefined;
  const withheld: number[] = [];
  const face = (k: string | undefined) => (k === undefined ? undefined : opts.faceOf(k));
  const line = (s: string): MeshRecordsRefusal | undefined => {
    const w = s.split(' '), head = w[0]!;
    if (done) return 'line';
    switch (at++) {
      case 0: return head === MESH_RECORDS_TAG && w[1] === String(MESH_RECORDS_TEXT_VERSION) && w.length === 2
        ? undefined : 'format';
      case 1: return head !== 'records' || w.length !== 2 ? 'line'
        : w[1] === String(RECORDS_VERSION) ? undefined : 'recordsVersion';
      case 2: return head !== 'digest' || w.length !== 2 ? 'line' : w[1] === opts.digest ? undefined : 'digest';
    }
    const rest = s.slice(head.length + 1);
    switch (head) {
      case 'params': {
        if (tessParams || haveColumns) return 'line';
        try { tessParams = tessParamsFrom(JSON.parse(rest)); } catch { return 'line'; }
        return tessParams ? undefined : 'line';
      }
      case 'stated': {
        if (statedAccuracy || haveColumns) return 'line';
        try { statedAccuracy = statedAccuracyFrom(JSON.parse(rest)); } catch { return 'line'; }
        return statedAccuracy ? undefined : 'line';
      }
      case 'partSize':
        if (partSize !== undefined || w.length !== 2) return 'line';
        partSize = readNum(w[1]!);
        return partSize === undefined ? 'line' : undefined;
      case 'columns':
        if (haveColumns || partSize === undefined || w.length - 1 !== cols.length
          || cols.some(([name], k) => w[k + 1] !== name)) return 'line';
        haveColumns = true;
        return undefined;
      case 'face': {
        if (!haveColumns || w.length !== cols.length + 2) return 'line';
        const id = face(w[1]);
        if (id === undefined || seen.has(id)) return 'key';
        seen.add(id), ids.push(id);
        for (let c = 0; c < cols.length; c++) {
          const x = readNum(w[c + 2]!);
          if (x === undefined || (!Number.isNaN(x) && !fits(cols[c]![1], x))
            || (Number.isNaN(x) && !(cols[c]![1] instanceof Float64Array))) return 'line';
          values[c]!.push(x);
        }
        return undefined;
      }
      case 'fallback': {
        if (w.length !== 2 || fallback === 'all') return 'line';
        if (w[1] === 'all') return fallback ? 'line' : (fallback = 'all', undefined);
        const id = face(w[1]);
        if (id === undefined) return 'key';
        const list: number[] = fallback ?? [];
        fallback = list;
        list.push(id);
        return undefined;
      }
      case 'withheld': {
        if (w.length !== 2) return 'line';
        const id = face(w[1]);
        if (id === undefined) return 'key';
        withheld.push(id);
        return undefined;
      }
      case 'end':
        done = true;
        return w.length === 2 && w[1] === String(ids.length) ? undefined : 'line';
    }
    return 'line';
  };
  // (Lines found by index in each piece, the unfinished one carried to the next: no copy of a piece per line.)
  for (const piece of pieces) {
    let from = 0, nl: number;
    while ((nl = piece.indexOf('\n', from)) >= 0) {
      refused = line(carry + piece.slice(from, nl));
      carry = '', from = nl + 1;
      if (refused) return no(refused);
    }
    carry += piece.slice(from);
  }
  if (carry !== '' && !done) return no(at < 3 ? 'format' : 'truncated');
  if (carry !== '') return no('line');
  if (!done) return no(at === 0 ? 'format' : 'truncated');
  let records: FaceRecords | undefined;
  if (haveColumns) {
    const out: Record<string, unknown> = { entityId: Uint32Array.from(ids), partSize };
    cols.forEach(([name, col], c) => {
      out[name] = new (col.constructor as new (a: ArrayLike<number>) => unknown)(values[c]!);
    });
    records = out as unknown as FaceRecords;
  }
  const asc = (a: number[]) => Array.from(new Set(a)).sort((x, y) => x - y);
  return { ok: true, records: { ...(tessParams ? { tessParams } : {}), ...(statedAccuracy ? { statedAccuracy } : {}),
    ...(records ? { faceTriageRecords: records } : {}),
    ...(fallback ? { facesFromFallback: fallback === 'all' ? fallback : asc(fallback) } : {}),
    ...(withheld.length ? { withheldFaces: asc(withheld) } : {}) } };
}
