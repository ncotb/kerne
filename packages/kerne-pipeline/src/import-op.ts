// The `import` operation of an optree (kerne-optree): its parameters, read from and written to its line, the defaults
// of each format version, and its fragment's key. Its line (one line; folded here):
//
//   import a1 "bracket.step" [url="https://..."] size=<bytes> sha256=<hex> [resources=(("<name>" <hex>) ...)]
//     [subtree="<path in the source>" | take=parts | take=definitions | only=("<name>" ...)]
//     [under=<component>] [t=(x y z)] [r=(ax ay az degrees)]
//     [heal=off] [heal-off=(<fix> ...)] [heal-fit=<mm>]
//     [drop-degenerate=no] [repair-nested-edges=no] [crease=<degrees>] [encoding=<name>]
//     [edges=(<angle> <weld>) | edges=off]
//     [keep=yes]
//
// What is left out is the version's default (IMPORT_DEFAULTS): a later change of a default is a new version, so a
// saved line means what it meant.

import { HEAL_FIXES, HEAL_VERSION, type HealFix } from '@ncotb/cad-heal/options';
import { sha256 } from '@ncotb/cad-scene';
import { IMPORT_VERSION } from '@ncotb/importers';
import { list, num, numberOf, type Operation, type Placement, printRef, problem, type Problem, refOf, str,
  type Under, type Value, type ValueFault, word } from '@ncotb/kerne-optree';
import { TEXT_ENCODINGS, type TextEncoding } from '@ncotb/step-import';
import { EDGE_ANGLE, EDGE_GRID_MM, type EdgeDetection } from './edges.ts';

/** A file an import's source names beside it: its name as the source names it, and its SHA-256 (hex). */
export interface ImportResource {
  /** Its name, as the source names it. */
  name: string;
  /** Its SHA-256, hex. */
  sha256: string;
}

/** What an import takes of its source. */
export type Take = { kind: 'all' } | { kind: 'subtree'; path: string } | { kind: 'parts' } | { kind: 'definitions' }
  | { kind: 'only'; names: string[] };

/** Healing's options, as an import takes them. */
export interface ImportHeal {
  /** Whether B-reps are healed. */
  on: boolean;
  /** The fixes off (cad-heal's HEAL_FIXES): every one off, those off by default included. */
  off: HealFix[];
  /** The tolerance (mm) p-curves for bare uses are fitted within (cad-heal's pcurveFitTolerance). */
  fit: number;
}

/** The importers' choices, as an import takes them (@ncotb/importers' ImportChoices, and STEP's encoding). */
export interface ImportReading {
  /** Triangles with two corners at one position dropped. */
  dropDegenerate: boolean;
  /** STEP: an ORIENTED_EDGE nested in another read as the edge that joins the gap. */
  repairNestedEdges: boolean;
  /** Degrees past which triangles' shared edges shade sharp (3MF, STL, OBJ). */
  creaseAngle: number;
  /** STEP's text encoding; auto where absent. */
  encoding?: TextEncoding;
}

/** An import's parameters. */
export interface ImportParams {
  /**
   * The source: its name, where it was fetched from, its size and SHA-256 (hex); `resources`, the files it names
   * beside it (a .gltf's buffers, an OBJ's materials), each by its name and SHA-256, sorted by name, absent where none.
   */
  source: { name: string; url?: string; size: number; sha256: string; resources?: ImportResource[] };
  /** What is taken of it. */
  take: Take;
  /** The component its fragment goes under, or the root. */
  under: Under;
  /** Its placement there. */
  placement: Placement;
  /** Healing's options. */
  heal: ImportHeal;
  /** The importers' choices. */
  reading: ImportReading;
  /** How edges are found on parts whose source gives none, or off. */
  edges: EdgeDetection | 'off';
  /** Whether the source's bytes are kept in the file. */
  keep: boolean;
}

/** What a format version leaves out of an import's line. */
export type ImportDefaults = Omit<ImportParams, 'source' | 'under' | 'placement'>;

/** The defaults of each optree format version that has `import`. */
export const IMPORT_DEFAULTS: { readonly [version: number]: Readonly<ImportDefaults> } = {
  // (Written out, not read from cad-heal: its defaults may change; version 1's mean what they meant.)
  1: Object.freeze<ImportDefaults>({ take: { kind: 'all' }, heal: { on: true, off: ['pcurveMissingOnPlane',
    'pcurveMissingOnElementary', 'pcurveMissingOnFreeForm', 'shortEdgeCollapse', 'cornerSplit'], fit: 0.0025 },
    reading: { dropDegenerate: true, repairNestedEdges: true, creaseAngle: 30 },
    edges: { angle: EDGE_ANGLE, grid: EDGE_GRID_MM }, keep: false }),
};

