// Import...'s choices (import-dialog.ts) and the `import` line they make (kerne-pipeline's import-op.ts): what to
// take of the source, where it goes, healing's and the importers' options, mesh edge detection's values and whether
// the source is kept in the file. No DOM here.

import { HEAL_FIXES, type HealFix } from '@ncotb/cad-heal/options';
import { isProblem, printRef, printStatement, refOf, word } from '@ncotb/kerne-optree/text';
import { decodeImport, encodeImport, IMPORT_DEFAULTS, IMPORT_KEY_ORDER, type ImportParams }
  from '@ncotb/kerne-pipeline/import-op';
import type { TextEncoding } from '@ncotb/step-import';

/** What Import... asks, as its controls hold it. */
export interface ImportChoice {
  /** What is taken: everything, one node with what's beneath it (`subtree`), the parts alone, or the definitions. */
  take: 'all' | 'subtree' | 'parts' | 'definitions';
  /** The node taken alone, a path in the source (used where `take` is `subtree`). */
  subtree: string;
  /** The component it goes under, by its name in the scene (`a1.3`); empty: the root. */
  under: string;
  /** Where its origin goes (mm). */
  x: number;
  y: number;
  z: number;
  /** Its turn: an axis and an angle in degrees (0: none). */
  axisX: number;
  axisY: number;
  axisZ: number;
  angle: number;
  /** Whether B-reps are healed, the tolerance (mm) p-curves are fitted within, and each fix's switch. */
  heal: boolean;
  healFit: number;
  fixes: Record<HealFix, boolean>;
  /** The importers' choices; `encoding` STEP's text encoding, or `auto`. */
  dropDegenerate: boolean;
  repairNestedEdges: boolean;
  creaseAngle: number;
  encoding: 'auto' | TextEncoding;
  /** Whether edges are found on parts whose source gives none, past which angle (degrees), welded within what (mm). */
  edges: boolean;
  edgeAngle: number;
  edgeGrid: number;
  /** Whether the source's bytes are kept in the file. */
  keep: boolean;
}

/** The keys of a choice that are a source's own: never kept as the defaults of later imports. */
export const OWN_KEYS = ['take', 'subtree', 'under', 'x', 'y', 'z', 'axisX', 'axisY', 'axisZ', 'angle'] as const;

/**
 * The choice a format version's defaults make: everything taken, at the root, unmoved.
 * @throws RangeError for a version without import's defaults.
 */
export function defaultImportChoice(version: number): ImportChoice {
  const d = IMPORT_DEFAULTS[version];
  if (!d) throw new RangeError(`no import defaults for optree version ${version}`);
  const fixes = {} as Record<HealFix, boolean>;
  for (const f of HEAL_FIXES) fixes[f] = !d.heal.off.includes(f);
  // (A version whose default is no detection still has values to show where it's turned on.)
  const e = d.edges === 'off' ? undefined : d.edges;
  return { take: 'all', subtree: '', under: '', x: 0, y: 0, z: 0, axisX: 0, axisY: 0, axisZ: 1, angle: 0,
    heal: d.heal.on, healFit: d.heal.fit, fixes, dropDegenerate: d.reading.dropDegenerate,
    repairNestedEdges: d.reading.repairNestedEdges, creaseAngle: d.reading.creaseAngle,
    encoding: d.reading.encoding ?? 'auto', edges: !!e, edgeAngle: e?.angle ?? 30, edgeGrid: e?.grid ?? 0.001,
    keep: d.keep };
}

/** A choice with a source's own keys (OWN_KEYS) as the version's defaults have them: what later imports start from. */
export function keptChoice(c: ImportChoice, version: number): ImportChoice {
  const d = defaultImportChoice(version), out = { ...c, fixes: { ...c.fixes } } as Record<string, unknown>;
  for (const k of OWN_KEYS) out[k] = d[k];
  return out as unknown as ImportChoice;
}

/** A choice's keys that are its source's own (OWN_KEYS), alone: what Defaults leaves as it was for an import edited. */
export function ownOf(c: ImportChoice): Pick<ImportChoice, (typeof OWN_KEYS)[number]> {
  const out = {} as Record<string, unknown>;
  for (const k of OWN_KEYS) out[k] = c[k];
  return out as Pick<ImportChoice, (typeof OWN_KEYS)[number]>;
}

