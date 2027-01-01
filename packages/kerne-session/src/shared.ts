// The state every client holds, and the one function that changes it: an event applied. The server's session
// applies its own events through it too, so a client that has every event (or joined: Session.join) holds what the
// server does. `digest` is how each side checks that.

import { emptyOptree, type Optree, parseOptree, printOptree } from '@ncotb/kerne-optree/text';
import { overridesOf } from './records.ts';
import { applyEdits, goneKeys, isEditFault, movedOverrides, rekey, rekeyOverrides, rewriter, rewritesOf }
  from './tree-edit.ts';
import type { Json, Override, OverrideChange, SessionEvent, EventBody, Stacks, WorkEvent, WorkKind } from './types.ts';

/**
 * The work events kept per part for a joining client: the part's mesh (or that it's held), its file meshes' facts,
 * its found edges.
 */
const KEPT = { mesh: 'mesh', held: 'mesh', files: 'files', edges: 'edges' } as const;

/** What every client holds of the session. */
export interface Shared {
  /**
   * The optree, its records always empty (the overrides are the state's own). Never changed in place: an event
   * puts another in its stead.
   */
  optree: Optree;
  /** The file of kerne's own the optree was loaded from or last saved to; undefined, none. */
  file: Json | undefined;
  /** Whether the optree or the overrides differ from what was last loaded or saved. */
  unsaved: boolean;
  /** What the last run said of its operations (each one's outcome, the names it made), as the work said it. */
  ran: WorkEvent | undefined;
  /** The source open in place of an optree; undefined, none. */
  source: Json | undefined;
  /** The overrides and selection came back with the source (an undo): the scene's own first overrides don't apply. */
  restored: boolean;
  /** Meshing and healing settings, by key. */
  settings: Map<string, Json>;
  /** Mesh edge detection's values; null, none set. */
  detection: Json;
  /** Appearance overrides by tree path. */
  overrides: Map<string, Override>;
  /** The selection: tree paths, in the order they were selected. */
  selection: Set<string>;
  /** The work under way. */
  work: { id: number; kind: WorkKind; request?: Json } | undefined;
  /** The scene as the work said it. */
  scene: WorkEvent | undefined;
  /** The parts still to heal. */
  healing: Set<number>;
  /** Per part, the latest the work said of each kind a client needs, in the order they came. */
  parts: Map<number, Map<string, WorkEvent>>;
  /** The work's end as it said it (diagnostics, bounds), until other work begins. */
  done: WorkEvent | undefined;
  /** What the next undo and redo would do. */
  stacks: Stacks;
  /** The clients connected, each with its user. */
  clients: Map<string, string>;
}

/** A session's state with nothing open. */
export function emptyShared(): Shared {
  return { optree: emptyOptree(), file: undefined, unsaved: false, ran: undefined, source: undefined,
    restored: false, settings: new Map(), detection: null, overrides: new Map(),
    selection: new Set(), work: undefined, scene: undefined, healing: new Set(), parts: new Map(), done: undefined,
    stacks: { undo: null, redo: null, undoAt: 0, redoAt: 0 }, clients: new Map() };
}

function setOverrides(s: Shared, changes: OverrideChange[]): void {
  for (const [path, o] of changes) {
    if (o === null) s.overrides.delete(path);
    else s.overrides.set(path, o);
  }
}

function setSelection(s: Shared, mode: 'set' | 'add' | 'remove', paths: string[]): void {
  if (mode === 'set') s.selection.clear();
  for (const p of paths) {
    if (mode === 'remove') s.selection.delete(p);
    else s.selection.add(p);
  }
}

function dropScene(s: Shared): void {
  s.scene = undefined;
  s.healing.clear();
  s.parts.clear();
  s.done = undefined;
}

/** Everything a file holds gone: the optree, its file, the overrides, the selection, the scene, a source opened. */
function clear(s: Shared): void {
  s.optree = emptyOptree();
  s.file = undefined;
  s.unsaved = false;
  s.ran = undefined;
  s.source = undefined;
  s.restored = false;
  s.overrides.clear();
  s.selection.clear();
  dropScene(s);
}

/** A text's tree with its records taken off, and the overrides they write. */
function readTree(text: string): { optree: Optree; overrides: OverrideChange[] } {
  const read = parseOptree(text).optree;
  return { optree: read.records.length ? { ...read, records: [] } : read, overrides: overridesOf(read.records) };
}