/** The order an import's keys are written in (kerne-optree's printOptree `order`). */
export const IMPORT_KEY_ORDER: readonly string[] = ['url', 'size', 'sha256', 'resources', 'subtree', 'take', 'only',
  'under', 't', 'r', 'heal', 'heal-off', 'heal-fit', 'drop-degenerate', 'repair-nested-edges', 'crease', 'encoding',
  'edges', 'keep'];

type Reader = { op: Operation; used: Set<string>; fault?: Problem };

function bad(r: Reader, at: string, fault: ValueFault): undefined {
  r.fault ??= problem('optree.badOperation', { operation: r.op.id, type: r.op.type, at, fault });
  return undefined;
}
function key(r: Reader, k: string): Value | undefined {
  r.used.add(k);
  for (const [name, v] of r.op.named) if (name === k) return v;
  return undefined;
}
const stringAt = (r: Reader, v: Value | undefined, at: string): string | undefined =>
  v === undefined ? undefined : v.kind === 'string' ? v.text : bad(r, at, 'notString');
const numberAt = (r: Reader, v: Value | undefined, at: string): number | undefined => {
  if (v === undefined) return undefined;
  const n = numberOf(v);
  return n === undefined ? bad(r, at, 'notNumber') : n;
};
function numbersAt(r: Reader, v: Value | undefined, at: string, count: number): number[] | undefined {
  if (v === undefined) return undefined;
  if (v.kind !== 'list' || v.items.length !== count) return bad(r, at, 'notNumber');
  const out: number[] = [];
  for (const item of v.items) {
    const n = numberOf(item);
    if (n === undefined) return bad(r, at, 'notNumber');
    out.push(n);
  }
  return out;
}
/** `no` (false) or `yes` (true) where given, else `fallback`. */
function flagAt(r: Reader, k: string, fallback: boolean): boolean {
  const v = key(r, k);
  if (v === undefined) return fallback;
  if (v.kind === 'word' && (v.text === 'yes' || v.text === 'no')) return v.text === 'yes';
  return bad(r, k, 'unknown') ?? fallback;
}

/** An import's resources: a list of (name hash) pairs, each name once; sorted by name. */
function resourcesAt(r: Reader, v: Value | undefined): ImportResource[] | undefined {
  if (v === undefined) return undefined;
  if (v.kind !== 'list') return bad(r, 'resources', 'unknown');
  const out: ImportResource[] = [];
  for (const item of v.items) {
    const [n, h] = item.kind === 'list' && item.items.length === 2 ? item.items : [];
    if (n?.kind !== 'string') return bad(r, 'resources', 'notString');
    if (h?.kind !== 'word' || !/^[0-9a-f]{64}$/.test(h.text)) return bad(r, 'resources', 'unknown');
    out.push({ name: n.text, sha256: h.text });
  }
  out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (let i = 1; i < out.length; i++) if (out[i]!.name === out[i - 1]!.name) return bad(r, 'resources', 'conflict');
  return out;
}

/**
 * An import's parameters read from its operation under a format version's defaults, or the problem
 * (`optree.badOperation`) where its values are not an import's.
 * @throws RangeError for a version without import's defaults (a caller's bug: the optree's reader refuses others).
 */
