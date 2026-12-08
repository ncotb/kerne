// A point's nearest point on a polyline, exactly as a scan of its segments in order finds it (the same arithmetic,
// the first segment of equal distances), but through a tree of the segments' boxes on long polylines, so that
// projecting every point of a face's boundary onto an edge's polyline isn't quadratic in their lengths.
// And a point's nearest among points, as a scan in order finds it, through a tree of the points.

type V3 = [number, number, number];

/** The nearest point: on segment i (from P[i] to P[i + 1]) at s of its length (0 to 1), d from q. */
export interface Nearest {
  i: number; s: number; d: number; at: V3;
  /** The segment's length (the square root of its dot product with itself). */
  l: number;
}

/** Polylines with at most this many segments are scanned. */
const SCAN = 32;
/** Segments per leaf of the tree. */
const LEAF = 8;

interface Tree {
  /** Per node, its box (lo x, y, z, hi x, y, z), padded; nodes in levels, the leaves first. */
  box: Float64Array;
  /** Each level's first node, and the root level's last. */
  levels: number[];
}

const trees = new WeakMap<readonly V3[], Tree>();

/** Segment i's nearest point to q, as the scan computes it. */
function onSegment(P: readonly V3[], i: number, q: V3): Nearest {
  const a = P[i]!, b = P[i + 1]!;
  const ab: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
  const aq: V3 = [q[0] - a[0], q[1] - a[1], q[2] - a[2]];
  const s = l2 > 0 ? Math.max(0, Math.min(1, (aq[0] * ab[0] + aq[1] * ab[1] + aq[2] * ab[2]) / l2)) : 0;
  const at: V3 = [a[0] + s * ab[0], a[1] + s * ab[1], a[2] + s * ab[2]];
  return { i, s, d: Math.hypot(q[0] - at[0], q[1] - at[1], q[2] - at[2]), at, l: Math.sqrt(l2) };
}

function build(P: readonly V3[]): Tree {
  const n = P.length - 1, leaves = Math.ceil(n / LEAF), sizes = [leaves];
  while (sizes[sizes.length - 1]! > 1) sizes.push(Math.ceil(sizes[sizes.length - 1]! / 2));
  const levels = [0];
  for (const m of sizes) levels.push(levels[levels.length - 1]! + m);
  const box = new Float64Array(6 * levels[levels.length - 1]!);
  for (let k = 0; k < leaves; k++) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = k * LEAF; i <= Math.min(n, (k + 1) * LEAF); i++) for (let c = 0; c < 3; c++) {
      lo[c] = Math.min(lo[c]!, P[i]![c]!); hi[c] = Math.max(hi[c]!, P[i]![c]!);
    }
    // (Padded well beyond the rounding of the segments' nearest points and of the distances, so a box's distance
    // never exceeds that of a nearest point computed in it.)
    const pad = 1e-9 * Math.max(1, ...lo.map(Math.abs), ...hi.map(Math.abs));
    for (let c = 0; c < 3; c++) { box[6 * k + c] = lo[c]! - pad; box[6 * k + 3 + c] = hi[c]! + pad; }
  }
  for (let l = 1; l < sizes.length; l++) for (let k = 0; k < sizes[l]!; k++) {
    const o = 6 * (levels[l]! + k), x = 6 * (levels[l - 1]! + 2 * k), y = x + 6;
    const two = 2 * k + 1 < sizes[l - 1]!;
    for (let c = 0; c < 3; c++) {
      box[o + c] = two ? Math.min(box[x + c]!, box[y + c]!) : box[x + c]!;
      box[o + 3 + c] = two ? Math.max(box[x + 3 + c]!, box[y + 3 + c]!) : box[x + 3 + c]!;
    }
  }
  return { box, levels };
}

/** q's distance from node o's box (0 inside; NaN where the box or q isn't finite, so never pruned). */
function boxDist(box: Float64Array, o: number, q: V3): number {
  const dx = Math.max(box[o]! - q[0], 0, q[0] - box[o + 3]!), dy = Math.max(box[o + 1]! - q[1], 0, q[1] - box[o + 4]!);
  const dz = Math.max(box[o + 2]! - q[2], 0, q[2] - box[o + 5]!);
  return Math.hypot(dx, dy, dz);
}

/**
 * q's nearest point on polyline P (two points or more), the first of equal distances along it; undefined where no
 * segment's distance is a number below infinity (as the scan, which keeps a distance only if less than the best).
 */
