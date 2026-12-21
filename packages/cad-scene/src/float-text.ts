// Numbers as the text exporters write them.

/**
 * The shortest decimal that reads back as the same float32: what a text format's float32 positions are written as,
 * so a file read back gives the same bits (3MF's, STL's and OBJ's exporters).
 */
export function float32Text(x: number): string {
  for (let p = 6; p < 9; p++) {
    const s = Number(x.toPrecision(p));
    if (Math.fround(s) === x) return String(s);
  }
  return String(Number(x.toPrecision(9)));
}

const NUMBER = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;

/**
 * The decimal number in `bytes[start, end)` (a sign, digits with an optional point, an optional exponent), or NaN
 * where it isn't one: how the text importers (STL, OBJ) read a number without making a string of their file, only
 * of the number (at most 64 characters; longer is NaN).
 */
export function numberText(bytes: Uint8Array, start: number, end: number): number {
  if (end - start > 64 || end <= start) return NaN;
  let s = '';
  for (let k = start; k < end; k++) s += String.fromCharCode(bytes[k]!);
  return NUMBER.test(s) ? Number(s) : NaN;
}
