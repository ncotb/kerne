// The page's own session (kerne-session): the viewer working alone holds one, its only client, so its overrides and
// selection change through the same commands and events a server's clients' do, and undo and redo come with them.
// Loads, meshing and exports don't go through it yet: each new model is told to it as an open already done, which
// empties its undo stack (undoOpen off), and the effects it asks for are the viewer's own doing.

import { isRefused, Session, type Command, type OverrideChange, type SessionEvent, type Shared }
  from '@ncotb/kerne-session';

const LOCAL = 'page';

/** The page's session. */
export class LocalSession {
  private readonly session = new Session({ digestEvery: 0, undoOpen: false });
  private loads = 0;
  /** Each event, as the session applies it: in order, within the `send` or `opened` that caused it. */
  onEvent?: (ev: SessionEvent) => void;

  constructor() {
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
