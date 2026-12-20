// Two B-rep models compared as walks from their items, for the writer's checks (geometry.test.ts,
// corpus_checks/step_route.ts): a model written and read back is the same walk, up to row order, new ids, what STEP
// can't hold, and the last bits of numbers that pass through a unit conversion or a normalization.

import { type BrepData, decode, rowCount } from '@ncotb/cad-brep';

/**
 * A model as a walk from its items: each row written out where first reached, later uses as its kind and order of
 * reaching; so two models equal up to row order walk the same. Rows no item reaches aren't in it. Left out: what STEP
 * can't hold (tolerances, parameter ranges, the kinds a source declared for shells and bodies, the id counter), items'
 * ids but points' (STEP's item is the body, curve, surface or face itself), and a loose face's coedges' and vertices'
 * ids (it's written as a CURVE_BOUNDED_SURFACE: segments of its edges, trimmed at points).
 */
export function walk(d: BrepData): unknown[] {
  const seen = new Map<string, number>();
  const strip = (o: Record<string, unknown>) => {
    const { tolerance: _t, range: _r, declared: _d, ...rest } = o;
    return rest;
  };
  const visit = (kind: string, k: number, expand: () => unknown): unknown => {
    const key = `${kind}${k}`;
    if (seen.has(key)) return `${kind}@${seen.get(key)}`;
    seen.set(key, seen.size);
    return expand();
  };
  const curve = (k: number): unknown => visit('curve', k, () => {
    const c = decode.curve(d, k);
    if (c.kind === 'trimmed' || c.kind === 'offset') return { ...c, basis: curve(c.basis) };
    if (c.kind === 'composite') return { ...c, segments: c.segments.map((s) => ({ ...s, curve: curve(s.curve) })) };
    return c;
  });
  const surface = (k: number): unknown => visit('surface', k, () => {
    const s = decode.surface(d, k);
    if (s.kind === 'extrusion' || s.kind === 'revolution') return { ...s, curve: curve(s.curve) };
    if (s.kind === 'offset' || s.kind === 'rectangularTrimmed') return { ...s, basis: surface(s.basis) };
    if (s.kind === 'curveSwept') {
      return { ...s, curve: curve(s.curve), directrix: curve(s.directrix),
        referenceSurface: surface(s.referenceSurface) };
    }
    if (s.kind === 'fixedReferenceSwept') return { ...s, curve: curve(s.curve), directrix: curve(s.directrix) };
    return s;
  });
  const vertex = (k: number, loose = false) => visit('vertex', k, () => {
    const v = strip({ ...decode.vertex(d, k) });
    return loose ? { ...v, id: undefined } : v;
  });
  const edge = (k: number, loose = false) => visit('edge', k, () => {
    const e = decode.edge(d, k);
    const opt = (k: number | undefined) => k === undefined ? undefined : vertex(k, loose);
    return strip({ ...e, curve: e.curve === undefined ? undefined : curve(e.curve), start: opt(e.start),
      end: opt(e.end) });
  });
  const face = (k: number, loose = false) => visit('face', k, () => {
    const f = decode.face(d, k);
    return strip({ ...f, surface: surface(f.surface), loops: f.loops.map((l) => {
      if (l.kind === 'edge') {
        return { ...l, coedges: l.coedges.map((c) => strip({ ...c, edge: edge(c.edge, loose),
          pcurve: c.pcurve === undefined ? undefined : curve(c.pcurve), ...(loose ? { id: undefined } : {}) })) };
      }
      return l.kind === 'vertex' ? { ...l, vertex: vertex(l.vertex) } : l;
    }) });
  });
  const shell = (k: number) => visit('shell', k, () => {
    const s = decode.shell(d, k);
    return strip({ ...s, faces: s.faces.map((u) => ({ ...u, face: face(u.face) })) });
  });
  const body = (k: number) => visit('body', k, () => {
    const b = decode.body(d, k);
    return strip({ ...b, members: b.members.map((m) => ({ ...m, ref: b.kind === 'wire' ? edge(m.ref)
      : shell(m.ref) })) });
  });
  const { nextId: _next, ...part } = decode.part(d);
  const out: unknown[] = [part];
  for (let k = 0; k < rowCount(d, 'item'); k++) {
    const it = decode.item(d, k);
    if (it.kind === 'point') out.push(it);
    else if (it.kind !== 'instance') {
      const { id: _id, ...rest } = it;
      out.push({ ...rest, ref: it.kind === 'face' ? face(it.ref, true) : { body, curve, surface }[it.kind](it.ref) });
    }
  }
  return JSON.parse(JSON.stringify(out));
}