/** What a choice's fault is at: a key of the import's line (`subtree`, `under`, `t`, `r`, `heal-fit`, ...). */
export type ImportFault = { at: string };

/**
 * The choice an import's parameters are (importLine's inverse, for editing one), or undefined where the dialog has
 * no control for what it takes (`only=`'s names).
 */
export function choiceOf(p: ImportParams, version: number): ImportChoice | undefined {
  if (p.take.kind === 'only') return undefined;
  const d = defaultImportChoice(version), fixes = {} as Record<HealFix, boolean>;
  for (const f of HEAL_FIXES) fixes[f] = !p.heal.off.includes(f);
  const r = p.placement.r;
  return { take: p.take.kind, subtree: p.take.kind === 'subtree' ? p.take.path : '',
    under: p.under === 'root' ? '' : printRef(p.under), x: p.placement.t[0], y: p.placement.t[1],
    z: p.placement.t[2], axisX: r ? r[0] : d.axisX, axisY: r ? r[1] : d.axisY, axisZ: r ? r[2] : d.axisZ,
    angle: r ? r[3] : 0, heal: p.heal.on, healFit: p.heal.fit, fixes, dropDegenerate: p.reading.dropDegenerate,
    repairNestedEdges: p.reading.repairNestedEdges, creaseAngle: p.reading.creaseAngle,
    encoding: p.reading.encoding ?? 'auto', edges: p.edges !== 'off',
    edgeAngle: p.edges === 'off' ? d.edgeAngle : p.edges.angle,
    edgeGrid: p.edges === 'off' ? d.edgeGrid : p.edges.grid, keep: p.keep };
}

/**
 * The `import` line a choice makes for a source under a format version, or where the choice is no import's (`at`:
 * the line's key at fault). `id`: its operation's (an insert numbers it anew; a change's is the one it changes).
 */
export function importLine(source: ImportParams['source'], c: ImportChoice, version: number, id = 'a'):
  { line: string } | ImportFault {
  const finite = (at: string, ...ns: number[]) => (ns.every((n) => Number.isFinite(n)) ? undefined : { at });
  const bad = finite('t', c.x, c.y, c.z) ?? finite('r', c.axisX, c.axisY, c.axisZ, c.angle)
    ?? finite('heal-fit', c.healFit) ?? finite('crease', c.creaseAngle) ?? finite('edges', c.edgeAngle, c.edgeGrid);
  if (bad) return bad;
  if (c.take === 'subtree' && !c.subtree.trim()) return { at: 'subtree' };
  const under = c.under.trim() ? refOf(c.under.trim()) : 'root';
  if (!under) return { at: 'under' };
  const params: ImportParams = { source,
    take: c.take === 'subtree' ? { kind: 'subtree', path: c.subtree.trim() } : { kind: c.take }, under,
    placement: { t: [c.x, c.y, c.z], ...(c.angle !== 0 ? { r: [c.axisX, c.axisY, c.axisZ, c.angle] as [number,
      number, number, number] } : {}) },
    heal: { on: c.heal, off: HEAL_FIXES.filter((f) => !c.fixes[f]), fit: c.healFit },
    reading: { dropDegenerate: c.dropDegenerate, repairNestedEdges: c.repairNestedEdges, creaseAngle: c.creaseAngle,
      ...(c.encoding !== 'auto' ? { encoding: c.encoding } : {}) },
    edges: c.edges ? { angle: c.edgeAngle, grid: c.edgeGrid } : 'off', keep: c.keep };
  const op = encodeImport(id, params, version);
  // (Read back as a loaded file's line is: what the reader refuses is refused here, by its own rules.)
  const read = decodeImport(op, version);
  if (isProblem(read, 'optree.badOperation')) return { at: read.data.at };
  if (isProblem(read)) return { at: 'values' };
  return { line: printStatement({ suppressed: false, type: 'import', args: [word(id), ...op.args],
    named: op.named }, IMPORT_KEY_ORDER) };
}