export function decodeImport(op: Operation, version: number): ImportParams | Problem {
  const d = IMPORT_DEFAULTS[version];
  if (!d) throw new RangeError(`no import defaults for optree version ${version}`);
  const r: Reader = { op, used: new Set() };
  if (op.args.length > 1) bad(r, 'values', 'unknown');
  const name = op.args[0] === undefined ? bad(r, 'source', 'missing') : stringAt(r, op.args[0], 'source');
  const url = stringAt(r, key(r, 'url'), 'url'), size = numberAt(r, key(r, 'size'), 'size');
  const hash = key(r, 'sha256');
  if (size === undefined) bad(r, 'size', 'missing');
  else if (!(Number.isSafeInteger(size) && size >= 0)) bad(r, 'size', 'notNumber');
  if (hash === undefined) bad(r, 'sha256', 'missing');
  else if (hash.kind !== 'word' || !/^[0-9a-f]{64}$/.test(hash.text)) bad(r, 'sha256', 'unknown');
  const resources = resourcesAt(r, key(r, 'resources'));
  // What is taken: one of subtree, take, only.
  const subtree = key(r, 'subtree'), takeV = key(r, 'take'), only = key(r, 'only');
  let take: Take = d.take;
  if ((subtree ? 1 : 0) + (takeV ? 1 : 0) + (only ? 1 : 0) > 1) bad(r, 'take', 'conflict');
  else if (subtree) {
    const path = stringAt(r, subtree, 'subtree');
    if (path !== undefined) take = { kind: 'subtree', path };
  } else if (takeV) {
    if (takeV.kind === 'word' && (takeV.text === 'parts' || takeV.text === 'definitions')) take = { kind: takeV.text };
    else bad(r, 'take', 'unknown');
  } else if (only) {
    if (only.kind !== 'list' || !only.items.every((i) => i.kind === 'string')) bad(r, 'only', 'notString');
    else take = { kind: 'only', names: only.items.map((i) => (i as { text: string }).text) };
  }
  // Where it goes.
  let under: Under = 'root';
  const u = key(r, 'under');
  if (u !== undefined && !(u.kind === 'word' && u.text === 'root')) {
    const ref = u.kind === 'word' ? refOf(u.text) : undefined;
    if (ref) under = ref;
    else bad(r, 'under', 'notName');
  }
  const t = numbersAt(r, key(r, 't'), 't', 3), rot = numbersAt(r, key(r, 'r'), 'r', 4);
  if (rot && !(Math.hypot(rot[0]!, rot[1]!, rot[2]!) > 0)) bad(r, 'r', 'zeroAxis');
  const placement: Placement = { t: (t as [number, number, number] | undefined) ?? [0, 0, 0],
    ...(rot ? { r: rot as [number, number, number, number] } : {}) };
  // Healing.
  const healV = key(r, 'heal');
  let on = d.heal.on;
  if (healV !== undefined) {
    if (healV.kind === 'word' && (healV.text === 'off' || healV.text === 'on')) on = healV.text === 'on';
    else bad(r, 'heal', 'unknown');
  }
  let off = d.heal.off;
  const offV = key(r, 'heal-off');
  if (offV !== undefined) {
    const known = HEAL_FIXES as readonly string[];
    if (offV.kind !== 'list' || !offV.items.every((i) => i.kind === 'word' && known.includes(i.text))) {
      bad(r, 'heal-off', 'unknown');
    } else off = offV.items.map((i) => (i as { text: string }).text as HealFix);
  }
  const fit = numberAt(r, key(r, 'heal-fit'), 'heal-fit') ?? d.heal.fit;
  if (!(fit > 0)) bad(r, 'heal-fit', 'notNumber');
  // Reading.
  const crease = numberAt(r, key(r, 'crease'), 'crease') ?? d.reading.creaseAngle;
  if (!(crease >= 0 && crease <= 180)) bad(r, 'crease', 'notNumber');
  const encV = key(r, 'encoding');
  let encoding = d.reading.encoding;
  if (encV !== undefined) {
    if (encV.kind === 'word' && (TEXT_ENCODINGS as readonly string[]).includes(encV.text)) {
      encoding = encV.text as TextEncoding;
    } else bad(r, 'encoding', 'unknown');
  }
  const reading: ImportReading = { dropDegenerate: flagAt(r, 'drop-degenerate', d.reading.dropDegenerate),
    repairNestedEdges: flagAt(r, 'repair-nested-edges', d.reading.repairNestedEdges), creaseAngle: crease,
    ...(encoding ? { encoding } : {}) };
  // Edges.
  let edges = d.edges;
  const edgesV = key(r, 'edges');
  if (edgesV !== undefined) {
    if (edgesV.kind === 'word' && edgesV.text === 'off') edges = 'off';
    else {
      const two = numbersAt(r, edgesV, 'edges', 2);
      if (two && (two[0]! < 0 || two[0]! > 180 || !(two[1]! > 0))) bad(r, 'edges', 'notNumber');
      else if (two) edges = { angle: two[0]!, grid: two[1]! };
    }
  }
  const keep = flagAt(r, 'keep', d.keep);
  for (const [k] of op.named) if (!r.used.has(k)) bad(r, k, 'unknown');
  if (r.fault) return r.fault;
  return { source: { name: name!, ...(url !== undefined ? { url } : {}), size: size!,
    sha256: (hash as { text: string }).text, ...(resources?.length ? { resources } : {}) }, take, under, placement,
    heal: { on, off, fit }, reading, edges, keep };
}

const numbers = (ns: readonly number[]): Value => list(ns.map(num));
/** Resources sorted by name (a copy). */
const resourcesSorted = (rs: readonly ImportResource[] | undefined): ImportResource[] =>
  [...rs ?? []].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length
  && [...a].sort().every((x, i) => x === [...b].sort()[i]);

/**
 * An import operation of an id from its parameters, as decodeImport reads it back under the same version: what is the
 * version's default left out, keys in IMPORT_KEY_ORDER.
 * @throws RangeError for a version without import's defaults.
 */
