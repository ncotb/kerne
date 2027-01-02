// The server of a viewer working alone: what kerne-cli serve is to its clients, for one client (the page) and with no
// network. It holds the session (kerne-session's Session), the blobs its work puts, by hash, and the loop that starts
// and stops work in a pipeline (kerne-session's Pipeline: createPipeline in a worker of its own, so a command is
// answered while a model is imported). It says what a server says (ServerMessage) and takes what a client writes
// (ClientMessage), so the page is the session's client here as under a server (remote-session.ts). Files are the
// page's: a load's file and an import's source are asked of it (`read`, `source`).
//
// Blobs are kept while the session's state names them (its scene, its run, its parts' events, its end), while the
// work that put them is under way, and, an end's own (an export's or a save's file and what it says, named by the
// end's detail, however it ended: one refused says why in a blob), until taken once (`take`) or until another end
// names blobs. Nothing here knows what carries its messages (local-server-worker.ts does).

import { isRefused, Session, type Effect, type HostRefusal, type Json, type Pipeline, type ServerMessage,
  type SessionEvent, type WorkEvent, type WorkHost } from '@ncotb/kerne-session';

/** The page, as the session knows it. */
const PAGE = { client: 'page', user: 'page' };

/** What a LocalServer is made with. */
export interface LocalServerOptions {
  /** What does the session's work. */
  pipeline: Pipeline;
  /** The settings the session starts with (the page's, as they stand). */
  settings?: Record<string, Json>;
  /** Edge detection's values it starts with. */
  detection?: Json;
  /** A file a load names, read (WorkHost.read): the page's to find. */
  read: WorkHost['read'];
  /** An import's source's bytes (WorkHost.source): the page's to find. */
  source: NonNullable<WorkHost['source']>;
  /** A message for the page. */
  send(m: ServerMessage): void;
}

/** The hashes a work event names: its `blobs`. */
function blobsOf(ev: WorkEvent | undefined, into: Set<string>): void {
  const list = ev?.blobs;
  if (Array.isArray(list)) for (const h of list) if (typeof h === 'string') into.add(h);
}

/**
 * The blobs an end's detail names: an export's or a save's file (`blob`), its second file (`second.blob`), what it
 * has to say (`diagnostics`, `notes`).
 */
function endBlobs(detail: Json | undefined): string[] {
  const d = (detail ?? {}) as { blob?: unknown; second?: { blob?: unknown } | null; diagnostics?: unknown;
    notes?: unknown };
  return [d.blob, d.second?.blob, d.diagnostics, d.notes].filter((h): h is string => typeof h === 'string');
}

/** The server of a viewer working alone (the file's comment). */
export class LocalServer {
  private readonly o: LocalServerOptions;
  private readonly session: Session;
  private readonly blobs = new Map<string, Uint8Array>();
  /** What each work under way has put. */
  private readonly fresh = new Map<number, Set<string>>();
  /** What the last end that named blobs named, until taken. */
  private ended = new Set<string>();
  private joined = false;

  /** A server with its session, nothing loaded, nobody joined. */
  constructor(o: LocalServerOptions) {
    this.o = o;
    this.session = new Session({ digestEvery: 0, ...(o.settings ? { settings: o.settings } : {}),
      ...(o.detection === undefined ? {} : { detection: o.detection }) });
  }

  /** A blob's bytes, the store's own (not to be given away: a copy is); undefined where it isn't kept. */
  blob(hash: string): Uint8Array | undefined {
    return this.blobs.get(hash);
  }

  /** How many blobs are kept, and their bytes. */
  get kept(): { blobs: number; bytes: number } {
    let bytes = 0;
    for (const b of this.blobs.values()) bytes += b.byteLength;
    return { blobs: this.blobs.size, bytes };
  }

