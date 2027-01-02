// Import...'s choices (import-dialog.ts) and the `import` line they make (kerne-pipeline's import-op.ts): what to
// take of the source, where it goes, healing's and the importers' options, mesh edge detection's values and whether
// the source is kept in the file. No DOM here.

import { HEAL_FIXES, type HealFix } from '@ncotb/cad-heal/options';
import { isProblem, printStatement, refOf, word } from '@ncotb/kerne-optree/text';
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

/** What a choice's fault is at: a key of the import's line (`subtree`, `under`, `t`, `r`, `heal-fit`, ...). */
export type ImportFault = { at: string };

/**
 * The `import` line a choice makes for a source under a format version (its operation's id `a`: an insert numbers it),
 * or where the choice is no import's (`at`: the line's key at fault).
 */
export function importLine(source: ImportParams['source'], c: ImportChoice, version: number):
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
  const op = encodeImport('a', params, version);
  // (Read back as a loaded file's line is: what the reader refuses is refused here, by its own rules.)
  const read = decodeImport(op, version);
  if (isProblem(read, 'optree.badOperation')) return { at: read.data.at };
  if (isProblem(read)) return { at: 'values' };
  return { line: printStatement({ suppressed: false, type: 'import', args: [word('a'), ...op.args],
    named: op.named }, IMPORT_KEY_ORDER) };
}
