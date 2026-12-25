// Phase 1 step 4: round-trip every corpus file through raw JSON and back to Part 21:
// parse (A) -> raw JSON -> load (B) -> Part 21 -> parse (C), checking A == B and A == C instance by instance, plus the
// header and DATA sections. Also checks that the JSON is standard JSON (JSON.parse accepts it), that writing B
// again gives the same bytes, and that the NDJSON form loads back to B too. A diagnostic of C's the original has too
// is the input's, tallied but not a failure; exit 1 on any failure.
// Usage: node corpus_checks/json_corpus.ts [file-list.txt]
import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { fileDocument, parseStep, readJson, readJsonLines, writeJson, writeJsonLines, writeStep, type Instance,
  type StepFile } from '../packages/step-parser/src/index.ts';
import { corpusFiles, diagnosticKey, errorKey, shortName as short } from './corpus.ts';
import { hostLine } from '../scripts/host.ts';
import { logDefaults, type CheckLogs } from './log-args.ts';

/** What its logs were made with (log-args.ts): its defaults. */
export const logs: CheckLogs = {
  json_corpus: { args: ['test_corpus/third_party.txt'] },
};

if (import.meta.main) {
  const argv = logDefaults(import.meta.filename, logs);
  console.log(await hostLine());

  const problems = new Map<string, { n: number; ex: string }>();
  // (Each tallied; failures those that aren't the input's own: what the run exits 1 on.)
  let failures = 0;
  const note = (k: string, ex: string, fails = true) => { if (fails) failures++;
    const p = problems.get(k); if (p) p.n++; else problems.set(k, { n: 1, ex }); };
  let files = 0, inBytes = 0, jsonBytes = 0, nInst = 0, skipped = 0, diffB = 0, diffC = 0, tWrite = 0, tRead = 0;
  const decoder = new TextDecoder();

  function* decoded(f: StepFile): Generator<Instance> {
    yield* f.instances(() => {});
  }

  function compare(a: StepFile, b: Iterable<Instance>, what: string, path: string): number {
    let n = 0;
    const ia = decoded(a), ib = b[Symbol.iterator]();
    for (;;) {
      const x = ia.next(), y = ib.next();
      if (x.done || y.done) { if (!x.done || !y.done) note(`${what}: instance count differs`, short(path)); return n; }
      if (what === 'B') nInst++;
      if (!isDeepStrictEqual(x.value, y.value)) { n++;
        note(`${what}: instance differs`, `${short(path)} #${x.value.id}`); }
    }
  }

  for (const path of corpusFiles(argv[0])) {
    files++;
    const a = parseStep(fs.readFileSync(path));
    inBytes += a.bytes.length;

    let t = performance.now();
    const json = writeJson(fileDocument(a, () => skipped++));
    tWrite += performance.now() - t;
    jsonBytes += json.length;
    try {
      JSON.parse(decoder.decode(json));
    } catch (e) {
      note(`not standard JSON: ${errorKey(e)}`, `${short(path)}: ${(e as Error).message}`);
    }

    t = performance.now();
    const b = readJson(json);
    tRead += performance.now() - t;
    if (!isDeepStrictEqual(b.header, a.header)) note('B: header differs', short(path));
    if (!isDeepStrictEqual(b.data.map((d) => [d.name, d.schemas, d.instances.length]),
      a.dataSections.map((d) => [d.name, d.schemas, d.last - d.first]))) {
      // Instance counts differ by the malformed instances skipped, which the counts below report.
      if (!isDeepStrictEqual(b.data.map((d) => [d.name, d.schemas]),
        a.dataSections.map((d) => [d.name, d.schemas]))) note('B: DATA sections differ', short(path));
    }
    diffB += compare(a, b.data.flatMap((d) => d.instances), 'B', path);
    if (!isDeepStrictEqual(writeJson(b), json)) note('B: second JSON write not byte-identical', short(path));
    if (!isDeepStrictEqual(readJsonLines(writeJsonLines(fileDocument(a, () => {}))), b)) note(
      'NDJSON: loads to something other than B', short(path));

    const c = parseStep(writeStep(b));
    // (A diagnostic the original has too is the input's, carried through: tallied, not a failure.)
    const inA = new Set(a.diagnostics.map(diagnosticKey));
    for (const d of c.diagnostics) {
      if (d.severity !== 'info') note(`C: ${diagnosticKey(d)}`, `${short(path)}: ${d.message}`,
        !inA.has(diagnosticKey(d)));
    }
    if (!isDeepStrictEqual(c.header, a.header)) note('C: header differs', short(path));
    if (!isDeepStrictEqual(c.dataSections.map((d) => [d.name, d.schemas]),
      a.dataSections.map((d) => [d.name, d.schemas]))) note('C: DATA sections differ', short(path));
    diffC += compare(a, decoded(c), 'C', path);
  }
  const mb = (b: number) => (b / 1e6).toFixed(0);
  console.log(`${files} files, ${nInst} instances, ${mb(inBytes)} MB of Part 21, ${mb(jsonBytes)} MB of raw JSON; `
    + `${skipped} malformed instances skipped; A != B: ${diffB} instances, A != C: ${diffC} instances`);
  console.log(`decode+write JSON ${(tWrite / 1000).toFixed(1)} s `
    + `(${(jsonBytes / 1e6 / (tWrite / 1000)).toFixed(0)} MB/s `
    + `of JSON); read JSON ${(tRead / 1000).toFixed(1)} s (${(jsonBytes / 1e6 / (tRead / 1000)).toFixed(0)} MB/s)`);
  for (const [k, v] of [...problems].sort((a, b) => b[1].n - a[1].n)) console.log(String(v.n).padStart(7), k,
    ' e.g.', v.ex);
  console.log(`failures ${failures}`);
  if (failures) process.exitCode = 1;
}
