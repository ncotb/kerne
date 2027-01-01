// An optree's imports (import-op.ts) made into fragments, and run: a fragment is a small scene of its own, what one
// import made of its source under its options (what is taken, healing's, the importers', edge detection's), kept
// under its key (fragmentKey) so running the import again, or a copy of it, is a graft of it. Its node ids are the
// import's numbers (`a1.57` is node 57): an import made again carries the earlier fragment's numbers over to the nodes
// that match (carryIds), so names that later operations hold keep naming the same things.

import { HEAL_FIXES } from '@ncotb/cad-heal/options';
import { coded, type Diagnostic, floatPositions, hasCode, keepDefinitions, type PoolErrorCode, type Scene,
  sceneNodes, segmentsOf } from '@ncotb/cad-scene';
import { importModel, type ModelInput, withImportChoices } from '@ncotb/importers';
import { graftRunner, isProblem, leaves, type Operation, type Optree, problem, type Problem,
  type Runner } from '@ncotb/kerne-optree';
import type { KernePoolBase } from '@ncotb/kerne-workers';
import { type ImportProgress } from '@ncotb/step-import';
import { decodeImport, fragmentKey, FRAGMENT_VERSIONS, type FragmentVersions, type ImportParams,
  type Take } from './import-op.ts';
import { chainEdges } from './edge-chains.ts';
import { findEdgeSegments } from './edges.ts';
import { healIn, needsEdges, type ModelEvent } from './model-load.ts';
import { OpenError } from './open-error.ts';
import type { PartStore } from './part-store.ts';
import { subtreeOf } from './subtree.ts';

/**
 * What is taken of an imported scene, in place: everything; a subtree (its source path, as Open File Subtree names
 * it: undefined where there's none); its parts only, or its parts and components, placed nowhere; or the definitions
 * named (parts and components by their own names, exactly, every one so named) with what they place, placed nowhere,
 * with a warning naming the names nothing has.
 */
export function takeOf(scene: Scene, take: Take): Scene | undefined {
  if (take.kind === 'all') return scene;
  if (take.kind === 'subtree') return subtreeOf(scene, take.path);
  scene.roots = [];
  scene.rootParts = [];
  scene.overrides = [];
  delete scene.bounds;
  const nc = scene.components.length, np = scene.parts.length;
  if (take.kind === 'parts') {
    keepDefinitions(scene, { components: new Uint8Array(nc), parts: new Uint8Array(np).fill(1) });
    return scene;
  }
  if (take.kind === 'definitions') return scene;
  // Named: each definition so named, then what kept components place (a stack, each component once).
  const names = new Set(take.names), found = new Set<string>();
  const comps = new Uint8Array(nc), parts = new Uint8Array(np), stack: number[] = [];
  scene.parts.forEach((p, i) => {
    if (names.has(p.name)) parts[i] = 1, found.add(p.name);
  });
  scene.components.forEach((c, i) => {
    if (names.has(c.name)) comps[i] = 1, found.add(c.name), stack.push(i);
  });
  while (stack.length) {
    const c = scene.components[stack.pop()!]!;
    for (const r of c.parts) if (r.part >= 0 && r.part < np) parts[r.part] = 1;
    for (const o of c.children) {
      if (o.component >= 0 && o.component < nc && !comps[o.component]) comps[o.component] = 1, stack.push(o.component);
    }
  }
  keepDefinitions(scene, { components: comps, parts });
  const missing = take.names.filter((n, i) => !found.has(n) && take.names.indexOf(n) === i);
  if (missing.length) scene.diagnostics.push(coded('warning', 'import.namesUnmatched', { names: missing }));
  return scene;
}

/** A node's keys for carryIds: by its first source, and by its path. */
interface NodeKeys { id: number; source?: string; path: string }

/**
 * Each node of a scene (sceneNodes' order) with its keys: its kind with its first source's format and id; and its
 * path, a definition's its kind and its name's segment among its table's (segmentsOf: the k-th of a name `name:k`), a
 * placement's its parent definition's path (none at the top) with its segment among its siblings (named by its own
 * name, else its target's; children before part references, at the top root parts before roots).
 */
