// kerne's own file, saved and loaded: an optree's text with, in the container (kerne-file), what its imports made,
// so loading runs the tree without importing again. The blobs, by kind:
//
//   fragment/<fragment key>   an import's fragment (fragmentBytes), its parts named by their keys
//   part/<geometry key>       a part's geometry (the part store's entry)
//   source/<sha256>           an import's source file's bytes, and each file beside it its line names
//                             (`resources`), where the import keeps them
//
// A save writes only what the tree's imports use; other kinds found in a loaded file are the caller's to carry.

import { sha256 } from '@ncotb/cad-scene';
import { formatOf, type ModelInput } from '@ncotb/importers';
import { type Blob, type Container, type FileProblem, fileProblem, isFileProblem,
  readContainer } from '@ncotb/kerne-file';
import { isOperationType, isProblem, KEY_ORDER, leaves, type Optree, parseOptree, printOptree, type PrintOptions,
  type Problem } from '@ncotb/kerne-optree';
import { fileNote, type FileNote } from './file-codes.ts';
import { fragmentBytes, fragmentFrom } from './fragment-bytes.ts';
import { isFragmentProblem } from './fragment-codes.ts';
import { Fragments } from './fragment.ts';
import { decodeImport, fragmentKey, FRAGMENT_VERSIONS, type FragmentVersions, IMPORT_KEY_ORDER,
  type ImportParams, type ImportResource } from './import-op.ts';
import { PartStore } from './part-store.ts';

/** The kind of an import's fragment's blob, keyed by its fragment key. */
export const FRAGMENT_KIND = 'fragment';
/** The kind of a part's geometry's blob, keyed by its geometry key. */
export const PART_KIND = 'part';
/** The kind of a kept source file's blob, keyed by its SHA-256 in hex. */
export const SOURCE_KIND = 'source';
/** The kinds this reads and writes. */
export const FILE_KINDS: readonly string[] = [FRAGMENT_KIND, PART_KIND, SOURCE_KIND];

const hex = (b: Uint8Array) => {
  let s = '';
  for (const x of b) s += x.toString(16).padStart(2, '0');
  return s;
};

/** Every import in a tree, running or not, in the tree's order: its id with its parameters and fragment key. */
async function importsOf(tree: Optree, versions: FragmentVersions):
  Promise<{ operation: string; params: ImportParams; key: string }[]> {
  const out: { operation: string; params: ImportParams; key: string }[] = [];
  for (const { operation: op } of leaves(tree.nodes)) {
    if (op.type !== 'import') continue;
    const params = decodeImport(op, tree.version);
    if (!isProblem(params)) out.push({ operation: op.id, params, key: await fragmentKey(params, versions) });
  }
  return out;
}

/** What a save may be told. */
export interface SaveOptions {
  /** A source file's bytes by its SHA-256 (hex), for the imports that keep theirs; undefined where not at hand. */
  source?: (sha256: string) => Uint8Array | undefined;
  /** The comment ending each operation's line (the tree paths of what it names). */
  comment?: PrintOptions['comment'];
  /** The versions fragments are keyed under; this build's by default. */
  versions?: FragmentVersions;
}

/** A file to write: its text and its blobs (kerne-file's writeContainer takes them, packed or as a pair's binary). */
export interface Saved {
  /** The optree's text, ASCII. */
  text: Uint8Array;
  /** The blobs, each kind and key once: fragments, then their parts, then kept sources. */
  blobs: Blob[];
  /** What the file lacks (`save.noFragment`, `save.noSource`), in the tree's order. */
  notes: FileNote[];
}

/**
 * A tree as a file: its text, and for each of its imports (suppressed and rolled back ones too, so turning one on
 * needs no source) the fragment at hand with its parts, and its source where it keeps it. An import whose line
 * doesn't read is written as it stands, with nothing beside it.
 * @throws RangeError where the store lacks a part a fragment names (a fragment from another store: a caller's bug).
 */
