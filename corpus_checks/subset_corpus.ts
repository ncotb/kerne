// Phase 2 step 2: build a subset for every shape representation the product structure reaches, as the importer will
// (its MAPPED_ITEMs left out, since what they map is placed separately), and check it: the subset parses without
// diagnostics (but step.textEncoding where the file's text needed an encoding: the subset is parsed in the file's),
// every instance in it equals the source's (the root minus its mapped items), and every reference it lacks is
// dangling in the source too. A subset's diagnostic the file has too is the input's, tallied but not a failure;
// exit 1 on any failure.
// Usage: node corpus_checks/subset_corpus.ts [file-list.txt]
import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { buildSubset, extractSemantics, listItems, makeList, openModel, parseStep, type Instance,
  type Value } from '../packages/step-parser/src/index.ts';
import { corpusFiles, diagnosticKey, errorKey, shortName as short } from './corpus.ts';
import { hostLine } from '../scripts/host.ts';
import { logDefaults, type CheckLogs } from './log-args.ts';

/** What its logs were made with (log-args.ts): its defaults. */
export const logs: CheckLogs = {
  subset_corpus: { args: ['test_corpus/third_party.txt'] },
};

if (import.meta.main) {
  const argv = logDefaults(import.meta.filename, logs);
  console.log(await hostLine());

  const problems = new Map<string, { n: number; ex: string }>();
  // (Each tallied; failures those that aren't the input's own: what the run exits 1 on.)
  let failures = 0;
  const note = (k: string, ex: string, fails = true) => { if (fails) failures++;
    const p = problems.get(k); if (p) p.n++; else problems.set(k, { n: 1, ex }); };
  let files = 0, subsets = 0, instances = 0, bytes = 0, time = 0, withExclusions = 0;

  // The root as the subset should have it: references to excluded ids removed from its lists.
  function strip(inst: Instance, ids: Set<number>): Instance {
    const f = (v: Value): Value => {
      if (v.k === 'list' || v.k === 'refs') {
        return makeList(listItems(v).filter((e) => !(e.k === 'ref' && ids.has(e.v))).map(f));
      }
      return v.k === 'typed' ? { ...v, v: f(v.v) } : v;
    };
    return 'parts' in inst ? { id: inst.id, parts: inst.parts.map((r) => ({ type: r.type, attrs: r.attrs.map(f) })) }
      : { id: inst.id, type: inst.type, attrs: inst.attrs.map(f) };
  }

  for (const path of corpusFiles(argv[0])) {
    files++;
    const name = short(path);
    const file = parseStep(fs.readFileSync(path));
    const inFile = new Set(file.diagnostics.map(diagnosticKey));
    const model = await openModel(file);
    const sem = extractSemantics(model);
    for (const rep of sem.structure.representations.values()) {
      const root = model.resolve(rep.id);
      const exclude = new Set(rep.related.filter((x) => x.via === 'mapped-item').map((x) => model.resolve(x.source)));
      // Mapped items that place occurrences are also among the items; leave out every mapped item in the root.
      for (const id of rep.items) { const q = model.resolve(id);
        if (model.isInstanceOf(q, 'MAPPED_ITEM')) exclude.add(q); }
      if (exclude.size) withExclusions++;
      const t = performance.now();
      let sub;
      try {
        sub = buildSubset(file, [root], { exclude });
      } catch (e) {
        note(`build failed: ${errorKey(e)}`, `${name} #${rep.id}: ${(e as Error).message}`);
        continue;
      }
      time += performance.now() - t;
      subsets++;
      bytes += sub.bytes.length;
      instances += sub.positions.length;
      // (In the file's own encoding: a subset is a piece of it, and a guess from the piece's few strings can differ.
      // Given, the parser says so in a step.textEncoding warning, as it does for a file that needed a guess.)
      const parsed = parseStep(sub.bytes, file.textEncoding ? { encoding: file.textEncoding.encoding } : {});
      // (Not failures: step.textEncoding where the file needed an encoding (the subset parsed in it), and what the
      // file itself has, a subset carrying the input's own defect.)
      for (const d of parsed.diagnostics) {
        note(`subset diagnostic: ${diagnosticKey(d)}`, `${name} #${rep.id}: ${d.message}`,
          !(d.code === 'step.textEncoding' && file.textEncoding) && !inFile.has(diagnosticKey(d)));
      }
      const excludedIds = new Set([...exclude].map((p) => file.index.ids[p]!));
      let k = 0;
      for (const inst of parsed.instances(
        (_, e) => note(`subset instance malformed: ${errorKey(e)}`, `${name} #${rep.id}: ${e.message}`))) {
        const p = sub.positions[k++]!;
        const source = file.instanceAt(p);
        const expected = p === root ? strip(source, excludedIds) : source;
        if (!isDeepStrictEqual(inst, expected)) note('subset instance differs from the source',
          `${name} #${rep.id} -> #${inst.id}`);
      }
      if (k !== sub.positions.length) note('subset instance count differs', `${name} #${rep.id}`);
      for (const id of sub.missing) {
        if (model.resolve(id) >= 0) note(
          'missing reference that the source resolves (needed by an excluded mapped item\'s neighbour)',
          `${name} #${rep.id} -> #${id}`);
      }
    }
  }
  console.log(`${files} files, ${subsets} subsets (${withExclusions} with mapped items left out), `
    + `${instances} instances, ${(bytes / 1e6).toFixed(1)} MB; building took ${(time / 1000).toFixed(1)} s`);
  for (const [k, v] of [...problems].sort((a, b) => b[1].n - a[1].n)) console.log(String(v.n).padStart(7), k,
    ' e.g.', v.ex);
  console.log(`failures ${failures}`);
  if (failures) process.exitCode = 1;
}
