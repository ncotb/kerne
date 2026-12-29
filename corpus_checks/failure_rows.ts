// The faces ours doesn't mesh as rows of data, for a runner that meshes only their parts again (coverage_corpus.ts's
// FAILURES writes them; a TSV with a header of COLUMNS): each face's file (as a corpus list names it), part (its first
// source's id, as the checks name parts), face id, surface kind, where its cause came from, the cause's status and
// kind as data (never its words), whether OCCT and SMLib mesh it, and its class.
import fs from 'node:fs';

/** The columns, in order: the file's header line. */
export const COLUMNS = ['file', 'part', 'face', 'surface', 'source', 'status', 'kind', 'occt', 'smlib',
  'class'] as const;

/**
 * Where a face's cause came from: `face` its own entry in mesh.causes (status and kind as given there), `part` its
 * part's status where the part failed whole (no kind), `none` neither (status and kind empty).
 */
export type CauseSource = 'face' | 'part' | 'none';

/** One face ours doesn't mesh. */
export interface FailureRow {
  /** The file as a corpus list names it (relative to test_corpus/third_party/). */
  file: string;
  /** The part's first source's id. */
  part: number;
  /** The face's id in the part's model. */
  face: number;
  /** The face's surface kind (cad-brep's). */
  surface: string;
  /** Where its cause came from. */
  source: CauseSource;
  /** The cause's status (mesh.causes'), or the part's status; empty with source `none`. */
  status: string;
  /** The cause's kind (mesh.causes'), empty where none is given. */
  kind: string;
  /** Whether OCCT meshes the face. */
  occt: boolean;
  /** Whether SMLib meshes the face. */
  smlib: boolean;
  /** coverage_corpus.ts's class: "failure" or "beyond repair". */
  cls: string;
}

/**
 * A rows file that isn't one: `header` its first line not COLUMNS, `fields` a line of another count, `value` a field
 * that isn't of its column (an id, a source, meshes or fails).
 */
export class FailuresFormatError extends Error {
  /** Which way the file is wrong. */
  readonly code: 'header' | 'fields' | 'value';
  /** The line (from 1). */
  readonly line: number;
  constructor(message: string, code: 'header' | 'fields' | 'value', line: number) {
    super(message);
    this.name = 'FailuresFormatError';
    this.code = code;
    this.line = line;
  }
}

const SOURCES: readonly string[] = ['face', 'part', 'none'];
const MESH = 'meshes', FAIL = 'fails';

/** A row as its TSV line's fields, in COLUMNS' order. */
export function fieldsOf(r: FailureRow): string[] {
  return [r.file, String(r.part), String(r.face), r.surface, r.source, r.status, r.kind, r.occt ? MESH : FAIL,
    r.smlib ? MESH : FAIL, r.cls];
}

/** The rows' file: the header, then a line per row in the order given. */
export function failuresText(rows: readonly FailureRow[]): string {
  return [COLUMNS.join('\t'), ...rows.map((r) => fieldsOf(r).join('\t'))].join('\n') + '\n';
}

/** Rows in a stable order: by file, part and face. */
export function sortRows(rows: FailureRow[]): FailureRow[] {
  return rows.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.part - b.part || a.face - b.face));
}

const id = (s: string, what: string, n: number) => {
  if (!/^\d+$/.test(s)) throw new FailuresFormatError(`failures line ${n}: ${what} "${s}" isn't an id`, 'value', n);
  return Number(s);
};
const flag = (s: string, what: string, n: number) => {
  if (s !== MESH && s !== FAIL) {
    throw new FailuresFormatError(`failures line ${n}: ${what} "${s}" isn't ${MESH} or ${FAIL}`, 'value', n);
  }
  return s === MESH;
};

/** A rows file's text as rows; throws on a header other than COLUMNS or a line that isn't a row. */
export function parseFailures(text: string): FailureRow[] {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  if (lines[0] !== COLUMNS.join('\t')) {
    throw new FailuresFormatError(`failures: the header isn't ${COLUMNS.join(', ')}`, 'header', 1);
  }
  return lines.slice(1).map((l, i) => {
    const n = i + 2, f = l.split('\t');
    if (f.length !== COLUMNS.length) {
      throw new FailuresFormatError(`failures line ${n}: ${f.length} fields, not ${COLUMNS.length}`, 'fields', n);
    }
    if (!SOURCES.includes(f[4]!)) {
      throw new FailuresFormatError(`failures line ${n}: source "${f[4]}" isn't one of ${SOURCES}`, 'value', n);
    }
    return { file: f[0]!, part: id(f[1]!, 'part', n), face: id(f[2]!, 'face', n), surface: f[3]!,
      source: f[4] as CauseSource, status: f[5]!, kind: f[6]!, occt: flag(f[7]!, 'occt', n),
      smlib: flag(f[8]!, 'smlib', n), cls: f[9]! };
  });
}

/** A rows file's rows (parseFailures). */
export const readFailures = (file: string) => parseFailures(fs.readFileSync(file, 'utf8'));

/**
 * The cause a row tallies by, as coverage_corpus.ts keys it: "status: kind" ("(no kind)" where none) for a face's
 * own cause, "part <status>" for its part's, else "not in our diagnostics".
 */
export function causeKey(r: FailureRow): string {
  return r.source === 'face' ? `${r.status}: ${r.kind || '(no kind)'}` : r.source === 'part' ? `part ${r.status}`
    : 'not in our diagnostics';
}
