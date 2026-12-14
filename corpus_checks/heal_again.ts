// Healing again with other options (cad-heal's healPart given a healed model's analysis): on every B-rep part, its
// model healed by each option set (SETS), then each healed model healed again by every other set, which must give
// what healing the source with that set does, byte for byte (the model and its analysis) but for fresh ids (paired one
// to one, the counter at least as high: cad-heal's test/util.ts freshIdsApart) and saying the same (but
// where the first healing moved stray poles and its analysis holds no source model: said kept in strayPole's place,
// which the check counts apart); healed
// again by its own set, the model and analysis given back, nothing said; and no curve row healing appended left
// unreferenced. Per pair: parts compared, parts differing, and per difference (a table and column of the model or the
// analysis, or the diagnostics) its count and examples. Parts whose first healing takes over CAP_S seconds of CPU
// time (default 30) are skipped and counted, so the run stays bounded (each part heals SETS^2 times). Each set's
// healed model is valid: validateBrep's diagnostics by code where the healed model has more of a code than the
// source, and a JSON round trip (through the builder, which makes a model canonical) to the same bytes.
// Usage: node --max-old-space-size=8192 corpus_checks/heal_again.ts [file-list.txt] [max MB] (its log's IDLE_MS=0)
//   PLANT=1 (on by default, as its log was made: PLANT=0 off): every tenth part's re-heal given its analysis with one
//   coedge's givenPcurve changed (a planted provenance error), and its defaults' healed model, where it has two shells
//   or more, with a face use swapped between two shells (a shell in pieces), to show the check sees them: each an extra
//   case, counted only as planted and seen, never in the per-set and per-pair counts. The run exits 1 if nothing was
//   planted or a plant went unseen (corpus.ts' plantVerdict).
import fs from 'node:fs';
import { analysisRowCount, type BrepAnalysis, type BrepData, brepFromJson, brepToJson, CURVE_KIND, openAnalysis,
  openBrep, rowCount, SHELL_KIND, validateBrep } from '../packages/cad-brep/src/index.ts';
import { init, type GeomModule } from '../packages/cad-geom/src/index.ts';
import { healPart, type HealOptions } from '../packages/cad-heal/src/index.ts';
import { freshIdsApart } from '../packages/cad-heal/test/util.ts';
import { type Diagnostic, hasCode, healFix } from '../packages/cad-scene/src/index.ts';
import { importStep } from '../packages/step-import/src/index.ts';
import { corpusFiles, plantedPart, plantVerdict, shortName } from './corpus.ts';
import { addInto, runFiles, type FileCheck } from './runner.ts';
import { hostLine } from '../scripts/host.ts';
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
  shellsOff: { fixes: { orientShells: false } },
};
const CAP_S = Number(process.env.CAP_S ?? 30), EXAMPLES = 4;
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
const fresh = () => ({ files: 0, parts: 0, healed: 0, capped: 0, cappedEx: [] as string[], heals: 0, ms: 0,
  planted: 0, plantedSeen: 0, keptSaid: 0, plantedShells: 0, plantedShellsSeen: 0,
  /** Per set: healed models validateBrep says more of a code of than of the source, or that a round trip changes. */
  invalid: {} as Record<string, Tally>,
  pairs: {} as Record<string, { parts: number; differ: number; why: Tally }> });
type Result = ReturnType<typeof fresh>;

/** The columns two buffers of a layout differ in, as table.column (with the rows where their counts differ). */
/**
 * Why a healing again differs from the expected: given back changed or said something with the same options; a
 * column of the model's or the analysis's tables different (`lengths` where its lengths differ); the diagnostics;
 * stray poles an earlier healing moved not said kept; curve rows appended unreferenced.
 */
type Why = { kind: 'notGivenBack' | 'saidSomething' | 'diagnostics' | 'keptNotSaid' | 'unreferenced' }
  | { kind: 'column'; what: 'model' | 'analysis'; table: string; column: string; lengths?: [number, number] };
const WHY_WORDS = { notGivenBack: 'the same options: not given back', saidSomething: 'the same options: something said',
  diagnostics: 'the diagnostics', keptNotSaid: 'stray poles moved before not said kept',
  unreferenced: 'curve rows healing appended unreferenced' } as const;
