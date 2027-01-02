// The session as its server holds it: commands checked and applied, each result an event with the next number;
// what the host's work says, numbered among them; the undo and redo stacks; what a joining client is sent. No I/O:
// the host sends the events returned to every client, in their order, and does the effects.

import { isRefusal, refusal, type HostRefusal, type Refusal } from './codes.ts';
import { parseCommand } from './parse.ts';
import { emptyOptree, type Optree, printOptree } from '@ncotb/kerne-optree/text';
import { applyEvent, digest, emptyShared, joinEvents, sameJson, type Shared } from './shared.ts';
import { applyEdits, goneKeys, isEditFault, movedOverrides, rekey, rekeyOverrides, rewriter, rewritesOf, sameRun }
  from './tree-edit.ts';
import type { Command, Effect, EventBody, Json, Outcome, Override, OverrideChange, SessionEvent, Stacks, UndoKind,
  Who, WorkEvent, WorkKind } from './types.ts';

/** A session's options. */
export interface SessionOptions {
  /** A digest goes on every event whose number is a multiple of this (default 64; 0: none). */
  digestEvery?: number;
  /** The most changes undo keeps (default 1000): the oldest go. */
  undoDepth?: number;
  /**
   * Whether opening a source can be undone (default true). False for a host that can't open the last source again:
   * an open then empties both stacks, so no undo reaches back past it.
   */
  undoOpen?: boolean;
  /**
   * False: the first open (with nothing open before it) isn't undone, and empties the stacks as an open not undone
   * does: for a host with no empty state to go back to. Default true.
   */
  undoFirstOpen?: boolean;
  /** The settings the session starts with (a host's defaults): there before any command, so not undone. */
  settings?: Record<string, Json>;
  /** Edge detection's values the session starts with, as its settings. */
  detection?: Json;
  /**
   * The host's check of a source an `open` names (a path outside its roots, an upload it doesn't have): its refusal,
   * or none. Not asked of a source an undo or redo opens again: it was checked when first opened.
   */
  checkOpen?: (source: Json) => HostRefusal | undefined;
  /** The host's check of a file a `load` names, as `checkOpen` is of a source. */
  checkLoad?: (file: Json) => HostRefusal | undefined;
  /**
   * The host's check of the settings a `settings` command names (one that is the host's own, not a client's to set):
   * its refusal, or none. Asked of every key named, changed or not; not of what an undo or redo sets again.
   */
  checkSettings?: (changes: Record<string, Json>) => HostRefusal | undefined;
}

/** What a command gave: the events to send every client, in order, and what the host is to do. */
export interface Accepted {
  /** The events, numbered; none where the command changed nothing. */
  events: SessionEvent[];
  /** What the host is to do, in order. */
  effects: Effect[];
}

/** A source with the overrides and selection it had: what undoing an open brings back. */
interface RestorePoint { source: Json; overrides: OverrideChange[]; selection: string[] }

/** An undoable change: what it replaced and what it set. */
type Change =
  /**
   * `dropped`: the overrides that went with operations the edit deleted. `rekeyed`: the overrides whose keys the
   * edit rewrote, as they were (`back`) and as it left them (`forward`). `rewritten`: the same for the keys its
   * run's rewrites changed, after those. `runs`: the scene differs.
   */
  | { kind: 'tree'; before: Optree; after: Optree; dropped: OverrideChange[];
    rekeyed?: { back: OverrideChange[]; forward: OverrideChange[] };
    rewritten?: { back: OverrideChange[]; forward: OverrideChange[] }; runs: boolean }
  | { kind: 'settings'; before: Record<string, Json>; after: Record<string, Json>; mesh: boolean }
  | { kind: 'appearance'; before: OverrideChange[]; after: OverrideChange[]; selection?: [string[], string[]] }
  | { kind: 'detection'; before: Json; after: Json }
  | { kind: 'open'; before: RestorePoint | undefined; after: Json };

/** A change on a stack, with the number of the event that last made or undid it (Stacks' undoAt and redoAt). */
type Entry = Change & { at: number };

