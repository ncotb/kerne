// A session's client's connection, without its socket (connection-worker.ts has that): the server's messages sorted
// into what the viewer takes in its model worker's place. The work a session's events say (a scene, its parts'
// meshes, the end) is kept here as it came, hashes and all, from the last open on, so the viewer can ask for the
// scene at any time (`load`) and be told it from its start: each event decoded (kerne-pipeline's client-events.ts),
// its blobs fetched, and posted under the load's number in the order the server said them, however the fetches end.
//
// A load is told the scene whole: everything said since the open, to the end (`done`) of the last work that makes
// its meshes. An end with more meshing begun after it isn't the scene's, so it's left out, and the last one is told
// after everything else. Meshing begun once a load has been told its end is new work on a scene the page shows: the
// page is asked to load again (`reload`), and is then told the scene with its meshes as they come. Edges found by
// a detection run after a load's end are told under that load as they come (`edges`), the one thing said after it.
//
// A scene made by running an optree (work of kind `run` or `load`, and meshing again where the scene is a run's, which
// runs the tree again) is another scene each time: what was said of the one before is set aside as its work begins,
// and no load again is asked (the page loads when the session says the work began). Should the work end with no scene
// said (failed, or stopped with none to follow), the one before is the scene still, and is told to a load as before.
//
// The events are kept as the server said them, never decoded: decoded arrays are handed to the page (transferred),
// and a blob asked for again comes from the browser's cache.

import { decodeWorkEvent, DecodeError, type ClientEvent, type FetchBlob, type RanEvent }
  from '@ncotb/kerne-pipeline/client-events';
import type { Made } from '@ncotb/kerne-optree/text';
import type { CrossedError } from '@ncotb/kerne-pipeline/pipeline-port';
import type { TessellationSettings } from '@ncotb/kerne-pipeline/settings';
import type { EventBody, Json, ServerMessage, WorkEvent, WorkHost, WorkKind } from '@ncotb/kerne-session';
import { SLOTS } from './mesh-lending.ts';

/** What the page says to the connection (the worker's messages in). */
export type ToConnection =
  /** The server's address (the page's base), once: the socket is made, and made again whenever it closes. */
  | { type: 'connect'; base: string }
  /** The scene asked for, from its start, its events to come under `load`. */
  | { type: 'load'; load: number }
  /**
   * The meshing again under way (or just ended) asked for, its events alone to come under `load`, for a page that
   * shows the scene and keeps it; an error (`noMeshing`) where the scene's last work isn't meshing again.
   */
  | { type: 'remesh'; load: number }
  /** As the model worker's: answered `cancelled` at once (the work is the server's: a command stops it). */
  | { type: 'cancel'; id: number }
  /** A part's B-rep model asked for by its blob (a mesh or held event's `modelBlob`), answered `model`. */
  | { type: 'model'; load: number; part: number; hash: string }
  /** A message's text for the server. */
  | { type: 'send'; text: string }
  /**
   * Joined again to the scene the page shows whole: the load that told it goes on (the edges a detection run finds
   * are still its). Answered `kept`: false where it can't (that load wasn't told to its end), so the page loads.
   */
  | { type: 'keep'; n: number }
  /** Answered `synced` once everything the server's messages so far have to say to the page is posted. */
  | { type: 'sync'; n: number }
  /** The socket dropped and made again (the session's client asks, to join anew). */
  | { type: 'again' }
  | ToLocalServer;

/** What the page says only to its own server (local-server-worker.ts), a viewer working alone. */
export type ToLocalServer =
  /**
   * In `connect`'s place, once: the server made, with the settings and edge detection's values its session starts
   * with, and its pipeline's worker set up (the settings a session's lay over, the pool's workers).
   */
  | { type: 'local'; settings: Record<string, Json>; detection: Json; defaults: TessellationSettings;
    workers: number }
  /** A `read` or `source` answered: the bytes (given away), none where the page has none, or why it failed. */
  | { type: 'file'; id: number; name?: string; bytes?: Uint8Array; error?: CrossedError }
  /** An end's blob asked for (an export's or a save's file), answered `blob`. */
  | { type: 'take'; n: number; hash: string };

/** What the connection says to the page. */
/** A run's `ran` as it crosses to the page: its names as their rows (a table's class doesn't cross threads). */
export type CrossedRan = Omit<RanEvent, 'names'> & { names: [string, Made][] };