/** The tree replaced; the overrides and the selection that name the making of operations it lacks go. */
function setTree(s: Shared, optree: Optree): void {
  for (const key of goneKeys(s.overrides.keys(), s.optree, optree)) s.overrides.delete(key);
  for (const key of goneKeys(s.selection, s.optree, optree)) s.selection.delete(key);
  s.optree = optree;
  s.unsaved = true;
}

/** What the work says, kept where a joining client needs it. */
function fold(s: Shared, ev: WorkEvent): void {
  if (ev.type === 'tree') {
    // (A load's: the file's optree and overrides, as saved.)
    if (typeof ev.text !== 'string') return;
    const read = readTree(ev.text);
    s.optree = read.optree;
    s.overrides.clear();
    s.selection.clear();
    setOverrides(s, read.overrides);
    s.unsaved = false;
  } else if (ev.type === 'ran') {
    // (Its rewrites are made here, once: what is kept for a joining client, whose overrides have them, lacks them.)
    const { rewrites, ...rest } = ev;
    s.ran = rest;
    const triples = rewritesOf(rewrites);
    if (triples) {
      const keyOf = rewriter(triples);
      setOverrides(s, movedOverrides(s.overrides, keyOf));
      // (Nothing to say of `unsaved`: rewrites come with the run of an edit, which set it.)
      setSelection(s, 'set', [...s.selection].map(keyOf));
    }
  } else if (ev.type === 'saved') {
    // (A save's, once written: the file it went to, where it says one.)
    if (ev.file !== undefined) s.file = ev.file;
  } else if (ev.type === 'scene') {
    dropScene(s);
    s.scene = ev;
    // (The file's own hiding: the overrides a scene starts with.)
    if (!s.restored && Array.isArray(ev.overrides)) setOverrides(s, ev.overrides as OverrideChange[]);
    s.restored = false;
  } else if (ev.type === 'healing') {
    s.healing = new Set(Array.isArray(ev.parts) ? ev.parts as number[] : []);
  } else if (ev.type === 'healed') {
    if (ev.part !== undefined) s.healing.delete(ev.part);
  } else if (ev.type === 'done') {
    s.done = ev;
  } else if (ev.type in KEPT && ev.part !== undefined) {
    const kind = KEPT[ev.type as keyof typeof KEPT];
    let kept = s.parts.get(ev.part);
    if (!kept) s.parts.set(ev.part, kept = new Map());
    // (Again at the end: a joining client gets them in the order they last came.)
    kept.delete(kind);
    kept.set(kind, ev);
  }
}

/** An event applied to a client's (or the server's) state. Events must come in their order: Replica checks it. */
export function applyEvent(s: Shared, ev: EventBody & { stacks?: Stacks }): void {
  switch (ev.type) {
    case 'reset': {
      clear(s);
      const read = readTree(ev.text);
      s.optree = read.optree;
      if (ev.file !== undefined) s.file = ev.file;
      setOverrides(s, ev.overrides);
      setSelection(s, 'set', ev.selection);
      s.unsaved = !!ev.unsaved;
      break;
    }
    case 'edited': {
      const made = applyEdits(s.optree, ev.edits);
      if (isEditFault(made)) break;
      // (Keys rewritten first: what then names an operation deleted goes under its new key.)
      setOverrides(s, rekeyOverrides(s.overrides, ev.edits));
      const selection = [...s.selection].map((key) => rekey(key, ev.edits));
      setSelection(s, 'set', selection);
      setTree(s, made);
      break;
    }
    case 'tree':
      setTree(s, readTree(ev.text).optree);
      if (ev.overrides) setOverrides(s, ev.overrides);
      break;
    case 'opened':
      clear(s);
      s.source = ev.source;
      s.restored = !!ev.restore;
      if (ev.restore) {
        setOverrides(s, ev.restore.overrides);
        setSelection(s, 'set', ev.restore.selection);
      }
      break;
    case 'closed':
      clear(s);
      break;
    case 'settings':
      for (const k of Object.keys(ev.changes)) {
        const v = ev.changes[k]!;
        if (v === null) s.settings.delete(k);
        else s.settings.set(k, v);
      }
      break;
    case 'appearance':
      setOverrides(s, ev.changes);
      // (A source opened is no file of kerne's own: nothing of it is saved.)
      if (s.source === undefined) s.unsaved = true;
      if (ev.selection) setSelection(s, 'set', ev.selection);
      break;
    case 'selection':
      setSelection(s, ev.mode, ev.paths);
      break;
    case 'detection':
      s.detection = ev.values;
      break;
    case 'began':
      s.work = { id: ev.work, kind: ev.kind, ...(ev.request !== undefined ? { request: ev.request } : {}) };
      // (What changes while a save is under way leaves the state unsaved again.)
      if (ev.kind === 'save') s.unsaved = false;
      // (An export or a detection run leaves the last end's diagnostics standing.)
      if (ev.kind === 'open' || ev.kind === 'mesh') s.done = undefined;
      break;
    case 'work':
      if (s.work?.id === ev.work) fold(s, ev.event);
      break;
    case 'ended':
      if (s.work?.id === ev.work) {
        if (s.work.kind === 'save' && ev.outcome !== 'done') s.unsaved = true;
        s.work = undefined;
      }
      s.healing.clear();
      break;
    case 'joined':
      s.clients.set(ev.client, ev.user);
      break;
    case 'left':
      s.clients.delete(ev.client);
      break;
  }
  if (ev.stacks) s.stacks = { ...ev.stacks };
}

