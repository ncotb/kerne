// A feed of parts ready to mesh, from whatever readies them (cad-heal's healScene, its onReady) to tessellateScene
// (its `ready`), so a part is meshed as soon as it's healed while the others still heal. One reader; the parts in the
// order pushed.

/** The parts (indices into the scene's) as they become ready, then the end, or a failure that stops the reader. */
export interface PartFeed extends AsyncIterable<number> {
  /** A part ready. */
  push(part: number): void;
  /** No more parts. */
  end(): void;
  /** No more parts, and the reader throws `err` (the parts pushed before it may not be read). */
  fail(err: unknown): void;
}

/** A PartFeed; `push` and `end` are bound, so `onReady: feed.push` works. */
export function partFeed(): PartFeed {
  const parts: number[] = [];
  let ended = false, failed = false, error: unknown;
  let wake: (() => void) | undefined;
  let reading = false;
  const woken = () => {
    const w = wake;
    wake = undefined;
    w?.();
  };
  const closed = (what: string) => {
    if (ended || failed) throw new TypeError(`partFeed: ${what} after the feed ended`);
  };
  return {
    push: (part) => {
      closed('push');
      parts.push(part);
      woken();
    },
    end: () => {
      closed('end');
      ended = true;
      woken();
    },
    fail: (err) => {
      closed('fail');
      failed = true;
      error = err;
      woken();
    },
    [Symbol.asyncIterator]: () => {
      if (reading) throw new TypeError('partFeed: read twice');
      reading = true;
      let k = 0;
      return {
        next: async (): Promise<IteratorResult<number>> => {
          for (;;) {
            if (failed) throw error;
            if (k < parts.length) return { done: false, value: parts[k++]! };
            if (ended) return { done: true, value: undefined };
            await new Promise<void>((r) => { wake = r; });
          }
        },
      };
    },
  };
}
