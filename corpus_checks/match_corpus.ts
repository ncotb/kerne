// The node matcher (kerne-pipeline's carryIds, match.ts) over pairs of revisions. Three parts, each file imported
// once without healing, its parts' geometry keys the part store's:
// - pairs with no ground truth, counted only: the same model exported by several systems (the corpus's families
//   `trjN_<model>-<system>-<ap>.stp` and the `as1` ones, pairs within a family), each tier's matches, fresh, lost and
//   lost with candidates;
// - each file of those families and each demo model against itself as if from other bytes (no source tier): every
//   node must take its own id or none, and how many take none (ties no tier tells apart) is reported;
// - revisions made here of each demo model (test_corpus/demos.txt) with the truth known: a part removed, one added, a
//   placement moved, a definition renamed, siblings reordered, a part's geometry changed (its key), a part reference
//   moved to another parent, and all of them together. There no node may take an earlier id that isn't its own (a
//   wrong match: the check fails on one), and the rest is recall by tier, lost and tied.
// PLANT=wrong swaps two matched nodes' ids in every revision: each must be seen as wrong matches.
// Usage: node --max-old-space-size=8192 corpus_checks/match_corpus.ts [family list] [max MB] [demo list]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { identity, type Part, type Scene, sceneNodes } from '../packages/cad-scene/src/index.ts';
import { importStep } from '../packages/step-import/src/index.ts';
import { carryIds, type Fragment, PartStore, TIERS } from '../packages/kerne-pipeline/src/index.ts';
import { checkHeader, corpusFiles, plantVerdict, shortName } from './corpus.ts';

/** A file's model in a family (its name without the system and schema), where it's in one of the families taken. */
export function familyOf(file: string): string | undefined {
  const m = /^(.+)-[a-z]{2}(?:-\d+)?\.stp$/i.exec(path.basename(file));
  return m && /(^|_)as1$|^trj\d+_/i.test(m[1]!) ? m[1] : undefined;
}

/** A scene as the matcher reads it: its structure, its parts without geometry; and its parts' geometry keys. */
interface Model { scene: Scene; keys: string[] }

/** A file's model: imported without healing, each part's geometry key from a store of its own. */
async function modelOf(file: string): Promise<Model> {
  let bytes = new Uint8Array(fs.readFileSync(file));
  if (/\.stpZ$/i.test(file)) bytes = new Uint8Array(zlib.gunzipSync(bytes));
  const { scene } = await importStep(bytes, { heal: { heal: false } });
  const store = new PartStore(), keys: string[] = [];
  for (const p of scene.parts) keys.push((await store.put(p)).key);
  const lite: Scene = { ...scene, parts: scene.parts.map((p): Part => ({ id: p.id, name: p.name, sources: p.sources,
    properties: {}, origin: [0, 0, 0], ...(p.persistentId !== undefined ? { persistentId: p.persistentId } : {}) })),
  overrides: [], diagnostics: [], properties: {} };
  return { scene: structuredClone(lite), keys };
}

const fragment = (m: Model): Fragment => ({ scene: m.scene, partKeys: m.keys, unhealed: [] });

/** Each node's id (sceneNodes' order), then every node renumbered far above, as an import numbers afresh. */
function truthAndRenumber(s: Scene): Float64Array {
  const truth: number[] = [];
  for (const { node } of sceneNodes(s)) truth.push(node.id ?? 0);
  let k = 0;
  for (const { node } of sceneNodes(s)) node.id = 1e9 + k++;
  return Float64Array.from(truth);
}

/** What one match gave against the truth. */
interface Tally { nodes: number; own: number; byTier: number[]; wrong: number; lost: number; tied: number;
  missed: number; ended: number }
const tally = (): Tally => ({ nodes: 0, own: 0, byTier: TIERS.map(() => 0), wrong: 0, lost: 0, tied: 0, missed: 0,
  ended: 0 });
const addTo = (t: Tally, u: Tally) => {
  t.nodes += u.nodes; t.own += u.own; t.wrong += u.wrong; t.lost += u.lost; t.tied += u.tied; t.missed += u.missed;
  t.ended += u.ended;
  u.byTier.forEach((n, i) => { t.byTier[i]! += n; });
};

/**
 * `now` (a revision of `was`, its nodes' own earlier ids in `truth`, 0 for a new one) matched against `was`: each
 * node given an earlier id counted by tier, right or wrong; a node with an own id given none missed.
 */
