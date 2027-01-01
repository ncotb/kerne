// Why a command was refused: a code and data, which logic reads, and the one place their words are made.

import type { Json, WorkKind } from './types.ts';

/** Each refusal's data, by its code. */
export interface RefusalData {
  /** The command isn't one: `at`, the field that's wrong (the command's type where that is). */
  'session.malformed': { at: string };
  /** No client of that id is connected. */
  'session.unknownClient': { client: string };
  /** A client of that id is connected already. */
  'session.clientTaken': { client: string };
  /** Nothing is open: `command`, what needed a scene. */
  'session.nothingOpen': { command: string };
  /** Work is under way that the command can't run beside or take the place of. */
  'session.busy': { command: string; work: WorkKind };
  /** No work is under way to cancel. */
  'session.noWork': Record<string, never>;
  /** A source is open, and the command is for an optree. */
  'session.noTree': { command: string };
  /**
   * An edit of the optree can't be made: `index`, which of the command's; `why`, the optree's own refusal or reading
   * of its text (`problem`: kerne-optree's, with its code and data), or text that holds the rollback bar or a record
   * (`notNodes`), no node (`empty`), not exactly one operation where one is to be changed (`notOperation`), or a
   * detail's edit whose part is no stable name or whose details are empty or start with one (`notDetail`).
   */
  'session.edit': { index: number; why: 'optree' | 'notNodes' | 'empty' | 'notOperation' | 'notDetail';
    problem?: Json };
  /** Nothing to undo. */
  'session.nothingToUndo': Record<string, never>;
  /** Nothing to redo. */
  'session.nothingToRedo': Record<string, never>;
}

/** A refusal's code. */
export type RefusalCode = keyof RefusalData;

/** A command refused: its code, its data, and the words for people (made from the data, never read back). */
export type Refusal = { [C in RefusalCode]: { code: C; data: RefusalData[C]; message: string } }[RefusalCode];

/** Each code's words. */
export const REFUSAL_MESSAGES: { [C in RefusalCode]: (data: RefusalData[C]) => string } = {
  'session.malformed': (d) => `not a command: ${d.at}`,
  'session.unknownClient': (d) => `no client ${d.client} is connected`,
  'session.clientTaken': (d) => `a client ${d.client} is connected already`,
  'session.nothingOpen': (d) => `${d.command}: nothing is open`,
  'session.busy': (d) => `${d.command}: not while ${WORK_WORDS[d.work]}`,
  'session.noWork': () => 'nothing to cancel',
  'session.noTree': (d) => `${d.command}: a source is open, not an operation tree`,
  'session.edit': (d) => `edit ${d.index + 1} can't be made: ${EDIT_WORDS[d.why](d.problem)}`,
  'session.nothingToUndo': () => 'nothing to undo',
  'session.nothingToRedo': () => 'nothing to redo',
};

const WORK_WORDS: Record<WorkKind, string> = { run: 'the operations are running', load: 'a file is loading',
  save: 'a save is under way', open: 'a file is opening', mesh: 'the scene is meshing',
  detect: 'mesh edges are being detected', export: 'an export is under way' };

const EDIT_WORDS: Record<RefusalData['session.edit']['why'], (problem: Json | undefined) => string> = {
  optree: (p) => String((p as { message?: Json } | undefined)?.message ?? 'refused'),
  notNodes: () => 'its text holds more than operations and groups',
  empty: () => 'its text holds no node',
  notOperation: () => 'its text is not one operation',
  notDetail: () => 'it names no part and two details of it',
};

/**
 * A host's own refusal of a command (a source it can't read: SessionOptions.checkOpen): a code of the host's, not
 * one of the session's, with its data and words.
 */
export interface HostRefusal {
  /** The host's code, outside the `session.` names. */
  code: string;
  /** Its data. */
  data: Json;
  /** Its words, for people. */
  message: string;
}

/** A refusal of a code, its words made. */
export function refusal<C extends RefusalCode>(code: C, data: RefusalData[C]): Refusal {
  return { code, data, message: REFUSAL_MESSAGES[code](data) } as Refusal;
}

/** Whether a result is one of the session's refusals, of that code where one is given (its data then typed). */
export function isRefusal<C extends RefusalCode>(r: unknown, code?: C): r is Extract<Refusal, { code: C }> {
  const c = (r as { code?: unknown } | null | undefined)?.code;
  return typeof c === 'string' && c in REFUSAL_MESSAGES && (code === undefined || c === code);
}

/** Whether a command's result is a refusal, the session's or the host's: not its events. */
export function isRefused(r: unknown): r is Refusal | HostRefusal {
  const x = r as { code?: unknown; message?: unknown; events?: unknown } | null | undefined;
  return typeof x?.code === 'string' && typeof x.message === 'string' && x.events === undefined;
}
