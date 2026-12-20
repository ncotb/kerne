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