function nodeKeys(s: Scene, count: { work: number }): NodeKeys[] {
  const out: NodeKeys[] = [];
  const src = (kind: string, n: { sources?: { format: string; id: number }[] }) => {
    const f = n.sources?.[0];
    return f ? `${kind}\u0000${f.format}\u0000${f.id}` : undefined;
  };
  const defs = (kind: string, rows: { name?: string }[]) => segmentsOf(rows.map((r) => r.name ?? ''))
    .map((seg) => `${kind}\u0000${seg}`);
  const mPaths = defs('material', s.materials), lPaths = defs('layer', s.layers), pPaths = defs('part', s.parts);
  const cPaths = defs('component', s.components);
  const placements = (parent: string, children: typeof s.roots, refs: readonly { name?: string; part: number }[],
    childrenFirst: boolean) => {
    const childNames = children.map((o) => o.name ?? s.components[o.component]?.name ?? '');
    const refNames = refs.map((r) => r.name ?? s.parts[r.part]?.name ?? '');
    const segs = segmentsOf(childrenFirst ? childNames.concat(refNames) : refNames.concat(childNames));
    const c = childrenFirst ? 0 : refNames.length, r = childrenFirst ? childNames.length : 0;
    return { child: (k: number) => `${parent}/o\u0000${segs[c + k]}`,
      ref: (k: number) => `${parent}/r\u0000${segs[r + k]}` };
  };
  s.materials.forEach((m, i) => out.push({ id: m.id!, ...opt(src('material', m)), path: mPaths[i]! }));
  s.layers.forEach((l, i) => out.push({ id: l.id!, path: lPaths[i]! }));
  s.parts.forEach((p, i) => out.push({ id: p.id!, ...opt(src('part', p)), path: pPaths[i]! }));
  s.components.forEach((c, i) => {
    out.push({ id: c.id!, ...opt(src('component', c)), path: cPaths[i]! });
    const at = placements(cPaths[i]!, c.children, c.parts, true);
    c.parts.forEach((r, k) => out.push({ id: r.id!, path: at.ref(k) }));
    c.children.forEach((o, k) => out.push({ id: o.id!, ...opt(src('occurrence', o)), path: at.child(k) }));
  });
  const top = placements('', s.roots, s.rootParts ?? [], false);
  s.roots.forEach((o, k) => out.push({ id: o.id!, ...opt(src('occurrence', o)), path: top.child(k) }));
  (s.rootParts ?? []).forEach((r, k) => out.push({ id: r.id!, path: top.ref(k) }));
  count.work += out.length;
  return out;
}
const opt = (source: string | undefined) => (source === undefined ? {} : { source });

/** What carryIds did: how many nodes took an earlier id, how many a fresh one; `work` the steps taken. */
export interface Carried {
  /** Nodes given an earlier fragment's id. */
  carried: number;
  /** Nodes given a fresh id. */
  fresh: number;
  /** Keys compared and nodes visited: what a test of its growth counts. */
  work: number;
}

/**
 * Gives a fragment made again (`next`, its ids as its import gave them) the ids of the earlier fragment's nodes it
 * matches: by source first (a node's kind and its first source's format and id), then by path (nodeKeys), each
 * earlier id taken once; where several of `next`'s nodes share a key, they take that key's earlier ids in order (in
 * sceneNodes' order), the rest falling through to the path. The others get fresh ids from the earlier fragment's
 * counter, so a number once given (even to a node dropped since) never goes to another. By sorted keys, not a search
 * per node.
 */
