// Phase 1 step 3: round-trip every corpus file through the writer: parse (A) -> write -> parse (C), A == C.
// Also re-writes C (must be byte-identical), and checks the verbatim fast path (source bytes copied) the same way.
// A diagnostic of C's the original has too is the input's, tallied but not a failure; exit 1 on any failure.
// Usage: node corpus_checks/writer_corpus.ts [file-list.txt]
import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { fileDocument, parseStep, writeStep, type Instance, type StepFile } from '../packages/step-parser/src/index.ts';
import { corpusFiles, diagnosticKey, errorKey, shortName as short } from './corpus.ts';
import { hostLine } from '../scripts/host.ts';
import { logDefaults, type CheckLogs } from './log-args.ts';

/** What its logs were made with (log-args.ts): its defaults. */
export const logs: CheckLogs = {
  writer_corpus: { args: ['test_corpus/third_party.txt'] },
};

if (import.meta.main) {
  const argv = logDefaults(import.meta.filename, logs);
  console.log(await hostLine());

  const problems = new Map<string, { n: number; ex: string }>();
  // (Each tallied; failures those that aren't the input's own: what the run exits 1 on.)
  let failures = 0;
  const note = (k: string, ex: string, fails = true) => { if (fails) failures++;
    const p = problems.get(k); if (p) p.n++; else problems.set(k, { n: 1, ex }); };
  let files = 0, inBytes = 0, outBytes = 0, nInst = 0, tDecode = 0, tWrite = 0, skipped = 0, mismatched = 0;

  function* decoded(f: StepFile): Generator<Instance> {
    yield* f.instances(() => {});
  }

  for (const path of corpusFiles(argv[0])) {
    files++;
    const a = parseStep(fs.readFileSync(path));
    inBytes += a.bytes.length;
    let t = performance.now();
    let n = 0;
    for (const _ of decoded(a)) n++;
    tDecode += performance.now() - t;
    nInst += n;

    t = performance.now();
    let out: Uint8Array;
    try {
      out = writeStep(fileDocument(a, () => skipped++));
    } catch (e) {
      note(`write error: ${errorKey(e)}`, `${short(path)}: ${(e as Error).message}`);
      continue;
    }
    tWrite += performance.now() - t;
    outBytes += out.length;
    for (let i = 0; i < out.length; i++) if (out[i]! > 0x7e || (out[i]! < 0x20 && out[i] !== 0x0a)) {
      note('non-ASCII output byte', short(path)); break; }

    const c = parseStep(out);
    // (A diagnostic the original has too is the input's, carried through: tallied, not a failure.)
    const inA = new Set(a.diagnostics.map(diagnosticKey));
    for (const d of c.diagnostics) {
      if (d.severity !== 'info') note(`rewritten file: ${diagnosticKey(d)}`, `${short(path)}: ${d.message}`,
        !inA.has(diagnosticKey(d)));
    }
    if (!isDeepStrictEqual(c.header, a.header)) note('header differs', short(path));
    if (!isDeepStrictEqual(c.dataSections.map((d) => [d.name, d.schemas]),
      a.dataSections.map((d) => [d.name, d.schemas]))) note('DATA sections differ', short(path));
    const ia = decoded(a), ic = decoded(c);
    for (;;) {
      const x = ia.next(), y = ic.next();
      if (x.done || y.done) { if (!x.done || !y.done) note('instance count differs', short(path)); break; }
      if (!isDeepStrictEqual(x.value, y.value)) { mismatched++;
        note('instance differs', `${short(path)} #${x.value.id}`); }
    }
    if (!isDeepStrictEqual(writeStep(fileDocument(c)), out)) note('second write not byte-identical', short(path));

    // Fast path: every instance copied verbatim from the source.
    const fast = parseStep(writeStep(
      { header: a.header, data: [{ instances: Array.from({ length: a.count }, (_, p) => a.sourceBytesAt(p)) }] }));
    const fa = decoded(a), ff = decoded(fast);
    for (;;) {
      const x = fa.next(), y = ff.next();
      if (x.done || y.done) { if (!x.done || !y.done) note('fast path: instance count differs', short(path)); break; }
      if (!isDeepStrictEqual(x.value, y.value)) note('fast path: instance differs', `${short(path)} #${x.value.id}`);
    }
  }
  const mb = (b: number) => (b / 1e6).toFixed(0);
  console.log(`${files} files, ${nInst} instances, ${mb(inBytes)} MB in, ${mb(outBytes)} MB written; ${skipped} `
    + `malformed instances skipped; ${mismatched} instances differ`);
  console.log(`decode ${(tDecode / 1000).toFixed(1)} s; decode+write ${(tWrite / 1000).toFixed(1)} s -> write alone ~ `
    + `${(outBytes / 1e6 / ((tWrite - tDecode) / 1000)).toFixed(0)} MB/s of output`);
  for (const [k, v] of [...problems].sort((a, b) => b[1].n - a[1].n)) console.log(String(v.n).padStart(7), k,
    ' e.g.', v.ex);
  console.log(`failures ${failures}`);
  if (failures) process.exitCode = 1;
}
