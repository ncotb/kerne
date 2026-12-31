// The tolerances a part's healing grew, reported per part (packages/cad-heal/docs/dev-notes.md, how growth is said): a
// growth to at most SMALL_FLOOR or the part's tolerance (measure.ts's tolerances' `part`), whichever is larger, in an
// info of its own; the rest in one warning or error, each judged by its ratio to the tolerance it started from
// (measure.ts's tolerances, so 1e-5 mm or 1e-9 x the part's size where the part states none) and by the grown tolerance
// against the part's size. An error forces a modal in the viewer and stops other consumers, so the rule is in one
// place, here. Two rules make an error: past ERROR_RATIO and SIZE_SHARE of the part's size (isError), which also
// stops the row being trusted (index.ts's toleranceError, so the mesher freezes nothing to it); and a growth covering
// a real gap, past GAP_FLOOR and ERROR_RATIO (coversGap), said so in its data (`gap`), which stops nothing.

import { coded, type Diagnostic, type HealGrowth } from '@ncotb/cad-scene';
import type { HealFix } from '../index.ts';
import { GROWTH } from './tolerance.ts';

/** Past this ratio to the starting tolerance, a growth is an error, unless within SIZE_SHARE of the part's size. */
export const ERROR_RATIO = 5;
/** The share of the part's size (its vertices' box diagonal) a grown tolerance may reach and still be a warning. */
export const SIZE_SHARE = 0.01;

/** Past this (mm) and ERROR_RATIO times its start, a grown tolerance covers a real gap: an error, trusted still. */
export const GAP_FLOOR = 1;

/**
 * A grown tolerance at most this (mm), or the part's tolerance where larger, is an info, unless an error; so is a
 * p-curve kept off its edge's curve by at most as much (curves.ts).
 */
export const SMALL_FLOOR = 1e-3;
/** The limit under which healing's findings are infos, not warnings: max(SMALL_FLOOR, the part's tolerance). */
export const smallLimit = (part: number) => Math.max(SMALL_FLOOR, part);

/** The fixes that grow tolerances, in the order the message lists them. */
const GROWERS = ['edgeTolerance', 'vertexTolerance', 'pcurveEnds'] as const satisfies readonly HealFix[];
type Grower = (typeof GROWERS)[number];

interface Grown { kind: 'edge' | 'vertex'; id: number; start: number; grown: number; fixes: readonly Grower[];
  startFrom: HealGrowth['startFrom'] }

/**
 * Where a growth's start came from, by the row's tolerance as healing read it (`stated`, NaN where the source states
 * none) against the part's (measure.ts's tolerances' `part`, which a start is never below).
 */
export const startFrom = (stated: number, part: number): HealGrowth['startFrom'] =>
  !Number.isFinite(stated) ? 'none' : stated > part ? 'own' : 'part';

/** A growth's severity under the rule: an error past ERROR_RATIO times its start and past SIZE_SHARE of `size`. */
export const isError = (start: number, grown: number, size: number) =>
  grown > ERROR_RATIO * start && grown > SIZE_SHARE * size;

/** Whether a growth covers a real gap: past GAP_FLOOR and past ERROR_RATIO times its start (an error, not isError). */
export const coversGap = (start: number, grown: number) => grown > GAP_FLOOR && grown > ERROR_RATIO * start;

export class Growth {
  private readonly all: Grown[] = [];
  private readonly size: number;
  private readonly small: number;
  /** `size`: the part's (its vertices' box diagonal); `part`: its tolerance (measure.ts's tolerances' `part`). */
  constructor(size: number, part: number) {
    this.size = size;
    this.small = smallLimit(part);
  }

  /** An edge's or vertex's tolerance grown from `start` (the shared function's) to `grown`, by `fixes`; `from`: where
   * the start came from (startFrom). */
  add(kind: 'edge' | 'vertex', id: number, start: number, grown: number, fixes: readonly Grower[],
    from: HealGrowth['startFrom']) {
    this.all.push({ kind, id, start, grown, fixes, startFrom: from });
  }

  /**
   * The part's diagnostics, none where nothing grew: an info for the growths to at most max(SMALL_FLOOR, the part's
   * tolerance) that aren't errors, and one warning or error for the rest (an error where any is isError's or
   * coversGap's).
   */
  diagnostics(afterTopology = false): Diagnostic[] {
    const out: Diagnostic[] = [];
    const bad = (x: Grown) => isError(x.start, x.grown, this.size) || coversGap(x.start, x.grown);
    const isSmall = (x: Grown) => x.grown <= this.small && !bad(x);
    const small = this.all.filter(isSmall), rest = this.all.filter((x) => !isSmall(x));
    const data = (xs: Grown[]) => xs.map((x) => ({ kind: x.kind, id: x.id, start: x.start, grown: x.grown,
      fixes: [...x.fixes], startFrom: x.startFrom, error: isError(x.start, x.grown, this.size),
      ...(coversGap(x.start, x.grown) ? { gap: true as const } : {}) }));
    if (small.length) {
      out.push(coded('info', 'heal.tolerancesGrownSmall', { growths: data(small), within: this.small, factor: GROWTH,
        growers: [...GROWERS], ...(afterTopology ? { afterTopology } : {}) }));
    }
    if (!rest.length) return out;
    out.push(coded(rest.some(bad) ? 'error' : 'warning', 'heal.tolerancesGrown', { growths: data(rest), factor: GROWTH,
      errorRatio: ERROR_RATIO, sizeShare: SIZE_SHARE, size: this.size, gapFloor: GAP_FLOOR, growers: [...GROWERS],
      ...(afterTopology ? { afterTopology } : {}) }));
    return out;
  }
}