function judge(was: Model, now: Model, truth: Float64Array | undefined, plant: string | undefined): Tally {
  const r = carryIds(now.scene, fragment(was), false, now.keys);
  const earlierNext = was.scene.nextId ?? Infinity;
  const ids = [...sceneNodes(now.scene)].map((n) => n.node.id!);
  if (plant === 'wrong') {
    const matched = ids.flatMap((id, k) => (id < earlierNext ? [k] : []));
    if (matched.length >= 2) [ids[matched[0]!], ids[matched[1]!]] = [ids[matched[1]!]!, ids[matched[0]!]!];
  }
  // (Each tier's ids are sorted: a node's tier by a binary search, no map per node.)
  const tierOf = (id: number) => {
    for (const c of r.ledger.carried) {
      let lo = 0, hi = c.numbers.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (c.numbers[mid]! < id) lo = mid + 1;
        else hi = mid;
      }
      if (lo < c.numbers.length && c.numbers[lo] === id) return TIERS.indexOf(c.tier as typeof TIERS[number]);
    }
    return 0;
  };
  const t = tally();
  t.nodes = ids.length;
  t.lost = r.lost.length;
  t.ended = r.upwardEnded ? 1 : 0;
  const at = r.ledger.candidateAt;
  for (let k = 0; k + 1 < at.length; k++) if (at[k + 1]! > at[k]!) t.tied++;
  for (let k = 0; k < ids.length; k++) {
    const own = truth ? truth[k]! : 0, id = ids[k]!;
    if (own) t.own++;
    if (id >= earlierNext) { if (own) t.missed++; continue; }
    if (truth && id !== own) t.wrong++;
    else t.byTier[tierOf(id)]!++;
  }
  return t;
}

/** The part references of a scene: each with the list holding it. */
const refsOf = (s: Scene) => [...s.components.map((c) => c.parts), s.rootParts ?? []];

/** The edits a revision is made of, each on the model in place (deterministic; a no-op where it can't apply). */
const EDITS: Record<string, (m: Model) => void> = {
  'a part removed': (m) => {
    const s = m.scene, p = Math.floor(s.parts.length / 2);
    if (s.parts.length < 2) return;
    for (const list of refsOf(s)) {
      for (let i = list.length - 1; i >= 0; i--) if (list[i]!.part === p) list.splice(i, 1);
      for (const r of list) if (r.part > p) r.part--;
    }
    for (const l of s.layers) {
      l.parts = l.parts.filter((x) => x !== p).map((x) => (x > p ? x - 1 : x));
      l.faces = l.faces.filter((f) => f.part !== p).map((f) => (f.part > p ? { ...f, part: f.part - 1 } : f));
    }
    s.parts.splice(p, 1);
    m.keys.splice(p, 1);
  },
  'a part added': (m) => {
    const s = m.scene;
    s.parts.push({ name: 'added part', sources: [], properties: {}, origin: [0, 0, 0] });
    m.keys.push('added part key');
    const t = identity();
    t[12] = 123;
    (s.components[0]?.parts ?? (s.rootParts ??= [])).push({ part: s.parts.length - 1, transform: t });
  },
  'a placement moved': (m) => {
    const r = refsOf(m.scene).find((l) => l.length)?.[0];
    const o = m.scene.components.find((c) => c.children.length)?.children[0];
    const p = r ?? o;
    if (!p) return;
    p.transform = Float64Array.from(p.transform);
    p.transform[12]! += 1;
  },
  'a definition renamed': (m) => {
    const s = m.scene, c = s.components[Math.floor(s.components.length / 2)];
    if (c) c.name += ' renamed';
    else if (s.parts.length) s.parts[Math.floor(s.parts.length / 2)]!.name += ' renamed';
  },
  'siblings reordered': (m) => {
    let best = -1, most = 1;
    m.scene.components.forEach((c, i) => {
      if (c.parts.length + c.children.length > most) { most = c.parts.length + c.children.length; best = i; }
    });
    const c = m.scene.components[best];
    if (c) { c.parts.reverse(); c.children.reverse(); }
    else m.scene.rootParts?.reverse();
  },
  'a part\'s geometry changed': (m) => {
    if (m.keys.length) m.keys[Math.floor(m.keys.length / 2)] += ' changed';
  },
  'a part reference reparented': (m) => {
    const s = m.scene;
    const from = s.components.findIndex((c) => c.parts.length >= 2);
    if (from < 0) return;
    const r = s.components[from]!.parts.pop()!;
    const to = s.components.findIndex((_, i) => i !== from);
    (to >= 0 ? s.components[to]!.parts : (s.rootParts ??= [])).push(r);
  },
};

