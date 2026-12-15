// Part 21 string literals -> Unicode.
//
// Escapes (ISO 10303-21 edition 2/3): '' and \\ for a quote and a backslash; \S\c for character c + 128 in the
// current ISO 8859 page; \Pa\ to select page ISO 8859-1 ('A') through 8859-9 ('I'); \X\hh for an ISO 8859-1
// character; \X2\hhhh...\X0\ for UCS-2 (UTF-16 code units); \X4\hhhhhhhh...\X0\ for UCS-4 code points.
//
// Tolerances for files in the wild (the first four follow OCCT's reader, see its test bugs/step/bug28454_2):
// - A lone ' ends the string only when followed by ',' or ')' (after optional whitespace and comments); otherwise
//   it is a literal apostrophe. Conformant files parse the same either way. If that rule finds no end, the strict
//   rule (first lone ') applies.
// - \X2\ runs whose length is a multiple of 3 but not 4 are read as 3-digit groups; an \X2\ or \X4\ run left open
//   at the end of the string is closed there; a stray \X0\ is dropped.
// - \N\ and \T\ are a line feed and a tab.
// - A backslash that doesn't start a valid escape is kept literally (Windows paths written unescaped).
// - Line breaks inside a string are dropped: Part 21 line ends are not significant, and writers wrap long lines.
// - Raw bytes >= 0x80 (Part 21 asks for ASCII, with escapes): read in the file's text encoding (`TextEncoding`),
//   given or guessed per file (`detectTextEncoding`); without one, as UTF-8 when valid (edition 3 allows it), and as
//   ISO 8859-1 otherwise. A multi-byte encoding's character keeps its second byte, an ASCII one included (Shift_JIS's
//   backslash), so no escape is read inside it.

const QUOTE = 0x27, BACKSLASH = 0x5c, CR = 0x0d, LF = 0x0a, COMMA = 0x2c, RPAREN = 0x29, SLASH = 0x2f, STAR = 0x2a;
const WS = new Uint8Array(256);
for (const c of [0x20, 0x09, 0x0a, 0x0d, 0x0c, 0x0b]) WS[c] = 1;

const utf8 = new TextDecoder('utf-8', { fatal: true });
const pageDecoders = new Map<number, TextDecoder | null>();

/**
 * The text encodings a file's raw non-ASCII bytes may be read in: UTF-8 (edition 3's), GBK (Chinese), Shift_JIS
 * (Japanese), EUC-KR (Korean), Windows-1250 (Central European), Windows-1251 (Cyrillic), ISO 8859-1 (Western).
 */
export const TEXT_ENCODINGS = ['utf-8', 'gbk', 'shift_jis', 'euc-kr', 'windows-1250', 'windows-1251', 'iso-8859-1'] as
  const;
/** One of `TEXT_ENCODINGS`: an encoding raw non-ASCII bytes in strings can be read in. */
export type TextEncoding = (typeof TEXT_ENCODINGS)[number];

/** Each encoding in words, with what it's for. */
export const ENCODING_NAMES: Readonly<Record<TextEncoding, string>> = { 'utf-8': 'UTF-8', gbk: 'GBK (Chinese)',
  shift_jis: 'Shift_JIS (Japanese)', 'euc-kr': 'EUC-KR (Korean)', 'windows-1250': 'Windows-1250 (Central European)',
  'windows-1251': 'Windows-1251 (Cyrillic)', 'iso-8859-1': 'ISO 8859-1 (Western)' };

/** How a file's raw non-ASCII bytes are read: its encoding's decoder, and a multi-byte encoding's lead bytes. */
export interface RawText {
  encoding: TextEncoding;
  decoder: TextDecoder;
  /** A byte that starts a two-byte character (its second byte taken with it, whatever it is). */
  lead?: (b: number) => boolean;
}

const LEADS: Partial<Record<TextEncoding, (b: number) => boolean>> = {
  gbk: (b) => b >= 0x81 && b <= 0xfe,
  'euc-kr': (b) => b >= 0x81 && b <= 0xfe,
  shift_jis: (b) => (b >= 0x81 && b <= 0x9f) || (b >= 0xe0 && b <= 0xfc),
};

/** Reading raw text in `encoding` (malformed bytes as U+FFFD). */
export function rawText(encoding: TextEncoding): RawText {
  const lead = LEADS[encoding];
  return { encoding, decoder: new TextDecoder(encoding), ...(lead ? { lead } : {}) };
}

/** At most this many runs of raw non-ASCII bytes are looked at to guess a file's encoding. */
const RUNS_LOOKED_AT = 4000;

/**
 * The encoding a file's raw non-ASCII bytes are most plausibly in, or undefined where it has none: UTF-8 where every
 * run of them is valid UTF-8; else GBK where they're all GBK's two-byte characters, mostly GB2312's (Chinese text);
 * else Shift_JIS where they read cleanly as it with kana among them (Japanese text: its kanji alone would read as
 * GBK's rarer characters); else Windows-1251 where they come in runs of three or more that read as Cyrillic letters
 * (whole words: Western text's accented letters come one or two at a time); else ISO 8859-1. A guess: Part 21 gives no
 * way to say.
 */
