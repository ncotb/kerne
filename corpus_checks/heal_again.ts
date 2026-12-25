// Healing healed models (cad-heal's healPart works on the model it's given): on every B-rep part, its model healed by
// each option set (SETS), each healed model then
// - valid and canonical: validateBrep's diagnostics by code where it has more of a code than the source, and a JSON
//   round trip (through the builder, which makes a model canonical) to the same bytes where the source's does;
// - idempotent: healed again by its own set for real (no analysis given, so no shortcut), the same model but for fresh
//   ids (cad-heal's test/util.ts freshIdsApart); and given its analysis, given back as it is, nothing said;
// - healed by every other set given its analysis (composition): valid and canonical as above, its model what healing
//   it without the analysis gives (the analysis carries forward facts of its own, never changes the model: not
//   compared here, as that doubles the run; cad-heal's unit tests do), and where the second set runs neither
//   orientShells nor looseSide, the facts carried forward as the first healing left them: whether its shells were
//   oriented (cad-scene's shellsOriented) and which loose faces' sides were settled (turned bits 4 and 8), among the
//   faces loose after both healings (one the second sews into a shell, its tolerances grown, carries nothing).
// Per set and pair: parts compared, parts differing, and per difference its count and examples. Parts whose first
// healing takes over CAP_S seconds of CPU time (default 30) are skipped and counted, so the run stays bounded (each
// part heals 2 x SETS + SETS x (SETS - 1) times). NAMED parts' idempotence is said apart, part by part.
// Usage: node --max-old-space-size=8192 corpus_checks/heal_again.ts [file-list.txt] [max MB] (its log's IDLE_MS=0)
//   PLANT=1 (on by default, as its log was made: PLANT=0 off): in every tenth part, its defaults' healed model with a
//   curve row nothing references appended (a non-canonical result), compared with its healing again with a vertex moved
//   (an idempotence failure), and healed again by a set running neither fix from an analysis whose shells say nothing
//   of their facing (a carried fact lost), and a loose face's settling turned over in that healing's analysis (a
//   settled face unsettled, or one unsettled settled); and its defaults' healed model, where it has two shells or more,
//   with a face use swapped between two shells (a shell in pieces). Each must show, each counted only as planted and
//   seen, never in the per-set and per-pair counts. The run exits 1 if nothing was planted or a plant went unseen
//   (corpus.ts' plantVerdict).
// The run exits 1 too if any healed model is invalid or any set's healing again or pair's composition differs: its
// log holds none, so any is a regression, whatever its cause (a new validateBrep error fails it as a healing bug does).
import fs from 'node:fs';
import { analysisRowCount, type BrepAnalysis, type BrepData, brepFromJson, brepToJson, CURVE_KIND, openAnalysis,
  openBrep, rowCount, SHELL_KIND, validateBrep } from '../packages/cad-brep/src/index.ts';
import { init, type GeomModule } from '../packages/cad-geom/src/index.ts';
import { fixesOn, healPart, type HealOptions } from '../packages/cad-heal/src/index.ts';
import { ModelEdit } from '../packages/cad-heal/src/edit.ts';
import { looseFaces } from '../packages/cad-heal/src/fix/side.ts';
import { freshIdsApart } from '../packages/cad-heal/test/util.ts';
import { shellsOriented } from '../packages/cad-scene/src/index.ts';
import { importStep } from '../packages/step-import/src/index.ts';
import { corpusFiles, plantedPart, plantVerdict, shortName } from './corpus.ts';
import { addInto, runFiles, type FileCheck } from './runner.ts';
import { hostLine } from '../scripts/host.ts';
import { buildsLine } from './run_as.ts';
import { FULL, logDefaults, logEnv, type CheckLogs } from './log-args.ts';

/** What its logs were made with (log-args.ts): its defaults. */
export const logs: CheckLogs = {
  heal_again: { args: FULL, env: { PLANT: '1', CHILDREN: '2', IDLE_MS: '0' } },
};

const SETS: Record<string, HealOptions> = {
  defaults: {},
  allOn: { fixes: { pcurveMissingOnPlane: true, pcurveMissingOnElementary: true, pcurveMissingOnFreeForm: true } },
  fineFit: { fixes: { pcurveMissingOnFreeForm: true }, pcurveFitTolerance: 1e-4 },
  tolerancesOff: { fixes: { edgeTolerance: false, vertexTolerance: false, pcurveEnds: false } },
  shellsOff: { fixes: { orientShells: false, looseSide: false } },
};
/** The parts whose idempotence the log names (two whose healing again differed in an earlier version's run). */
const NAMED = ['gkv311-opencascade-dataset/step/trj8_k1-pe-214.stp #2265',
  'gkv311-opencascade-dataset/step/Median_cx-fs01_bicycle.stp #2781'];