/** A JSON value as text, its objects' keys sorted: the same value gives the same text however it was built. */
export function canonical(v: Json | undefined): string {
  if (v === undefined) return 'u';
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) {
    let out = '[';
    for (let i = 0; i < v.length; i++) out += (i ? ',' : '') + canonical(v[i]);
    return `${out}]`;
  }
  let out = '{';
  for (const k of Object.keys(v).sort()) out += `${out.length > 1 ? ',' : ''}${JSON.stringify(k)}:${canonical(v[k])}`;
  return `${out}}`;
}

/** Whether two JSON values are the same. */
export const sameJson = (a: Json | undefined, b: Json | undefined): boolean => canonical(a) === canonical(b);

/**
 * A state's digest: 16 hex digits over everything in it, whatever order its maps were filled in (but the selection's
 * and each part's kept events', whose order is state). For telling two states apart, not for security. Its work
 * grows with the state (overrides, selection, parts), so it's made on some events, not all.
 */
export function digest(s: Shared): string {
  const h = hasher(), feed = h.feed;
  const sorted = <V>(m: Map<string, V>, each: (k: string, v: V) => void) => {
    for (const k of [...m.keys()].sort()) each(k, m.get(k)!);
  };
  feed(canonical(s.source));
  feed(s.restored ? 'r' : '-');
  feed(s.unsaved ? 'u' : '-');
  feed(canonical(s.file));
  sorted(s.settings, (k, v) => { feed(k); feed(canonical(v)); });
  feed(canonical(s.detection));
  sorted(s.overrides, (k, v) => { feed(k); feed(canonical(v)); });
  feed('selection');
  for (const p of s.selection) feed(p);
  feed(canonical(s.work ? { id: s.work.id, kind: s.work.kind, request: s.work.request ?? null } : null));
  feedScene(s, feed);
  feed(canonical(s.stacks as unknown as Json));
  sorted(s.clients, (k, v) => { feed(k); feed(v); });
  return h.hex();
}

/**
 * The digest of a state's scene alone: its optree or source and what the work said of it (its operations' outcomes,
 * the scene, the parts still to heal, each part's kept events, the end). Two states with the same one show the same
 * scene, whatever else differs (the settings, overrides, selection, clients); undefined while work is under way,
 * when the scene is still being said.
 */
export function sceneDigest(s: Shared): string | undefined {
  if (s.work) return undefined;
  const h = hasher();
  h.feed(canonical(s.source));
  feedScene(s, h.feed);
  return h.hex();
}

// Two 32-bit FNV-1a sums with different primes and starts, fed piece by piece: no string of the whole state.
function hasher(): { feed(text: string): void; hex(): string } {
  let a = 0x811c9dc5, b = 0x9747b28c;
  const hex = (x: number) => (x >>> 0).toString(16).padStart(8, '0');
  return {
    feed: (text) => {
      for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        a = Math.imul(a ^ c, 0x01000193);
        b = Math.imul(b ^ c, 0x01000197) + 0x7f4a7c15 | 0;
      }
      // (A piece's end, so pieces don't run together.)
      a = Math.imul(a ^ 0x1f, 0x01000193);
      b = Math.imul(b ^ 0x1f, 0x01000197);
    },
    hex: () => hex(a) + hex(b),
  };
}