/** The override changes undoing an entry makes, in order. */
function undoneOverrides(entry: Entry): OverrideChange[] {
  if (entry.kind === 'appearance') return entry.before;
  if (entry.kind !== 'tree') return [];
  return [...(entry.rewritten?.back ?? []), ...entry.dropped, ...(entry.rekeyed?.back ?? [])];
}

/** An entry's keys read another way (a run's rewrites, for what was done after the edit that ran). */
function rekeyEntry(entry: Entry, keyOf: (key: string) => string): void {
  const all = (changes: OverrideChange[]): OverrideChange[] => changes.map(([key, o]) => [keyOf(key), o]);
  if (entry.kind === 'appearance') {
    entry.before = all(entry.before);
    entry.after = all(entry.after);
    if (entry.selection) entry.selection = [entry.selection[0].map(keyOf), entry.selection[1].map(keyOf)];
  } else if (entry.kind === 'tree' && entry.rekeyed) {
    // (Not what it dropped: an edit made while a run goes on deletes only operations the run leaves out, whose
    // parts no rewrite names.)
    entry.rekeyed = { back: all(entry.rekeyed.back), forward: all(entry.rekeyed.forward) };
  }
}

/** A shared session. */
export class Session {
  /** Its state, as every client's copy is: read it, never change it. */
  readonly shared: Shared = emptyShared();
  /** The last event's number. */
  seq = 0;
  private readonly undos: Entry[] = [];
  private readonly redos: Entry[] = [];
  private lastWork = 0;
  /** The run an edit started, with the edit's entry: the one run whose rewrites of keys are made (and undone). */
  private editRun: { work: number; entry: Entry } | undefined;
  private readonly digestEvery: number;
  private readonly undoDepth: number;
  private readonly undoOpen: boolean;
  private readonly undoFirstOpen: boolean;
  private readonly checkOpen: ((source: Json) => HostRefusal | undefined) | undefined;
  private readonly checkLoad: ((file: Json) => HostRefusal | undefined) | undefined;
  private readonly checkSettings: ((changes: Record<string, Json>) => HostRefusal | undefined) | undefined;

  constructor(options: SessionOptions = {}) {
    this.digestEvery = options.digestEvery ?? 64;
    this.undoDepth = options.undoDepth ?? 1000;
    this.undoOpen = options.undoOpen ?? true;
    this.undoFirstOpen = options.undoFirstOpen ?? true;
    this.checkOpen = options.checkOpen;
    this.checkLoad = options.checkLoad;
    this.checkSettings = options.checkSettings;
    this.shared.detection = options.detection ?? null;
    for (const [k, v] of Object.entries(options.settings ?? {})) if (v !== null) this.shared.settings.set(k, v);
  }

  private emit(out: SessionEvent[], body: EventBody, more: { by?: Who; undone?: 'undo' | 'redo' } = {}): void {
    const u = this.undos[this.undos.length - 1], r = this.redos[this.redos.length - 1];
    const stacks: Stacks = { undo: u?.kind ?? null, redo: r?.kind ?? null, undoAt: u?.at ?? 0, redoAt: r?.at ?? 0 };
    const was = this.shared.stacks;
    const changed = stacks.undo !== was.undo || stacks.redo !== was.redo || stacks.undoAt !== was.undoAt
      || stacks.redoAt !== was.redoAt;
    const ev: SessionEvent = { ...body, seq: ++this.seq, ...more, ...(changed ? { stacks } : {}) };
    applyEvent(this.shared, ev);
    if (this.digestEvery && ev.seq % this.digestEvery === 0) ev.digest = digest(this.shared);
    out.push(ev);
  }

  /**
   * A client connected: `joined` to send every other client, and what to send this one (the events that make the
   * state, and the number of the last event they stand for: it then gets every event after). Refused where a
   * client of that id is connected.
   */
  join(who: Who): { events: SessionEvent[]; joiner: { seq: number; events: ReturnType<typeof joinEvents> } }
    | Refusal {
    if (this.shared.clients.has(who.client)) return refusal('session.clientTaken', { client: who.client });
    const events: SessionEvent[] = [];
    this.emit(events, { type: 'joined', client: who.client, user: who.user }, { by: who });
    return { events, joiner: { seq: this.seq, events: joinEvents(this.shared) } };
  }