/** What a why tallies by: itself as JSON, a column's lengths left out (that they differ kept); read back by whyOf. */
const whyKey = (w: Why) => JSON.stringify(w.kind === 'column' && w.lengths ? { ...w, lengths: [0, 0] } : w);
const whyOf = (k: string) => JSON.parse(k) as Why;
/** A why in words, for people. */
const whyWords = (w: Why) => (w.kind === 'column'
  ? `${w.what} ${w.table}.${w.column}${w.lengths ? ' (lengths differ)' : ''}` : WHY_WORDS[w.kind]);

/**
 * The columns of the model and of its analysis where `x` differs from `y` but for fresh ids (cad-heal's freshIdsApart:
 * the fresh ids, those at or above the source's counter `base`, paired one to one; x's counter at least y's, as a
 * counter is never lowered; the analysis's model hash left out), each column once.
 */
function differ(x: { model: BrepData; analysis?: BrepAnalysis }, y: { model: BrepData; analysis?: BrepAnalysis },
  base: number): Why[] {
  const out = new Map<string, Why>();
  for (const d of freshIdsApart(x, y, base).problems) {
    const key = `${d.what} ${d.table} ${d.column}`;
    const lengths = d.lengths ? { lengths: d.lengths } : {};
    if (!out.has(key)) out.set(key, { kind: 'column', what: d.what, table: d.table, column: d.column, ...lengths });
  }
  return [...out.values()];
}
/** What healing said, compared by its data; without strayPole's diagnostics where `strayPoles`. */
const said = (ds: Diagnostic[], strayPoles = false) => ds.filter((d) => !strayPoles || healFix(d) !== 'strayPole')
  .map((d) => JSON.stringify([d.severity, d.code, d.data, d.source])).join('\n');

/**
 * The curve rows from `from` on that nothing references: no coedge as its p-curve, no edge as its curve, and no
 * referenced curve as its basis (trimmed, offset) or segment (composite). Walked here, not by cad-heal's own
 * compactCurves, which this checks.
 */
