// Ids in a message's words, shared by codes.ts and the codes' files it gathers (which can't import codes.ts).

/** Ids a message names, at most; its data has them all. */
export const IDS_NAMED = 10;

/** `#a, #b, ...`: the first IDS_NAMED of `ids`, then `, ...` if there are more. */
export function namedIds(ids: readonly number[]): string {
  return ids.slice(0, IDS_NAMED).map((i) => `#${i}`).join(', ') + (ids.length > IDS_NAMED ? ', ...' : '');
}
