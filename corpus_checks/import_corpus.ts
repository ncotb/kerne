// Phase 2 step 3: import every corpus file into the scene model; check each scene structurally (cad-scene's
// validate), check that it agrees with the semantic layer (a component per product, an occurrence per placed
// occurrence, every B-rep part's model valid by validateBrep's errors and holding something), and tally what the
// scenes hold. Imports with importStep's defaults, so its models are the healed ones (most of the time is healing).
// Several files at once (runner.ts), each child importing and healing in its own process; the log as from one process
// but for the time, the sum of the files' imports. Usage: node corpus_checks/import_corpus.ts [file-list.txt]
// [model checks: all | none, default all; anything else, such as the size a round passes every check, is all]
// Empty assemblies the import leaves out (import.emptyAssemblies: their count and ids) are accounted for in the
// products and occurrences compared, and a model whose only errors are brep.loopOpen at loops the import named
// loopNotChained is the file's, as are a representation without a length unit and a style by context the
// diagnostics name: tallied, marked not failures. Exit 1 on the rest ("failures") or a file that throws.
import fs from 'node:fs';
import { brepHasCode, rowCount, validateBrep } from '../packages/cad-brep/src/index.ts';
import { hasCode, instances, partInstances, sceneProblems } from '../packages/cad-scene/src/index.ts';
import { importStep } from '../packages/step-import/src/index.ts';
import { corpusFiles, diagnosticKey, shortName as short } from './corpus.ts';
import { addInto, type FileCheck, importProgress, runFiles } from './runner.ts';
import { hostLine } from '../scripts/host.ts';
import { buildsLine } from './run_as.ts';
import { logDefaults, type CheckLogs } from './log-args.ts';

/** What its logs were made with (log-args.ts): its defaults. */
export const logs: CheckLogs = {
  import_corpus: { args: ['test_corpus/third_party.txt'] },
};

/** A file's tallies, or the run's (addInto); `problems` each a count and its first example, in file order. */
const fresh = () => ({ t: { files: 0, components: 0, leafProducts: 0, rootParts: 0, parts: 0, partInstances: 0,
  hidden: 0, materials: 0, faceMaterialParts: 0, faceMaterials: 0, componentMaterials: 0, overrides: 0, layers: 0,
  external: 0, modelBytes: 0, time: 0 }, problems: new Map<string, { n: number; ex: string; fails: boolean }>() });
type Result = ReturnType<typeof fresh>;
let checkModels = true;

/** A file's result into the run's: the counts summed, each problem's first example kept. */
function merge(all: Result, r: Result): void {
  addInto(all.t, r.t);
  for (const [k, v] of r.problems) {
    const a = all.problems.get(k);
    if (a) a.n += v.n;
    else all.problems.set(k, { ...v });
  }
}

