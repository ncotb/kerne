// The table between an operation's stable names (`a1.57`) and a run's scene ids, apart from the executor so a
// client reads a run's names without cad-scene.

import type { Ref } from './refs.ts';

/**
 * The scene ids of what one operation made: its number `n` (from 1, below `limit`) is the scene node `n + offset`.
 * Scene ids come from one counter, so different operations' ranges never overlap.
 */
export interface Made {
  /** Added to a number for its scene id. */
  offset: number;
  /** One past the largest number it made. */
  limit: number;
}

/** The table between stable names (`a1.57`) and a scene's node ids. */
export class Names {
  private made: Map<string, Made>;
  private sorted: { operation: string; made: Made }[] | undefined;

  /** @param made each operation's range, by its id (copied). */
  constructor(made: Iterable<[string, Made]> = []) {
    this.made = new Map(made);
  }

  /** The ranges, by operation id, in the order the operations ran. */
  entries(): IterableIterator<[string, Made]> {
    return this.made.entries();
  }

  /** The scene id a name stands for; undefined where its operation made no such thing (or didn't run). */
  sceneId(ref: Ref): number | undefined {
    const m = this.made.get(ref.operation);
    return m && ref.number >= 1 && ref.number < m.limit ? ref.number + m.offset : undefined;
  }

  /** The name of a scene id; undefined for a node no operation made. */
  refOf(sceneId: number): Ref | undefined {
    this.sorted ??= Array.from(this.made, ([operation, made]) => ({ operation, made }))
      .sort((a, b) => a.made.offset - b.made.offset);
    let lo = 0, hi = this.sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.sorted[mid]!.made.offset < sceneId) lo = mid + 1;
      else hi = mid;
    }
    const at = this.sorted[lo - 1];
    if (!at) return undefined;
    const number = sceneId - at.made.offset;
    return number < at.made.limit ? { operation: at.operation, number } : undefined;
  }
}