const CAP_S = Number(process.env.CAP_S ?? 30), EXAMPLES = 4;
/** The kinds of plant PLANT=1 makes (seen's names), each of which a planted run must make. */
const PLANTS = ['a curve nothing references', 'a vertex moved', 'shells\' facing lost', 'shells swapped',
  'a loose face\'s settling turned over'];
const plant = logEnv(import.meta.filename, logs)('PLANT') === '1';
/** This thread's CPU time, in seconds. */
const cpuS = () => { const u = process.threadCpuUsage(); return (u.user + u.system) / 1e6; };
let maxMB = 1000, module: GeomModule;
type Tally = Record<string, { n: number; ex: string[] }>;
const tally = (t: Tally, k: string, ex: string) => {
  const e = t[k] ??= { n: 0, ex: [] };
  e.n++;
  if (e.ex.length < EXAMPLES) e.ex.push(ex);
};
type Counts = { parts: number; differ: number; why: Tally };
const fresh = () => ({ files: 0, parts: 0, healed: 0, capped: 0, cappedEx: [] as string[], heals: 0, ms: 0,
  /** Plants by kind: how many made, how many seen. */
  planted: {} as Record<string, { made: number; seen: number }>,
  /** Per set: healed models invalid (more of a validateBrep code than the source, or not canonical). */
  invalid: {} as Record<string, Tally>,
  /** Per set: idempotence (healed again for real, and given back with its analysis). */
  idem: {} as Record<string, Counts>,
  /** Per pair: composition. */
  pairs: {} as Record<string, Counts>,
  /** The NAMED parts found: per set, its idempotence's whys (none: idempotent). */
  named: {} as Record<string, Record<string, string[]>> });
type Result = ReturnType<typeof fresh>;

/**
 * Why a healing differs from what it should be: invalid (a validateBrep code, the round trip); given back changed or
 * said something; a column of the model different from the one it should equal; a carried fact lost.
 */
type Why = { kind: 'invalid'; code: string } | { kind: 'notGivenBack' | 'saidSomething' | 'oriented' | 'settled' }
  | { kind: 'column'; table: string; column: string; lengths?: [number, number] };
const WHY_WORDS = { notGivenBack: 'given its analysis and the same set: not given back',
  saidSomething: 'given its analysis and the same set: something said',
  oriented: 'shellsOriented not as the first healing left it', settled: 'loose faces settled not as the first '
    + 'healing left them' } as const;
/** What a why tallies by: itself as JSON, a column's lengths left out (that they differ kept); read back by whyOf. */
const whyKey = (w: Why) => JSON.stringify(w.kind === 'column' && w.lengths ? { ...w, lengths: [0, 0] } : w);
const whyOf = (k: string) => JSON.parse(k) as Why;
/** A why in words, for people. */
const whyWords = (w: Why) => (w.kind === 'column'
  ? `model ${w.table}.${w.column}${w.lengths ? ' (lengths differ)' : ''}`
  : w.kind === 'invalid' ? w.code : WHY_WORDS[w.kind]);
const ROUND_TRIP = 'JSON round trip changed the bytes';

/**
 * The columns of the model where `x` differs from `y` but for fresh ids (cad-heal's freshIdsApart: the fresh ids,
 * those at or above the source's counter `base`, paired one to one; x's counter at least y's), each column once.
 */
function differ(x: BrepData, y: BrepData, base: number): Why[] {
  const out = new Map<string, Why>();
  for (const d of freshIdsApart({ model: x }, { model: y }, base).problems) {
    const key = `${d.table} ${d.column}`;
    if (!out.has(key)) {
      out.set(key, { kind: 'column', table: d.table, column: d.column, ...d.lengths ? { lengths: d.lengths } : {} });
    }
  }
  return [...out.values()];
}

/** validateBrep's diagnostics of a model by severity and code. */
function validation(m: BrepData): Map<string, number> {
  const n = new Map<string, number>();
  for (const x of validateBrep(m)) n.set(`${x.severity} ${x.code}`, (n.get(`${x.severity} ${x.code}`) ?? 0) + 1);
  return n;
}

/** Whether a JSON round trip (through the builder) gives a model's bytes back. */
function roundTrips(m: BrepData): boolean {
  return Buffer.compare(Buffer.from(brepFromJson(brepToJson(m)).buffer), Buffer.from(m.buffer)) === 0;
}

