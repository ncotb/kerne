// The model's file-level metadata (Scene.properties: a STEP file's header, a glTF file's asset, three.js's metadata,
// 3MF's; for our files with extras, the source's, ours as `container`: cad-scene's file-metadata.ts), shown over About
// as rows, read-only: its text can be selected and copied, nothing changed. Above them the file's name and, for a
// model from the mcad-step dataset, the provenance its header's comment gives (scripts/mcad-step.ts writes it).

import type { Properties, PropertyValue } from '@ncotb/cad-scene';
import { showDialog } from './dialog.ts';
import { pushAll } from './arrays.ts';

/** A key as a label: `originatingSystem` as Originating system; a name with capitals or other marks as it is. */
export function label(key: string): string {
  if (!/^[a-z][a-zA-Z0-9]*$/.test(key)) return key;
  const words = key.replace(/([A-Z])/g, ' $1').toLowerCase();
  return words[0]!.toUpperCase() + words.slice(1);
}

/** A value as text: a list a line each; blank text, and lists of nothing else, as nothing. */
function text(v: PropertyValue): string | undefined {
  if (v === null) return undefined;
  if (Array.isArray(v)) {
    const lines = v.flatMap((x) => {
      const t = x !== null && typeof x === 'object' ? JSON.stringify(x) : text(x);
      return t === undefined ? [] : [t];
    });
    return lines.length ? lines.join('\n') : undefined;
  }
  if (typeof v === 'string') return v.trim() === '' ? undefined : v;
  return String(v);
}

/** The rows to show: each value with its label, an object's within it (`Container / Format`), blanks left out. */
export function propertyRows(p: Properties, prefix = ''): [string, string][] {
  const rows: [string, string][] = [];
  for (const [k, v] of Object.entries(p)) {
    const name = prefix + label(k);
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) pushAll(rows, propertyRows(v, `${name} / `));
    else {
      const t = text(v);
      if (t !== undefined) rows.push([name, t]);
    }
  }
  return rows;
}

/**
 * The comment our published models carry after `HEADER;` (scripts/mcad-step.ts): its first line, then ` * Key: value`.
 */
const PUBLISHED = /\/\* mcad-step: (\S+)\r?\n([^]*?)\*\//;

/** The provenance in a STEP file's start (fileHead's), as rows, the dataset first; undefined without our comment. */
export function publishedRows(head: string): [string, string][] | undefined {
  const m = PUBLISHED.exec(head);
  if (!m) return undefined;
  const rows: [string, string][] = [['Dataset', m[1]!]];
  for (const line of m[2]!.split(/\r?\n/)) {
    const kv = /^\s*\* ([A-Z][\w ]*?): (.*\S)/.exec(line);
    if (kv) rows.push([kv[1]!, kv[2]!]);
  }
  return rows;
}

/**
 * A file's first `n` bytes as text (Latin-1: a header is ASCII), gzip (.stpZ) decompressed as far as that needs, the
 * rest not read: the comment is near the start, and a model may be hundreds of MB.
 */
export async function fileHead(bytes: Uint8Array, n = 16384): Promise<string> {
  const latin1 = (b: Uint8Array) => new TextDecoder('latin1').decode(b);
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return latin1(bytes.subarray(0, n));
  // (A prefix of the stream: it inflates to far more than n before it ends, and an early end is read as far as it got.)
  const prefix = bytes.slice(0, Math.min(bytes.length, n * 4 + 1024));
  const reader = new Blob([prefix]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const got: Uint8Array[] = [];
  let have = 0;
  try {
    while (have < n) {
      const r = await reader.read();
      if (r.done) break;
      got.push(r.value);
      have += r.value.length;
    }
    await reader.cancel().catch(() => {});
  } catch {
    // (Truncated, or not gzip after all: what was inflated.)
  }
  const out = new Uint8Array(have);
  let at = 0;
  for (const g of got) {
    out.set(g, at);
    at += g.length;
  }
  return latin1(out.subarray(0, n));
}

/** The dialog's tables: the file (its name, what it was published as) and its metadata, `Name` the file's own. */
export function detailTables(p: Properties, stretched?: string, file?: { name: string;
  published?: [string, string][] }): { file: [string, string][]; metadata: [string, string][] } {
  const metadata = [...propertyRows(p).map(([l, v]): [string, string] => [file && l === 'Name' ? 'Name in the file' : l,
    v]), ...stretched ? [['Stretched parts', stretched] as [string, string]] : []];
  return { file: file ? [['File', file.name], ...file.published ?? []] : [], metadata };
}

/**
 * Shows the model's metadata, over whatever is open, and with `stretched` its parts a placement's mirror, scale or
 * shear was baked into (cad-scene's describeStretched: `1 mirrored, 1 sheared`), and with `file` its name and
 * provenance above; saying when there's nothing but its format (which every importer records). Resolves when it's
 * closed.
 */
export async function showFileDetails(p: Properties, stretched?: string, file?: { name: string;
  published?: [string, string][] }): Promise<void> {
  const t = detailTables(p, stretched, file);
  const more = t.metadata.some(([l]) => l !== 'Format') || !!file?.published;
  await showDialog({ key: 'modelDetails', title: 'Model Details', body: [...(t.file.length ? [t.file] : []),
    ...(t.file.length && t.metadata.length ? ['The file\'s own metadata:'] : []),
    ...(t.metadata.length ? [t.metadata] : []), ...(more ? [] : ['No additional details available.'])], buttons: [],
    closeButton: true });
}