export type FromConnection =
  /** The scene's events, as the model worker's a load's, and what ended it without one. */
  | ((Exclude<ClientEvent, RanEvent> | CrossedRan | { type: 'error'; message: string; code?: string })
    & { load: number })
  | { type: 'cancelled'; id: number }
  /** A part's model asked for (`model`): its buffer, the page's to hold, or none where it couldn't be fetched. */
  | { type: 'model'; load: number; part: number; model?: ArrayBuffer }
  /** A message of the server's, as text, for the session's client (remote-session.ts). */
  | { type: 'wire'; text: string }
  /** The socket closed, or nothing was heard on it for too long. */
  | { type: 'link'; state: 'closed' | 'silent' }
  /** The scene shown is being meshed again: to be loaded again. */
  | { type: 'reload' }
  /** A `keep`'s answer. */
  | { type: 'kept'; n: number; ok: boolean }
  /** A `sync`'s answer. */
  | { type: 'synced'; n: number }
  /** A load (or a meshing again followed) told to its end: what it took here, for people measuring a network. */
  | { type: 'measured'; measure: LoadMeasure }
  | FromLocalServer;

/** What only the page's own server says to it. */
export type FromLocalServer =
  /** A file a load names asked for (WorkHost.read), answered `file`. */
  | { type: 'read'; id: number; file: Json }
  /** An import's source asked for (WorkHost.source), answered `file`. */
  | { type: 'source'; id: number; named: Parameters<NonNullable<WorkHost['source']>>[0] }
  /** A `take`'s answer: the blob's bytes, the page's to keep; none where it isn't kept. */
  | { type: 'blob'; n: number; bytes?: Uint8Array };

/** What telling a scene took in the connection: the time from its asking to its end, and the blobs fetched for it. */
export interface LoadMeasure { ms: number; blobs: number; bytes: number }

/** A command's round trips to the server, in ms: of `n` tries (roundTrips). */
export interface RoundTrips { n: number; min: number; median: number; max: number }

/** Times in ms summed up as RoundTrips (the median of an even count the lower middle one); none of none. */
export function roundTrips(ms: readonly number[]): RoundTrips | undefined {
  if (!ms.length) return undefined;
  const s = [...ms].sort((a, b) => a - b);
  return { n: s.length, min: s[0]!, median: s[(s.length - 1) >> 1]!, max: s[s.length - 1]! };
}

/**
 * The parts' B-rep models a client's page asks its server for: each part's model is fetched only once something
 * reads it (Details, the tree's rows of its faces and edges), and once per load, however often it's read meanwhile.
 */
export class ModelWants {
  private readonly blobs = new Map<number, Map<number, string>>();
  private readonly asked = new Set<string>();
  /** The blob each part's model was last asked by, under any load. */
  private readonly had = new Map<number, string>();

  /**
   * A load's part's model's blob, as its mesh or held event names it (a later one replaces it, to be asked again).
   * Returns true where the part's model was asked by another blob: the one the page has (or is getting) is stale,
   * its model made again (healed otherwise, meshing again), so it's to be asked now (`want`).
   */
  named(load: number, part: number, hash: string): boolean {
    let of = this.blobs.get(load);
    if (!of) this.blobs.set(load, (of = new Map()));
    of.set(part, hash);
    const had = this.had.get(part);
    return had !== undefined && had !== hash;
  }

  /** The blob to ask for a load's part's model, the first time it's wanted; none where it's asked or unknown. */
  want(load: number, part: number): string | undefined {
    const hash = this.blobs.get(load)?.get(part);
    if (hash === undefined) return undefined;
    const key = `${load} ${part} ${hash}`;
    if (this.asked.has(key)) return undefined;
    this.asked.add(key);
    this.had.set(part, hash);
    return hash;
  }

  /** Every load forgotten (another scene). */
  clear(): void {
    this.blobs.clear();
    this.asked.clear();
    this.had.clear();
  }
}

type Entry = { began: WorkKind } | { said: WorkEvent } | { failed: { message: string; code?: string } };

interface Run {
  load: number;
  /** Nothing more of it is posted (another load, another scene, a failure). */
  dead: boolean;
  /** It has been told its end: what follows isn't its. */
  ended: boolean;
}

/**
 * The server's silence, timed where the socket is: it says something at least every beat, so nothing heard for
 * `limit` ms means the connection is lost.
 */
export class Silence {
  private readonly limit: number;
  private last: number;
  private quiet = false;

  /** `now`: the time, in ms. */
  constructor(limit: number, now: number) {
    this.limit = limit;
    this.last = now;
  }

  /** Something heard; true where it ends a silence. */
  heard(now: number): boolean {
    this.last = now;
    const was = this.quiet;
    this.quiet = false;
    return was;
  }

  /** Called often; true once as a silence passes the limit. */
  tick(now: number): boolean {
    if (this.quiet || now - this.last <= this.limit) return false;
    return this.quiet = true;
  }
}

