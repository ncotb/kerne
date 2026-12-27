// The page's own session (kerne-session): the viewer working alone holds one, its only client, so its overrides and
// selection change through the same commands and events a server's clients' do, and undo and redo come with them.
// The meshing settings and edge detection's values are told to it as they stand (what changed sent), so they're
// undone too. Loads, meshing and exports don't go through it yet: each new model is told to it as an open already
// done, which empties its undo stack (undoOpen off), and the effects it asks for are the viewer's own doing.

import { isRefused, sameJson, Session, type Command, type Json, type OverrideChange, type SessionEvent,
  type Shared } from '@ncotb/kerne-session';

const LOCAL = 'page';

/** The page's session. */
export class LocalSession {
  private readonly session: Session;
  private loads = 0;
  /** Each event, as the session applies it: in order, within the `send` or `opened` that caused it. */
  onEvent?: (ev: SessionEvent) => void;

  /** `settings`, `detection`: the page's settings and edge detection's values as it starts, not undone. */
  constructor(settings: Record<string, Json> = {}, detection: Json = null) {
    this.session = new Session({ digestEvery: 0, undoOpen: false, settings, detection });
    this.session.join({ client: LOCAL, user: LOCAL });
  }

  /** The session's state: read only. */
  get shared(): Shared {
    return this.session.shared;
  }

  private tell(events: readonly SessionEvent[]): void {
    for (const ev of events) this.onEvent?.(ev);
  }

  /** A command sent: its events told before this returns; false where it's refused. */
  send(cmd: Command): boolean {
    const r = this.session.command(LOCAL, cmd);
    if (isRefused(r)) return false;
    this.tell(r.events);
    return true;
  }

  /** The settings as they now stand: what differs from the session's sent, as one change. */
  settings(now: Record<string, Json>): void {
    const changes: Record<string, Json> = {};
    for (const [k, v] of Object.entries(now)) {
      if (!sameJson(this.session.shared.settings.get(k) ?? null, v)) changes[k] = v;
    }
    if (Object.keys(changes).length) this.send({ type: 'settings', changes });
  }

  /** A model the viewer has opened, with the overrides it starts with (its file's hidden placements). */
  opened(overrides: OverrideChange[]): void {
    const r = this.session.command(LOCAL, { type: 'open', source: { load: ++this.loads } });
    if (isRefused(r)) return;
    this.tell(r.events);
    for (const e of r.effects) {
      if (!('start' in e)) continue;
      this.tell(this.session.report(e.start, { type: 'scene', overrides }));
      this.tell(this.session.end(e.start, 'done'));
    }
  }
}