export async function saveFile(tree: Optree, fragments: Fragments, store: PartStore, o: SaveOptions = {}):
  Promise<Saved> {
  const order = (type: string) => (type === 'import' ? IMPORT_KEY_ORDER : isOperationType(type) ? KEY_ORDER[type] : []);
  const text = new TextEncoder().encode(printOptree(tree, { order, ...(o.comment ? { comment: o.comment } : {}) }));
  const notes: FileNote[] = [];
  const frags: Blob[] = [], parts: Blob[] = [], sources: Blob[] = [], seen = new Set<string>();
  for (const { operation, params, key } of await importsOf(tree, o.versions ?? FRAGMENT_VERSIONS)) {
    const f = fragments.get(key);
    if (!f) notes.push(fileNote('save.noFragment', { operation }));
    else if (!seen.has(`f ${key}`)) {
      seen.add(`f ${key}`);
      frags.push({ kind: FRAGMENT_KIND, key, bytes: fragmentBytes(f) });
      for (const k of f.partKeys) {
        if (seen.has(`p ${k}`)) continue;
        seen.add(`p ${k}`);
        const bytes = store.entry(k);
        if (!bytes) throw new RangeError(`saveFile: part ${k} of fragment ${key} is not in the store`);
        parts.push({ kind: PART_KIND, key: k, bytes });
      }
    }
    if (!params.keep) continue;
    const kept = [{ sha256: params.source.sha256 }, ...(params.source.resources ?? [])];
    for (const x of kept) {
      const bytes = o.source?.(x.sha256);
      if (!bytes) {
        notes.push(fileNote('save.noSource', { operation, sha256: x.sha256,
          ...('name' in x ? { resource: x.name } : {}) }));
      } else if (!seen.has(`s ${x.sha256}`)) {
        seen.add(`s ${x.sha256}`);
        sources.push({ kind: SOURCE_KIND, key: x.sha256, bytes });
      }
    }
  }
  return { text, blobs: frags.concat(parts, sources), notes };
}

/** A file's bytes as they come: one packed file, or a pair's text with its binary where there is one. */
export type FileBytes = { packed: Uint8Array } | { text: Uint8Array; binary?: Uint8Array };

/** What a load may be told. */
export interface LoadOptions {
  /** The store parts go into; a new one by default. */
  store?: PartStore;
  /** The fragments' table to fill; a new one by default. */
  fragments?: Fragments;
  /** Check each part's bytes against its key (their SHA-256), beside the archive's own checksums. */
  verify?: boolean;
  /** The versions fragments are keyed under; this build's by default. */
  versions?: FragmentVersions;
}

/** A file loaded: its tree, and what the file held for its imports. */
export interface Loaded {
  /** The tree, as far as its text reads. */
  tree: Optree;
  /** What is wrong with the text. */
  problems: Problem[];
  /** The fragments the file held for the tree's imports, under their keys and as each import's latest. */
  fragments: Fragments;
  /** The store their parts are in. */
  store: PartStore;
  /** What couldn't be read, and was left out. */
  notes: FileNote[];
  /** The container read (undefined for a text alone): its other kinds' blobs, for a save to carry. */
  container: Container | undefined;
  /** A kept source's bytes by its SHA-256 (hex): what SaveOptions.source and importSources take. */
  source(sha256: string): Uint8Array | undefined;
}

/**
 * A file loaded: its text parsed, every part entry put in the store, and the fragment of each of the tree's imports
 * read where the file has it. What can't be read is left out with a note, so the import it served is made again
 * (prepareImports, its sources opened by importSources); only an archive that doesn't open, or a packed file with no
 * text, is the problem returned.
 */
