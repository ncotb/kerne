// Why a command was refused: a code and data, which logic reads, and the one place their words are made.

import type { WorkKind } from './types.ts';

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
  'session.nothingToUndo': () => 'nothing to undo',
  'session.nothingToRedo': () => 'nothing to redo',
};

const WORK_WORDS: Record<WorkKind, string> = { open: 'a file is opening', mesh: 'the scene is meshing',
  detect: 'mesh edges are being detected', export: 'an export is under way' };

/** A refusal of a code, its words made. */
export function refusal<C extends RefusalCode>(code: C, data: RefusalData[C]): Refusal {
  return { code, data, message: REFUSAL_MESSAGES[code](data) } as Refusal;
}

/** Whether a result is a refusal of that code (its data then typed). */
export function isRefusal<C extends RefusalCode>(r: unknown, code?: C): r is Extract<Refusal, { code: C }> {
  const c = (r as { code?: unknown } | null | undefined)?.code;
  return typeof c === 'string' && c in REFUSAL_MESSAGES && (code === undefined || c === code);
}