export function carryIds(next: Scene, earlier: Scene): Carried {
  const count = { work: 0 };
  const was = nodeKeys(earlier, count), now = nodeKeys(next, count);
  // (By index into `was`, not a Set of ids: a scene's nodes may pass a Set's 2^24.)
  const taken = new Uint8Array(was.length);
  const give = new Float64Array(now.length);
  // One pass per kind of key: earlier's entries sorted by key (stable: ties in sceneNodes' order), then each of
  // next's nodes still unmatched, sorted the same, walked beside them.
  const pass = (pick: (k: NodeKeys) => string | undefined) => {
    const a = was.flatMap((k, i) => (pick(k) !== undefined && !taken[i] ? [i] : []))
      .sort((x, y) => cmp(pick(was[x]!)!, pick(was[y]!)!));
    const b = now.flatMap((k, i) => (pick(k) !== undefined && !give[i] ? [i] : []))
      .sort((x, y) => cmp(pick(now[x]!)!, pick(now[y]!)!));
    count.work += a.length + b.length;
    let i = 0;
    for (let j = 0; j < b.length;) {
      const key = pick(now[b[j]!]!)!;
      while (i < a.length && cmp(pick(was[a[i]!]!)!, key) < 0) i++, count.work++;
      // Next's nodes of this key against earlier's, in order.
      let k = i;
      while (j < b.length && pick(now[b[j]!]!) === key) {
        count.work++;
        while (k < a.length && pick(was[a[k]!]!) === key && taken[a[k]!]) k++, count.work++;
        if (k < a.length && pick(was[a[k]!]!) === key) {
          give[b[j]!] = was[a[k]!]!.id;
          taken[a[k]!] = 1;
          k++;
        }
        j++;
      }
    }
  };
  pass((k) => k.source);
  pass((k) => k.path);
  // Fresh ids above both counters.
  let fresh = Math.max(earlier.nextId ?? 1, 1);
  for (const k of was) if (k.id >= fresh) fresh = k.id + 1;
  let carried = 0, made = 0, at = 0;
  for (const { node } of sceneNodes(next)) {
    const id = give[at++]!;
    if (id) node.id = id, carried++;
    else node.id = fresh++, made++;
  }
  next.nextId = fresh;
  return { carried, fresh: made, work: count.work };
}
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Finds the edges of the file meshes of parts without a B-rep whose source gives none (needsEdges), as `p.edges`
 * says (none where it's off), and keeps them as the meshes' own: sharp edges and boundaries chained into polylines
 * (chainEdges: kinds `shared` and `free`, source null) in Mesh.edges and edgePositions, so selection, measures and
 * exporters see them as edges of the part. A mesh two parts share is found once. Returns the work chaining took.
 */
export function detectEdges(scene: Scene, p: Pick<ImportParams, 'edges'>): number {
  if (p.edges === 'off') return 0;
  const d = p.edges, scale = 1 / d.grid;
  let work = 0;
  for (const part of scene.parts) {
    // (A B-rep part's file meshes are judged against its model, which reads their edges as the model's: none found.)
    if (part.brep) continue;
    for (const m of part.meshesFromFile ?? []) {
      if (!needsEdges(m)) continue;
      const c = chainEdges(findEdgeSegments(floatPositions(m), m.indices, d.angle, scale), scale);
      m.edgePositions = c.edgePositions;
      m.edges = c.edges;
      work += c.work;
    }
  }
  return work;
}

/** An import's fragment: its scene, its parts' geometry the part store's, and each part's key there. */
export interface Fragment {
  /** What the import made. */
  scene: Scene;
  /** The store key of each part's geometry, by part (PartStore.put's): what a file saves a part under. */
  partKeys: string[];
  /**
   * The parts (by index, sorted) whose healing failed for reasons that may pass (a time limit, a lost worker), their
   * models as imported and their heal.failed diagnostics in the scene: healRest heals them again on request.
   */
  unhealed: number[];
}

/** Why an import's fragment couldn't be made, of the kinds a caller tells apart. */
export type FragmentErrorCode =
  /** The import heals and its source has parts with B-reps, but no pool was given to heal them in. */
  | 'noPool'
  /**
   * Healing failed for the host's reasons, not the parts': a healing job that threw (healing says a part's problems
   * as diagnostics, so a throw is a module missing or a bug) or a worker refusing its build. `data` names the parts.
   */
  | 'healingFailed';

/** A FragmentError's data, by its code. */
export interface FragmentErrorData {
  /** (Nothing beside the code.) */
  noPool: Record<string, never>;
  /** The parts (by index) whose healing failed so, and the pool's codes for it, each once. */
  healingFailed: { parts: number[]; pool: PoolErrorCode[] };
}

/** An import's fragment that couldn't be made, of a known kind. */
export class FragmentError<C extends FragmentErrorCode = FragmentErrorCode> extends Error {
  /** Its kind. */
  readonly code: C;
  /** What it's about. */
  readonly data: FragmentErrorData[C];
  constructor(code: C, data: FragmentErrorData[C], message: string) {
    super(message);
    this.name = 'FragmentError';
    this.code = code;
    this.data = data;
  }
}


/** Where an import makes its fragment: the pool healing runs in, and what it's told. */
export interface FragmentOptions {
  /** The pool healing runs in: needed where the import heals and its source has B-reps. */
  pool?: HealPool;
  /** How many parts heal at once. */
  workers?: number;
  /** The part store its parts go into. */
  store: PartStore;
  /** The fragment of the same import made before, whose ids its matching nodes take (carryIds). */
  earlier?: Scene;
  /** Told the import's progress. */
  onProgress?: (p: ImportProgress) => void;
  /** Told the healing's events. */
  emit?: (e: ModelEvent) => void;
  /** Whether to stop: checked between phases, and by healing between parts; a fragment stopped is none. */
  cancelled?: () => boolean;
}

/** The pool healing runs in. */
type HealPool = Pick<KernePoolBase, 'run'>;

/** The pool's codes for a part's healing failing that are the host's, not the part's: no fragment is made. */
const HOST_FAILURES: readonly PoolErrorCode[] = ['jobFailed', 'buildRefused'];

/**
 * The scene's parts (`parts` only, where given) healed in the pool as the import asks, with healing's diagnostics
 * and the parts left unhealed for reasons that may pass (a time limit, a lost worker: the host's load or memory, the
 * part's size), sorted; undefined where `cancelled` stopped it.
 * @throws FragmentError (`healingFailed`) where healing failed for the host's reasons.
 */
async function healOf(scene: Scene, p: Pick<ImportParams, 'heal'>, o: FragmentOptions & { pool: HealPool },
  parts?: readonly number[]): Promise<{ diagnostics: Diagnostic[]; unhealed: number[] } | undefined> {
  const healFixes = Object.fromEntries(HEAL_FIXES.map((f) => [f, !p.heal.off.includes(f)])) as
    Record<(typeof HEAL_FIXES)[number], boolean>;
  const { diagnostics } = await healIn(scene, { heal: true, healFixes, healFit: p.heal.fit }, o.pool,
    Math.max(1, o.workers ?? 1), o.emit ?? (() => {}), o.cancelled ?? (() => false), undefined, parts);
  // (Healing stops between parts: those after it as imported.)
  if (o.cancelled?.()) return undefined;
  // (A part's own failure (a trap) is said and kept; one that may pass, said and listed; the host's leaves nothing.)
  const partOf = partsBySource(scene);
  const host: number[] = [], pool: PoolErrorCode[] = [], unhealed: number[] = [];
  for (const d of diagnostics) {
    if (!hasCode(d, 'heal.failed')) continue;
    const i = d.source ? partOf.get(sourceKey(d.source)) : undefined;
    const code = 'pool' in d.data ? d.data.pool : undefined;
    if (code && HOST_FAILURES.includes(code)) {
      if (i !== undefined) host.push(i);
      if (!pool.includes(code)) pool.push(code);
    } else if (i !== undefined && ('timeoutMs' in d.data || code === 'workerLost')) unhealed.push(i);
  }
  if (pool.length) {
    throw new FragmentError('healingFailed', { parts: host.sort((a, b) => a - b), pool },
      `healing failed for the host's reasons (${pool.join(', ')}) on ${host.length} parts`);
  }
  return { diagnostics, unhealed: unhealed.sort((a, b) => a - b) };
}

/** A source's key, for matching diagnostics to parts. */
const sourceKey = (s: { format: string; id: number }) => `${s.format}:${s.id}`;

/** Each part's index by its first source (diagnostics name a part by it). */
function partsBySource(scene: Scene): Map<string, number> {
  const out = new Map<string, number>();
  scene.parts.forEach((part, i) => {
    const s = part.sources[0];
    if (s) out.set(sourceKey(s), i);
  });
  return out;
}

/**
 * Makes an import's fragment from its source's bytes: read under its options, what it takes taken, healed (in the
 * pool) as it asks, edges found where the source has none, its ids carried over from `earlier`, its parts put in the
 * store (their geometry the store's). Its diagnostics are the scene's (importing's, healing's, taking's). Undefined
 * where `cancelled` stopped it: what a fragment's key says is all done, or there's none.
 * @throws OpenError (`noSubtree`) where the subtree it takes isn't in the source; FragmentError: `noPool` where it
 * heals B-reps and has no pool, `healingFailed` where healing failed for the host's reasons; whatever the importer
 * throws.
 */
export async function importFragment(input: ModelInput, p: ImportParams, o: FragmentOptions):
  Promise<Fragment | undefined> {
  const r = p.reading;
  const opts = withImportChoices({ dropDegenerate: r.dropDegenerate, repairNestedEdges: r.repairNestedEdges,
    creaseAngle: r.creaseAngle }, { step: { heal: { heal: false }, ...(r.encoding ? { encoding: r.encoding } : {}),
    ...(o.onProgress ? { onProgress: o.onProgress } : {}) } });
  const imported = await importModel(input, opts);
  const taken = takeOf(imported, p.take);
  if (!taken) throw new OpenError('noSubtree', `no node ${(p.take as { path: string }).path} in the file's tree`);
  const scene = taken;
  if (o.cancelled?.()) return undefined;
  // (Never a fragment left unhealed under a key that says healed; nor healing on this thread.)
  if (p.heal.on && !o.pool && scene.parts.some((part) => part.brep)) {
    throw new FragmentError('noPool', {}, 'an import that heals B-reps needs a pool to heal them in');
  }
  let unhealed: number[] = [];
  if (p.heal.on && o.pool) {
    const healed = await healOf(scene, p, o as FragmentOptions & { pool: HealPool });
    if (!healed) return undefined;
    unhealed = healed.unhealed;
    for (const d of healed.diagnostics) scene.diagnostics.push(d);
  }
  detectEdges(scene, p);
  if (o.earlier) carryIds(scene, o.earlier);
  const partKeys: string[] = [];
  for (let i = 0; i < scene.parts.length; i++) {
    const { part, key } = await o.store.put(scene.parts[i]!);
    scene.parts[i] = part;
    partKeys.push(key);
  }
  return { scene, partKeys, unhealed };
}

/**
 * The fragment with its unhealed parts healed again in the pool, as the import asks: those healed now put in the
 * store (their keys the new geometry's), dropped from `unhealed`, their heal.failed diagnostics replaced by this
 * run's; ids and the other parts as they were. A new fragment, for the caller to keep under the same key; the one
 * given is left as it is. Undefined where `cancelled` stopped it. Its `unhealed` those still left.
 * @throws FragmentError (`healingFailed`) where healing failed for the host's reasons.
 */
export async function healRest(fragment: Fragment, p: Pick<ImportParams, 'heal'>,
  o: Omit<FragmentOptions, 'earlier' | 'onProgress'> & { pool: HealPool }): Promise<Fragment | undefined> {
  if (!fragment.unhealed.length || !p.heal.on) return fragment;
  const todo = fragment.unhealed;
  // (Their B-reps copied: healing sets a model on its part's B-rep, and the stored one is shared.)
  const parts = fragment.scene.parts.map((part, i) => (todo.includes(i) && part.brep
    ? { ...part, brep: { ...part.brep } } : part));
  const scene: Scene = { ...fragment.scene, parts, diagnostics: [...fragment.scene.diagnostics] };
  const healed = await healOf(scene, p, o, todo);
  if (!healed) return undefined;
  const again = new Set(todo.map((i) => scene.parts[i]!.sources[0]).filter((x) => x !== undefined).map(sourceKey));
  scene.diagnostics = scene.diagnostics.filter((d) => !(hasCode(d, 'heal.failed') && d.source
    && again.has(sourceKey(d.source))));
  for (const d of healed.diagnostics) scene.diagnostics.push(d);
  const partKeys = [...fragment.partKeys];
  for (const i of todo) {
    if (healed.unhealed.includes(i)) {
      scene.parts[i] = fragment.scene.parts[i]!;
      continue;
    }
    const { part, key } = await o.store.put(scene.parts[i]!);
    scene.parts[i] = part;
    partKeys[i] = key;
  }
  return { scene, partKeys, unhealed: healed.unhealed };
}

/** The fragments at hand, by their keys. */
export class Fragments {
  private byKey = new Map<string, Fragment>();
  /** Each import's last fragment, by its operation id: the earlier one carryIds reads when it's made again. */
  private byOperation = new Map<string, Fragment>();

  /** The fragment of a key. */
  get(key: string): Fragment | undefined {
    return this.byKey.get(key);
  }

  /** Keeps a fragment under its key, as `operation`'s latest. */
  set(key: string, fragment: Fragment, operation?: string): void {
    this.byKey.set(key, fragment);
    if (operation !== undefined) this.byOperation.set(operation, fragment);
  }

  /**
   * Puts `fragment` in the stead of the one held under `key` (healRest's, say): under its key, and as the latest of
   * every operation whose latest that one was.
   */
  replace(key: string, fragment: Fragment): void {
    const was = this.byKey.get(key);
    this.byKey.set(key, fragment);
    if (was) for (const [op, f] of this.byOperation) if (f === was) this.byOperation.set(op, fragment);
  }

  /** The latest fragment made for an operation. */
  latest(operation: string): Fragment | undefined {
    return this.byOperation.get(operation);
  }

  /** The keys at hand. */
  keys(): IterableIterator<string> {
    return this.byKey.keys();
  }
}

/** Each import's key, or its problem where its line isn't an import's; computed once per run. */
async function keysOf(ops: readonly Operation[], version: number, versions: FragmentVersions):
  Promise<Map<string, { params: ImportParams; key: string } | Problem>> {
  const out = new Map<string, { params: ImportParams; key: string } | Problem>();
  for (const op of ops) {
    const p = decodeImport(op, version);
    out.set(op.id, isProblem(p) ? p : { params: p, key: await fragmentKey(p, versions) });
  }
  return out;
}

/**
 * The optree's imports' keys, for importRunner: each running import's (above the bar, not suppressed), its id to
 * its parameters and fragment key, or to the problem its line has. Async (SHA-256), so done before a run.
 */
export async function importKeys(tree: Optree, versions: FragmentVersions = FRAGMENT_VERSIONS):
  Promise<Map<string, { params: ImportParams; key: string } | Problem>> {
  return keysOf(leaves(tree.nodes).filter((l) => l.operation.type === 'import' && l.runs).map((l) => l.operation),
    tree.version, versions);
}

/**
 * The runner of `import` for an executor: a graft of the import's fragment, its key from `keys` (importKeys'), or
 * `optree.notReady` (`notImported`) where none is at hand; a failed import (`failed` in `failures`) or one whose source
 * can't be opened (`noSource`) says so.
 */
export function importRunner(fragments: Pick<Fragments, 'get'>,
  keys: ReadonlyMap<string, { params: ImportParams; key: string } | Problem>,
  failures: ReadonlyMap<string, { why: 'noSource' | 'failed'; diagnostics: Diagnostic[] }> = new Map()): Runner {
  const inner = graftRunner((op) => {
    const k = keys.get(op.id);
    if (!k) return problem('optree.notReady', { operation: op.id, type: op.type, why: 'notImported' });
    if (isProblem(k)) return k;
    const f = fragments.get(k.key);
    if (!f) {
      const why = failures.get(op.id)?.why ?? 'notImported';
      return problem('optree.notReady', { operation: op.id, type: op.type, why });
    }
    return { fragment: f.scene, under: k.params.under, placement: k.params.placement };
  });
  return (op, context) => {
    const failed = failures.get(op.id);
    if (failed) for (const d of failed.diagnostics) context.diagnostics.push(d);
    return inner(op, context);
  };
}

/** What prepareImports made of each import it ran, by its operation id. */
export type Prepared = Map<string, { why: 'noSource' | 'failed'; diagnostics: Diagnostic[] }>;

/**
 * Makes the fragments an optree's enabled imports need and `fragments` hasn't, one at a time in the tree's order: its
 * source opened by `open` (undefined: it can't be, `noSource`), imported (importFragment, the import's latest fragment
 * its `earlier`), kept under its key; stops, keeping nothing of the import at hand, once `cancelled` says so. Returns
 * the imports that couldn't be made, for importRunner (a throw while importing, `failed`, with `onError`'s
 * diagnostics: the error's kind, FragmentError's or another's, is the caller's to tell).
 */
export async function prepareImports(tree: Optree, fragments: Fragments,
  keys: ReadonlyMap<string, { params: ImportParams; key: string } | Problem>,
  open: (p: ImportParams) => Promise<ModelInput | undefined>, o: Omit<FragmentOptions, 'earlier'>,
  onError?: (operation: string, error: unknown) => Diagnostic[]): Promise<Prepared> {
  const out: Prepared = new Map();
  for (const { operation: op, runs } of leaves(tree.nodes)) {
    if (op.type !== 'import' || !runs) continue;
    const k = keys.get(op.id);
    if (!k || isProblem(k) || fragments.get(k.key)) continue;
    if (o.cancelled?.()) break;
    const input = await open(k.params);
    if (!input) {
      out.set(op.id, { why: 'noSource', diagnostics: [] });
      continue;
    }
    try {
      const earlier = fragments.latest(op.id)?.scene;
      const f = await importFragment(input, k.params, { ...o, ...(earlier ? { earlier } : {}) });
      // (Stopped: nothing kept, nothing said; made when prepared again.)
      if (!f) break;
      fragments.set(k.key, f, op.id);
    } catch (e) {
      out.set(op.id, { why: 'failed', diagnostics: onError?.(op.id, e) ?? [] });
    }
  }
  return out;
}