export async function loadFile(bytes: FileBytes, o: LoadOptions = {}): Promise<Loaded | FileProblem> {
  let container: Container | undefined, textBytes: Uint8Array;
  if ('packed' in bytes) {
    const c = readContainer(bytes.packed);
    if (isFileProblem(c)) return c;
    if (!c.text) return fileProblem('file.noText', {});
    container = c;
    textBytes = c.text;
  } else {
    if (bytes.binary) {
      const c = readContainer(bytes.binary);
      if (isFileProblem(c)) return c;
      container = c;
    }
    textBytes = bytes.text;
  }
  const { optree: tree, problems } = parseOptree(new TextDecoder().decode(textBytes));
  const store = o.store ?? new PartStore(), fragments = o.fragments ?? new Fragments(), notes: FileNote[] = [];
  const blob = (kind: string, key: string): Uint8Array | undefined => {
    const b = container?.blob(kind, key);
    if (b === undefined || b instanceof Uint8Array) return b;
    notes.push(fileNote('load.blob', { kind, key, problem: b }));
    return undefined;
  };
  if (container) {
    for (const { kind, key } of container.blobs) {
      if (kind !== PART_KIND) continue;
      const b = blob(kind, key);
      if (!b) continue;
      const g = await store.load(key, b, o.verify ? { verify: true } : {});
      if (isFragmentProblem(g)) notes.push(fileNote('load.part', { key, problem: g }));
    }
    const tried = new Set<string>();
    for (const { operation, params, key } of await importsOf(tree, o.versions ?? FRAGMENT_VERSIONS)) {
      if (!tried.has(key)) {
        tried.add(key);
        const b = blob(FRAGMENT_KIND, key);
        const f = b && fragmentFrom(b, store);
        if (isFragmentProblem(f)) notes.push(fileNote('load.fragment', { key, problem: f }));
        else if (f) fragments.set(key, f);
      }
      const f = fragments.get(key);
      if (f) fragments.set(key, f, operation, params.source.sha256);
    }
  }
  return { tree, problems, fragments, store, notes, container,
    source: (hash) => blob(SOURCE_KIND, hash) };
}

/**
 * How prepareImports opens an import's source: the kept one (`kept`, by its SHA-256: a loaded file's `source`),
 * else what `elsewhere` finds (the file or URL the import names), used only where its SHA-256 is the import's; a
 * source that has changed is noted (`load.sourceChanged`) and not used. Each file its line names beside it
 * (`resources`) the same: kept, else among what `elsewhere` gave, else what `resource` finds, each by its name and
 * SHA-256; one missing or changed leaves the import without a source, as a missing source does. A line naming none
 * takes what `elsewhere` gave beside the source as it is. The format is the source name's extension's; a name with
 * none this reads gives undefined.
 */
export function importSources(kept: ((sha256: string) => Uint8Array | undefined) | undefined,
  elsewhere: ((p: ImportParams) => Promise<Omit<ModelInput, 'format'> | undefined>) | undefined,
  notes: FileNote[], resource?: (r: ImportResource, p: ImportParams) => Promise<Uint8Array | undefined>):
  (p: ImportParams) => Promise<ModelInput | undefined> {
  /** Bytes found elsewhere, if their SHA-256 is the one recorded; else noted and none. */
  const checked = async (name: string, want: string, bytes: Uint8Array) => {
    const actual = hex(await sha256(bytes as BufferSource));
    if (actual === want) return bytes;
    notes.push(fileNote('load.sourceChanged', { name, sha256: want, actual }));
    return undefined;
  };
  return async (p) => {
    const format = formatOf(p.source.name);
    if (!format) return undefined;
    let main = kept?.(p.source.sha256), given: Omit<ModelInput, 'format'> | undefined;
    if (!main) {
      given = await elsewhere?.(p);
      main = given && await checked(p.source.name, p.source.sha256, given.bytes);
      if (!main) return undefined;
    }
    const resources: Record<string, Uint8Array> = {};
    for (const r of p.source.resources ?? []) {
      let bytes = kept?.(r.sha256);
      if (!bytes) {
        const found = given?.resources?.[r.name] ?? await resource?.(r, p);
        bytes = found && await checked(r.name, r.sha256, found);
        if (!bytes) return undefined;
      }
      resources[r.name] = bytes;
    }
    // (A line naming none: whatever `elsewhere` gave beside the source, unchecked, as the line records nothing.)
    const beside = p.source.resources?.length ? resources : given?.resources;
    return { name: p.source.name, bytes: main, format, ...(beside ? { resources: beside } : {}) };
  };
}
