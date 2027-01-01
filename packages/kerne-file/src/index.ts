// kerne's own file: the container of an operation tree's text and the blobs it is run with.

export { fileProblem, FILE_PROBLEM_MESSAGES, isFileProblem } from './codes.ts';
export type { ArchiveFault, EntryFault, FileProblem, FileProblemCode, FileProblemData } from './codes.ts';
export { BINARY_EXTENSION, crc32, isBlobName, pack, PACKED_EXTENSION, readContainer, TEXT_EXTENSION, TEXT_NAME, unpack,
  writeContainer } from './container.ts';
export type { Blob, Container, WriteOptions } from './container.ts';
