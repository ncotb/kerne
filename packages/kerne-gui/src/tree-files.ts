// The files of kerne's own format as a page picks and names them: which of the picked files a Load reads, and the
// names a Save writes.

/** The packed file's extension, the pair's text's and its binary's (kerne-file's container.ts; a test compares). */
export const PACKED = '.kzip', TEXT = '.kops', BINARY = '.kscn';

/** What a Load reads: one packed file; or a text, with the binary beside it where there is one. */
export type TreeFiles<F> = { packed: F } | { text: F; binary?: F };

/**
 * The files a Load reads among those picked, by their names' extensions: one packed file alone; else one text, with
 * its one binary where picked. Undefined where that isn't what was picked (none of ours, two of a kind, a packed
 * file with a text or a binary, a binary alone): nothing is guessed.
 */
export function treeFiles<F extends { name: string }>(files: readonly F[]): TreeFiles<F> | undefined {
  const of = (ext: string) => files.filter((f) => f.name.endsWith(ext));
  const packed = of(PACKED), text = of(TEXT), binary = of(BINARY);
  if (packed.length === 1 && !text.length && !binary.length) return { packed: packed[0]! };
  if (packed.length || text.length !== 1 || binary.length > 1) return undefined;
  return { text: text[0]!, ...(binary.length ? { binary: binary[0]! } : {}) };
}

/** The files a Save writes, by form, for a name without its extension: the packed file, or the text then the binary. */
export function savedNames(name: string, form: 'packed' | 'pair'): string[] {
  return form === 'packed' ? [name + PACKED] : [name + TEXT, name + BINARY];
}

/** A file's name without the extension of ours it ends with, if any (what a Save As suggests). */
export function baseName(name: string): string {
  for (const ext of [PACKED, TEXT, BINARY]) if (name.endsWith(ext)) return name.slice(0, -ext.length);
  return name;
}

/**
 * A session's file as a Save names it again: its name without our extension and its form, from what a Save recorded
 * (`{name, form}`) or a Load named (a packed file's `{name}`, a pair's `{text: {name}}`). Undefined where the session
 * has no file, or one with no name.
 */
export function fileOf(file: unknown): { name: string; form: 'packed' | 'pair' } | undefined {
  const f = file as { name?: unknown; form?: unknown; text?: { name?: unknown } | null } | null | undefined;
  if (typeof f?.name === 'string') return { name: baseName(f.name), form: f.form === 'pair' ? 'pair' : 'packed' };
  if (typeof f?.text?.name === 'string') return { name: baseName(f.text.name), form: 'pair' };
  return undefined;
}

/** The page's title for a scene: its file's name (`untitled` without one), marked where it has unsaved changes. */
export function pageTitle(app: string, file: unknown, unsaved: boolean): string {
  return `${unsaved ? '* ' : ''}${fileOf(file)?.name || 'untitled'} - ${app}`;
}