/**
 * The keys of directions (unit vectors, normalized again by a reader): their components' last bits are absolute, not
 * relative.
 */
const DIRECTION = new Set(['direction', 'axis', 'xDir', 'refDirection', 'axisDirection', 'fixedReference']);
/** Last bits: within this many units in the last place. */
export const LAST_BITS = 4;
/**
 * The keys of points (vertices', curves' and placements' coordinates): also equal within NEAR of the model's size
 * (`size` to differences), since a coordinate computed from others (a joined vertex between two curves' ends,
 * computed again when read: a curve-bounded face is written without vertices) carries their rounding, not its own;
 * the unit oracle's bound for the same values (step-import's unit-oracle.ts).
 */
const POINT = new Set(['point', 'origin', 'location']);
export const NEAR = 1e-12;

/** A model's size for differences: its largest vertex coordinate's magnitude (0 without vertices). */
export function modelSize(d: BrepData): number {
  let s = 0;
  for (const x of d.vertex.point) if (Math.abs(x) > s) s = Math.abs(x);
  return s;
}

export interface Difference {
  /** Where, for people: `steps` written as `.key` and `[index]` (`.length` added for `length`). */
  path: string;
  /** Where: each object key and array index from the root. */
  steps: (string | number)[];
  /** The array at `steps` of another length. */
  length?: true;
  /** Only in the last bits (a unit conversion, a normalization), or more. */
  bits: boolean;
  /** Equal only within NEAR of the model's size: a point's coordinate computed from others (`bits` true too). */
  nearZero?: boolean;
  /** The relative difference, for numbers. */
  rel?: number;
}

/**
 * Where `b`'s walk differs from `a`'s; ids only `b` has (new ones) aren't differences. `size` (modelSize): a point's
 * coordinate within NEAR of it counts as last bits too (`nearZero`).
 */
export function differences(a: unknown, b: unknown, path = '', out: Difference[] = [], size = 0): Difference[] {
  return diff(a, b, path, [], out, size);
}

/** A coordinate of a vector of one of `kinds`: an index under one of those keys. */
const coordinateOf = (steps: (string | number)[], kinds: Set<string>) => typeof steps.at(-1) === 'number'
  && kinds.has(steps.at(-2) as string);

function diff(a: unknown, b: unknown, path: string, steps: (string | number)[], out: Difference[], size: number):
  Difference[] {
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || b.length !== a.length) {
      out.push({ path: `${path}.length`, steps, length: true, bits: false });
    } else a.forEach((x, i) => diff(x, b[i], `${path}[${i}]`, [...steps, i], out, size));
  } else if (a && typeof a === 'object') {
    if (!b || typeof b !== 'object' || Array.isArray(b)) { out.push({ path, steps, bits: false }); return out; }
    const keys = new Set([...Object.keys(a), ...Object.keys(b).filter((k) => k !== 'id' || 'id' in a)]);
    const ra = a as Record<string, unknown>, rb = b as Record<string, unknown>;
    for (const k of keys) diff(ra[k], rb[k], `${path}.${k}`, [...steps, k], out, size);
  } else if (typeof a === 'number' && typeof b === 'number') {
    if (a === b) return out;
    const scale = coordinateOf(steps, DIRECTION) ? 1 : Math.max(Math.abs(a), Math.abs(b));
    const rel = Math.abs(a - b) / scale;
    if (rel <= LAST_BITS * Number.EPSILON) out.push({ path, steps, bits: true, rel });
    else if (coordinateOf(steps, POINT) && Math.abs(a - b) <= NEAR * size) {
      out.push({ path, steps, bits: true, nearZero: true, rel });
    } else out.push({ path, steps, bits: false, rel });
  } else if (a !== b) out.push({ path, steps, bits: false });
  return out;
}

/** A difference in an id (renumbered), not in what it identifies. */
export const isIdDifference = (d: Difference): boolean => !d.length && d.steps.at(-1) === 'id';

/**
 * A difference in the sense of a loose face (a face item of the walk `a`) whose id is among `faces`: a
 * CURVE_BOUNDED_SURFACE has no sense of its own, so such a face reads back with its surface's (step-export's
 * faceAgainstSense, whose ids `faces` takes).
 */
export function isSenseDifference(d: Difference, a: unknown[], faces: ReadonlySet<number>): boolean {
  const [i, ref, key] = d.steps;
  if (d.length || d.steps.length !== 3 || typeof i !== 'number' || ref !== 'ref' || key !== 'sameSense') return false;
  const item = a[i] as { kind?: string; ref?: { id?: number } } | undefined;
  return item?.kind === 'face' && item.ref?.id !== undefined && faces.has(item.ref.id);
}
