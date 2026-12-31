// What is wrong with a container's bytes: a code and data, which logic reads, and the one place their words are made.

/** What an archive's structure got wrong. */
export type ArchiveFault = 'noEnd' | 'noZip64Locator' | 'noZip64End' | 'directory' | 'repeatedName';

/** What an entry got wrong. */
export type EntryFault = 'encrypted' | 'method' | 'noLocalHeader' | 'cutShort' | 'inflate' | 'size' | 'crc';

/** Each problem's data, by its code. */
export interface FileProblemData {
  /** The bytes are not a zip archive this reads. */
  'file.archive': { fault: ArchiveFault };
  /** An entry that can't be read. */
  'file.entry': { name: string; fault: EntryFault };
  /** A blob's kind or key that can't be an entry's name. */
  'file.badName': { kind: string; key: string };
  /** Two blobs of one kind and key. */
  'file.repeatedBlob': { kind: string; key: string };
  /** A packed file's parts asked for from bytes that hold no text. */
  'file.noText': Record<string, never>;
}

/** A problem's code. */
export type FileProblemCode = keyof FileProblemData;

/** A problem: its code, its data, and the words for people (made from the data, never read back). */
export type FileProblem = { [C in FileProblemCode]: { code: C; data: FileProblemData[C]; message: string } }[
  FileProblemCode];

const ARCHIVE_WORDS: Record<ArchiveFault, string> = { noEnd: 'no end of central directory',
  noZip64Locator: 'a zip64 archive without its locator', noZip64End: 'a zip64 archive without its end record',
  directory: 'a broken central directory', repeatedName: 'two entries of one name' };
const ENTRY_WORDS: Record<EntryFault, string> = { encrypted: 'is encrypted', method: 'is compressed a way not read',
  noLocalHeader: 'has no local header where the directory says', cutShort: 'is cut short',
  inflate: 'does not inflate', size: 'is not the size the directory says', crc: 'does not match its checksum' };

/** Each code's words. */
export const FILE_PROBLEM_MESSAGES: { [C in FileProblemCode]: (data: FileProblemData[C]) => string } = {
  'file.archive': (d) => `not a kerne file: ${ARCHIVE_WORDS[d.fault]}`,
  'file.entry': (d) => `${d.name} ${ENTRY_WORDS[d.fault]}`,
  'file.badName': (d) => `a blob that can't be named in the file: ${d.kind}/${d.key}`,
  'file.repeatedBlob': (d) => `two blobs named ${d.kind}/${d.key}`,
  'file.noText': () => 'the file holds no operation tree',
};

/** A problem of a code, its words made. */
export function fileProblem<C extends FileProblemCode>(code: C, data: FileProblemData[C]): FileProblem {
  return { code, data, message: FILE_PROBLEM_MESSAGES[code](data) } as FileProblem;
}

/** Whether a result is a problem, of that code where one is given (its data then typed). */
export function isFileProblem<C extends FileProblemCode>(r: unknown, code?: C):
  r is Extract<FileProblem, { code: C }> {
  const c = (r as { code?: unknown } | null | undefined)?.code;
  return typeof c === 'string' && Object.hasOwn(FILE_PROBLEM_MESSAGES, c) && (code === undefined || c === code);
}