/** The ids of a model's loose faces. */
const looseIds = (m: BrepData) => new Set(looseFaces(m).map((f) => m.face.id[f]!));

/** The loose faces among `among` (ids) whose side the analysis says healing settled (turned bits 4 or 8), as ids. */
function settled(m: BrepData, a: BrepAnalysis | undefined, among: ReadonlySet<number>): string {
  if (!a || analysisRowCount(a, 'face') !== rowCount(m, 'face')) return '';
  return looseFaces(m).filter((f) => among.has(m.face.id[f]!) && a.face.turned[f]! & 12).map((f) => m.face.id[f]!)
    .sort((x, y) => x - y).join();
}

/** The analysis with the first loose face among `among` (ids) settled the other way (bits 4 and 8 cleared where
 * either is set, else bit 8 set), or none without such a face. */
function plantedSettled(m: BrepData, a: BrepAnalysis | undefined, among: ReadonlySet<number>):
  BrepAnalysis | undefined {
  if (!a || analysisRowCount(a, 'face') !== rowCount(m, 'face')) return undefined;
  const f = looseFaces(m).find((x) => among.has(m.face.id[x]!));
  if (f === undefined) return undefined;
  const b = openAnalysis(new Uint8Array(a.buffer.slice(0)));
  b.face.turned[f] = b.face.turned[f]! & 12 ? b.face.turned[f]! & ~12 : b.face.turned[f]! | 8;
  return b;
}

/**
 * A copy of a model with a face use swapped between two of its shells (a shell in pieces: each keeps a face of the
 * other's), or none. Only where it must show: two shells declared closed, of two uses or more, that validate with
 * neither shellClosed nor shellPieces, and faces bounded by different edges (each shell then has edges used once, so
 * shellClosed); elsewhere (shells already open, or one face's twin in the other shell) it could pass unseen.
 */
function plantedShells(m: BrepData): BrepData | undefined {
  const flagged = new Set<number>();
  for (const x of validateBrep(m)) {
    if (x.code === 'brep.shellClosed' || x.code === 'brep.shellPieces') flagged.add((x.data as { row: number }).row);
  }
  const big: number[] = [];
  for (let s = 0; s < rowCount(m, 'shell') && big.length < 2; s++) {
    if (m.shell.count[s]! >= 2 && m.shell.kind[s] === SHELL_KIND.closed && !flagged.has(s)) big.push(s);
  }
  if (big.length < 2) return undefined;
  const a = m.shell.first[big[0]!]!, b = m.shell.first[big[1]!]!, fa = m.faceUse.face[a]!, fb = m.faceUse.face[b]!;
  const edges = (f: number) => {
    const out: number[] = [];
    for (let l = m.face.firstLoop[f]!; l < m.face.firstLoop[f]! + m.face.loopCount[f]!; l++) {
      for (let c = m.loop.first[l]!; c < m.loop.first[l]! + m.loop.count[l]!; c++) out.push(m.coedge.edge[c]!);
    }
    return out.sort((x, y) => x - y).join();
  };
  if (fa === fb || edges(fa) === edges(fb)) return undefined;
  const c = openBrep(m.buffer.slice(0));
  [c.faceUse.face[a], c.faceUse.face[b]] = [fb, fa];
  return c;
}

/** A copy of a model with a 2D curve row nothing references appended (not canonical). */
function plantedCurve(m: BrepData): BrepData {
  const e = new ModelEdit(m);
  e.addCurve2({ kind: CURVE_KIND.polyline, reals: [0, 0, 1, 1], ints: [2] });
  return e.finish();
}

/** A copy of a model with its first vertex moved by a micron (another model), or none without vertices. */
function plantedVertex(m: BrepData): BrepData | undefined {
  if (!rowCount(m, 'vertex')) return undefined;
  const c = openBrep(m.buffer.slice(0));
  c.vertex.point[0]! += 1e-3;
  return c;
}

/** The analysis with its shells saying nothing of their facing (a carried fact lost), or none where they say none. */
function plantedFacing(a: BrepAnalysis): BrepAnalysis | undefined {
  if (!shellsOriented(a)) return undefined;
  const b = openAnalysis(new Uint8Array(a.buffer.slice(0)));
  b.shell.facingFrom.fill(0);
  return b;
}