export function encodeImport(id: string, p: ImportParams, version: number, suppressed = false): Operation {
  const d = IMPORT_DEFAULTS[version];
  if (!d) throw new RangeError(`no import defaults for optree version ${version}`);
  const named: [string, Value][] = [];
  if (p.source.url !== undefined) named.push(['url', str(p.source.url)]);
  named.push(['size', num(p.source.size)], ['sha256', word(p.source.sha256)]);
  const res = resourcesSorted(p.source.resources);
  if (res.length) named.push(['resources', list(res.map((x) => list([str(x.name), word(x.sha256)])))]);
  const t = p.take;
  if (t.kind === 'subtree') named.push(['subtree', str(t.path)]);
  else if (t.kind === 'parts' || t.kind === 'definitions') named.push(['take', word(t.kind)]);
  else if (t.kind === 'only') named.push(['only', list(t.names.map(str))]);
  if (p.under !== 'root') named.push(['under', word(printRef(p.under))]);
  if (p.placement.t.some((x) => x !== 0)) named.push(['t', numbers(p.placement.t)]);
  if (p.placement.r) named.push(['r', numbers(p.placement.r)]);
  if (p.heal.on !== d.heal.on) named.push(['heal', word(p.heal.on ? 'on' : 'off')]);
  if (!sameList(p.heal.off, d.heal.off)) named.push(['heal-off', list(p.heal.off.map(word))]);
  if (p.heal.fit !== d.heal.fit) named.push(['heal-fit', num(p.heal.fit)]);
  const yn = (b: boolean) => word(b ? 'yes' : 'no');
  if (p.reading.dropDegenerate !== d.reading.dropDegenerate) {
    named.push(['drop-degenerate', yn(p.reading.dropDegenerate)]);
  }
  if (p.reading.repairNestedEdges !== d.reading.repairNestedEdges) {
    named.push(['repair-nested-edges', yn(p.reading.repairNestedEdges)]);
  }
  if (p.reading.creaseAngle !== d.reading.creaseAngle) named.push(['crease', num(p.reading.creaseAngle)]);
  if (p.reading.encoding !== d.reading.encoding && p.reading.encoding) {
    named.push(['encoding', word(p.reading.encoding)]);
  }
  const de = d.edges, e = p.edges;
  if (e === 'off') { if (de !== 'off') named.push(['edges', word('off')]); }
  else if (de === 'off' || e.angle !== de.angle || e.grid !== de.grid) {
    named.push(['edges', numbers([e.angle, e.grid])]);
  }
  if (p.keep !== d.keep) named.push(['keep', yn(p.keep)]);
  return { kind: 'operation', id, type: 'import', suppressed, args: [str(p.source.name)], named };
}

/** The versions a fragment depends on beside its options: the importers' and healing's. */
export interface FragmentVersions {
  /** @ncotb/importers' IMPORT_VERSION. */
  importer: number;
  /** cad-heal's HEAL_VERSION. */
  heal: number;
}

/** This build's versions. */
export const FRAGMENT_VERSIONS: Readonly<FragmentVersions> = Object.freeze({ importer: IMPORT_VERSION,
  heal: HEAL_VERSION });

/**
 * An import's fragment key: SHA-256 in hex over what shapes the fragment, in one canonical form: the source's hash
 * and its resources' (by name, sorted; none written where there are none, so such a key is as it always was), what
 * is taken (names to take sorted, each once), healing's options (its fixes sorted), the importers' choices,
 * edge detection's, and the importers' and healing's versions. Not the operation's id, where it goes (`under`, the
 * placement), `keep`, nor the source's name, URL or size: an import copied or placed elsewhere grafts the same
 * fragment.
 */
export async function fragmentKey(p: ImportParams, versions: FragmentVersions = FRAGMENT_VERSIONS): Promise<string> {
  // (Names to take as a set: their order and repeats take the same definitions.)
  const take = p.take.kind === 'only' ? { kind: 'only', names: [...new Set(p.take.names)].sort() } : p.take;
  const res = resourcesSorted(p.source.resources);
  const canonical = JSON.stringify({ sha256: p.source.sha256,
    ...(res.length ? { resources: res.map((x) => [x.name, x.sha256]) } : {}), take,
    heal: { on: p.heal.on, off: [...p.heal.off].sort(), fit: p.heal.fit },
    reading: { dropDegenerate: p.reading.dropDegenerate, repairNestedEdges: p.reading.repairNestedEdges,
      creaseAngle: p.reading.creaseAngle, encoding: p.reading.encoding ?? 'auto' },
    edges: p.edges === 'off' ? 'off' : { angle: p.edges.angle, grid: p.edges.grid },
    versions: { importer: versions.importer, heal: versions.heal } });
  let hex = '';
  for (const b of await sha256(new TextEncoder().encode(canonical))) hex += b.toString(16).padStart(2, '0');
  return hex;
}
