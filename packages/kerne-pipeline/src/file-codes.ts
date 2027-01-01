// What saving or loading kerne's own file has to say: a code and data, which logic reads, and the one place their
// words are made.

import type { FileProblem } from '@ncotb/kerne-file';
import type { FragmentProblem } from './fragment-codes.ts';

/** Each note's data, by its code. */
export interface FileNoteData {
  /** Saving: an import with no fragment at hand, so the file holds nothing of it and a load imports it again. */
  'save.noFragment': { operation: string };
  /** Saving: an import that keeps its source, whose source's bytes aren't at hand: the file holds none. */
  'save.noSource': { operation: string; sha256: string; resource?: string };
  /**
   * Saving with meshes: a part of the last run's scene with no mesh kept for it (the run stopped first, or its
   * meshing failed), so the file holds none and a load meshes it; `key` its geometry key.
   */
  'save.noMesh': { key: string };
  /** Loading: a blob the archive can't give (an entry cut short, a checksum that fails): left out. */
  'load.blob': { kind: string; key: string; problem: FileProblem };
  /** Loading: a part's entry that can't be read: left out, so the fragments that name it are too. */
  'load.part': { key: string; problem: FragmentProblem };
  /** Loading: an import's fragment that can't be read: left out, so the import is made again from its source. */
  'load.fragment': { key: string; problem: FragmentProblem };
  /** Opening an import's source: the bytes found have another SHA-256 than the import records: not used. */
  'load.sourceChanged': { name: string; sha256: string; actual: string };
}

/** A note's code. */
export type FileNoteCode = keyof FileNoteData;

/** A note: its code, its data, and the words for people (made from the data, never read back). */
export type FileNote = { [C in FileNoteCode]: { code: C; data: FileNoteData[C]; message: string } }[FileNoteCode];

/** Each note's words, made from its data. */
export const FILE_NOTE_MESSAGES: { [C in FileNoteCode]: (data: FileNoteData[C]) => string } = {
  'save.noFragment': (d) => `import ${d.operation} has not been made, so the file holds nothing of it: `
    + 'loading the file imports its source again',
  'save.noSource': (d) => `import ${d.operation} keeps its source, but ${d.resource !== undefined
    ? `the bytes of ${d.resource}, a file beside it,` : 'the source\'s bytes'} are not at hand: the file holds none`,
  'save.noMesh': (d) => `part ${d.key} has no mesh at hand, so the file holds none: loading the file meshes it`,
  'load.blob': (d) => `${d.kind}/${d.key} can't be read from the file: ${d.problem.message}`,
  'load.part': (d) => `part ${d.key} can't be read from the file: ${d.problem.message}`,
  'load.fragment': (d) => `fragment ${d.key} can't be read from the file, so its import is made again from its `
    + `source: ${d.problem.message}`,
  'load.sourceChanged': (d) => `${d.name} has changed since it was imported `
    + `(SHA-256 ${d.actual}, recorded ${d.sha256}): not used`,
};

/** A note of a code, its words made from its data. */
export function fileNote<C extends FileNoteCode>(code: C, data: FileNoteData[C]): FileNote {
  return { code, data, message: FILE_NOTE_MESSAGES[code](data) } as FileNote;
}

/** Whether a value is a note, of this code where one is given. */
export function isFileNote<C extends FileNoteCode>(r: unknown, code?: C): r is Extract<FileNote, { code: C }> {
  const c = (r as { code?: unknown } | null | undefined)?.code;
  return typeof c === 'string' && Object.hasOwn(FILE_NOTE_MESSAGES, c) && (code === undefined || c === code);
}
