// A placement as the text writes it (a translation and a rotation about an axis, in degrees) and as a matrix; a
// stretch as written and as its linear map. Matrices are column-major, as the scene's are.

/** A rigid placement as written: where the origin goes, and a turn about an axis through it. */
export interface Placement {
  /** The translation, in millimetres. */
  t: [number, number, number];
  /** The rotation: an axis (any length but zero) and an angle in degrees, by the right hand. None: no turn. */
  r?: [number, number, number, number];
}

/** No move at all. */
export const IDENTITY: Placement = { t: [0, 0, 0] };

/** The cosine and sine of an angle in degrees, exact at the multiples of 90: a quarter turn's matrix is 0s and 1s. */
function cosSin(degrees: number): [number, number] {
  const q = degrees / 90;
  if (Number.isInteger(q)) {
    const k = ((q % 4) + 4) % 4;
    return [[1, 0, -1, 0][k]!, [0, 1, 0, -1][k]!];
  }
  const a = degrees * Math.PI / 180;
  return [Math.cos(a), Math.sin(a)];
}

/**
 * A placement's 4 by 4 matrix, 16 numbers column-major.
 * @throws RangeError where the axis has no length or a number isn't finite (decoding refuses both first).
 */
export function matrixOf(p: Placement): Float64Array {
  const m = new Float64Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  if (!p.t.every(Number.isFinite)) throw new RangeError('a translation that is not finite');
  if (p.r) {
    const [x, y, z, degrees] = p.r;
    const n = Math.hypot(x, y, z);
    if (!(n > 0) || !Number.isFinite(n) || !Number.isFinite(degrees)) throw new RangeError('not an axis and an angle');
    const ax = x / n, ay = y / n, az = z / n, [c, s] = cosSin(degrees), v = 1 - c;
    m[0] = c + v * ax * ax;
    m[1] = v * ax * ay + s * az;
    m[2] = v * ax * az - s * ay;
    m[4] = v * ax * ay - s * az;
    m[5] = c + v * ay * ay;
    m[6] = v * ay * az + s * ax;
    m[8] = v * ax * az + s * ay;
    m[9] = v * ay * az - s * ax;
    m[10] = c + v * az * az;
  }
  m[12] = p.t[0];
  m[13] = p.t[1];
  m[14] = p.t[2];
  return m;
}

const round = (x: number, digits: number): number => Number(x.toPrecision(digits));

/** How far apart two matrices' rotations may be for a rounder writing of one to stand for it. */
const SAME = 1e-15;

/**
 * A rigid matrix (16 numbers, column-major) as a placement: the angle from 0 to 180 degrees, the axis of length 1,
 * no rotation where the matrix has none. Where the axis and angle rounded to 12 digits give the same matrix (to
 * 1e-15 an entry), the rounded ones are given: a quarter turn about z reads `(0 0 1 90)`.
 */
export function placementOf(m: ArrayLike<number>): Placement {
  const at = (row: number, col: number): number => m[col * 4 + row]!;
  const t: [number, number, number] = [at(0, 3), at(1, 3), at(2, 3)];
  const vx = (at(2, 1) - at(1, 2)) / 2, vy = (at(0, 2) - at(2, 0)) / 2, vz = (at(1, 0) - at(0, 1)) / 2;
  const s = Math.hypot(vx, vy, vz), c = (at(0, 0) + at(1, 1) + at(2, 2) - 1) / 2;
  const angle = Math.atan2(s, c);
  if (angle === 0) return { t };
  let axis: [number, number, number];
  if (c > 0 || s > 1e-6) axis = [vx / s, vy / s, vz / s];
  else {
    // Near a half turn the skew part vanishes: (R + R') / 2 + I is 2 a a', whose largest column gives the axis a,
    // signed by what is left of the skew part.
    const d = [(at(0, 0) + 1) / 2, (at(1, 1) + 1) / 2, (at(2, 2) + 1) / 2];
    const k = d[0]! >= d[1]! && d[0]! >= d[2]! ? 0 : d[1]! >= d[2]! ? 1 : 2;
    const col = [(at(0, k) + at(k, 0)) / 4, (at(1, k) + at(k, 1)) / 4, (at(2, k) + at(k, 2)) / 4];
    col[k] = d[k]!;
    const n = Math.hypot(col[0]!, col[1]!, col[2]!);
    axis = [col[0]! / n, col[1]! / n, col[2]! / n];
    if (vx * axis[0] + vy * axis[1] + vz * axis[2] < 0) axis = [-axis[0], -axis[1], -axis[2]];
  }
  const exact: Placement = { t, r: [axis[0], axis[1], axis[2], angle * 180 / Math.PI] };
  const rounded: Placement = { t, r: [round(axis[0], 12), round(axis[1], 12), round(axis[2], 12),
    round(exact.r![3], 12)] };
  const a = matrixOf(rounded);
  for (let i = 0; i < 11; i++) if (Math.abs(a[i]! - m[i]!) > SAME) return exact;
  return rounded;
}

/** A stretch as written: a mirror in a plane through the origin, a scale (even, or along each axis), or any 3 by 3. */
export type Stretch = { kind: 'mirror'; axis: 'x' | 'y' | 'z' } | { kind: 'scale'; factor: number }
  | { kind: 'scales'; factors: [number, number, number] } | { kind: 'matrix'; m: number[] };

/** A stretch's linear map: 9 numbers, column-major. */
export function stretchMatrix(s: Stretch): number[] {
  if (s.kind === 'matrix') return s.m.slice(0, 9);
  const d = s.kind === 'scale' ? [s.factor, s.factor, s.factor] : s.kind === 'scales' ? s.factors
    : [s.axis === 'x' ? -1 : 1, s.axis === 'y' ? -1 : 1, s.axis === 'z' ? -1 : 1];
  return [d[0]!, 0, 0, 0, d[1]!, 0, 0, 0, d[2]!];
}
