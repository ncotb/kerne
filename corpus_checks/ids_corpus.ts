// The ids of every B-rep row over the corpus, as persistent ids will need them (docs/plans/
// 2026-12-10-persistent-ids-plan.md): every file imported as by default (healed), and in each B-rep part's model the
// rows of every table with an id column counted, those without one (id 0) by table and kind; ids two rows of a part
// share, by the tables they're in; fresh ids (above the file's largest #) with and without a copy-table row; ids
// above the scene's first fresh id that aren't fresh (none should be); the largest id against the file's. Across a
// file's parts: STEP ids reached by two or more parts (no collision under ids per part, counted to know how many),
// fresh ids two parts give different sources (today's fresh ids start at the same number in every part).
// PLANT=zero clears one row's id in every 10th part, PLANT=dup gives one row another row's id there: each must be seen.
// Usage: node --max-old-space-size=8192 corpus_checks/ids_corpus.ts [file-list.txt] [max MB]
import fs from 'node:fs';
import { type BrepData, CURVE_KIND, ITEM_KIND, LOOP_KIND, openBrep, rowCount, SURFACE_KIND }
  from '../packages/cad-brep/src/index.ts';
import { importStep } from '../packages/step-import/src/index.ts';
import { checkHeader, corpusFiles, plantVerdict, shortName } from './corpus.ts';
import { FULL, logDefaults, type CheckLogs } from './log-args.ts';

/** What its logs were made with (log-args.ts): its defaults. */
export const logs: CheckLogs = {
  ids_corpus: { args: FULL },
};

/** The tables whose rows have an id (cad-brep's layout.ts), in buffer order. */
const TABLES = ['curve', 'surface', 'vertex', 'edge', 'coedge', 'loop', 'face', 'shell', 'body', 'item'] as const;
type IdTable = typeof TABLES[number];

const nameOf = (table: Record<string, number>, n: number) =>
  Object.keys(table).find((k) => table[k] === n) ?? `${n}`;

/** A row's kind, for the tallies of rows without an id. */
function kindOf(d: BrepData, t: IdTable, r: number): string {
  switch (t) {
    case 'curve': return `${nameOf(CURVE_KIND, d.curve.kind[r]!)} ${d.curve.dim[r]}D`;
    case 'surface': return nameOf(SURFACE_KIND, d.surface.kind[r]!);
    case 'edge': { const c = d.edge.curve[r]!;
      return c < 0 ? 'no curve'
        : `on a ${nameOf(CURVE_KIND, d.curve.kind[c]!)}${d.curve.id[c] ? '' : ' without an id'}`; }
    case 'loop': return nameOf(LOOP_KIND, d.loop.kind[r]!);
    case 'item': return nameOf(ITEM_KIND, d.item.kind[r]!);
    default: return '';
  }
}

/** The table an item's `ref` is a row of, or undefined (a point: an offset into the pool). */
const ITEM_TABLE: Record<number, IdTable | undefined> = { [ITEM_KIND.body]: 'body', [ITEM_KIND.curve]: 'curve',
  [ITEM_KIND.surface]: 'surface', [ITEM_KIND.face]: 'face' };

/**
 * One part's model's ids: each id's tables, the rows without one; an item with the id of the row it refers to (the
 * same source entity: the item is that row as a root) counted apart, not as a second row with the id.
 */
function idsOf(d: BrepData): { rows: Map<number, string[]>; zero: [IdTable, number][]; count: number;
  itemsAsTarget: number } {
  const rows = new Map<number, string[]>(), zero: [IdTable, number][] = [];
  let count = 0, itemsAsTarget = 0;
  for (const t of TABLES) {
    const ids = d[t].id;
    for (let r = 0; r < rowCount(d, t); r++) {
      count++;
      const id = ids[r]!;
      if (!id) { zero.push([t, r]); continue; }
      const target = t === 'item' ? ITEM_TABLE[d.item.kind[r]!] : undefined;
      if (target && d[target].id[d.item.ref[r]!] === id) { itemsAsTarget++; continue; }
      const l = rows.get(id);
      if (l) l.push(t); else rows.set(id, [t]);
    }
  }
  return { rows, zero, count, itemsAsTarget };
}

/** A copy of the model with one row's id planted (PLANT): cleared, or another row's; undefined where it can't be. */
function planted(d: BrepData, how: string): BrepData | undefined {
  const c = openBrep(d.buffer.slice(0));
  if (rowCount(c, 'face') < 2) return undefined;
  if (how === 'zero') c.face.id[0] = 0;
  else if (how === 'dup') c.face.id[0] = c.face.id[1]!;
  else return undefined;
  return c;
}

