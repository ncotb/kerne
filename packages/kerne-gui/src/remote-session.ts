// A session's client's side (kerne-session's wire.ts): the page's copy of the session a server holds, kept in step
// by its events, and the page's commands sent to it. It has LocalSession's shape (shared, send, onEvent), so the UI
// works with either; here a command's event comes back later, with everyone's. The connection itself is the host's
// (a WebSocket, in the connection worker): it gives each message's text to `message`, and takes what `send` writes.
// The server says something at least every beat, so a silence of LOST_MS means the connection is lost: the page is
// to disable itself until it's heard again or joins anew. The silence is timed where the socket is (connection.ts's
// Silence, in the worker), never here: a page busy for longer than that would take its own delay for the server's.
// It also has LocalSession's other methods, for the UI to call without asking which it has: a server's session knows
// of its own opens, so those do nothing here.

import { Replica, sameJson, sceneDigest, type ClientMessage, type Command, type HostRefusal, type Json,
  type OverrideChange, type Refusal, type ServerMessage, type SessionEvent, type Shared } from '@ncotb/kerne-session';

/** A silence this long (ms) and the connection is taken for lost. */
export const LOST_MS = 100;
/** How often a page that has lost its server asks whether it wants a login, in ms. */
export const LOGIN_ASK_MS = 1000;

/** The connection, as the session uses it. */
export interface Link {
  /** A message's text written to the server. */
  write(text: string): void;
  /** The connection dropped, to be made again (the server's welcome then joins anew). */
  again(): void;
}

/** How the connection stands: not yet welcomed, in step, or silent too long. */
export type LinkState = 'joining' | 'live' | 'lost';

/** The page's side of a server's session. */
export class RemoteSession {
  private replica = new Replica();
  private readonly link: Link;
  private sent = 0;
  private current: LinkState = 'joining';
  // The commands sent and not yet answered (taken or refused), by number.
  private readonly unanswered = new Set<number>();
  private waiting: (() => void)[] = [];
  /** Who the server says this client is, once welcomed. */
  client: string | undefined;
  /** Its user. */
  user: string | undefined;
  /** Each event, as it's applied, in order. */
  onEvent?: (ev: SessionEvent) => void;
  /**
   * Joined (or joined again): the state is whole and new, to be shown from scratch; `sameScene`, joined again to the
   * scene the state before had (sceneDigest: no work under way in either), so one shown whole can stay.
   */
  onJoined?: (shared: Shared, sameScene: boolean) => void;
  /** A command of this page's refused: its number (send's) and why. */
  onRefused?: (id: number, refusal: Refusal | HostRefusal) => void;
  /** The connection's state changed. */
  onState?: (state: LinkState) => void;

  /** A session over `link`. */
  constructor(link: Link) {
    this.link = link;
  }

  /** The session's state: read only. */
  get shared(): Shared {
    return this.replica.shared;
  }

  /** The last event's number. */
  get seq(): number {
    return this.replica.seq;
  }

  /** How the connection stands. */
  get state(): LinkState {
    return this.current;
  }

  private to(state: LinkState): void {
    if (state === this.current) return;
    this.current = state;
    this.onState?.(state);
  }

  /** In step with the server, every command answered, no work under way. */
  get quiet(): boolean {
    return this.current === 'live' && !this.unanswered.size && !this.replica.shared.work;
  }

  /**
   * Resolves once the session is quiet: at once where it is. While the connection is lost it waits, as the page
   * does.
   */
  settled(): Promise<void> {
    return this.quiet ? Promise.resolve() : new Promise((resolve) => this.waiting.push(resolve));
  }

  private settle(): void {
    if (this.quiet) for (const f of this.waiting.splice(0)) f();
  }

  /** The connection asked for again: nothing is in step until the next welcome. */
  private rejoin(): void {
    this.to('joining');
    this.link.again();
  }

  /** A message from the server, as text. */
  message(text: string): void {
    this.take(JSON.parse(text) as ServerMessage);
    this.settle();
  }

  private take(m: ServerMessage): void {
    if (m.type === 'welcome') {
      // (What was sent on the last connection and not answered never will be.)
      this.unanswered.clear();
      const before = this.client === undefined ? undefined : sceneDigest(this.replica.shared);
      this.replica = new Replica();
      this.replica.join(m);
      this.client = m.client;
      this.user = m.user;
      this.to('live');
      this.onJoined?.(this.replica.shared, before !== undefined && before === sceneDigest(this.replica.shared));
      return;
    }
    // (Before the welcome, or after asking to join again: what's on its way is of a state this page hasn't.)
    if (this.current === 'joining') return;
    this.to('live');
    if (m.type === 'event') {
      const how = this.replica.apply(m.event);
      // (A gap's event isn't applied, so isn't told; one that diverged was, and the join after puts it right.)
      if (how !== 'gap') this.onEvent?.(m.event);
      if (how !== 'ok') this.rejoin();
    } else if (m.type === 'refused') {
      this.unanswered.delete(m.id);
      this.onRefused?.(m.id, m.refusal);
    } else if (m.type === 'taken') this.unanswered.delete(m.id);
  }

  /** The connection closed under the page: lost until it's made again and welcomed. */
  closed(): void {
    this.to('lost');
  }

  /** Nothing heard for LOST_MS (the connection's host says): lost until something is heard. */
  silent(): void {
    if (this.current === 'live') this.to('lost');
  }

  /**
   * A command sent: its number, by which a refusal names it; 0 where the connection isn't live (nothing sent). Its
   * event, where it's accepted, comes with everyone's.
   */
  post(command: Command): number {
    if (this.current !== 'live') return 0;
    const id = ++this.sent;
    this.unanswered.add(id);
    this.link.write(JSON.stringify({ id, command } satisfies ClientMessage));
    return id;
  }

  /** As LocalSession's: a command sent; false where it couldn't be (its refusal, if any, comes later). */
  send(command: Command): boolean {
    return this.post(command) !== 0;
  }

  /**
   * As LocalSession's: the settings as they now stand, what differs from the session's sent as one change. Only the
   * settings the session has: the rest of a page's are its own (its cache, its workers), not everyone's.
   */
  settings(now: Record<string, Json>): void {
    const changes: Record<string, Json> = {}, has = this.replica.shared.settings;
    for (const [k, v] of Object.entries(now)) if (has.has(k) && !sameJson(has.get(k) ?? null, v)) changes[k] = v;
    if (Object.keys(changes).length) this.send({ type: 'settings', changes });
  }

  /** As LocalSession's, where the page tells its own opens: the server's session knows of its own. */
  opened(_source: unknown, _overrides: OverrideChange[]): void {}

  /** As LocalSession's (opened). */
  reopened(_overrides: OverrideChange[]): void {}

  /** As LocalSession's (opened). */
  failed(): void {}
}

/**
 * Who is connected to a session, for the status line: how many clients, and where they aren't all one user, each
 * user's name (with its count where it has several), names in order.
 */
export function connectedText(clients: ReadonlyMap<string, string>): string {
  const users = new Map<string, number>();
  for (const user of clients.values()) users.set(user, (users.get(user) ?? 0) + 1);
  const names = [...users.keys()].sort();
  const who = names.length > 1 ? `: ${names.map((u) => (users.get(u)! > 1 ? `${u} (${users.get(u)})` : u)).join(', ')}`
    : '';
  return `${clients.size} connected${who}`;
}