  /** A client gone: the event to send the others (none where it wasn't connected). */
  leave(client: string): SessionEvent[] {
    const events: SessionEvent[] = [];
    if (this.shared.clients.has(client)) this.emit(events, { type: 'left', client });
    return events;
  }

  /**
   * Every source the session can still open: the one open, and each an undo or a redo would open again. In no
   * order, a source once for each place that names it. A host keeps what these name (a file uploaded to it).
   */
  sources(): Json[] {
    const out: Json[] = [];
    if (this.shared.source !== undefined) out.push(this.shared.source);
    for (const stack of [this.undos, this.redos]) {
      for (const e of stack) {
        if (e.kind !== 'open') continue;
        out.push(e.after);
        if (e.before) out.push(e.before.source);
      }
    }
    return out;
  }

  /**
   * Every optree the session can still come to: the one it holds, and each an undo or a redo would put in its
   * place. In no order, and a tree may come more than once. A host keeps what their imports name (an upload).
   */
  trees(): Optree[] {
    const out = [this.shared.optree];
    for (const stack of [this.undos, this.redos]) {
      for (const e of stack) if (e.kind === 'tree') out.push(e.before, e.after);
    }
    return out;
  }

  /** What the work of that number says: its event, or none where that work isn't the one under way (stopped). */
  report(work: number, event: WorkEvent): SessionEvent[] {
    const events: SessionEvent[] = [];
    if (this.shared.work?.id !== work) return events;
    if (event.type === 'ran' && event.rewrites !== undefined) {
      // A run's rewrites of keys count only where an edit started the run, and are kept with the edit for its undo:
      // an undo or a redo sets the keys itself, so what its run says of them is left out.
      const triples = this.editRun?.work === work ? rewritesOf(event.rewrites) : undefined;
      if (triples) {
        // (`at` -1: the edit's entry has gone off the stack's end, and every entry left was made since.)
        const keyOf = rewriter(triples), entry = this.editRun!.entry, at = this.undos.indexOf(entry);
        if (entry.kind === 'tree') {
          // What the edit's undo puts back is the overrides as the edit left them: those of now with what was done
          // since (while the run went) taken back, which is how they stand when the edit's turn to be undone comes.
          const then = new Map(this.shared.overrides);
          for (let i = this.undos.length - 1; i > at; i--) {
            for (const [key, o] of undoneOverrides(this.undos[i]!)) {
              if (o === null) then.delete(key);
              else then.set(key, o);
            }
          }
          const moved = movedOverrides(then, keyOf);
          if (moved.length) {
            entry.rewritten = { forward: moved,
              back: moved.map(([key]): OverrideChange => [key, then.get(key) ?? null]) };
          }
          // What was done since named keys as they were (what of it was undone since too, every entry to redo):
          // undone or redone, it names them as they are.
          for (let i = at + 1; i < this.undos.length; i++) rekeyEntry(this.undos[i]!, keyOf);
          for (const e of this.redos) rekeyEntry(e, keyOf);
        }
      } else {
        const { rewrites: _, ...rest } = event;
        event = rest;
      }
    }
    this.emit(events, { type: 'work', work, event });
    return events;
  }

  /** The work of that number over: its event, or none where it isn't the one under way. */
  end(work: number, outcome: Outcome, detail?: Json): SessionEvent[] {
    const events: SessionEvent[] = [];
    if (this.shared.work?.id === work) {
      this.emit(events, { type: 'ended', work, outcome, ...(detail !== undefined ? { detail } : {}) });
    }
    return events;
  }

  /** A client's command, as it came: checked, applied, its events and effects; or why it's refused. */
  command(client: string, sent: unknown): Accepted | Refusal | HostRefusal {
    const user = this.shared.clients.get(client);
    if (user === undefined) return refusal('session.unknownClient', { client });
    const cmd = parseCommand(sent);
    if (isRefusal(cmd)) return cmd;
    const out: Accepted = { events: [], effects: [] };
    const refused = this.run(cmd, { client, user }, out);
    return refused ?? out;
  }

  /** A change made, to undo: the event that makes it must be the next emitted. */
  private push(change: Change): void {
    this.undos.push({ ...change, at: this.seq + 1 });
    if (this.undos.length > this.undoDepth) this.undos.shift();
    this.redos.length = 0;
  }