export function nearestOnPolyline(P: readonly V3[], q: V3): Nearest | undefined {
  const n = P.length - 1;
  let best: Nearest | undefined;
  // (Between equal distances the first segment, whatever the order they're found in.)
  const take = (i: number) => {
    const x = onSegment(P, i, q), b = best?.d ?? Infinity;
    if (x.d < b || (x.d === b && best && i < best.i)) best = x;
  };
  if (n <= SCAN) { for (let i = 0; i < n; i++) take(i); return best; }
  const t = trees.get(P) ?? trees.set(P, build(P)).get(P)!;
  // Depth first, the nearer child first; a box farther than the best by more than the rounding of q's distances is
  // skipped (never one as near: the first of equal distances may lie in it).
  const slack = 1e-9 * Math.max(1, Math.abs(q[0]), Math.abs(q[1]), Math.abs(q[2]));
  const visit = (l: number, k: number) => {
    if (boxDist(t.box, 6 * (t.levels[l]! + k), q) > (best?.d ?? Infinity) + slack) return;
    if (l === 0) { for (let i = k * LEAF; i < Math.min(n, (k + 1) * LEAF); i++) take(i); return; }
    const a = 2 * k, b = a + 1;
    if (b >= t.levels[l]! - t.levels[l - 1]!) { visit(l - 1, a); return; }
    const da = boxDist(t.box, 6 * (t.levels[l - 1]! + a), q), db = boxDist(t.box, 6 * (t.levels[l - 1]! + b), q);
    if (db < da) { visit(l - 1, b); visit(l - 1, a); } else { visit(l - 1, a); visit(l - 1, b); }
  };
  visit(t.levels.length - 2, 0);
  return best;
}

/**
 * Points' nearest to a query by `Math.hypot` of their differences, as a scan in order keeping only a strictly nearer
 * point finds it: the first of equal distances, none whose distance is NaN or infinite. Through a tree of the points'
 * boxes (each node's box its points', split at the median along its widest axis), so that finding the nearest for
 * each of many points isn't quadratic. `visited` counts the nodes and points looked at.
 */
export class NearestPoints {
  private readonly points: readonly V3[];
  /** The points' numbers, each node's a run of them. */
  private readonly order: Int32Array;
  /** Per node: its run's start and end in `order`, its children (-1 for a leaf); its box (padded) in `box`. */
  private readonly node: Int32Array;
  private readonly box: Float64Array;
  visited = 0;

  constructor(points: readonly V3[]) {
    this.points = points;
    const n = points.length, most = 2 * n + 1;
    this.order = Int32Array.from({ length: n }, (_, i) => i);
    this.node = new Int32Array(4 * most);
    this.box = new Float64Array(6 * most);
    let nodes = 0;
    const build = (from: number, to: number): number => {
      const k = nodes++, o = 6 * k;
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let i = from; i < to; i++) for (let c = 0; c < 3; c++) {
        const x = points[this.order[i]!]![c]!;
        lo[c] = Math.min(lo[c]!, x); hi[c] = Math.max(hi[c]!, x);
      }
      // (Padded beyond the rounding of the distances, so a box's distance never exceeds a point's in it; a NaN
      // coordinate makes the box's distance NaN, never pruned.)
      let pad = 1;
      for (let c = 0; c < 3; c++) pad = Math.max(pad, Math.abs(lo[c]!), Math.abs(hi[c]!));
      for (let c = 0; c < 3; c++) this.box[o + c] = lo[c]! - 1e-9 * pad, this.box[o + 3 + c] = hi[c]! + 1e-9 * pad;
      this.node[4 * k] = from, this.node[4 * k + 1] = to, this.node[4 * k + 2] = -1, this.node[4 * k + 3] = -1;
      if (to - from <= LEAF) return k;
      let axis = 0;
      for (let c = 1; c < 3; c++) if (hi[c]! - lo[c]! > hi[axis]! - lo[axis]!) axis = c;
      const run = Array.from(this.order.subarray(from, to)).sort((a, b) => points[a]![axis]! - points[b]![axis]!
        || a - b);
      this.order.set(run, from);
      const mid = (from + to) >> 1;
      this.node[4 * k + 2] = build(from, mid);
      this.node[4 * k + 3] = build(mid, to);
      return k;
    };
    if (n) build(0, n);
  }

  /** The nearest point's number, -1 if no point's distance is a number below infinity. */
  nearest(q: V3): number {
    let best = -1, bd = Infinity;
    const P = this.points;
    // (A box farther than the best by more than the rounding of q's distances is skipped, never one as near: the
    // first of equal distances may lie in it.)
    const slack = 1e-9 * Math.max(1, Math.abs(q[0]), Math.abs(q[1]), Math.abs(q[2]));
    const visit = (k: number) => {
      this.visited++;
      if (boxDist(this.box, 6 * k, q) > bd + slack) return;
      const a = this.node[4 * k + 2]!, b = this.node[4 * k + 3]!;
      if (a < 0) {
        for (let j = this.node[4 * k]!; j < this.node[4 * k + 1]!; j++) {
          const i = this.order[j]!, p = P[i]!, d = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
          this.visited++;
          if (d < bd || (d === bd && best >= 0 && i < best)) best = i, bd = d;
        }
        return;
      }
      if (boxDist(this.box, 6 * b, q) < boxDist(this.box, 6 * a, q)) visit(b), visit(a);
      else visit(a), visit(b);
    };
    if (P.length) visit(0);
    return best;
  }
}