export function detectTextEncoding(bytes: Uint8Array): TextEncoding | undefined {
  const runs: [number, number][] = [];
  for (let i = 0; i < bytes.length && runs.length < RUNS_LOOKED_AT; i++) {
    if (bytes[i]! < 0x80) continue;
    let j = i + 1;
    while (j < bytes.length && bytes[j]! >= 0x80) j++;
    runs.push([i, j]);
    i = j;
  }
  if (!runs.length) return undefined;
  const decodes = (d: TextDecoder) => runs.every(([i, j]) => {
    try { d.decode(bytes.subarray(i, j)); return true; } catch { return false; }
  });
  if (decodes(utf8)) return 'utf-8';
  // GBK: every byte a lead with its trail (which may be ASCII: taken past the run), most in GB2312's rows.
  let pairs = 0, common = 0, broken = 0;
  for (const [i0, j0] of runs) {
    for (let i = i0; i < j0;) {
      const a = bytes[i]!, b = bytes[i + 1];
      if (a < 0x81 || a > 0xfe || b === undefined || b < 0x40 || b === 0x7f || b > 0xfe) { broken++; i++; continue; }
      pairs++;
      if (a >= 0xa1 && a <= 0xf7 && b >= 0xa1) common++;
      i += 2;
    }
  }
  if (!broken && pairs && common >= 0.8 * pairs) return 'gbk';
  const strict = (e: TextEncoding) => new TextDecoder(e, { fatal: true });
  const text = (e: TextEncoding) => {
    const d = strict(e);
    try { return runs.map(([i, j]) => d.decode(bytes.subarray(i, Math.min(bytes.length, j + 1)))).join(''); }
    catch { return undefined; }
  };
  const jp = text('shift_jis');
  if (jp !== undefined && /[\u3041-\u30ff]/.test(jp)) return 'shift_jis';
  const long = runs.reduce((n, [i, j]) => n + j - i, 0) / runs.length >= 3;
  const cyr = long ? text('windows-1251') : undefined;
  if (cyr !== undefined) {
    const letters = [...cyr].filter((c) => /[\u0400-\u04ff]/.test(c)).length;
    if (letters >= 0.8 * runs.reduce((n, [i, j]) => n + j - i, 0)) return 'windows-1251';
  }
  return 'iso-8859-1';
}

/**
 * The offset just past the closing quote of the string literal whose opening quote is at `start`, or -1 if it is
 * unterminated before `limit`.
 */
export function stringEnd(bytes: Uint8Array, start: number, limit = bytes.length): number {
  let firstLone = -1;
  let i = start + 1;
  while (i < limit) {
    const c = bytes[i]!;
    if (c !== QUOTE) { i++; continue; }
    if (bytes[i + 1] === QUOTE && i + 1 < limit) { i += 2; continue; }
    if (firstLone < 0) firstLone = i;
    if (followedByDelimiter(bytes, i + 1, limit)) return i + 1;
    i++;
  }
  return firstLone < 0 ? -1 : firstLone + 1;
}

function followedByDelimiter(bytes: Uint8Array, i: number, limit: number): boolean {
  while (i < limit) {
    const c = bytes[i]!;
    if (WS[c]) { i++; continue; }
    if (c === SLASH && bytes[i + 1] === STAR) {
      i += 2;
      while (i < limit - 1 && !(bytes[i] === STAR && bytes[i + 1] === SLASH)) i++;
      i += 2;
      continue;
    }
    return c === COMMA || c === RPAREN;
  }
  return false;
}

export interface DecodedString {
  value: string;
  /** Offset just past the closing quote. */
  end: number;
}

/** Decode the string literal whose opening quote is at `start`. Returns undefined if it is unterminated. */
export function decodeString(bytes: Uint8Array, start: number, limit = bytes.length, raw?: RawText):
  DecodedString | undefined {
  const end = stringEnd(bytes, start, limit);
  if (end < 0) return undefined;
  return { value: decodeStringBody(bytes, start + 1, end - 1, raw), end };
}

/** Decode the text between the quotes, bytes[start, end); raw non-ASCII bytes in `raw`'s encoding where given. */
export function decodeStringBody(bytes: Uint8Array, start: number, end: number, raw?: RawText): string {
  let i = start;
  // Fast path: printable ASCII without escapes, quotes or line breaks.
  while (i < end) {
    const c = bytes[i]!;
    if (c === QUOTE || c === BACKSLASH || c >= 0x80 || c === CR || c === LF) break;
    i++;
  }
  let out = latin1(bytes, start, i);
  let page = 1;
  while (i < end) {
    const c = bytes[i]!;
    if (c === QUOTE) {
      // '' is one quote; a lone ' (tolerated, see above) is kept as is.
      out += "'";
      i += bytes[i + 1] === QUOTE && i + 1 < end ? 2 : 1;
      continue;
    }
    if (c === CR || c === LF) { i++; continue; }
    if (c >= 0x80) {
      let j = i;
      // (A lead byte's character with its second byte, whatever it is: escapes aren't read inside it.)
      while (j < end && bytes[j]! >= 0x80) j += raw?.lead?.(bytes[j]!) && j + 1 < end ? 2 : 1;
      if (raw) out += raw.decoder.decode(bytes.subarray(i, j));
      else {
        try {
          out += utf8.decode(bytes.subarray(i, j));
        } catch {
          out += latin1(bytes, i, j);
        }
      }
      i = j;
      continue;
    }
    if (c === BACKSLASH) {
      const e = escape(bytes, i, end, page);
      if (e) {
        out += e.text;
        if (e.page) page = e.page;
        i = e.end;
        continue;
      }
    }
    out += String.fromCharCode(c);
    i++;
  }
  return out;
}

