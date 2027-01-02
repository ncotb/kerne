// The executor: an optree run into a scene. Operations replay over the scene's structure through cad-scene's editor;
// geometry is never copied (a checkpoint's parts share it). A run keeps checkpoints (copies of the structure with the
// names made so far), and the next run starts from the last one whose operations are still the tree's first ones: so
// moving the rollback bar or changing a late operation replays little. An operation that can't run is marked failed
// with its problem and the ones after it run on. What an operation type does is its runner's; `import`, whose work is
// the importers', is given by the caller (graftRunner for one whose fragments are at hand).

import { copyStructure, type Diagnostic, type EditProblem, type EditResult, giveSceneIds, type Part, type Scene,
  type SceneEditor, sceneEditor } from '@ncotb/cad-scene';
import { type Anchor, anchorMaker, anchorsOf } from './anchors.ts';
import { problem, type Problem, type Unresolved } from './codes.ts';
import { decode, type OperationParams, type OperationType, type Under } from './operations.ts';
import { matrixOf, type Placement, stretchMatrix } from './placement.ts';
import { leaves, printRef, type Ref, refsIn } from './refs.ts';
import { type Made, Names } from './names.ts';
import { printStatement } from './syntax.ts';
import type { Operation, Optree } from './tree.ts';

/** What became of an operation in a run. */
export type Status = 'ran' | 'failed' | 'suppressed' | 'rolledBack';

/** One operation's outcome. */
export interface Outcome {
  /** The operation's id. */
  operation: string;
  /** Whether it ran, failed, or was left out (suppressed, or below the bar: below the bar where both). */
  status: Status;
  /** Why it failed. */
  problem?: Problem;
  /** What it said while running (a stretch that dropped a B-rep): not put in the scene's diagnostics. */
  diagnostics: Diagnostic[];
  /**
   * Each name its values hold, in their order (repeats once), resolved as it stood when the operation was to run:
   * empty for one that didn't run (suppressed, below the bar).
   */
  references: Reference[];
  /** How its numbering went against what an earlier run of it gave, where its runner reports that (an import). */
  ledger?: LedgerReport;
  /**
   * What became of the details below its parts that keys hold (faces, edges: `faces/face#12`), where it was made again
   * from other source bytes: one report per part with a detail lost, or whose matching was cut short.
   */
  details?: DetailReport[];
}

/** An import's held details below one part that weren't found when it was made again, with their candidates. */
export interface DetailReport {
  /** The part's stable name (`a1.9`). */
  part: string;
  /** The details not found, in the order held (`faces/face#12`). */
  lost: string[];
  /**
   * Where each lost detail's candidates (the details now it tied with, or that overlap it) start in `candidates`, as
   * LedgerReport's: one more than `lost`, or empty where none has any.
   */
  candidateAt: Int32Array;
  /** The candidates of every lost detail, one after another. */
  candidates: string[];
  /** The faces the overlap tier couldn't try for want of the earlier part's mesh (held, or under held edges). */
  overlapSkipped: number;
  /** Whether the matching's work budget stopped it (some details lost for that alone). */
  ended: boolean;
  /** Where the part's matching failed (its job's time limits, a lost worker): the error's code; every detail lost. */
  failed?: string;
  /** Matched from anchors: the held details no anchor keeps evidence of (or whose anchor's values were bad). */
  unanchored?: number;
}

/**
 * How an operation's numbers went against its ledger (the numbers an earlier run gave, with what each was known by):
 * the numbers taken again, by the tier of evidence that matched them; the earlier numbers nothing took, retired.
 */
export interface LedgerReport {
  /** The numbers matched to an earlier one, by tier (the runner's names: `source`, `path`, `placement`), ascending. */
  carried: { tier: string; numbers: Int32Array }[];
  /** The earlier numbers nothing took now, ascending. */
  lost: Int32Array;
  /**
   * Where each lost number's candidates (the numbers made now it tied with) start in `candidates`: `lost[i]`'s are
   * `candidates[candidateAt[i]]` up to `candidateAt[i + 1]`, so one more than `lost` (or empty where none has any).
   */
  candidateAt: Int32Array;
  /** The candidates of every lost number, one after another. */
  candidates: Int32Array;
}