if (import.meta.main) {
  const argv = logDefaults(import.meta.filename, logs);
  console.log(await checkHeader(undefined, { runner: false }));
  const maxMB = Number(argv[1] ?? 1000);
  const plant = process.env.PLANT;
  const tally = new Map<string, number>();
  const add = (k: string, n = 1) => tally.set(k, (tally.get(k) ?? 0) + n);
  const examples = new Map<string, string[]>();
  const example = (k: string, ex: string) => {
    const l = examples.get(k) ?? [];
    if (l.length < 3) l.push(ex);
    examples.set(k, l);
  };
  let files = 0, skipped = 0, parts = 0, rowsAll = 0, plantedParts = 0, plantedSeen = 0;

  for (const path of corpusFiles(argv[0])) {
    if (fs.statSync(path).size > maxMB * 1e6) { skipped++; continue; }
    files++;
    const name = shortName(path);
    process.stderr.write(`${files} ${name}\n`);
    let scene;
    try {
      ({ scene } = await importStep(new Uint8Array(fs.readFileSync(path))));
    } catch (e) {
      add('files failing to import');
      example('files failing to import', `${name}: ${(e as Error).message.split('\n')[0]}`);
      continue;
    }
    // (The file's largest # + 1: every id below it is a STEP entity's, every id from it a fresh one.)
    const fresh = scene.firstFreshId ?? Infinity;
    // Across the file's parts: each STEP id's parts, each fresh id's sources by part.
    const stepParts = new Map<number, number>(), freshSources = new Map<number, Set<number>>();
    for (const [pi, part] of scene.parts.entries()) {
      if (!part.brep) continue;
      parts++;
      let d = part.brep.model;
      const where = `${name} part #${part.sources[0]?.id ?? '?'}`;
      let plantedHere = false;
      if (plant && parts % 10 === 0) {
        const p = planted(d, plant);
        if (p) { d = p; plantedHere = true; plantedParts++; }
      }
      const { rows, zero, count, itemsAsTarget } = idsOf(d);
      rowsAll += count;
      add('items with the id of the row they refer to', itemsAsTarget);
      let seen = false;
      for (const [t, r] of zero) {
        const k = `rows without an id: ${t}${kindOf(d, t, r) ? `, ${kindOf(d, t, r)}` : ''}`;
        add(k);
        example(k, `${where} (row ${r})`);
        if (t === 'face') seen = true;
      }
      const copied = new Map<number, number>();
      for (let r = 0; r < rowCount(d, 'copy'); r++) copied.set(d.copy.id[r]!, d.copy.source[r]!);
      let largest = 0;
      for (const [id, ts] of rows) {
        if (id > largest) largest = id;
        if (ts.length > 1) {
          const k = `ids two or more rows of a part share: ${[...ts].sort().join(' + ')}`;
          add(k);
          example(k, `${where} #${id}`);
          if (ts.includes('face')) seen = true;
        }
        if (id < fresh) { stepParts.set(id, (stepParts.get(id) ?? 0) + 1); continue; }
        const source = copied.get(id);
        add(source !== undefined ? 'fresh ids with a copy row' : 'fresh ids without a copy row');
        if (source === undefined) example('fresh ids without a copy row', `${where} #${id} (${ts.join(', ')})`);
        const s = freshSources.get(id) ?? new Set<number>();
        s.add(source ?? -1 - pi);
        freshSources.set(id, s);
      }
      for (const id of copied.keys()) {
        if (!rows.has(id)) { add('copy rows whose id no row has'); example('copy rows whose id no row has',
          `${where} #${id}`); }
      }
      if (largest >= fresh) add('parts with fresh ids');
      add(`parts whose ids reach past the file's largest by: ${largest < fresh ? 'none' : largest - fresh + 1 <= 10
        ? '1-10' : largest - fresh + 1 <= 1000 ? '11-1000' : 'over 1000'}`);
      if (plantedHere && seen) plantedSeen++;
    }
    for (const n of stepParts.values()) if (n > 1) add('STEP ids in two or more parts of a file');
    for (const [id, s] of freshSources) {
      if (s.size > 1) { add('fresh ids two parts of a file give different sources'); example(
        'fresh ids two parts of a file give different sources', `${name} #${id}`); }
    }
  }

  console.log(`${files} files (${skipped} over the size limit), ${parts} B-rep parts, ${rowsAll} rows with an id `
    + `column`);
  for (const k of [...tally.keys()].sort()) {
    console.log(`${String(tally.get(k)).padStart(9)}  ${k}`);
    for (const ex of examples.get(k) ?? []) console.log(`             e.g. ${ex}`);
  }
  if (plant) {
    console.log(`planted (${plant}): ${plantedParts} parts, ${plantedSeen} seen`);
    plantVerdict(plantedParts, plantedSeen);
  }
}
