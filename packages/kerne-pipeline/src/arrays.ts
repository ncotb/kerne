// Arrays grown without spreading into call arguments: each spread element is an argument on the stack, so a spread
// that grows with the model (its diagnostics, a part's faces, the address's paths) overflows it on a large one
// (test/spreads.test.ts).

/** `items` appended to `to`, in order; `to` returned. */
export function pushAll<T>(to: T[], items: Iterable<T>): T[] {
  for (const x of items) to.push(x);
  return to;
}