/** A name an operation holds, and what it stood for when the operation was to run. */
export interface Reference {
  /** The name, as written (`a1.57`). */
  name: string;
  /** Resolved to a node, or why not. */
  status: 'resolved' | Unresolved;
  /** For `removed`: the operation that removed it. */
  by?: string;
  /** For `resolved`: the tier by which its maker's run matched it to the earlier number, where it reports one. */
  tier?: string;
  /** For `lost`: what its maker's run found it tied with, as names; where it reports that. */
  candidates?: string[];
}


/** What a runner works with: the scene's editor, and the names made by the operations before it. */
export interface RunContext {
  /** The scene's editor. A runner checks all it can before its first edit, so a failed operation changes nothing. */
  readonly editor: SceneEditor;
  /** The operation running. */
  readonly operation: Operation;
  /** What the operation says while running: kept in its outcome. */
  readonly diagnostics: Diagnostic[];
  /** The scene id a name stands for, or the problem (`optree.unresolved`). */
  sceneId(ref: Ref): number | Problem;
  /** The component a placement goes under as the editor takes it (null: the root), or the problem. */
  under(under: Under): number | null | Problem;
  /**
   * Removes a node through the editor, recording what goes with it (a definition's placements, a component's
   * contents), so a later name of any of them resolves as `removed` by this operation.
   */
  remove(sceneId: number): Problem | undefined;
  /** Records the one thing the operation made: its `<id>.1`. */
  made(sceneId: number): void;
  /**
   * The text's anchors for what this operation makes (those whose last name is its), in the text's order: the
   * evidence a runner with no earlier result at hand matches what it makes against, to give the names back.
   */
  readonly anchors: readonly Anchor[];
  /** What an earlier run of this operation (by its id) kept with `keep`; undefined where none did. */
  kept(): unknown;
  /** Keeps something for this operation's later runs (a costly result, with what it was made from to check). */
  keep(value: unknown): void;
  /** An edit's value, or the problem its refusal is (`optree.refused`). */
  value<T>(result: EditResult<T>): T | Problem;
  /**
   * Grafts a copy of a fragment (the fragment left as it is) and records its nodes as the operation's: each one's
   * number is its id in the fragment.
   */
  graft(fragment: Scene, under: Under, placement: Placement, ledger?: LedgerReport): Problem | undefined;
}

/** What an operation type does to a scene: nothing returned where it ran, else why it couldn't. */
export type Runner = (operation: Operation, context: RunContext) => Problem | undefined;

const failed = (x: unknown): x is Problem => typeof x === 'object' && x !== null && 'code' in x && 'message' in x;

type Run<T extends OperationType> = (p: OperationParams[T], c: RunContext) => Problem | undefined;

/** An empty scene. */
const emptyScene = (): Scene => ({ unit: 'millimetre', components: [], roots: [], parts: [], materials: [],
  layers: [], overrides: [], properties: {}, diagnostics: [] });

/** A stretch's result kept between runs: what it was made from (the part's geometry, the stretch's numbers). */
interface Stretched {
  inputs: unknown[];
  part: Part;
  diagnostics: Diagnostic[];
}

/** The objects that are a part's geometry, by identity: copies of a scene's structure share them. */
const geometryOf = (p: Part): unknown[] => [p.brep, p.meshForRendering, p.meshForManufacturing, p.meshForAnalysis,
  p.meshForExport, p.meshesFromFile?.length, ...(p.meshesFromFile ?? []), p.origin[0], p.origin[1], p.origin[2]];