  /**
   * The work under way stopped for other work to take its place; refused during an export or a save, which nothing
   * takes the place of.
   */
  private preempt(command: string, by: Who, out: Accepted): Refusal | undefined {
    const w = this.shared.work;
    if (!w) return undefined;
    if (w.kind === 'export' || w.kind === 'save') return refusal('session.busy', { command, work: w.kind });
    out.effects.push({ stop: w.id });
    this.emit(out.events, { type: 'ended', work: w.id, outcome: 'cancelled' }, { by });
    return undefined;
  }

  private begin(kind: WorkKind, by: Who, out: Accepted, request?: Json, fresh = false): void {
    const work = ++this.lastWork;
    this.emit(out.events, { type: 'began', work, kind, ...(request !== undefined ? { request } : {}) }, { by });
    out.effects.push({ start: work, kind, by, ...(kind === 'open' ? { source: this.shared.source! } : {}),
      ...(kind === 'load' ? { file: this.shared.file! } : {}), ...(request !== undefined ? { request } : {}),
      ...(fresh ? { fresh: true as const } : {}) });
  }

  /**
   * The scene meshed again, or, where it hasn't come yet, its optree run or its source opened again (with the
   * settings as they are).
   */
  private remesh(by: Who, out: Accepted): void {
    this.begin(this.shared.scene ? 'mesh' : this.shared.source !== undefined ? 'open' : 'run', by, out);
  }

  /** Both stacks emptied: what follows can't be undone past. */
  private forget(): void {
    this.undos.length = 0;
    this.redos.length = 0;
  }

  /** Each change's node as it is: what undoing the changes sets. */
  private overridesNow(changes: OverrideChange[]): OverrideChange[] {
    const seen = new Set<string>(), before: OverrideChange[] = [];
    for (const [path] of changes) {
      if (seen.has(path)) continue;
      seen.add(path);
      before.push([path, this.shared.overrides.get(path) ?? null]);
    }
    return before;
  }