// (No pools declared: it starts no worker pool; healing runs in the child itself.)
export const check: FileCheck<undefined, Result> = {
  async setup({ args }) {
    maxMB = Number(args[1] ?? 1000);
    module = await init();
  },
  async file(file, _job, ctx) {
    const R = fresh();
    if (fs.statSync(file).size > maxMB * 1e6) return R;
    R.files++;
    const started = Date.now(), name = shortName(file);
    const { scene } = await importStep(new Uint8Array(fs.readFileSync(file)), { heal: { heal: false } });
    const seen = (kind: string, shows: boolean) => {
      const p = R.planted[kind] ??= { made: 0, seen: 0 };
      p.made++;
      if (shows) p.seen++;
    };
    for (const part of scene.parts) {
      const m = part.brep?.model;
      if (!m) continue;
      R.parts++;
      const where = `${name} #${part.sources[0]!.id}`, at = (what: string) => ctx.progress(`${where}: ${what}`);
      const base = m.part.nextId[0]!, once: Record<string, Awaited<ReturnType<typeof healPart>>> = {};
      let capped = false;
      for (const [k, o] of Object.entries(SETS)) {
        at(`healing (${k})`);
        // (The cap in this thread's CPU time, healPart's (it heals here, on the module), so a loaded host changes
        // less which parts are skipped: less, not nothing, the efficiency cores taking more CPU time for the same.)
        const t = cpuS();
        once[k] = await healPart(m, o, module);
        R.heals++;
        if (k === 'defaults' && cpuS() - t > CAP_S) {
          capped = true;
          break;
        }
      }
      if (capped) {
        R.capped++;
        if (R.cappedEx.length < EXAMPLES) R.cappedEx.push(where);
        continue;
      }
      if (!Object.values(once).some((h) => h.changed)) continue;
      R.healed++;
      const planting = plant && plantedPart(where);
      at('validating');
      const before = validation(m), trips = roundTrips(m);
      // (What a healed model shows as invalid; the planted copies apart, only to count them seen.)
      const invalid = (healed: BrepData): Why[] => {
        const out: Why[] = [];
        for (const [code, n] of validation(healed)) {
          if (n > (before.get(code) ?? 0)) out.push({ kind: 'invalid', code });
        }
        if (trips && !roundTrips(healed)) out.push({ kind: 'invalid', code: ROUND_TRIP });
        return out;
      };
      const count = (C: Counts, why: Why[]) => {
        C.parts++;
        if (!why.length) return;
        C.differ++;
        for (const w of why) {
          tally(C.why, whyKey(w), w.kind === 'column' && w.lengths ? `${where} (lengths ${w.lengths.join(' and ')})`
            : where);
        }
      };
      for (const [k, h] of Object.entries(once)) {
        if (planting && k === 'defaults') {
          const shells = plantedShells(h.model);
          if (shells) seen('shells swapped', invalid(shells).length > 0);
          if (trips) seen('a curve nothing references', invalid(plantedCurve(h.model)).length > 0);
        }
        if (!h.changed) continue;
        const T = R.invalid[k] ??= {};
        for (const w of invalid(h.model)) tally(T, whyWords(w), where);
      }
      for (const [A, a] of Object.entries(once)) {
        // Idempotence: for real, and the shortcut given the analysis.
        at(`healing (${A}) again (${A})`);
        const idem = await healPart(a.model, SETS[A]!, module);
        R.heals++;
        const why = differ(idem.model, a.model, base);
        const kept = await healPart(a.model, SETS[A]!, module, undefined, a.analysis);
        if (kept.model !== a.model || kept.analysis !== a.analysis) why.push({ kind: 'notGivenBack' });
        if (kept.diagnostics.length) why.push({ kind: 'saidSomething' });
        count(R.idem[A] ??= { parts: 0, differ: 0, why: {} }, why);
        if (NAMED.includes(where)) (R.named[where] ??= {})[A] = why.map(whyWords);
        if (planting && A === 'defaults') {
          const moved = plantedVertex(a.model);
          if (moved) seen('a vertex moved', differ(idem.model, moved, base).length > 0);
        }
        // Composition: every other set, given the analysis.
        for (const [B, o] of Object.entries(SETS)) {
          if (A === B) continue;
          at(`healing (${A}) again (${B})`);
          const twice = await healPart(a.model, o, module, undefined, a.analysis);
          R.heals++;
          const w = invalid(twice.model), on = new Set(fixesOn(o));
          if (!on.has('orientShells') && shellsOriented(twice.analysis) !== shellsOriented(a.analysis)) {
            w.push({ kind: 'oriented' });
          }
          if (!on.has('looseSide')) {
            const both = looseIds(twice.model), first = looseIds(a.model);
            for (const id of both) if (!first.has(id)) both.delete(id);
            const was = settled(a.model, a.analysis, both);
            if (settled(twice.model, twice.analysis, both) !== was) w.push({ kind: 'settled' });
            const turned = planting && A === 'defaults' ? plantedSettled(twice.model, twice.analysis, both) : undefined;
            if (turned) seen('a loose face\'s settling turned over', settled(twice.model, turned, both) !== was);
          }
          count(R.pairs[`h(h(m, ${A}), ${B})`] ??= { parts: 0, differ: 0, why: {} }, w);
          const lost = planting && A === 'defaults' && !on.has('orientShells') && a.analysis
            ? plantedFacing(a.analysis) : undefined;
          if (lost) {
            const x = await healPart(a.model, o, module, undefined, lost);
            R.heals++;
            seen('shells\' facing lost', shellsOriented(x.analysis) !== shellsOriented(a.analysis));
          }
        }
      }
    }
    R.ms = Date.now() - started;
    return R;
  },
};