const STRUCTURAL: { [T in OperationType]: Run<T> } = {
  component: (p, c) => {
    const id = c.value(c.editor.addComponent(p.name));
    if (failed(id)) return id;
    c.made(id);
    return undefined;
  },
  instantiate: (p, c) => {
    const of = c.sceneId(p.of);
    if (failed(of)) return of;
    const under = c.under(p.under);
    if (failed(under)) return under;
    const t = matrixOf(p.placement);
    const id = c.value(c.editor.find(of)?.kind === 'part' ? c.editor.addPartRef(of, under, t, p.name)
      : c.editor.addOccurrence(of, under, t, p.name));
    if (failed(id)) return id;
    c.made(id);
    return undefined;
  },
  rename: (p, c) => {
    const id = c.sceneId(p.node);
    if (failed(id)) return id;
    const r = c.value(c.editor.rename(id, p.name));
    return failed(r) ? r : undefined;
  },
  remove: (p, c) => {
    const id = c.sceneId(p.node);
    if (failed(id)) return id;
    return c.remove(id);
  },
  reparent: (p, c) => {
    const id = c.sceneId(p.node);
    if (failed(id)) return id;
    const under = c.under(p.under);
    if (failed(under)) return under;
    const r = c.value(c.editor.reparent(id, under, matrixOf(p.placement)));
    return failed(r) ? r : undefined;
  },
  move: (p, c) => {
    const id = c.sceneId(p.node);
    if (failed(id)) return id;
    const r = c.value(c.editor.setTransform(id, matrixOf(p.placement)));
    return failed(r) ? r : undefined;
  },
  stretch: (p, c) => {
    const part = c.sceneId(p.part);
    if (failed(part)) return part;
    // (Every placement to switch is checked before the copy is made: a failed stretch leaves no copy behind.)
    const to: number[] = [];
    for (const ref of p.to) {
      const id = c.sceneId(ref);
      if (failed(id)) return id;
      const at = c.editor.find(id);
      if (at?.kind !== 'partRef') {
        return problem('optree.notPartRef', { operation: c.operation.id, name: printRef(ref) });
      }
      to.push(id);
    }
    const k = stretchMatrix(p.stretch);
    const m = Float64Array.of(k[0]!, k[1]!, k[2]!, 0, k[3]!, k[4]!, k[5]!, 0, k[6]!, k[7]!, k[8]!, 0, 0, 0, 0, 1);
    // The copy made by an earlier run is used again where the part's geometry and the stretch are the same ones.
    const at = c.editor.find(part);
    const original = at?.kind === 'part' ? c.editor.scene.parts[at.index] : undefined;
    const inputs = original ? [...geometryOf(original), ...k] : [];
    const kept = c.kept() as Stretched | undefined;
    const ready = kept && inputs.length && kept.inputs.length === inputs.length
      && kept.inputs.every((x, i) => Object.is(x, inputs[i])) ? kept : undefined;
    const made = c.value(c.editor.stretchPart(part, m, ready));
    if (failed(made)) return made;
    c.made(made.id);
    if (!ready) {
      const copy = c.editor.find(made.id) as { index: number };
      c.keep({ inputs, part: c.editor.scene.parts[copy.index]!, diagnostics: made.diagnostics } satisfies Stretched);
    }
    for (const d of made.diagnostics) c.diagnostics.push(d);
    for (const id of to) {
      const r = c.value(c.editor.retarget(id, made.id));
      if (failed(r)) return r;
    }
    return undefined;
  },
  retarget: (p, c) => {
    const id = c.sceneId(p.node);
    if (failed(id)) return id;
    const to = c.sceneId(p.to);
    if (failed(to)) return to;
    const r = c.value(c.editor.retarget(id, to));
    return failed(r) ? r : undefined;
  },
};

/** The runner of the structural operation types (operations.ts): undefined for another type. */
export function structuralRunner(type: string): Runner | undefined {
  if (!Object.hasOwn(STRUCTURAL, type)) return undefined;
  return (operation, context) => {
    const d = decode(operation);
    if (d === undefined) return problem('optree.unknownType', { operation: operation.id, type: operation.type });
    if (failed(d)) return d;
    return (STRUCTURAL[d.type] as Run<OperationType>)(d.params, context);
  };
}

/** An import whose result is at hand: its fragment, and where it goes. */
export interface Graft {
  /** The fragment: a scene of its own, not changed by the run. */
  fragment: Scene;
  /** The component it goes under, or the root. */
  under: Under;
  /** Its placement there. */
  placement: Placement;
  /** How its numbering went against the earlier fragment's, where it was carried from one. */
  ledger?: LedgerReport;
}