  private run(cmd: Command, by: Who, out: Accepted, undone?: 'undo' | 'redo'): Refusal | HostRefusal | undefined {
    const s = this.shared, more = { by, ...(undone ? { undone } : {}) };
    const needsScene = (): Refusal | undefined => (s.source === undefined && !s.optree.nodes.length
      ? refusal('session.nothingOpen', { command: cmd.type }) : undefined);
    const busy = (...kinds: WorkKind[]): Refusal | undefined => (s.work && kinds.includes(s.work.kind)
      ? refusal('session.busy', { command: cmd.type, work: s.work.kind }) : undefined);
    switch (cmd.type) {
      case 'new': case 'load': {
        // (Before anything stops: a file refused leaves the work under way.)
        const bad = busy('export', 'save') ?? (cmd.type === 'load' ? this.checkLoad?.(cmd.file) : undefined);
        if (bad) return bad;
        this.preempt(cmd.type, by, out);
        this.forget();
        this.emit(out.events, { type: 'reset', ...(cmd.type === 'load' ? { file: cmd.file } : {}),
          text: printOptree(emptyOptree()), overrides: [], selection: [] }, more);
        this.begin(cmd.type === 'load' ? 'load' : 'run', by, out, undefined, cmd.type === 'new');
        return undefined;
      }
      case 'edit': {
        if (s.source !== undefined) return refusal('session.noTree', { command: cmd.type });
        // (A load under way has yet to say the tree the edits would be of.)
        const bad = busy('export', 'save', 'load');
        if (bad) return bad;
        const after = applyEdits(s.optree, cmd.edits);
        if (isEditFault(after)) return refusal('session.edit', after);
        const moved = rekeyOverrides(s.overrides, cmd.edits);
        let selected = false;
        for (const key of s.selection) if (rekey(key, cmd.edits) !== key) selected = true;
        if (printOptree(after) === printOptree(s.optree) && !moved.length && !selected) return undefined;
        const runs = !sameRun(s.optree, after);
        if (runs) this.preempt(cmd.type, by, out);
        // (The overrides as the keys' rewriting leaves them: what goes with operations deleted is of those.)
        const keyed = new Map(s.overrides);
        for (const [key, o] of moved) {
          if (o === null) keyed.delete(key);
          else keyed.set(key, o);
        }
        const dropped = goneKeys(keyed.keys(), s.optree, after).map((key): OverrideChange => [key, keyed.get(key)!]);
        const gone = new Set(dropped.map((d) => d[0]));
        const rekeyed = moved.length ? {
          back: moved.map(([key]): OverrideChange => [key, s.overrides.get(key) ?? null]),
          forward: moved.map(([key, o]): OverrideChange => [key, gone.has(key) ? null : o]) } : undefined;
        this.push({ kind: 'tree', before: s.optree, after, dropped, ...(rekeyed ? { rekeyed } : {}), runs });
        this.emit(out.events, { type: 'edited', edits: cmd.edits }, more);
        if (runs) {
          this.begin('run', by, out);
          this.editRun = { work: this.lastWork, entry: this.undos[this.undos.length - 1]! };
        }
        return undefined;
      }
      case 'save': {
        if (s.source !== undefined) return refusal('session.noTree', { command: cmd.type });
        if (s.work) return refusal('session.busy', { command: cmd.type, work: s.work.kind });
        this.begin('save', by, out, cmd.request);
        return undefined;
      }
      case 'open': {
        // (Before anything stops: a source refused leaves the work under way.)
        const bad = busy('export', 'save') ?? this.checkOpen?.(cmd.source);
        if (bad) return bad;
        this.preempt(cmd.type, by, out);
        // (An optree the source takes the place of doesn't come back: no undo reaches past it.)
        const tree = s.source === undefined && (s.optree.nodes.length > 0 || s.file !== undefined);
        if (!tree && this.undoOpen && (s.source !== undefined || this.undoFirstOpen)) {
          this.push({ kind: 'open', after: cmd.source, before: s.source === undefined ? undefined
            : { source: s.source, overrides: [...s.overrides], selection: [...s.selection] } });
        } else {
          this.forget();
        }
        this.emit(out.events, { type: 'opened', source: cmd.source }, more);
        this.begin('open', by, out);
        return undefined;
      }
      case 'settings': {
        const bad = this.checkSettings?.(cmd.changes);
        if (bad) return bad;
        const before: Record<string, Json> = {}, after: Record<string, Json> = {};
        for (const k of Object.keys(cmd.changes)) {
          const now = s.settings.get(k) ?? null;
          if (sameJson(now, cmd.changes[k])) continue;
          before[k] = now;
          after[k] = cmd.changes[k]!;
        }
        const changed = Object.keys(after).length > 0;
        if (cmd.mesh) {
          const none = needsScene() ?? this.preempt(cmd.type, by, out);
          if (none) return none;
        }
        if (changed) {
          this.push({ kind: 'settings', before, after, mesh: !!cmd.mesh });
          this.emit(out.events, { type: 'settings', changes: after }, more);
        }
        if (cmd.mesh) this.remesh(by, out);
        return undefined;
      }
      case 'mesh': {
        const none = needsScene() ?? this.preempt(cmd.type, by, out);
        if (none) return none;
        this.remesh(by, out);
        return undefined;
      }
      case 'cancel': {
        const w = s.work;
        if (!w) return refusal('session.noWork', {});
        out.effects.push({ stop: w.id });
        this.emit(out.events, { type: 'ended', work: w.id, outcome: 'cancelled' }, more);
        return undefined;
      }
      case 'appearance': {
        // (Paths are a scene's: with nothing open they name nothing.)
        const none = needsScene();
        if (none) return none;
        // (The last change to a node is the one that counts; those that change nothing left out.)
        const last = new Map<string, Override | null>();
        for (const [path, o] of cmd.changes) last.set(path, o);
        const after: OverrideChange[] = [];
        for (const [path, o] of last) if (!sameJson(s.overrides.get(path) ?? null, o)) after.push([path, o]);
        const was = [...s.selection];
        const selects = cmd.selection !== undefined && !sameJson(was, cmd.selection);
        if (!after.length && !selects) return undefined;
        if (after.length) {
          this.push({ kind: 'appearance', before: this.overridesNow(after), after,
            ...(selects ? { selection: [was, cmd.selection!] as [string[], string[]] } : {}) });
        }
        this.emit(out.events, after.length ? { type: 'appearance', changes: after,
          ...(selects ? { selection: cmd.selection! } : {}) }
          : { type: 'selection', mode: 'set', paths: cmd.selection! }, more);
        return undefined;
      }
      case 'select': {
        const none = needsScene();
        if (none) return none;
        const changes = cmd.mode === 'set' ? !sameJson([...s.selection], [...new Set(cmd.paths)])
          : cmd.paths.some((p) => s.selection.has(p) === (cmd.mode === 'remove'));
        if (changes) this.emit(out.events, { type: 'selection', mode: cmd.mode, paths: cmd.paths }, more);
        return undefined;
      }
      case 'detection': {
        if (sameJson(s.detection, cmd.values)) return undefined;
        this.push({ kind: 'detection', before: s.detection, after: cmd.values });
        this.emit(out.events, { type: 'detection', values: cmd.values }, more);
        return undefined;
      }
      case 'detect': case 'export': {
        const none = needsScene();
        if (none) return none;
        if (s.work) return refusal('session.busy', { command: cmd.type, work: s.work.kind });
        this.begin(cmd.type, by, out, cmd.request);
        return undefined;
      }
      case 'undo': case 'redo':
        return this.step(cmd.type, by, out);
    }
  }

