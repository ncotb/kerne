// What a server and its clients say to each other on the session's connection (JSON text, one message a frame), and
// what a server asks of the pipeline that does its work. Types alone: the connection and the work are the hosts'.

import type { Refusal } from './codes.ts';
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
  | { type: 'refused'; id: number; refusal: Refusal }
  /** Nothing else was said for a while: the connection lives. */
  | { type: 'beat' };

/** Where work puts large data: bytes in, the name they're fetched by out. */
export interface BlobStore {
  /**
   * Bytes kept, to be fetched by the hash returned (SHA-256, hex); `kind` says what they are (`mesh`, `model`, ...)
   * for whoever encodes them. The same bytes give the same hash, kept once.
   */
  put(bytes: Uint8Array, kind: string): Promise<string>;
}

/** What does a session's work: the server gives it each start and stop the session's effects name. */
export interface Pipeline {
  /**
   * Work started (an effect's `start`): `say` each thing the work says (Session.report), large data put in `blobs`
   * and named in what's said by its hash; resolves with how it ended (Session.end) and the end's detail. After
   * `stop` for its number, what it says counts for nothing and it should end soon.
   */
  start(effect: Extract<Effect, { start: number }>, say: (event: WorkEvent) => void, blobs: BlobStore):
    Promise<{ outcome: Outcome; detail?: Json }>;
  /** Work stopped (an effect's `stop`). */
  stop(work: number): void;
}
