// Appearance overrides in two layers, for a page that is a session's client: the session's, shared by every client,
// and the page's own over them, which never leaves it. What the page draws is the two merged slot by slot, its own
// winning; the node model holds only that. A change made to the page's own layer is given as the node model plans it
// (what the node should show), and the layer keeps what it must hold to show that over the shared one. The page's
// own changes have their own history, each stamped with the session's event number it followed, so Undo takes back
// the newer of the page's last change and the session's (kerne-session's Stacks say theirs).

import type { AppearanceOverride } from './model.ts';

/** A node's override, or none. */
export type Slotted = AppearanceOverride | null | undefined;

/** A change of a layer: each node by path with its whole override in that layer after it (null: none). */
export type LayerChange = [string, AppearanceOverride | null][];

/** An override's slots: opacity is one (`transparent` with its `alpha`). */
const SLOTS = ['hidden', 'opacity', 'triangleEdges', 'reveal'] as const;
type SlotName = typeof SLOTS[number];

/** A slot's value as one comparable thing; undefined, not set. */
function slot(o: Slotted, s: SlotName): string | undefined {
  if (!o) return undefined;
  if (s === 'opacity') {
    return o.transparent === undefined && o.alpha === undefined ? undefined : `${o.transparent},${o.alpha}`;
  }
  return o[s] === undefined ? undefined : String(o[s]);
}

/** A slot copied from one override into another being built. */
function copy(to: AppearanceOverride, from: AppearanceOverride, s: SlotName): void {
  if (s === 'opacity') {
    if (from.transparent !== undefined) to.transparent = from.transparent;
    if (from.alpha !== undefined) to.alpha = from.alpha;
  } else if (from[s] !== undefined) to[s] = from[s];
}

/** An override with no slot set is none. */
const orNone = (o: AppearanceOverride): AppearanceOverride | null => (Object.keys(o).length ? o : null);

/** What a node shows: the shared override with the page's own over it, slot by slot. */
export function merged(shared: Slotted, own: Slotted): AppearanceOverride | null {
  const out: AppearanceOverride = {};
  for (const s of SLOTS) {
    const from = slot(own, s) !== undefined ? own : shared;
    if (from) copy(out, from, s);
  }
  return orNone(out);
}

/**
 * What the page's own layer must hold for a node to show `wanted` over `shared`: the slots where they differ. A
 * slot the shared override sets and `wanted` doesn't can't be unset from here, so it's set the other way where
 * there is one (shown, the file's own opacity, not revealed); triangle edges have none, and stay the shared one's.
 */
export function ownFor(wanted: Slotted, shared: Slotted): AppearanceOverride | null {
  const out: AppearanceOverride = {};
  for (const s of SLOTS) {
    const w = slot(wanted, s), sh = slot(shared, s);
    if (w === sh) continue;
    if (w !== undefined) copy(out, wanted!, s);
    else if (s === 'hidden') out.hidden = false;
    else if (s === 'opacity') out.transparent = false;
    else if (s === 'reveal') out.reveal = false;
  }
  return orNone(out);
}

/** A change of the page's own layer, to undo: each node's own override before and after, and when it was made. */
interface Step {
  before: LayerChange;
  after: LayerChange;
  /** The session's last event's number when the change was made (undone, for one to make again). */
  at: number;
  /** The selection the change cleared (paths), which undoing it brings back. */
  selection?: string[];
}

/** What an undo or a redo of the page's own layer gives: what to draw, and the selection to bring back. */
export interface Stepped {
  /** Each node changed, by path, with what it now shows (null: nothing of its own or shared). */
  shown: LayerChange;
  /** The selection the undone change had cleared. */
  selection?: string[];
}

/** The page's own layer and its history. `shared` reads the session's override of a node. */
export class OwnLayer {
  private readonly own = new Map<string, AppearanceOverride>();
  private readonly undos: Step[] = [];
  private readonly redos: Step[] = [];
  private readonly shared: (path: string) => Slotted;

  constructor(shared: (path: string) => Slotted) {
    this.shared = shared;
  }

  /** The page's own override of a node. */
  get(path: string): AppearanceOverride | undefined {
    return this.own.get(path);
  }

  /** Every override of the page's own, by path. */
  entries(): [string, AppearanceOverride][] {
    return [...this.own];
  }

  /** What a node shows. */
  shown(path: string): AppearanceOverride | null {
    return merged(this.shared(path), this.own.get(path));
  }

  /** What the nodes show after the session changed theirs: for each path, to draw. */
  sharedChanged(paths: Iterable<string>): LayerChange {
    const out: LayerChange = [];
    for (const p of paths) out.push([p, this.shown(p)]);
    return out;
  }

  private set(changes: LayerChange): LayerChange {
    const shown: LayerChange = [];
    for (const [path, o] of changes) {
      if (o) this.own.set(path, o);
      else this.own.delete(path);
      shown.push([path, this.shown(path)]);
    }
    return shown;
  }

  /**
   * A change of the page's own, as the node model plans it (each node with the override it should show; null,
   * none), made after the session's event `at`: what to draw. `selection`: the selection it clears. Nothing, and no
   * step to undo, where it changes nothing.
   */
  change(planned: LayerChange, at: number, selection?: string[]): LayerChange {
    const before: LayerChange = [], after: LayerChange = [];
    for (const [path, wanted] of planned) {
      const was = this.own.get(path) ?? null, now = ownFor(wanted, this.shared(path));
      if (JSON.stringify(was) === JSON.stringify(now)) continue;
      before.push([path, was]);
      after.push([path, now]);
    }
    if (!after.length) return [];
    this.undos.push({ before, after, at, ...(selection?.length ? { selection } : {}) });
    this.redos.length = 0;
    return this.set(after);
  }

  /** The session's event number the last change to undo (or to make again) followed; -1, none. */
  top(way: 'undo' | 'redo'): number {
    const s = way === 'undo' ? this.undos : this.redos;
    return s.length ? s[s.length - 1]!.at : -1;
  }

  /**
   * Whether an undo (or a redo) is the page's own to take, not the session's: its own last change is no older than
   * the session's (`sessionAt`: Stacks' undoAt or redoAt; 0, the session has none).
   */
  takes(way: 'undo' | 'redo', sessionAt: number): boolean {
    // (None of its own is -1, below every number of the session's.)
    return this.top(way) >= sessionAt;
  }

  /** The page's own last change undone (or made again), at the session's event `at`; undefined, none. */
  step(way: 'undo' | 'redo', at: number): Stepped | undefined {
    const from = way === 'undo' ? this.undos : this.redos, to = way === 'undo' ? this.redos : this.undos;
    const s = from.pop();
    if (!s) return undefined;
    to.push({ ...s, at });
    const shown = this.set(way === 'undo' ? s.before : s.after);
    return { shown, ...(way === 'undo' && s.selection ? { selection: s.selection } : {}) };
  }

  /**
   * The page's own overrides of these nodes let go, outside its history (the page set the shared ones itself, to
   * what it shows): what each now shows. An undo of an older change of its own still puts back what it had.
   */
  drop(paths: Iterable<string>): LayerChange {
    const out: LayerChange = [];
    for (const p of paths) {
      this.own.delete(p);
      out.push([p, this.shown(p)]);
    }
    return out;
  }

  /** A new model: nothing of the page's own, nothing to undo. */
  clear(): void {
    this.own.clear();
    this.undos.length = 0;
    this.redos.length = 0;
  }
}
