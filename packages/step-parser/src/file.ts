// The parsed file: the pass-1 index plus lazy, on-demand decoding of instances and the header.

import { decodeInstance, decodeList, decodeRecord } from './decode.ts';
import { ParseError, stepCoded, type Diagnostic, type EntityRecord, type Instance, type Value } from './model.ts';
import { scan, type InstanceIndex, type Section } from './scan.ts';
import { detectTextEncoding, latin1, type RawText, rawText, type TextEncoding } from './strings.ts';

/** A DATA section: its edition 3 parameters and the instances it holds. */
export interface DataSection {
  /** Edition 3 `DATA('name', ('SCHEMA'));` parameters, when present. */
  name?: string;
  /** The schema names in edition 3 `DATA(...)` parameters, when present. */
  schemas?: string[];
  /** Instance positions [first, last) in the index. */
  first: number;
  /** The position just past the section's last instance (see `first`). */
  last: number;
}

/**
 * A Part 21 file scanned into an index of every instance (pass 1), each instance decoded on demand and not kept.
 * Make one with `parseStep` or `readStep`.
 */
export class StepFile {
  /** The bytes parsed: offsets index into them and instances decode from them later, so they must not change. */
  readonly bytes: Uint8Array;
  /** Every instance's id, byte range, type and references, by position in file order. */
  readonly index: InstanceIndex;
  /** Every section in file order, as the scan found it. */
  readonly sections: readonly Section[];
  /** Diagnostics from pass 1 and from header decoding. Instance decoding errors are thrown, not recorded. */
  readonly diagnostics: Diagnostic[];
  /** Header entities in file order: FILE_DESCRIPTION, FILE_NAME, FILE_SCHEMA and any others. */
  readonly header: readonly EntityRecord[];
  /** The DATA sections in file order (edition 3 allows several). */
  readonly dataSections: readonly DataSection[];

  /**
   * The text encoding raw non-ASCII bytes in strings are read in (Part 21 asks for ASCII with escapes), and whether it
   * was guessed (detectTextEncoding) rather than given; undefined where the file has none.
   */
  readonly textEncoding?: { encoding: TextEncoding; guessed: boolean };
  private readonly raw?: RawText;

  constructor(bytes: Uint8Array, opts: ParseOptions = {}) {
    const r = scan(bytes);
    this.bytes = bytes;
    const given = opts.encoding !== undefined && opts.encoding !== 'auto' ? opts.encoding : undefined;
    const encoding = given ?? detectTextEncoding(bytes);
    if (encoding) {
      this.textEncoding = { encoding, guessed: !given };
      // (UTF-8 guessed: valid everywhere, read as it was before encodings were chosen, said nowhere.)
      if (given || encoding !== 'utf-8') this.raw = rawText(encoding);
    }
    this.index = r.index;
    this.sections = r.sections;
    this.diagnostics = r.diagnostics;
    const header: EntityRecord[] = [];
    for (const h of r.header) {
      try {
        header.push(decodeRecord(bytes, h.start, h.end, this.diagnostics, this.raw));
      } catch (e) {
        if (!(e instanceof ParseError)) throw e;
        this.diagnostics.push({ ...stepCoded('error', 'step.headerEntity', { error: e.message, parse: e.code }),
          offset: e.offset });
      }
    }
    this.header = header;
    const data: DataSection[] = [];
    for (const s of r.sections) {
      if (s.kind !== 'data') continue;
      const d: DataSection = { first: s.first!, last: s.last! };
      if (s.params) {
        try {
          const [name, schemas] = decodeList(bytes, s.params.start, s.params.end, this.raw);
          if (name?.k === 'str') d.name = name.v;
          if (schemas?.k === 'list') d.schemas = schemas.v.flatMap((v) => (v.k === 'str' ? [v.v] : []));
        } catch (e) {
          if (!(e instanceof ParseError)) throw e;
          this.diagnostics.push(
            { ...stepCoded('warning', 'step.dataParameters', { error: e.message, parse: e.code }), offset: e.offset });
        }
      }
      data.push(d);
    }
    this.dataSections = data;
    if (data.length > 1) this.diagnostics.push(stepCoded('info', 'step.dataSections', { count: data.length }));
    // Text not in ASCII, as Part 21 asks: said with the encoding it was read in (a guess may be wrong: `encoding`).
    if (this.textEncoding && (given || encoding !== 'utf-8')) {
      this.diagnostics.push(stepCoded('warning', 'step.textEncoding', { ...this.textEncoding }));
    }
    for (const s of r.sections) {
      if (s.kind === 'anchor' || s.kind === 'reference' || s.kind === 'signature') {
        this.diagnostics.push({ ...stepCoded('warning', 'step.sectionIgnored', { section: s.kind }), offset: s.start });
      }
    }
  }

  /** A header entity by type, e.g. 'FILE_SCHEMA'. */
  headerEntity(type: string): EntityRecord | undefined {
    return this.header.find((h) => h.type === type);
  }

  /** The schema names listed in FILE_SCHEMA, e.g. ['AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }']. */
  get schemaNames(): string[] {
    const list = this.headerEntity('FILE_SCHEMA')?.attrs[0];
    return list?.k === 'list' ? list.v.flatMap((v: Value) => (v.k === 'str' ? [v.v] : [])) : [];
  }

  /** The number of instances in the index. */
  get count(): number {
    return this.index.count;
  }

  /**
   * Decode the instance with this id. Undefined if there is none; throws ParseError if it is malformed.
   * Recoverable problems are appended to `warnings`.
   */
  instance(id: number, warnings?: Diagnostic[]): Instance | undefined {
    const p = this.index.position(id);
    return p < 0 ? undefined : this.instanceAt(p, warnings);
  }

  /** Decode the instance at index position p. Throws ParseError if it is malformed. */
  instanceAt(p: number, warnings?: Diagnostic[]): Instance {
    return decodeInstance(this.bytes, this.index.starts[p]!, this.index.ends[p]!, warnings, this.raw);
  }

  /** The source text of the instance at position p, as written. */
  sourceAt(p: number): string {
    return latin1(this.bytes, this.index.starts[p]!, this.index.ends[p]!);
  }

  /** The source bytes of the instance at position p, from its `#` through its `;`, for copying verbatim. */
  sourceBytesAt(p: number): Uint8Array {
    return this.bytes.subarray(this.index.starts[p]!, this.index.ends[p]!);
  }

  /**
   * Decode every instance in file order. Malformed instances are reported to `onError` and omitted. Recoverable
   * problems are appended to `warnings`.
   */
  *instances(onError?: (p: number, e: ParseError) => void, warnings?: Diagnostic[]): Generator<Instance> {
    for (let p = 0; p < this.index.count; p++) {
      let inst: Instance;
      try {
        inst = this.instanceAt(p, warnings);
      } catch (e) {
        if (!(e instanceof ParseError)) throw e;
        onError?.(p, e);
        continue;
      }
      yield inst;
    }
  }
}

/** How a file is parsed. */
export interface ParseOptions {
  /**
   * The text encoding raw non-ASCII bytes in strings are read in; `auto` (the default) guesses it per file
   * (strings.ts's detectTextEncoding), saying so in a warning unless it guesses UTF-8.
   */
  encoding?: TextEncoding | 'auto';
}

/** Parse a Part 21 file from bytes. Only pass 1 runs here; instances decode on demand. */
export function parseStep(bytes: Uint8Array, opts: ParseOptions = {}): StepFile {
  return new StepFile(bytes, opts);
}
