// A session's vocabulary: what a client asks for (commands), what every client is told in one order (events), and
// what the session's host is to do (effects). Everything here is JSON, so it crosses a network as it is: large data
// (meshes, models) is named inside a payload by its hash, never carried.

/** A JSON value. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** A node's appearance override: its slots, whatever the viewer keeps in them. */
export type Override = { [slot: string]: Json };

/** A node (by its tree path) and its override; null, none. */
export type OverrideChange = [path: string, override: Override | null];

/** What a session's work is: a file opened, the scene meshed again, mesh edges detected, an export. */
export type WorkKind = 'open' | 'mesh' | 'detect' | 'export';

/** Who caused an event. */
export interface Who {
  /** The client's id, unique among those connected. */
  client: string;
  /** Its user's name (every client's the same where the session has one identity). */
  user: string;
}

/** What a client asks for. */
export type Command =
  /** A source (files, import choices, a sub-tree: the host's to read) opened in place of the scene. */
  | { type: 'open'; source: Json }
  /**
   * Meshing and healing settings changed, by key (null: the key removed, so no setting holds null); `mesh`, the scene
   * meshed again with them.
   */
  | { type: 'settings'; changes: Record<string, Json>; mesh?: boolean }
  /** The scene meshed again with the settings as they are. */
  | { type: 'mesh' }
  /** The work under way stopped. */
  | { type: 'cancel' }
  /**
   * Overrides set or removed, each node's whole override as it is to be; `selection`, the selection after (what
   * acts on the selection and clears it).
   */
  | { type: 'appearance'; changes: OverrideChange[]; selection?: string[] }
  /** The selection replaced, added to or taken from. */
  | { type: 'select'; mode: 'set' | 'add' | 'remove'; paths: string[] }
  /** Mesh edge detection's values set. */
  | { type: 'detection'; values: Json }
  /** A run of mesh edge detection (what it runs on is the host's to read). */
  | { type: 'detect'; request: Json }
  /** An export (its format and options are the host's to read). */
  | { type: 'export'; request: Json }
  /** The last undoable change taken back, whoever made it. */
  | { type: 'undo' }
  /** The last change taken back made again. */
  | { type: 'redo' };

/**
 * What the host's pipeline says of its work: a type, the part it's about where it's about one, and whatever else,
 * as JSON. The session keeps the latest that a joining client needs (shared.ts's fold) and reads nothing else.
 * `blobs`: the hashes of every blob the event names, wherever in it, so a host knows which blobs the state still
 * needs without reading the rest.
 */
export type WorkEvent = { type: string; part?: number; blobs?: string[]; [key: string]: Json | undefined };

/** What the next undo and redo would take back and make again: each entry's kind, null where there's none. */
export interface Stacks {
  /** The kind of change the next undo takes back. */
  undo: UndoKind | null;
  /** The kind of change the next redo makes again. */
  redo: UndoKind | null;
  /**
   * The number of the event that last made the change the next undo takes back (its own, or the redo that made it
   * again); 0, none. A client with changes of its own compares it with theirs to find the newest.
   */
  undoAt: number;
  /** The number of the event that undid the change the next redo makes again; 0, none. */
  redoAt: number;
}

/** The kinds of change undo takes back. */
export type UndoKind = 'open' | 'settings' | 'appearance' | 'detection';

/** What an event says, without its place in the order. */
export type EventBody =
  /**
   * A source opened: the scene, overrides and selection gone. `restore` (an undo): the overrides and selection as
   * they were with that source, which the scene's own first overrides then don't replace.
   */
  | { type: 'opened'; source: Json; restore?: { overrides: OverrideChange[]; selection: string[] } }
  /** Nothing open (an open undone, where nothing was open before it). */
  | { type: 'closed' }
  /** Settings changed, by key (null: removed). */
  | { type: 'settings'; changes: Record<string, Json> }
  /** Overrides set or removed; `selection`, the selection replaced with them. */
  | { type: 'appearance'; changes: OverrideChange[]; selection?: string[] }
  /** The selection replaced, added to or taken from. */
  | { type: 'selection'; mode: 'set' | 'add' | 'remove'; paths: string[] }
  /** Mesh edge detection's values. */
  | { type: 'detection'; values: Json }
  /** Work begun; `request`, a detection run's or an export's. */
  | { type: 'began'; work: number; kind: WorkKind; request?: Json }
  /** What the work under way says. */
  | { type: 'work'; work: number; event: WorkEvent }
  /** Work over: done, cancelled (a cancel, or other work in its place) or failed; `detail`, the host's. */
  | { type: 'ended'; work: number; outcome: Outcome; detail?: Json }
  /** A client connected. */
  | { type: 'joined'; client: string; user: string }
  /** A client gone. */
  | { type: 'left'; client: string };

/** How work ended. */
export type Outcome = 'done' | 'cancelled' | 'failed';

/** An event as every client gets it. */
export type SessionEvent = EventBody & {
  /** Its place in the session's one order, from 1, without gaps. */
  seq: number;
  /** Who caused it; none for what the work says. */
  by?: Who;
  /** The event is an undo's or a redo's doing. */
  undone?: 'undo' | 'redo';
  /** The stacks after it, where it changed them. */
  stacks?: Stacks;
  /** The digest of the shared state after it (shared.ts's digest), on some events: a client's must be the same. */
  digest?: string;
};

/** What the host is to do after a command: start work, or stop the work it started. */
export type Effect =
  /**
   * Start work. `open`: the source to open. `mesh`: mesh the scene again. `detect` and `export`: their request.
   * `by`: who asked (an export's file is theirs). Whatever the work says goes to Session.report under `work`, its
   * end to Session.end.
   */
  | { start: number; kind: WorkKind; by: Who; source?: Json; request?: Json }
  /** Stop the work of that number: nothing it says after counts. */
  | { stop: number };