/** A runner that grafts the fragment `of` gives for an operation, or fails with the problem it gives. */
export const graftRunner = (of: (operation: Operation) => Graft | Problem): Runner => (operation, context) => {
  const g = of(operation);
  return failed(g) ? g : context.graft(g.fragment, g.under, g.placement, g.ledger);
};

/** How an executor runs. */
export interface ExecutorOptions {
  /** Runners by operation type, beside the structural types' (one named as theirs replaces it). */
  runners?: { readonly [type: string]: Runner };
  /** A checkpoint after this many operations since the last one. */
  checkpointEvery?: number;
  /** The types a checkpoint follows at once (their work is the costly kind). */
  heavy?: readonly string[];
  /** The most checkpoints kept; beyond it the one closest to its neighbours goes. */
  maxCheckpoints?: number;
}

/** A run's result. */
export interface Result {
  /**
   * The scene, finished (the editor's finish). The executor's until its next run starts from it: read it, and copy
   * it (copyStructure) before changing it.
   */
  scene: Scene;
  /** The names of what the operations that ran made. */
  names: Names;
  /** Every operation's outcome, in the tree's order. */
  outcomes: Outcome[];
  /** How many operations this run replayed, the rest taken from a checkpoint. */
  replayed: number;
}

/** What one operation removed: the scene ids that went, ascending. */
interface Removal {
  operation: string;
  ids: Int32Array;
}

interface Checkpoint {
  /** How many running operations it follows. */
  count: number;
  scene: Scene;
  made: [string, Made][];
  outcomes: Outcome[];
  removals: Removal[];
}

/** What a run has come to so far: what's made, what's removed, each operation's status (`pending`: yet to run). */
interface Progress {
  made: Map<string, Made>;
  removals: Removal[];
  status: Map<string, Status | 'pending'>;
  /** The ledger reports of the operations that ran, by id. */
  ledgers: Map<string, LedgerReport>;
}

/** Where a sorted list has a number; -1 where it hasn't. */
function indexIn(sorted: ArrayLike<number>, n: number): number {
  let lo = 0, hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid]! < n) lo = mid + 1;
    else hi = mid;
  }
  return lo < sorted.length && sorted[lo] === n ? lo : -1;
}

/** The placements' ids in a scene's lists (live or not), at the top and in each component. */
function placementIds(scene: Scene): number[] {
  const out: number[] = [];
  const add = (list: readonly { id?: number }[]) => { for (const n of list) if (n.id !== undefined) out.push(n.id); };
  add(scene.roots);
  add(scene.rootParts ?? []);
  for (const c of scene.components) { add(c.children); add(c.parts); }
  return out;
}

/** The removal among `removals` that took a scene id; undefined where none did. */
function removedBy(removals: readonly Removal[], sceneId: number): string | undefined {
  for (const r of removals) if (indexIn(r.ids, sceneId) >= 0) return r.operation;
  return undefined;
}

/** A running operation as what its run depends on: its id and its line. */
const lineOf = (op: Operation): string => `${op.id} ${printStatement(op)}`;

/** Runs optrees, keeping checkpoints between runs. */
export class Executor {
  private runners: { readonly [type: string]: Runner };
  private every: number;
  private heavy: ReadonlySet<string>;
  private max: number;
  /** The lines of the running operations of the last run; checkpoints follow prefixes of it, by rising count. */
  private lines: string[] = [];
  private checkpoints: Checkpoint[] = [];
  /** What runners kept, by operation id; those of operations a run's tree lacks are dropped. */
  private keeps = new Map<string, unknown>();

  constructor(options: ExecutorOptions = {}) {
    this.runners = options.runners ?? {};
    this.every = Math.max(1, options.checkpointEvery ?? 32);
    this.heavy = new Set(options.heavy ?? ['import', 'stretch']);
    this.max = Math.max(1, options.maxCheckpoints ?? 16);
  }

  /**
   * Forgets the checkpoints at and after an operation (all of them with none named): for when what a runner gives
   * for the same line has changed (an import's source read again).
   */
  drop(operation?: string): void {
    let keep = 0;
    if (operation !== undefined) {
      keep = this.lines.findIndex((l) => l.startsWith(operation + ' '));
      if (keep < 0) return;
    }
    this.checkpoints = this.checkpoints.filter((c) => c.count <= keep);
  }