/** Whether work of this kind makes a scene's meshes (its `done` ends a load). */
const meshes = (kind: WorkKind | undefined) => kind === 'open' || kind === 'mesh' || kind === 'run'
  || kind === 'load';

/** The distinct buffers of the typed arrays in a value (objects and arrays, a few deep), to transfer. */
function buffersOf(value: unknown, into: Set<ArrayBuffer>, depth = 4): void {
  if (value === null || typeof value !== 'object') return;
  if (ArrayBuffer.isView(value)) {
    if (value.buffer instanceof ArrayBuffer && value.buffer.byteLength) into.add(value.buffer);
    return;
  }
  if (depth === 0) return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) buffersOf(value[i], into, depth - 1);
    return;
  }
  for (const v of Object.values(value)) buffersOf(v, into, depth - 1);
}

/** An event's buffers: a scene's are its parts' meshes' (its tree holds none, and is large). */
export function transferOf(ev: ClientEvent): ArrayBuffer[] {
  const out = new Set<ArrayBuffer>();
  if (ev.type === 'scene') {
    for (const p of ev.scene.parts) {
      for (const m of p.meshesFromFile ?? []) buffersOf(m, out);
      for (const k of SLOTS) buffersOf(p[k], out);
    }
  } else buffersOf(ev, out);
  return [...out];
}

/** The server's messages sorted for the viewer (the file's comment). */
export class SceneStream {
  private readonly fetch: FetchBlob;
  private readonly post: (m: FromConnection, transfer: ArrayBuffer[]) => void;
  private log: Entry[] = [];
  private readonly kinds = new Map<number, WorkKind>();
  // A run's work under way that has said no scene yet, and what was said of the scene before it.
  private running: { work: number; before: Entry[] } | undefined;
  private run: Run | undefined;
  // The run a welcome found told to its end, the page's to keep (`keep`) or replace (a load), and what was said
  // since that it's to be told if kept.
  private held: Run | undefined;
  private late: Entry[] = [];
  private queue: Promise<void> = Promise.resolve();

  /** `fetch`: a blob's bytes by its hash; `post`: a message for the page, with the buffers to transfer. */
  constructor(fetch: FetchBlob, post: (m: FromConnection, transfer: ArrayBuffer[]) => void) {
    this.fetch = fetch;
    this.post = post;
  }

  /** A message of the server's. */
  message(m: ServerMessage): void {
    if (m.type === 'welcome') {
      const run = this.run ?? this.held, told = run && run.ended && !run.dead;
      this.forget();
      for (const ev of m.events) this.take(ev, false);
      // (The state may be the one that run told: the page knows, and says.)
      if (run && told && this.log.some((e) => 'said' in e && e.said.type === 'scene')) {
        run.dead = false;
        this.held = run;
      }
    } else if (m.type === 'event') this.take(m.event, true);
  }

  /** Another scene, or none: the last one's events and its load are done with. */
  private forget(): void {
    this.log = [];
    this.kinds.clear();
    this.running = undefined;
    if (this.run) this.run.dead = true;
    this.run = undefined;
    this.unhold();
  }

  private unhold(): void {
    if (this.held) this.held.dead = true;
    this.held = undefined;
    this.late = [];
  }

  /** The run a welcome found told to its end is the page's load still: false where there's none. */
  keep(): boolean {
    const run = this.held;
    if (!run) return false;
    const late = this.late;
    this.held = undefined;
    this.late = [];
    this.run = run;
    for (const e of late) this.tell(run, e);
    return true;
  }