// (Meshes nothing: a child per thread but one, as memory allows; its children peak at about 1.5 GiB.)
export const check: FileCheck<undefined, Result> = {
  inProcess: true,
  childMemory: 2 * 2 ** 30,
  async setup({ args }) {
    checkModels = args[1] !== 'none';
  },
  async file(path, _job, ctx) {
    const R = fresh(), t = R.t;
    // (A failure unless `fails` is false: what the input has, accounted for, tallied only.)
    const note = (k: string, ex: string, n = 1, fails = true) => { const p = R.problems.get(k); if (p) p.n += n;
      else R.problems.set(k, { n, ex, fails }); };
    const name = short(path);
    const start = performance.now();
    const { scene, semantics } = await importStep(fs.readFileSync(path), importProgress(ctx));
    t.time += performance.now() - start;
    t.files++;
    for (const p of sceneProblems(scene)) note(`invalid scene: ${p.kind}`, `${name}: ${p.message}`);
    // Products: the components, and the leaf products placed as part references (each once, by its sources).
    // Occurrences: the components' children and their placed products (a root's placement is no NAUO).
    const placedProducts = [...scene.components.flatMap((c) => c.parts), ...scene.rootParts ?? []].flatMap((r) =>
      r.product ? [JSON.stringify(r.product.sources)] : []);
    const leafPlacements = scene.components.reduce((n, c) => n + c.parts.filter((r) => r.product).length, 0);
    t.leafProducts += new Set(placedProducts).size;
    t.rootParts += scene.rootParts?.length ?? 0;
    // (Empty assemblies left out, by import.emptyAssemblies's data: their products, and the occurrences placing
    // them, accounted for. Every child of an empty component is one, so an occurrence goes with its child.)
    const st = semantics.structure, emptyIds = new Set<number>();
    let empty = 0;
    for (const d of scene.diagnostics) {
      if (!hasCode(d, 'import.emptyAssemblies')) continue;
      empty += d.data.count;
      for (const id of d.data.ids) emptyIds.add(id);
    }
    const emptyPlaced = st.occurrences.filter((o) => emptyIds.has(st.products[o.child]!.id)).length;
    if (empty) {
      note('products left out as empty assemblies (import.emptyAssemblies; not failures)', name, empty, false);
      if (emptyPlaced) note('occurrences of them left out (not failures)', name, emptyPlaced, false);
    }
    if (scene.components.length + new Set(placedProducts).size + empty !== st.products.length) note(
      'components and placed products != products', name);
    const occurrences = scene.components.reduce((n, c) => n + c.children.length, 0) + leafPlacements;
    if (occurrences + emptyPlaced !== st.occurrences.length) note('occurrences != semantic occurrences', name);
    t.components += scene.components.length;
    t.parts += scene.parts.length;
    t.materials += scene.materials.length;
    t.overrides += scene.overrides.length;
    t.layers += scene.layers.length;
    t.external += scene.components.filter((c) => c.external).length;
    t.componentMaterials += scene.components.filter((c) => c.material !== undefined).length;
    for (const p of scene.parts) {
      if (p.faceMaterials?.length) { t.faceMaterialParts++; t.faceMaterials += p.faceMaterials.length; }
      if (p.brep && checkModels) {
        const m = p.brep.model;
        t.modelBytes += m.buffer.byteLength;
        if (!rowCount(m, 'item')) note('a model with no items', `${name} #${p.sources[0]?.id}`);
        // (A loop open where the import said its file's edges don't chain, import.brep loopNotChained: the file's.)
        const unchained = new Set(scene.diagnostics.flatMap((d) => d.source?.id === p.sources[0]?.id
          && hasCode(d, 'import.brep') && 'problem' in d.data && d.data.problem.kind === 'loopNotChained'
          ? d.data.ids : []));
        const errors = validateBrep(m).filter((x) => x.severity === 'error');
        const files = errors.filter((x) => brepHasCode(x, 'brep.loopOpen') && unchained.has(x.data.id)).length;
        if (errors.length > files) note('a model with errors (validateBrep)', `${name} #${p.sources[0]?.id}`);
        else if (files) note('a model whose only errors are loops its file leaves open (not failures)',
          `${name} #${p.sources[0]?.id}`, 1, false);
      }
      if (!p.origin.every(Number.isFinite)) note('non-finite origin', `${name} #${p.sources[0]?.id}`);
    }
    for (const pi of partInstances(scene)) { t.partInstances++; if (!pi.visible) t.hidden++; }
    if ([...instances(scene)].length === 0 && scene.components.length) note('no instances', name);
    // (The input's, tallied: a representation without a length unit, a style whose context isn't placements.)
    for (const d of scene.diagnostics) {
      if (d.code === 'import.noLengthUnit' || d.code === 'import.styleContext') {
        note(`diagnostic: ${diagnosticKey(d)} (not failures)`, `${name} #${d.source?.id}: ${d.message}`, 1, false);
      }
    }
    return R;
  },
};

if (import.meta.main) {
  const argv = logDefaults(import.meta.filename, logs);
  console.log(await hostLine());
  console.log(await buildsLine());
  checkModels = argv[1] !== 'none';
  const all = fresh();
  let failed = 0;
  await runFiles(import.meta.url, check, corpusFiles(argv[0]).map((f) => ({ path: f, job: undefined })),
    argv, (f, out) => {
      if ('error' in out) { failed++; process.stderr.write(`${short(f)}: failed: ${out.error}\n`); }
      else merge(all, out.result);
    });
  const { t, problems } = all;
  console.log(`${t.files} files imported in ${(t.time / 1000).toFixed(1)} s: ${t.components} components (and `
    + `${t.leafProducts} leaf products placed as parts, ${t.rootParts} root parts), ${t.parts} `
    + `parts, ${t.partInstances} part instances (${t.hidden} hidden)`);
  console.log(`${t.materials} materials; ${t.componentMaterials} component materials; ${t.faceMaterialParts} parts `
    + `with per-face materials (${t.faceMaterials} faces); ${t.overrides} instance overrides; ${t.layers} layers; `
    + `${t.external} external components`);
  if (checkModels) console.log(`models: ${(t.modelBytes / 1e6).toFixed(1)} MB`);
  for (const [k, v] of [...problems].sort((a, b) => b[1].n - a[1].n)) console.log(String(v.n).padStart(7), k,
    ' e.g.', v.ex);
  let failures = 0;
  for (const v of problems.values()) if (v.fails) failures += v.n;
  console.log(`failures ${failures}`);
  if (failures || failed) process.exitCode = 1;
}