  /** Runs the tree's operations that run (above the bar, not suppressed), in order. */
  run(optree: Optree): Result {
    const all = leaves(optree.nodes);
    const running: Operation[] = [];
    for (const leaf of all) if (leaf.runs) running.push(leaf.operation);
    const lines = running.map(lineOf);
    // (Anchors aren't in a checkpoint's lines: a runner reads them only with no earlier result at hand, as after a
    // load, whose executor is new.)
    const anchors = new Map<string, Anchor[]>();
    for (const a of anchorsOf(optree)) {
      const m = anchorMaker(a);
      const list = anchors.get(m);
      if (list) list.push(a);
      else anchors.set(m, [a]);
    }
    if (this.keeps.size) {
      const ids = new Set(all.map((leaf) => leaf.operation.id));
      for (const id of this.keeps.keys()) if (!ids.has(id)) this.keeps.delete(id);
    }
    let same = 0;
    while (same < lines.length && same < this.lines.length && lines[same] === this.lines[same]) same++;
    this.checkpoints = this.checkpoints.filter((c) => c.count <= same);
    this.lines = lines;

    const from = this.checkpoints[this.checkpoints.length - 1];
    const whole = from !== undefined && from.count === running.length;
    const scene = !from ? emptyScene() : whole ? from.scene : copyStructure(from.scene);
    const made = new Map<string, Made>(from?.made);
    const outcomes = from ? from.outcomes.slice() : [];
    const status = new Map<string, Status | 'pending'>();
    for (const leaf of all) {
      status.set(leaf.operation.id, leaf.runs ? 'pending' : leaf.rolledBack ? 'rolledBack' : 'suppressed');
    }
    const ledgers = new Map<string, LedgerReport>();
    for (const o of outcomes) {
      status.set(o.operation, o.status);
      if (o.ledger) ledgers.set(o.operation, o.ledger);
    }
    const progress: Progress = { made, removals: from ? from.removals.slice() : [], status, ledgers };
    let since = 0;
    if (!whole) {
      const editor = sceneEditor(scene);
      for (let i = from?.count ?? 0; i < running.length; i++) {
        const op = running[i]!;
        const o = this.runOne(op, editor, progress, anchors.get(op.id) ?? []);
        outcomes.push(o);
        status.set(op.id, o.status);
        if (o.ledger) ledgers.set(op.id, o.ledger);
        since++;
        const last = i === running.length - 1;
        if (last || since >= this.every || this.heavy.has(op.type)) {
          editor.finish();
          this.keep({ count: i + 1, scene: last ? scene : copyStructure(scene), made: Array.from(made),
            outcomes: outcomes.slice(), removals: progress.removals.slice() });
          since = 0;
        }
      }
    }

    const ran = new Map<string, Outcome>();
    for (const o of outcomes) ran.set(o.operation, o);
    return { scene, names: new Names(made), replayed: running.length - (from?.count ?? 0),
      outcomes: all.map((leaf) => ran.get(leaf.operation.id) ?? { operation: leaf.operation.id,
        status: leaf.rolledBack ? 'rolledBack' : 'suppressed', diagnostics: [], references: [] }) };
  }

