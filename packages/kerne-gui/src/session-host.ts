// The page's own session (kerne-session): the viewer working alone holds one, its only client, so its overrides and
// selection change through the same commands and events a server's clients' do, and undo and redo come with them.
// The meshing settings and edge detection's values are told to it as they stand (what changed sent), so they're
// undone too. Loading is the viewer's own doing: each model it shows is told to the session as an open whose scene
// has come, and an undo or a redo of an open asks the page (an `opened` event marked `undone`) to open that source
// again, its scene told with `reopened`. Sources are kept here by number for as long as the session can still open
// them. The first open isn't undone: the page has no empty state to go back to.

import { type Accepted, isRefused, sameJson, Session, type Command, type Json, type OverrideChange, type SessionEvent,
  type Shared } from '@ncotb/kerne-session';

const LOCAL = 'page';

/** The page's session. */
export class LocalSession<S extends object> {
  private readonly session: Session;
  private loads = 0;
  /** The sources the session can still open, by the number its commands name them with, and each one's number. */
  private readonly kept = new Map<number, S>();
  private readonly numbers = new WeakMap<S, number>();
  /** The work under way: an open's, until its scene is told. */
  private work: number | undefined;
  /** Each event, as the session applies it: in order, within the `send` or `opened` that caused it. */
  onEvent?: (ev: SessionEvent) => void;

  /** `settings`, `detection`: the page's settings and edge detection's values as it starts, not undone. */
  constructor(settings: Record<string, Json> = {}, detection: Json = null) {
    this.session = new Session({ digestEvery: 0, undoFirstOpen: false, settings, detection });
    this.session.join({ client: LOCAL, user: LOCAL });
  }

  /** The session's state: read only. */
  get shared(): Shared {
    return this.session.shared;
  }

  private tell(events: readonly SessionEvent[]): void {
    for (const ev of events) this.onEvent?.(ev);
  }

  /** What a command gave: the work it started kept, its events told, the sources no longer reachable let go. */
  private took(r: Accepted): void {
    // (A work stopped needs no forgetting: the session takes nothing more of it.)
    for (const e of r.effects) if ('start' in e) this.work = e.start;
    this.tell(r.events);
    const still = new Set(this.session.sources().map((x) => (x as { load: number }).load));
    for (const n of [...this.kept.keys()]) if (!still.has(n)) this.kept.delete(n);
  }

  /** A command sent: its events told before this returns; false where it's refused. */
  send(cmd: Command): boolean {
    const r = this.session.command(LOCAL, cmd);
    if (isRefused(r)) return false;
    this.took(r);
    return true;
  }

  /** The source an `opened` event names; undefined, one no longer kept. */
  sourceOf(source: Json): S | undefined {
    return this.kept.get((source as { load: number }).load);
  }

  /** The scene of the open under way has come, with the overrides it starts with: its work done. */
  private scene(overrides: OverrideChange[]): void {
    const work = this.work;
    if (work === undefined) return;
    this.work = undefined;
    this.tell(this.session.report(work, { type: 'scene', overrides }));
    this.tell(this.session.end(work, 'done'));
  }

  /** The settings as they now stand: what differs from the session's sent, as one change. */
  settings(now: Record<string, Json>): void {
    const changes: Record<string, Json> = {};
    for (const [k, v] of Object.entries(now)) {
      if (!sameJson(this.session.shared.settings.get(k) ?? null, v)) changes[k] = v;
    }
    if (Object.keys(changes).length) this.send({ type: 'settings', changes });
  }

  /**
   * A model the viewer has opened of its own accord, from `source`, with the overrides it starts with (its file's
   * hidden placements): an open, undone by opening the source before it again.
   */
  opened(source: S, overrides: OverrideChange[]): void {
    let n = this.numbers.get(source);
    if (n === undefined) this.numbers.set(source, n = ++this.loads);
    this.kept.set(n, source);
    if (this.send({ type: 'open', source: { load: n } })) this.scene(overrides);
  }

  /**
   * The model an undo or a redo asked for is shown, with its file's own overrides: the session's are those the open
   * began with (the ones restored, else these).
   */
  reopened(overrides: OverrideChange[]): void {
    this.scene(overrides);
  }

  /** The open under way gave no model. */
  failed(): void {
    const work = this.work;
    if (work === undefined) return;
    this.work = undefined;
    this.tell(this.session.end(work, 'failed'));
  }
}