  /**
   * A blob an end's detail named (an export's file), given away: the bytes are the caller's, their buffer theirs
   * alone and whole (to transfer), and it's kept no longer unless the state names it too. So a copy where the blob
   * is still kept, or where its bytes are part of a buffer that holds more (a pair's two files can be one buffer's).
   */
  take(hash: string): Uint8Array | undefined {
    const bytes = this.blobs.get(hash);
    if (this.ended.delete(hash)) this.sweep();
    if (!bytes) return undefined;
    const whole = bytes.byteLength === bytes.buffer.byteLength;
    return this.blobs.has(hash) || !whole ? bytes.slice() : bytes;
  }

  /** The page joins, or joins again (a connection made anew): welcomed with the state as it is. */
  join(): void {
    if (this.joined) this.session.leave(PAGE.client);
    const joined = this.session.join(PAGE);
    if (isRefused(joined)) throw new Error('the page couldn\'t join its own session');
    this.joined = true;
    this.o.send({ type: 'welcome', ...PAGE, seq: joined.joiner.seq, events: joined.joiner.events });
  }

  /** A client's message, as text (ClientMessage): answered taken or refused, after the events it made. */
  message(text: string): void {
    let msg: { id?: unknown; command?: unknown };
    try {
      msg = JSON.parse(text) as typeof msg;
    } catch {
      msg = {};
    }
    if (msg === null || typeof msg !== 'object') msg = {};
    const id = typeof msg.id === 'number' ? msg.id : -1;
    const r = this.session.command(PAGE.client, id < 0 ? undefined : msg.command);
    if (isRefused(r)) {
      this.o.send({ type: 'refused', id, refusal: r as HostRefusal });
      return;
    }
    this.broadcast(r.events);
    this.run(r.effects);
    if (r.events.length) this.sweep();
    this.o.send({ type: 'taken', id });
  }

  private broadcast(events: readonly SessionEvent[]): void {
    for (const event of events) this.o.send({ type: 'event', event });
  }

  /** Every blob nothing names any longer let go. */
  private sweep(): void {
    const s = this.session.shared, named = new Set<string>(this.ended);
    for (const ev of [s.scene, s.ran, s.done]) blobsOf(ev, named);
    for (const kept of s.parts.values()) for (const ev of kept.values()) blobsOf(ev, named);
    for (const put of this.fresh.values()) for (const h of put) named.add(h);
    for (const h of this.blobs.keys()) if (!named.has(h)) this.blobs.delete(h);
  }

  private run(effects: readonly Effect[]): void {
    for (const e of effects) {
      if ('stop' in e) {
        try { this.o.pipeline.stop(e.stop); } catch { /* (the work's own fault: its end says what it says) */ }
        continue;
      }
      const work = e.start, put = new Set<string>();
      let over = false;
      this.fresh.set(work, put);
      const end = (outcome: 'done' | 'cancelled' | 'failed', detail?: Json) => {
        over = true;
        const named = endBlobs(detail).filter((h) => this.blobs.has(h));
        if (named.length) this.ended = new Set(named);
        const events = this.session.end(work, outcome, detail);
        this.fresh.delete(work);
        this.broadcast(events);
        this.sweep();
      };
      const host: WorkHost = {
        // (The session takes nothing of a work that has ended or been stopped.)
        say: (ev) => this.broadcast(this.session.report(work, ev)),
        // (Only the pipeline's puts come here: a hash given is our own worker's.)
        blobs: { put: async (bytes, _kind, hash) => {
          if (hash === undefined) throw new Error('a blob put without its hash');
          if (!over) {
            if (!this.blobs.has(hash)) this.blobs.set(hash, bytes);
            put.add(hash);
          }
          return hash;
        } },
        read: this.o.read,
        source: this.o.source,
        shared: this.session.shared,
      };
      let started: Promise<{ outcome: 'done' | 'cancelled' | 'failed'; detail?: Json }>;
      try {
        started = Promise.resolve(this.o.pipeline.start(e, host));
      } catch (err) {
        started = Promise.reject(err);
      }
      started.then((r) => end(r.outcome, r.detail),
        (err: unknown) => end('failed', { said: err instanceof Error ? err.message : String(err) }));
    }
  }
}
