// What a server and its clients say to each other on the session's connection (JSON text, one message a frame), and
// what a server asks of the pipeline that does its work. Types alone: the connection and the work are the hosts'.

import type { HostRefusal, Refusal } from './codes.ts';
import type { Shared } from './shared.ts';
import type { Effect, EventBody, Json, Outcome, SessionEvent, Stacks, WorkEvent } from './types.ts';

/** A client's message: a command (parseCommand reads it), with a number of the client's own for its answer. */
export interface ClientMessage {
  /** The client's number for the command: a refusal names it. */
  id: number;
  /** The command, as Session.command takes it. */
  command: unknown;
}

/** A server's message. */
export type ServerMessage =
  /** The first, once: who the client is, and the events that make the state as it is (Replica.join). */
  | { type: 'welcome'; client: string; user: string; seq: number; events: (EventBody & { stacks?: Stacks })[] }
  /** An event, in order (Replica.apply). */
  | { type: 'event'; event: SessionEvent }
  /** The client's command of that number refused. */
  | { type: 'refused'; id: number; refusal: Refusal | HostRefusal }
  /**
   * The client's command of that number taken: said to it alone, after the events the command made (none, where it
   * changed nothing; the beginning of the work it started among them). Every command gets this or a refusal.
   */
  | { type: 'taken'; id: number }
  /** Nothing else was said for a while: the connection lives. */
  | { type: 'beat' };

/** Where work puts large data: bytes in, the name they're fetched by out. */
export interface BlobStore {
  /**
   * Bytes kept, to be fetched by the hash returned (SHA-256, hex); `kind` says what they are (`mesh`, `model`, ...)
   * for whoever encodes them. The same bytes give the same hash, kept once. With `hash`, the caller has computed it
   * and vouches for it (a pipeline in a worker thread, so the host's thread neither hashes nor copies a large array):
   * the store takes it as given and keeps the bytes as they are, which are its own (the caller keeps no view of them).
   * A hash is trusted only from the host's own code, never from a client.
   */
  put(bytes: Uint8Array, kind: string, hash?: string): Promise<string>;
}

/** What a host gives the work it starts. */
export interface WorkHost {
  /** Says a thing the work says (Session.report): every blob it names put first, and listed in its `blobs`. */
  say(event: WorkEvent): void;
  /** Where large data goes. */
  blobs: BlobStore;
  /**
   * A file a source names (an entry of its `files`, the host's to resolve: a path in one of its roots, an upload),
   * read: its name and bytes.
   */
  read(file: Json): Promise<{ name: string; bytes: Uint8Array }>;
  /**
   * The bytes of the source an optree's import names (its name, its URL where it has one, its size and SHA-256),
   * where the host has them or can fetch them; undefined where it can't. Whoever asks checks the hash. A file the
   * source names beside it (a .gltf's buffer, an OBJ's materials) is asked for by its own name and hash, with no
   * size, and `beside`: the import's source, which says where to look.
   */
  source?(named: { name: string; url?: string; size?: number; sha256: string;
    beside?: { name: string; url?: string; sha256: string } }): Promise<Uint8Array | undefined>;
  /**
   * The session's state, to read: the optree to run, the settings to mesh with, detection's values, the overrides
   * an export applies and a save writes.
   */
  shared: Shared;
}

/** What does a session's work: the server gives it each start and stop the session's effects name. */
export interface Pipeline {
  /**
   * Work started (an effect's `start`); resolves with how it ended (Session.end) and the end's detail: an export's,
   * `{ blob, name }`, its file put in the host's blobs under kind `export`. A `load` says the file's text as
   * `{ type: 'tree', text }` before anything of its scene; a run (a load's too) says `{ type: 'ran', ... }`, its
   * operations' outcomes and the names they made, before its `scene`; a save says `{ type: 'saved', file? }` once
   * written, `file` where the session's file is now another. After `stop` for its number, what it
   * says counts for nothing and it should end soon.
   */
  start(effect: Extract<Effect, { start: number }>, host: WorkHost): Promise<{ outcome: Outcome; detail?: Json }>;
  /** Work stopped (an effect's `stop`). */
  stop(work: number): void;
}