if (import.meta.main) {
  const argv = logDefaults(import.meta.filename, logs);
  console.log(await hostLine());
  console.log(await buildsLine());
  const started = Date.now();
  const all = fresh();
  await runFiles(import.meta.url, check, corpusFiles(argv[0]).map((f) => ({ path: f, job: undefined })),
    argv, (f, out) => {
      if ('error' in out) process.stderr.write(`${shortName(f)}: failed: ${out.error}\n`);
      else addInto(all, out.result);
    });
  console.log(`${all.files} files, ${all.parts} B-rep parts; ${all.healed} changed by some set, ${all.capped} skipped `
    + `(the defaults' healing over ${CAP_S} s of CPU: ${all.cappedEx.join(', ')}); ${all.heals} healings, `
    + `${((Date.now() - started) / 1000).toFixed(0)} s wall, ${(all.ms / 1000).toFixed(0)} s in files`);
  console.log(`Sets: ${Object.entries(SETS).map(([k, o]) => `${k} ${JSON.stringify(o)}`).join('; ')}`);
  if (plant) {
    const kinds = Object.entries(all.planted);
    console.log(`PLANT=1: ${kinds.map(([k, p]) => `${k} ${p.made} planted, ${p.seen} seen`).join('; ')} (each checked `
      + 'apart: the counts below are of the unplanted healings alone)');
    // (Every kind planted at least once, or the run fails as one with nothing planted.)
    plantVerdict(PLANTS.some((k) => !all.planted[k]?.made) ? 0 : kinds.reduce((s, [, p]) => s + p.made, 0),
      kinds.reduce((s, [, p]) => s + p.seen, 0));
  }
  console.log('Healed models invalid (more of a validateBrep code than the source has, or a JSON round trip changing '
    + 'them where it gives the source back), per set:');
  for (const [k, T] of Object.entries(all.invalid)) {
    const rows = Object.entries(T).sort((x, y) => y[1].n - x[1].n);
    console.log(`  ${k}: ${rows.length ? '' : 'none'}`);
    for (const [w, e] of rows) console.log(`    ${String(e.n).padStart(5)}  ${w}  (${e.ex.join('; ')})`);
  }
  const counts = (title: string, C: Record<string, Counts>) => {
    console.log(title);
    for (const [k, P] of Object.entries(C)) {
      console.log(`  ${k}: ${P.differ} of ${P.parts} parts differ`);
      for (const [w, e] of Object.entries(P.why).sort((x, y) => y[1].n - x[1].n)) {
        console.log(`    ${String(e.n).padStart(5)}  ${whyWords(whyOf(w))}  (${e.ex.join('; ')})`);
      }
    }
  };
  counts('Idempotence, per set: h(h(m, A), A) healed for real against h(m, A) but for fresh ids; given its analysis, '
    + 'given back:', all.idem);
  for (const n of NAMED) {
    const r = all.named[n];
    console.log(`  ${n}: ${!r ? 'not found (or skipped, or no set changed it)' : Object.entries(r).map(([k, w]) =>
      `${k} ${w.length ? w.join(', ') : 'idempotent'}`).join('; ')}`);
  }
  counts('Composition, per pair: h(h(m, A), B) given its analysis, valid and canonical, the carried facts as h(m, A) '
    + 'left them where B runs neither orientShells nor looseSide:', all.pairs);
  const invalid = Object.values(all.invalid).reduce((n, T) => n + Object.values(T).reduce((m, e) => m + e.n, 0), 0);
  const differing = [...Object.values(all.idem), ...Object.values(all.pairs)].reduce((n, P) => n + P.differ, 0);
  if (invalid || differing) {
    process.stderr.write(`heal_again failed: ${invalid} healed models invalid, ${differing} healings again or `
      + 'compositions differing (summed over sets and pairs)\n');
    process.exitCode = 1;
  }
}