  private runOne(op: Operation, editor: SceneEditor, progress: Progress, anchors: readonly Anchor[]): Outcome {
    const { made } = progress;
    const diagnostics: Diagnostic[] = [];
    const names = new Names(made);
    const resolve = (ref: Ref): number | Reference => {
      const id = names.sceneId(ref);
      if (id !== undefined && editor.find(id)) return id;
      const name = printRef(ref);
      const s = progress.status.get(ref.operation);
      if (s === undefined) return { name, status: 'absent' };
      if (s === 'failed' || s === 'suppressed' || s === 'rolledBack') return { name, status: 'waiting' };
      if (id === undefined) return { name, status: 'never' };
      const by = removedBy(progress.removals, id);
      if (by !== undefined) return { name, status: 'removed', by };
      const l = progress.ledgers.get(ref.operation);
      const i = l ? indexIn(l.lost, ref.number) : -1;
      const candidates: string[] = [];
      if (l && i >= 0 && i + 1 < l.candidateAt.length) {
        for (let k = l.candidateAt[i]!; k < l.candidateAt[i + 1]!; k++) {
          candidates.push(printRef({ operation: ref.operation, number: l.candidates[k]! }));
        }
      }
      return candidates.length ? { name, status: 'lost', candidates } : { name, status: 'lost' };
    };
    const references: Reference[] = [];
    for (const ref of refsIn(op)) {
      const name = printRef(ref);
      if (references.some((r) => r.name === name)) continue;
      const r = resolve(ref);
      if (typeof r !== 'number') { references.push(r); continue; }
      const tier = progress.ledgers.get(ref.operation)?.carried.find((c) => indexIn(c.numbers, ref.number) >= 0);
      references.push(tier ? { name, status: 'resolved', tier: tier.tier } : { name, status: 'resolved' });
    }
    const runner = Object.hasOwn(this.runners, op.type) ? this.runners[op.type] : structuralRunner(op.type);
    if (!runner) {
      return { operation: op.id, status: 'failed', diagnostics, references,
        problem: problem('optree.unknownType', { operation: op.id, type: op.type }) };
    }
    let ledger: LedgerReport | undefined;
    const refuse = (edit: EditProblem): Problem => problem('optree.refused', { operation: op.id, type: op.type,
      edit: { code: edit.code, data: edit.data, message: edit.message } });
    const context: RunContext = {
      editor, operation: op, diagnostics, anchors,
      sceneId: (ref) => {
        const r = resolve(ref);
        return typeof r === 'number' ? r : problem('optree.unresolved', { operation: op.id, name: r.name,
          why: r.status as Unresolved, ...(r.by !== undefined ? { by: r.by } : {}) });
      },
      remove: (sceneId) => {
        // What a definition's removal takes with it: the placements that were live and aren't after.
        const kind = editor.find(sceneId)?.kind;
        const before = kind === 'component' || kind === 'part'
          ? placementIds(editor.scene).filter((p) => editor.find(p) !== undefined) : [];
        const r = context.value(editor.remove(sceneId));
        if (failed(r)) return r;
        const gone = [sceneId];
        for (const p of before) if (editor.find(p) === undefined) gone.push(p);
        progress.removals.push({ operation: op.id, ids: Int32Array.from(gone).sort() });
        return undefined;
      },
      under: (under) => (under === 'root' ? null : context.sceneId(under)),
      made: (sceneId) => { made.set(op.id, { offset: sceneId - 1, limit: 2 }); },
      kept: () => this.keeps.get(op.id),
      keep: (value) => { this.keeps.set(op.id, value); },
      value: (result) => (result.ok ? result.value : refuse(result.problem)),
      graft: (fragment, under, placement, report) => {
        const u = context.under(under);
        if (failed(u)) return u;
        const copy = copyStructure(fragment);
        giveSceneIds(copy);
        const limit = copy.nextId!;
        const g = editor.graft(copy, u, matrixOf(placement));
        if (!g.ok) return refuse(g.problem);
        made.set(op.id, { offset: g.value.idOffset, limit });
        if (report) ledger = report;
        return undefined;
      },
    };
    const p = runner(op, context);
    return p ? { operation: op.id, status: 'failed', problem: p, diagnostics, references }
      : { operation: op.id, status: 'ran', diagnostics, references, ...(ledger ? { ledger } : {}) };
  }

  /** Keeps a checkpoint; over the limit, the one whose neighbours are closest together goes (never the last). */
  private keep(c: Checkpoint): void {
    this.checkpoints.push(c);
    if (this.checkpoints.length <= this.max) return;
    let drop = 0, gap = Infinity;
    for (let i = 0; i < this.checkpoints.length - 1; i++) {
      const g = this.checkpoints[i + 1]!.count - (i ? this.checkpoints[i - 1]!.count : 0);
      if (g < gap) { gap = g; drop = i; }
    }
    this.checkpoints.splice(drop, 1);
  }
}