/**
 * Items' boxes (six numbers each: lo x, y, z, hi x, y, z) in a tree, each node's box its items' (padded beyond the
 * rounding of a distance computed from an item, so never farther than it), split at the median along its widest axis:
 * whether an item within a distance of a point passes a test, without testing them all. A box with a coordinate not
 * a number is never passed over. `visited` counts the nodes and items looked at.
 */
export class WithinBoxes {
  private readonly box: Float64Array;
  private readonly order: Int32Array;
  /** Per node: its run's start and end in `order`, its children (-1 for a leaf). */
  private readonly node: Int32Array;
  visited = 0;

  constructor(boxes: Float64Array) {
    const n = boxes.length / 6, most = 2 * n + 1;
    this.order = Int32Array.from({ length: n }, (_, i) => i);
    this.node = new Int32Array(4 * most);
    this.box = new Float64Array(6 * most);
    const mid = (i: number, c: number) => boxes[6 * i + c]! + boxes[6 * i + 3 + c]!;
    let nodes = 0;
    const build = (from: number, to: number): number => {
      const k = nodes++, o = 6 * k;
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let j = from; j < to; j++) for (let c = 0; c < 3; c++) {
        const i = this.order[j]!;
        lo[c] = Math.min(lo[c]!, boxes[6 * i + c]!); hi[c] = Math.max(hi[c]!, boxes[6 * i + 3 + c]!);
      }
      let pad = 1;
      for (let c = 0; c < 3; c++) pad = Math.max(pad, Math.abs(lo[c]!), Math.abs(hi[c]!));
      for (let c = 0; c < 3; c++) this.box[o + c] = lo[c]! - 1e-9 * pad, this.box[o + 3 + c] = hi[c]! + 1e-9 * pad;
      this.node[4 * k] = from, this.node[4 * k + 1] = to, this.node[4 * k + 2] = -1, this.node[4 * k + 3] = -1;
      if (to - from <= LEAF) return k;
      let axis = 0;
      for (let c = 1; c < 3; c++) if (hi[c]! - lo[c]! > hi[axis]! - lo[axis]!) axis = c;
      const run = Array.from(this.order.subarray(from, to)).sort((a, b) => mid(a, axis) - mid(b, axis) || a - b);
      this.order.set(run, from);
      const half = (from + to) >> 1;
      this.node[4 * k + 2] = build(from, half);
      this.node[4 * k + 3] = build(half, to);
      return k;
    };
    if (n) build(0, n);
  }

  /** Whether `test` holds for an item whose box lies within `w` of `q` (each such item tested until one passes). */
  some(q: V3, w: number, test: (item: number) => boolean): boolean {
    if (!this.order.length) return false;
    const slack = 1e-9 * Math.max(1, Math.abs(q[0]), Math.abs(q[1]), Math.abs(q[2]));
    const visit = (k: number): boolean => {
      this.visited++;
      if (boxDist(this.box, 6 * k, q) > w + slack) return false;
      const a = this.node[4 * k + 2]!;
      if (a >= 0) return visit(a) || visit(this.node[4 * k + 3]!);
      for (let j = this.node[4 * k]!; j < this.node[4 * k + 1]!; j++) {
        this.visited++;
        if (test(this.order[j]!)) return true;
      }
      return false;
    };
    return visit(0);
  }
}