function escape(
  bytes: Uint8Array, i: number, end: number, page: number,
): { text: string; end: number; page?: number } | undefined {
  const a = i + 1 < end ? bytes[i + 1] : undefined;
  if (a === BACKSLASH) return { text: '\\', end: i + 2 };
  const b = i + 2 < end ? bytes[i + 2] : undefined;
  const third = i + 3 < end && bytes[i + 3] === BACKSLASH;
  if (b === BACKSLASH) {
    if (a === 0x53 /* S */ && i + 3 < end) {
      const c = bytes[i + 3]!;
      return c >= 0x20 && c <= 0x7e ? { text: pageChar(page, c), end: i + 4 } : undefined;
    }
    if (a === 0x58 /* X */) {
      const h = hex(bytes, i + 3, 2, end);
      return h < 0 ? undefined : { text: String.fromCharCode(h), end: i + 5 };
    }
    if (a === 0x4e /* N */) return { text: '\n', end: i + 3 };
    if (a === 0x54 /* T */) return { text: '\t', end: i + 3 };
    return undefined;
  }
  if (a === 0x50 /* P */ && b !== undefined && b >= 0x41 && b <= 0x49 && third) {
    return { text: '', end: i + 4, page: b - 0x40 };
  }
  if (a !== 0x58 /* X */ || !third) return undefined;
  if (b === 0x30 /* 0 */) return { text: '', end: i + 4 }; // stray \X0\
  if (b !== 0x32 /* 2 */ && b !== 0x34 /* 4 */) return undefined;
  // Hex digits up to \X0\ or the end of the string; line breaks inside the run are skipped.
  let digits = '';
  let j = i + 4;
  while (j < end && bytes[j] !== BACKSLASH) {
    const c = bytes[j]!;
    if (c !== CR && c !== LF) digits += String.fromCharCode(c);
    j++;
  }
  let after: number;
  if (j >= end) after = end; // unclosed run
  else if (bytes[j + 1] === 0x58 && bytes[j + 2] === 0x30 && bytes[j + 3] === BACKSLASH && j + 3 < end) after = j + 4;
  else return undefined;
  if (!/^[0-9A-Fa-f]*$/.test(digits)) return undefined;
  let text = '';
  if (b === 0x32) {
    const w = digits.length % 4 === 0 ? 4 : digits.length % 3 === 0 ? 3 : 0;
    if (!w) return undefined;
    for (let k = 0; k < digits.length; k += w) text += String.fromCharCode(parseInt(digits.slice(k, k + w), 16));
  } else {
    if (digits.length % 8 !== 0) return undefined;
    for (let k = 0; k < digits.length; k += 8) {
      const cp = parseInt(digits.slice(k, k + 8), 16);
      if (cp > 0x10ffff) return undefined;
      text += String.fromCodePoint(cp);
    }
  }
  return { text, end: after };
}

/** Upper half of ISO 8859-`part`: character 0x80 + c. */
function pageChar(part: number, c: number): string {
  if (part === 1) return String.fromCharCode(0x80 + c);
  let dec = pageDecoders.get(part);
  if (dec === undefined) {
    try {
      dec = new TextDecoder(`iso-8859-${part}`);
    } catch {
      dec = null; // runtime without that encoding; fall back to 8859-1
    }
    pageDecoders.set(part, dec);
  }
  return dec ? dec.decode(new Uint8Array([0x80 + c])) : String.fromCharCode(0x80 + c);
}

function hex(bytes: Uint8Array, i: number, width: number, end: number): number {
  if (i + width > end) return -1;
  let v = 0;
  for (let k = 0; k < width; k++) {
    const c = bytes[i + k]!;
    let d: number;
    if (c >= 0x30 && c <= 0x39) d = c - 0x30;
    else if (c >= 0x41 && c <= 0x46) d = c - 0x37;
    else if (c >= 0x61 && c <= 0x66) d = c - 0x57;
    else return -1;
    v = v * 16 + d;
  }
  return v;
}

/** Bytes as ISO 8859-1 (each byte is one code point). */
export function latin1(bytes: Uint8Array, start: number, end: number): string {
  if (end - start < 64) {
    let s = '';
    for (let i = start; i < end; i++) s += String.fromCharCode(bytes[i]!);
    return s;
  }
  let s = '';
  for (let i = start; i < end; i += 8192) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(end, i + 8192)) as unknown as number[]);
  }
  return s;
}