if (import.meta.main) {
  const argv = process.argv.slice(2);
  console.log(await checkHeader(undefined, { runner: false }));
  const maxMB = Number(argv[1] ?? 1000), plant = process.env.PLANT;
  const fits = (f: string) => fs.statSync(f).size <= maxMB * 1e6;
  const families = new Map<string, string[]>();
  for (const f of corpusFiles(argv[0] ?? 'test_corpus/third_party.txt')) {
    const k = familyOf(f);
    if (k !== undefined && fits(f)) families.set(k, [...families.get(k) ?? [], f]);
  }
  for (const [k, fs2] of families) if (fs2.length < 2) families.delete(k);
  const demos = corpusFiles(argv[2] ?? 'test_corpus/demos.txt').filter(fits);
  const failed: string[] = [];
  const load = async (f: string) => {
    try {
      return await modelOf(f);
    } catch (e) {
      failed.push(`${shortName(f)}: ${(e as Error).name}`);
      return undefined;
    }
  };
  const line = (t: Tally, truth: boolean) => {
    const tiers = TIERS.slice(1).map((n, i) => `${n} ${t.byTier[i + 1]}`).join(', ');
    const judged = truth ? `; own ${t.own}, missed ${t.missed}, WRONG ${t.wrong}` : '';
    const ended = t.ended ? `; upward pass ended at its budget ${t.ended}x` : '';
    return `${t.nodes} nodes: ${tiers}; lost ${t.lost} (tied ${t.tied})${ended}${judged}`;
  };

  // Pairs across systems, and each file against itself.
  const self = tally();
  const selfFiles: string[] = [];
  console.log('\nPairs across systems (no ground truth: counted only)');
  for (const [family, files] of [...families].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    process.stderr.write(`${family}\n`);
    const models: { f: string; m: Model }[] = [];
    for (const f of files.sort()) {
      const m = await load(f);
      if (m) models.push({ f, m });
    }
    for (let a = 0; a < models.length; a++) {
      const s = structuredClone(models[a]!.m);
      const truth = truthAndRenumber(s.scene);
      addTo(self, judge(models[a]!.m, s, truth, undefined));
      selfFiles.push(shortName(models[a]!.f));
      for (let b = a + 1; b < models.length; b++) {
        const now = structuredClone(models[b]!.m);
        truthAndRenumber(now.scene);
        const t = judge(models[a]!.m, now, undefined, undefined);
        console.log(`  ${path.basename(models[a]!.f)} -> ${path.basename(models[b]!.f)}: ${line(t, false)}`);
      }
    }
  }

  // The demo models: against themselves, and their revisions.
  const byEdit = new Map<string, Tally>(), wrongAt: string[] = [];
  let revisions = 0, seen = 0;
  for (const f of demos) {
    process.stderr.write(`${shortName(f)}\n`);
    const was = await load(f);
    if (!was) continue;
    const s = structuredClone(was);
    addTo(self, judge(was, s, truthAndRenumber(s.scene), undefined));
    selfFiles.push(shortName(f));
    const kinds = [...Object.keys(EDITS).map((k) => [k]), [...Object.keys(EDITS)]];
    for (const edits of kinds) {
      const now = structuredClone(was);
      for (const e of edits) EDITS[e]!(now);
      const truth = truthAndRenumber(now.scene);
      const t = judge(was, now, truth, plant);
      const name = edits.length > 1 ? 'all of them together' : edits[0]!;
      const sum = byEdit.get(name) ?? tally();
      addTo(sum, t);
      byEdit.set(name, sum);
      revisions++;
      if (t.wrong) { seen++; if (wrongAt.length < 20) wrongAt.push(`${shortName(f)}, ${name}: ${t.wrong}`); }
    }
  }
  console.log(`\nEach file against itself, as from other bytes (${selfFiles.length} files): ${line(self, true)}`);
  console.log(`\nRevisions of the demo models (${demos.length} models, ${revisions} revisions; truth known)`);
  for (const [name, t] of byEdit) console.log(`  ${name}: ${line(t, true)}`);
  for (const w of wrongAt) console.log(`  wrong matches: ${w}`);
  if (failed.length) console.log(`\nFiles that failed to import: ${failed.join('; ')}`);
  if (plant) {
    console.log(`planted (${plant}): ${revisions} revisions, ${seen} seen`);
    plantVerdict(revisions, seen);
  } else if (self.wrong || seen) {
    process.stderr.write(`wrong matches: ${self.wrong} against themselves, in ${seen} revisions\n`);
    process.exitCode = 1;
  }
}