  private take(ev: EventBody, live: boolean): void {
    if (ev.type === 'opened' || ev.type === 'closed') this.forget();
    else if (ev.type === 'began') {
      this.kinds.set(ev.work, ev.kind);
      if (!meshes(ev.kind)) return;
      if (ev.kind !== 'open' && (ev.kind !== 'mesh' || this.log.some((e) => 'said' in e && e.said.type === 'ran'))) {
        // (A run on a run that said no scene: the scene is still the one before both.)
        this.running = { work: ev.work, before: this.running?.before ?? this.log };
        this.log = [{ began: ev.kind }];
        if (this.run) this.run.dead = true;
        this.run = undefined;
        this.unhold();
        return;
      }
      // (Meshing again on a scene whose load has been told its end; a load still going is told it as it comes. An
      // open's own work begins with no scene yet.)
      const again = live && (!this.run || this.run.ended)
        && this.log.some((e) => 'said' in e && e.said.type === 'scene');
      this.add({ began: ev.kind });
      if (again) this.say(undefined, Promise.resolve({ type: 'reload' }));
    } else if (ev.type === 'work') {
      // (An export's progress is its asker's, not the scene's.)
      // (Edges a detection run finds on a scene whose load has been told its end are told it still, as they come.)
      const kind = this.kinds.get(ev.work);
      if (ev.event.type === 'scene' && this.running?.work === ev.work) this.running = undefined;
      if (kind !== 'export') this.add({ said: ev.event }, kind === 'detect' && ev.event.type === 'edges');
    } else if (ev.type === 'ended') {
      if (ev.outcome === 'failed' && meshes(this.kinds.get(ev.work))) {
        const d = (ev.detail ?? {}) as { error?: unknown; code?: unknown };
        this.add({ failed: { message: typeof d.error === 'string' ? d.error : 'the server\'s work failed',
          ...(typeof d.code === 'string' ? { code: d.code } : {}) } });
      }
      if (this.running?.work === ev.work) {
        // (No scene came of it: the one before is the scene still. A load told of this work has been told its end, a
        // failure's, or waits as one stopped does.)
        this.log = this.running.before;
        this.running = undefined;
        if (this.run && !this.run.ended) this.run.dead = true;
        this.run = undefined;
      }
    }
  }

  /** `after`: told to a load that has been told its end, too. */
  private add(e: Entry, after = false): void {
    this.log.push(e);
    if (this.run && (!this.run.ended || after)) this.tell(this.run, e);
    else if (!this.run && this.held && after) this.late.push(e);
  }

  /** The scene from its start, under `load`: what has been said of it, then the rest as it comes. */
  load(load: number): void {
    this.unhold();
    if (this.run) this.run.dead = true;
    const run = this.run = { load, dead: false, ended: false };
    // An end (or a failure) is the scene's only with no meshing begun after it; told last, after the edges a
    // detection run found since.
    let last: Entry | undefined;
    for (const e of this.log) {
      if ('began' in e) last = undefined;
      else if ('failed' in e || e.said.type === 'done') last = e;
    }
    for (const e of this.log) if ('said' in e && e.said.type !== 'done') this.tell(run, e);
    if (last) this.tell(run, last);
  }

  /**
   * The last meshing again alone, under `load`: what it has said, then the rest as it comes, to its end. For a page
   * that shows the scene as it was before it (asked `reload`) and keeps what it draws meanwhile.
   */
  remesh(load: number): void {
    this.unhold();
    if (this.run) this.run.dead = true;
    const run: Run = this.run = { load, dead: false, ended: false };
    // (The log's works are the scene's open, first, and meshings again after it.)
    const from = this.log.findLastIndex((e) => 'began' in e && e.began === 'mesh');
    if (from < 0) {
      run.ended = true;
      this.say(run, Promise.resolve({ type: 'error', load, message: 'no meshing again to follow',
        code: 'noMeshing' }), true);
      return;
    }
    for (let i = from + 1; i < this.log.length; i++) this.tell(run, this.log[i]!);
  }

  private tell(run: Run, e: Entry): void {
    if ('began' in e) return;
    if ('failed' in e) {
      run.ended = true;
      this.say(run, Promise.resolve({ type: 'error', ...e.failed, load: run.load }), true);
      return;
    }
    if (e.said.type === 'done') run.ended = true;
    this.say(run, decodeWorkEvent(e.said, this.fetch).then((ev) => (ev.type === 'ran'
      ? { ...ev, names: [...ev.names.entries()], load: run.load } : { ...ev, load: run.load })));
  }

  /**
   * A message posted after every one before it, whenever it's ready; a run's own, only while the run lives. One that
   * can't be made (a blob not fetched) ends its run with an error; `last`: the run's last, whatever follows.
   */
  private say(run: Run | undefined, made: Promise<FromConnection>, last = false): void {
    // (Its failure is taken in turn below: seen now, so it isn't reported as unhandled while earlier ones wait.)
    made.catch(() => {});
    this.queue = this.queue.then(async () => {
      if (run?.dead) return;
      let m: FromConnection;
      try {
        m = await made;
      } catch (e) {
        if (!run || run.dead) return;
        run.dead = true;
        this.post({ type: 'error', load: run.load, message: (e as Error).message ?? String(e),
          ...(e instanceof DecodeError ? { code: e.code } : {}) }, []);
        return;
      }
      if (run?.dead) return;
      if (last && run) run.dead = true;
      this.post(m, 'load' in m && m.type !== 'error' ? transferOf(m as ClientEvent) : []);
    });
  }

  /** Resolves once everything said so far is posted. */
  idle(): Promise<void> {
    return this.queue;
  }
}
