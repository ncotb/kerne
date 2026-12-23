// idsNamed (cad-scene) against the words: every file imported (importStep with its default healing), and for each
// diagnostic of the scene the entity ids its data name, by idsNamed, against the #ids its message names. Every #id
// the words name must be named (the words come from the same data by the code's builder, written apart from the
// extractors): per code, diagnostics, those whose words name an id idsNamed misses (with examples), and those naming
// more than the words (whole lists where the words give the first few: no error). "#0" in words is counted apart:
// idsNamed names no id 0 (a row without one), so the words should say "without an id"; a file's reference to an
// instance #0 (import.danglingRefs) is the one expected.
// Usage: node --max-old-space-size=8192 corpus_checks/named_corpus.ts [file-list.txt] [max MB]
//   (its log's IDLE_MS=0, runner.ts's watchdog off: bug29979_firetherm_12.step's import with healing runs silent
//   past the watchdog's default; failed files are listed.)
//   PLANT=1: in about one file in 3, every edge dropped from what idsNamed gives (an extractor losing a kind); each
//   planted diagnostic whose words name an edge it named must be missed.
import fs from 'node:fs';
import { type Diagnostic, idsNamed, type Named } from '../packages/cad-scene/src/index.ts';
import { importStep } from '../packages/step-import/src/index.ts';
import { corpusFiles, plantedPart, shortName } from './corpus.ts';
import { addInto, runFiles, type FileCheck } from './runner.ts';
import { hostLine } from '../scripts/host.ts';
import { buildsLine } from './run_as.ts';
import { FULL, logDefaults, type CheckLogs } from './log-args.ts';

/** What its logs were made with (log-args.ts): its defaults. */
export const logs: CheckLogs = {
  named_corpus: { args: FULL, env: { IDLE_MS: '0' } },
};

const EXAMPLES = 3, plant = process.env.PLANT === '1';
let maxMB = 1000;
interface Code { n: number; missed: number; beyond: number; zero: number; ex: string[] }
const fresh = () => ({ files: 0, skipped: 0, threw: 0, diagnostics: 0, uncoded: 0, named: 0, planted: 0,
  plantedSeen: 0, codes: {} as Record<string, Code> });
type Result = ReturnType<typeof fresh>;

/** The #ids a message names, each once. */
const wordIds = (d: Diagnostic) => [...new Set([...d.message.matchAll(/#(\d+)/g)].map((m) => Number(m[1])))];

export const check: FileCheck<undefined, Result> = {
  inProcess: true,
  async setup({ args }) { if (args[1]) maxMB = Number(args[1]); },
  async file(path) {
    const R = fresh(), name = shortName(path);
    R.files++;
    if (fs.statSync(path).size > maxMB * 1e6) { R.skipped++; return R; }
    let diagnostics: Diagnostic[];
    try { diagnostics = (await importStep(new Uint8Array(fs.readFileSync(path)))).scene.diagnostics; } catch {
      R.threw++;
      return R;
    }
    const planted = plant && plantedPart(name, 3);
    for (const d of diagnostics) {
      R.diagnostics++;
      if (d.code === undefined) { R.uncoded++; continue; }
      const all = idsNamed(d);
      const got: Named[] = planted ? all.filter((x) => x.kind !== 'edge') : all;
      const ids = new Set(got.map((x) => x.id)), words = wordIds(d);
      const missed = words.filter((x) => x !== 0 && !ids.has(x));
      const C = R.codes[d.code] ??= { n: 0, missed: 0, beyond: 0, zero: 0, ex: [] };
      C.n++;
      R.named += got.length;
      if (words.includes(0)) C.zero++;
      if ([...ids].some((x) => !words.includes(x))) C.beyond++;
      if (missed.length) {
        C.missed++;
        if (C.ex.length < EXAMPLES) {
          C.ex.push(`${name}: #${missed.slice(0, 5).join(', #')} in "${d.message.slice(0, 160)}"`);
        }
      }
      if (planted && all.some((x) => x.kind === 'edge' && words.includes(x.id))) {
        R.planted++;
        if (missed.length) R.plantedSeen++;
      }
    }
    return R;
  },
};

if (import.meta.main) {
  const argv = logDefaults(import.meta.filename, logs);
  console.log(await hostLine());
  console.log(await buildsLine());
  const started = Date.now();
  const all = fresh(), failed: string[] = [];
  await runFiles(import.meta.url, check, corpusFiles(argv[0]).map((f) => ({ path: f, job: undefined })),
    argv, (f, out) => {
      if ('error' in out) {
        failed.push(`${shortName(f)} (${out.error.split('\n')[0]})`);
        process.stderr.write(`${shortName(f)}: failed: ${out.error}\n`);
      } else addInto(all, out.result);
    });
  const codes = Object.entries(all.codes).sort((x, y) => x[0].localeCompare(y[0]));
  const missed = codes.reduce((t, [, c]) => t + c.missed, 0);
  console.log(`${all.files + failed.length} files (${failed.length} failed${failed.length ? `: ${failed.join('; ')}`
    : ''}, ${all.skipped} over ${maxMB} MB skipped, ${all.threw} whose import threw), `
    + `${all.diagnostics} diagnostics (${all.uncoded} without a code), ${all.named} entities named; `
    + `${missed} diagnostics whose words name an id idsNamed misses; `
    + `${((Date.now() - started) / 1000).toFixed(0)} s`);
  if (plant) {
    console.log(`PLANT=1: ${all.planted} planted diagnostics naming an edge in their words, ${all.plantedSeen} `
      + 'seen');
  }
  console.log('Per code: diagnostics, missing an id the words name, naming more than the words, words with #0:');
  for (const [k, c] of codes) {
    console.log(`  ${k}: ${c.n}, ${c.missed}, ${c.beyond}, ${c.zero}`);
    for (const e of c.ex) console.log(`    ${e}`);
  }
}