  /** An undo or a redo: the top entry's change made the other way, as events of its own kind. */
  private step(way: 'undo' | 'redo', by: Who, out: Accepted): Refusal | undefined {
    const from = way === 'undo' ? this.undos : this.redos, to = way === 'undo' ? this.redos : this.undos;
    const entry = from[from.length - 1];
    if (!entry) return refusal(way === 'undo' ? 'session.nothingToUndo' : 'session.nothingToRedo', {});
    const s = this.shared, more = { by, undone: way }, back = way === 'undo';
    // (What stops the work under way, checked before anything moves: refused, the stacks are as they were.)
    const stops = entry.kind === 'open' || (entry.kind === 'settings' && entry.mesh)
      || (entry.kind === 'tree' && entry.runs);
    const w = s.work;
    if (w && ((stops && (w.kind === 'export' || w.kind === 'save'))
      || (entry.kind === 'tree' && (w.kind === 'save' || w.kind === 'load')))) {
      return refusal('session.busy', { command: way, work: w.kind });
    }
    from.pop();
    to.push(entry);
    if (stops) this.preempt(way, by, out);
    // (The change's own event is the next.)
    entry.at = this.seq + 1;
    switch (entry.kind) {
      case 'tree': {
        // (Undone, in the changes' order reversed: the run's rewrites, what was dropped, the edit's rewriting of
        // keys. Redone: the keys rewritten again by the edit, then by its run.)
        const overrides = back ? undoneOverrides(entry)
          : [...(entry.rekeyed?.forward ?? []), ...(entry.rewritten?.forward ?? [])];
        this.emit(out.events, { type: 'tree', text: printOptree(back ? entry.before : entry.after),
          ...(overrides.length ? { overrides } : {}) }, more);
        if (entry.runs) this.begin('run', by, out);
        break;
      }
      case 'settings':
        this.emit(out.events, { type: 'settings', changes: back ? entry.before : entry.after }, more);
        if (entry.mesh && (s.source !== undefined || s.optree.nodes.length)) this.remesh(by, out);
        break;
      case 'appearance':
        this.emit(out.events, { type: 'appearance', changes: back ? entry.before : entry.after,
          ...(entry.selection ? { selection: entry.selection[back ? 0 : 1] } : {}) }, more);
        break;
      case 'detection':
        this.emit(out.events, { type: 'detection', values: back ? entry.before : entry.after }, more);
        break;
      case 'open':
        if (back && !entry.before) {
          this.emit(out.events, { type: 'closed' }, more);
        } else {
          this.emit(out.events, back ? { type: 'opened', source: entry.before!.source,
            restore: { overrides: entry.before!.overrides, selection: entry.before!.selection } }
            : { type: 'opened', source: entry.after }, more);
          this.begin('open', by, out);
        }
        break;
    }
    return undefined;
  }
}
