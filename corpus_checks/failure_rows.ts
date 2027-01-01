// The faces ours doesn't mesh as rows of data, for a runner that meshes only their parts again (coverage_corpus.ts's
// FAILURES writes them; a TSV with a header of COLUMNS): each face's file (as a corpus list names it), part (its first
// source's id, as the checks name parts), face id, surface kind, where its cause came from, the cause's status and
// kind as data (never its words), whether OCCT and SMLib mesh it, its class, and the meshing profile it failed at.
import fs from 'node:fs';
import { MESH_PROFILES } from '../packages/cad-scene/src/index.ts';

/** The columns, in order: the file's header line. */
export const COLUMNS = ['file', 'part', 'face', 'surface', 'source', 'status', 'kind', 'occt', 'smlib',
  'class', 'profile'] as const;

/** A meshing profile's name (cad-scene's MESH_PROFILES). */
export type ProfileName = keyof typeof MESH_PROFILES;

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
  /** The meshing profile the coverage meshed it at. */
  profile: ProfileName;
}

/**
 * A rows file that isn't one: `header` its first line not COLUMNS, `fields` a line of another count, `value` a field
 * that isn't of its column (an id, a source, meshes or fails, a profile), `profiles` rows of more than one profile
 * where one is asked for (profileOf).
 */
export class FailuresFormatError extends Error {
  /** Which way the file is wrong. */
  readonly code: 'header' | 'fields' | 'value' | 'profiles';
  /** The line (from 1). */
  readonly line: number;
  constructor(message: string, code: 'header' | 'fields' | 'value' | 'profiles', line: number) {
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
    r.smlib ? MESH : FAIL, r.cls, r.profile];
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
const profile = (s: string, n: number): ProfileName => {
  if (!Object.hasOwn(MESH_PROFILES, s)) {
    throw new FailuresFormatError(`failures line ${n}: profile "${s}" isn't one of ${Object.keys(MESH_PROFILES)}`,
      'value', n);
  }
  return s as ProfileName;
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
      smlib: flag(f[8]!, 'smlib', n), cls: f[9]!, profile: profile(f[10]!, n) };
  });
}

/**
 * The one profile rows were meshed at, undefined for none; throws FailuresFormatError (`profiles`, the first row of
 * another profile's line) where they differ, since a runner meshes them again at one.
 */
export function profileOf(rows: readonly FailureRow[]): ProfileName | undefined {
  const i = rows.findIndex((r) => r.profile !== rows[0]!.profile);
  if (i >= 0) {
    throw new FailuresFormatError(`failures line ${i + 2}: profile ${rows[i]!.profile}, not ${rows[0]!.profile} as `
      + 'the rows before it', 'profiles', i + 2);
  }
  return rows[0]?.profile;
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

/** The classes of a face ours doesn't mesh: our failure, or input beyond repair (kerne_causes.ts's beyondRepair). */
export const FAILURE_CLASS = 'failure', BEYOND_CLASS = 'beyond repair';

/** The references' columns of the coverage's matrix, by whether OCCT and SMLib mesh a face. */
export const REFERENCE_COLUMNS = ['both mesh', 'OCCT fails', 'SMLib fails', 'both fail'] as const;

/** A face's column in the matrix by whether OCCT (`occt`) and SMLib (`smlib`) mesh it. */
export function references(occt: boolean, smlib: boolean): string {
  return occt && smlib ? 'both mesh' : occt ? 'SMLib fails' : smlib ? 'OCCT fails' : 'both fail';
}

/** What a face ours doesn't mesh is known by, for its row. */
export interface FailedFace {
  /** The file as a corpus list names it. */
  file: string;
  /** The part's first source's id. */
  part: number;
  /** The face's id. */
  face: number;
  /** Its surface kind. */
  surface: string;
  /** Its own cause in mesh.causes, where there is one. */
  cause?: { status: string; kind?: string };
  /** Its part's status, where the part failed whole. */
  partStatus?: string;
  /** Whether OCCT meshes it. */
  occt: boolean;
  /** Whether SMLib meshes it. */
  smlib: boolean;
  /** Its class. */
  cls: string;
  /** The profile it was meshed at. */
  profile: ProfileName;
}

/** A face's row: its own cause first, else its part's status, else none. */
export function rowOf(x: FailedFace): FailureRow {
  const c = x.cause;
  return { file: x.file, part: x.part, face: x.face, surface: x.surface,
    source: c ? 'face' : x.partStatus !== undefined ? 'part' : 'none', status: c ? c.status : x.partStatus ?? '',
    kind: c?.kind ?? '', occt: x.occt, smlib: x.smlib, cls: x.cls, profile: x.profile };
}

/** The coverage's tallies a rows file is checked against. */
export interface RowTallies {
  /** Faces ours failed (class "failure"). */
  failed: number;
  /** Faces beyond repair (class "beyond repair"). */
  beyond: number;
  /** The failures by "<cause key> (<surface>)". */
  causes: ReadonlyMap<string, number>;
  /** The faces beyond repair by "<cause key> (<surface>)". */
  beyondCauses: ReadonlyMap<string, number>;
  /** The matrix's entries for the faces ours doesn't mesh, by "<cause key>\t<references column>". */
  failedMatrix: ReadonlyMap<string, number>;
}

const same = (a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>) => a.size === b.size
  && [...a].every(([k, n]) => b.get(k) === n);
const count = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);

/**
 * Whether rows agree with the tallies: one per face ours doesn't mesh, by class the same count per cause and
 * surface, and by cause and the references' column the same as the matrix.
 */
export function rowsAgree(rows: readonly FailureRow[], t: RowTallies): boolean {
  const failure = new Map<string, number>(), beyond = new Map<string, number>(), matrix = new Map<string, number>();
  for (const r of rows) {
    const by = r.cls === FAILURE_CLASS ? failure : r.cls === BEYOND_CLASS ? beyond : undefined;
    if (!by) return false;
    count(by, `${causeKey(r)} (${r.surface})`);
    count(matrix, `${causeKey(r)}\t${references(r.occt, r.smlib)}`);
  }
  return rows.length === t.failed + t.beyond && same(failure, t.causes) && same(beyond, t.beyondCauses)
    && same(matrix, t.failedMatrix);
}