function unreferenced(m: BrepData, from: number): number {
  const n = rowCount(m, 'curve'), used = new Uint8Array(n), I = m.pool.curveInt;
  for (const k of m.coedge.pcurve) if (k >= 0) used[k] = 1;
  for (const k of m.edge.curve) if (k >= 0) used[k] = 1;
  for (let k = n - 1; k >= 0; k--) {
    if (!used[k]) continue;
    const at = m.curve.int[k]!;
    if (m.curve.kind[k] === CURVE_KIND.trimmed || m.curve.kind[k] === CURVE_KIND.offset) used[I[at]!] = 1;
    else if (m.curve.kind[k] === CURVE_KIND.composite) for (let j = 0; j < I[at]!; j++) used[I[at + 2 + 3 * j]!] = 1;
  }
  let out = 0;
  for (let k = from; k < n; k++) if (!used[k]) out++;
  return out;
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

/** The analysis with one coedge's givenPcurve changed (a planted provenance error), or none where nothing changes. */
function plantedAnalysis(a: BrepAnalysis, m: BrepData): BrepAnalysis | undefined {
  const b = openAnalysis(new Uint8Array(a.buffer.slice(0)));
  for (let c = 0; c < rowCount(m, 'coedge'); c++) {
    if (b.coedge.givenPcurve[c]! >= 0) {
      b.coedge.givenPcurve[c] = -1;
      return b;
    }
  }
  return undefined;
}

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
    for (const part of scene.parts) {
      const m = part.brep?.model;
      if (!m) continue;
      R.parts++;
      const where = `${name} #${part.sources[0]!.id}`, at = (what: string) => ctx.progress(`${where}: ${what}`);
      const once: Record<string, Awaited<ReturnType<typeof healPart>>> = {};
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
      // (What a healed model shows as invalid; the planted copy's apart, only to count it seen.)
      const invalid = (healed: BrepData): string[] => {
        const out: string[] = [];
        for (const [code, n] of validation(healed)) if (n > (before.get(code) ?? 0)) out.push(code);
        if (trips && !roundTrips(healed)) out.push('JSON round trip changed the bytes');
        return out;
      };
      for (const [k, h] of Object.entries(once)) {
        if (!h.changed) continue;
        const T = R.invalid[k] ??= {};
        for (const w of invalid(h.model)) tally(T, w, where);
        const plantedHere = planting && k === 'defaults' ? plantedShells(h.model) : undefined;
        if (plantedHere) {
          R.plantedShells++;
          if (invalid(plantedHere).length) R.plantedShellsSeen++;
        }
      }
      for (const [A, a] of Object.entries(once)) {
        for (const [B, b] of Object.entries(once)) {
          at(`healing (${A}) again (${B})`);
          // (A planted analysis healed again apart, only to count it seen: the pair's counts are the unplanted
          // healings', so a PLANT=1 run's totals are findings as a plain run's are.)
          if (planting && A !== B && A === 'defaults' && a.analysis) {
            const p = plantedAnalysis(a.analysis, a.model);
            if (p) {
              R.planted++;
              const x = await healPart(a.model, SETS[B]!, module, undefined, p);
              R.heals++;
              if (differ(x, b, m.part.nextId[0]!).length) R.plantedSeen++;
            }
          }
          const twice = await healPart(a.model, SETS[B]!, module, undefined, a.analysis);
          R.heals++;
          const key = `h(h(m, ${A}), ${B})`, P = R.pairs[key] ??= { parts: 0, differ: 0, why: {} };
          P.parts++;
          const why: Why[] = [];
          if (A === B) {
            if (twice.model !== a.model || twice.analysis !== a.analysis) why.push({ kind: 'notGivenBack' });
            if (twice.diagnostics.length) why.push({ kind: 'saidSomething' });
          } else {
            for (const x of differ(twice, b, m.part.nextId[0]!)) why.push(x);
            // (Poles an earlier healing moved stay moved, said kept, where healing again starts from the source's
            // values; where the analysis holds the source model (a fix changed the rows), from that model, moving
            // them again as healing the source does, said as it says them.)
            const moved = (a.analysis?.healing.strayPoles[0] ?? 0) > 0 && !analysisRowCount(a.analysis!, 'source');
            if (said(twice.diagnostics, moved) !== said(b.diagnostics, moved)) why.push({ kind: 'diagnostics' });
            if (moved) {
              R.keptSaid++;
              if (twice.diagnostics.filter((d) => hasCode(d, 'heal.strayPoleKept')).length !== 1) {
                why.push({ kind: 'keptNotSaid' });
              }
            }
          }
          if (unreferenced(twice.model, rowCount(m, 'curve'))) why.push({ kind: 'unreferenced' });
          if (why.length) {
            P.differ++;
            for (const w of why) {
              tally(P.why, whyKey(w), w.kind === 'column' && w.lengths ? `${where} (lengths ${w.lengths.join(' and ')})`
                : where);
            }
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
    console.log(`PLANT=1: ${all.planted} planted, ${all.plantedSeen} seen; ${all.plantedShells} shells planted, `
      + `${all.plantedShellsSeen} seen (each checked apart: the counts below are of the unplanted healings alone)`);
    plantVerdict(all.planted + all.plantedShells, all.plantedSeen + all.plantedShellsSeen);
  }
  console.log('Healed models invalid (more of a validateBrep code than the source has, or a JSON round trip changing '
    + 'them), per set:');
  for (const [k, T] of Object.entries(all.invalid)) {
    const rows = Object.entries(T).sort((x, y) => y[1].n - x[1].n);
    console.log(`  ${k}: ${rows.length ? '' : 'none'}`);
    for (const [w, e] of rows) console.log(`    ${String(e.n).padStart(5)}  ${w}  (${e.ex.join('; ')})`);
  }
  console.log(`${all.keptSaid} healings again of parts whose stray poles an earlier healing moved (said kept, their `
    + 'diagnostics compared but for strayPole\'s)');
  for (const [k, P] of Object.entries(all.pairs)) {
    console.log(`  ${k}: ${P.differ} of ${P.parts} parts differ`);
    for (const [w, e] of Object.entries(P.why).sort((x, y) => y[1].n - x[1].n)) {
      console.log(`    ${String(e.n).padStart(5)}  ${whyWords(whyOf(w))}  (${e.ex.join('; ')})`);
    }
  }
}