function feedScene(s: Shared, feed: (text: string) => void): void {
  feed(printOptree(s.optree));
  feed(canonical(s.ran as Json | undefined));
  feed(canonical(s.scene as Json | undefined));
  feed(canonical([...s.healing].sort((x, y) => x - y)));
  for (const part of [...s.parts.keys()].sort((x, y) => x - y)) {
    feed(`part ${part}`);
    for (const [kind, ev] of s.parts.get(part)!) { feed(kind); feed(canonical(ev as Json)); }
  }
  feed(canonical(s.done as Json | undefined));
}

/**
 * The events that make a state from nothing: what a joining client is sent in place of the session's history. Their
 * count grows with the scene (a few per part), never with how long the session has run.
 */
export function joinEvents(s: Shared): (EventBody & { stacks?: Stacks })[] {
  const out: (EventBody & { stacks?: Stacks })[] = [];
  for (const [client, user] of s.clients) out.push({ type: 'joined', client, user });
  if (s.settings.size) out.push({ type: 'settings', changes: Object.fromEntries(s.settings) });
  if (s.detection !== null) out.push({ type: 'detection', values: s.detection });
  if (s.source === undefined) {
    out.push({ type: 'reset', ...(s.file !== undefined ? { file: s.file } : {}), text: printOptree(s.optree),
      overrides: [...s.overrides], selection: [...s.selection], ...(s.unsaved ? { unsaved: true } : {}) });
  } else {
    // (The overrides and selection with the source, as an undo brings them: the scene's own then don't apply, being
    // among them already. Where the scene hasn't come and nothing was restored, its own are still to apply.)
    const whole = s.scene !== undefined || s.restored;
    out.push({ type: 'opened', source: s.source, ...(whole ? { restore: { overrides: [...s.overrides],
      selection: [...s.selection] } } : {}) });
    if (!whole) {
      if (s.overrides.size) out.push({ type: 'appearance', changes: [...s.overrides] });
      if (s.selection.size) out.push({ type: 'selection', mode: 'set', paths: [...s.selection] });
    }
  }
  // The scene and its parts as work of a number no client keeps: the work under way then begins after it, as itself.
  const said: WorkEvent[] = [];
  if (s.ran) said.push(s.ran);
  if (s.scene) said.push(s.scene);
  for (const kept of s.parts.values()) for (const ev of kept.values()) said.push(ev);
  // (An end the work under way has said already goes after its beginning, which drops the last work's.)
  const clears = s.work?.kind === 'open' || s.work?.kind === 'mesh';
  if (s.done && !clears) said.push(s.done);
  if (said.length) {
    out.push({ type: 'began', work: 0, kind: 'detect' });
    for (const event of said) out.push({ type: 'work', work: 0, event });
    out.push({ type: 'ended', work: 0, outcome: 'done' });
  }
  if (s.work) {
    out.push({ type: 'began', work: s.work.id, kind: s.work.kind,
      ...(s.work.request !== undefined ? { request: s.work.request } : {}) });
    // (A save's beginning takes the state as saved: what changed since is said again, by a change of nothing.)
    const changed = s.work.kind === 'save' && s.unsaved;
    if (changed) out.push({ type: 'appearance', changes: [] });
    if (s.healing.size) out.push({ type: 'work', work: s.work.id, event: { type: 'healing', parts: [...s.healing] } });
    if (s.done && clears) out.push({ type: 'work', work: s.work.id, event: s.done });
  }
  // (The stacks, on an event that changes nothing else.)
  out.push({ type: 'selection', mode: 'add', paths: [], stacks: { ...s.stacks } });
  return out;
}

/** What Replica.apply found. */
export type Applied = 'ok' | 'gap' | 'diverged';

/** A client's copy of the session: its state, kept in step by the events, each checked for its place and digest. */
export class Replica {
  /** The state. */
  readonly shared = emptyShared();
  /** The last event applied. */
  seq = 0;

  /** A join's answer taken: the state made from its events, at its place in the order. */
  join(joined: { seq: number; events: (EventBody & { stacks?: Stacks })[] }): void {
    for (const ev of joined.events) applyEvent(this.shared, ev);
    this.seq = joined.seq;
  }

  /**
   * An event applied. `gap`: it isn't the next (not applied). `diverged`: applied, and the state's digest isn't the
   * event's. After either, the client joins again.
   */
  apply(ev: SessionEvent): Applied {
    if (ev.seq !== this.seq + 1) return 'gap';
    applyEvent(this.shared, ev);
    this.seq = ev.seq;
    return ev.digest !== undefined && ev.digest !== digest(this.shared) ? 'diverged' : 'ok';
  }
}
