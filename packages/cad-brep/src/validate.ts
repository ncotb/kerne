// validateBrep: whether a buffer keeps the format's rules (layout.ts) and Part 42's constraints on the values, as
// diagnostics, never throwing. Errors break a rule a consumer relies on (a reference out of range, a pool overrun, a
// knot vector that doesn't fit its poles, a loop whose coedges don't join, an id two rows share); warnings are
// suspicious but readable (two outer bounds on a face). What needs evaluation (vertices on their curves, p-curves on
// their edges) isn't checked here.

import { type BrepData, rowCount } from './data.ts';
import { ID_TABLES, ITEM_TABLE } from './ids.ts';
import { nameOf } from './decode.ts';
import { brepDiagnostic, type BrepDiagnosticCode, type BrepDiagnosticData, type GeometryField,
  type GeometryProblem } from './validate-codes.ts';
import {
  BODY_KIND, BOUND, CURVE_FORMS, CURVE_KIND, ITEM_KIND, LOGICAL, LOOP_KIND, ORIENTATION, SHELL_DECLARED, SHELL_KIND,
  SURFACE_FORMS, SURFACE_KIND, TRANSITIONS, TRIM_PREFERENCES, type TableName,
} from './layout.ts';

/** A problem in a model, or in what a builder or copy was given: a code with its data, and words for people. */
export interface BrepDiagnostic {
  /** An error breaks a rule consumers rely on; a warning is suspicious but readable. */
  severity: 'error' | 'warning';
  /** For people, made from `data` (validate-codes.ts); logic tests `code` and reads `data`, never this. */
  message: string;
  /** What it says. */
  code: BrepDiagnosticCode;
  /** The code's data. */
  data: BrepDiagnosticData[BrepDiagnosticCode];
}

/** At most this many diagnostics, then one saying how many more. */
export const MAX_DIAGNOSTICS = 1000;
/** Unit directions within this of length 1, and placements' axes within this of orthogonal (cosine). */
export const UNIT_TOLERANCE = 1e-9;

/**
 * Whether a buffer keeps the format's rules (layout.ts) and Part 42's constraints on its values, as diagnostics (none:
 * valid), never throwing; at most MAX_DIAGNOSTICS, then one counting the rest. What needs evaluation isn't checked.
 */
export function validateBrep(d: BrepData): BrepDiagnostic[] {
  const out: BrepDiagnostic[] = [];
  let more = 0;
  const say = <C extends BrepDiagnosticCode>(severity: BrepDiagnostic['severity'], code: C,
    data: BrepDiagnosticData[C]) => {
    if (out.length < MAX_DIAGNOSTICS) out.push(brepDiagnostic(severity, code, data));
    else more++;
  };
  const n = Object.fromEntries((['curve', 'surface', 'vertex', 'edge', 'coedge', 'loop', 'face', 'shell', 'body',
    'faceUse', 'member', 'item', 'copy'] as TableName[]).map((t) => [t, rowCount(d, t)])) as Record<TableName, number>;
  /** A row by its row and source id. */
  const at = (k: number, ids?: Uint32Array) => ({ row: k, id: ids?.[k] ?? 0 });
  const finite = (xs: ArrayLike<number>) => {
    for (let i = 0; i < xs.length; i++) if (!Number.isFinite(xs[i]!)) return false;
    return true;
  };
  const inRange = (t: TableName, i: number) => Number.isInteger(i) && i >= 0 && i < n[t];

  const uncertainty = d.part.uncertainty[0]!;
  if (!Number.isNaN(uncertainty) && !(uncertainty > 0 && Number.isFinite(uncertainty))) {
    say('error', 'brep.uncertainty', { value: uncertainty });
  }

  // Values read from a pool, with what's wrong said once per row.
  const len = (v: number[]) => Math.hypot(...v);
  const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i]!, 0);
  const isUnit = (v: number[]) => v.every(Number.isFinite) && Math.abs(len(v) - 1) <= UNIT_TOLERANCE;
  class Reader {
    problems: GeometryProblem[] = [];
    readonly real: Float64Array;
    readonly int: Int32Array;
    r: number;
    i: number;
    constructor(real: Float64Array, r: number, int: Int32Array, i: number) {
      this.real = real;
      this.int = int;
      this.r = r;
      this.i = i;
    }
    reals(k: number): number[] | undefined {
      if (this.r < 0 || this.r + k > this.real.length) {
        this.problems.push({ kind: 'realsBeyondPool' });
        return undefined;
      }
      const a = Array.from(this.real.subarray(this.r, this.r + k));
      this.r += k;
      return a;
    }
    ints(k: number): number[] | undefined {
      if (this.i < 0 || this.i + k > this.int.length) {
        this.problems.push({ kind: 'intsBeyondPool' });
        return undefined;
      }
      const a = Array.from(this.int.subarray(this.i, this.i + k));
      this.i += k;
      return a;
    }
    want(ok: boolean, what: GeometryProblem) { if (!ok) this.problems.push(what); }
    placement(dim: number) {
      const p = this.reals(dim === 3 ? 9 : 4);
      if (!p) return;
      const origin = p.slice(0, dim);
      const axes = dim === 3 ? [p.slice(3, 6), p.slice(6, 9)] : [p.slice(2, 4)];
      this.want(origin.every(Number.isFinite), { kind: 'placementOrigin' });
      this.want(axes.every(isUnit), { kind: 'placementDirection' });
      if (dim === 3) this.want(Math.abs(dot(axes[0]!, axes[1]!)) <= UNIT_TOLERANCE, { kind: 'placementAxes' });
    }
    /** `field` said with its value. */
    value(ok: boolean, field: GeometryField, value: number | undefined, dir?: 'u' | 'v') {
      this.want(ok, { kind: 'value', field, ...(value !== undefined ? { value } : {}), ...(dir ? { dir } : {}) });
    }
    positive(x: number | undefined, what: GeometryField) {
      this.value(x !== undefined && x > 0 && Number.isFinite(x), what, x);
    }
    logical(x: number | undefined, what: GeometryField) {
      this.value(x !== undefined && x >= 0 && x <= LOGICAL.unknown, what, x);
    }
    flag(x: number | undefined, what: GeometryField) { this.value(x === 0 || x === 1, what, x); }
    /** Part 42's constraints on a knot vector of `k` knots with multiplicities for `poles` poles of `degree`. */
    knots(degree: number, poles: number, knots: number[], mults: number[], dir?: 'u' | 'v') {
      const d = dir ? { dir } : {};
      this.value(Number.isInteger(degree) && degree >= 1, 'degree', degree, dir);
      this.want(poles >= 2 && poles >= degree + 1, { kind: 'poles', poles, degree, ...d });
      this.want(knots.length >= 2, { kind: 'count', what: 'knots', value: knots.length, ...d });
      this.want(knots.every(Number.isFinite) && knots.every((x, j) => j === 0 || x > knots[j - 1]!),
        { kind: 'knotsOrder', ...d });
      this.want(mults.every((m, j) => m >= 1 && m <= (j === 0 || j === mults.length - 1 ? degree + 1 : degree)),
        { kind: 'multiplicities', ...d });
      const sum = mults.reduce((s, m) => s + m, 0);
      this.want(sum === poles + degree + 1, { kind: 'multiplicitySum', sum, want: poles + degree + 1, ...d });
    }
  }
  const report = (table: 'curve' | 'surface', k: number, kind: string | undefined, r: Reader) => {
    if (r.problems.length) {
      say('error', 'brep.geometry', { table, ...at(k, d[table].id), ...(kind ? { kind } : {}), problems: r.problems });
    }
  };

  const curveDim = (i: number) => d.curve.dim[i]!;
  const curveRef = (r: Reader, i: number | undefined, k: number | undefined, dim: number | undefined,
    what: 'basis' | 'segment curve' | 'swept curve' | 'directrix') => {
    if (i === undefined) return;
    if (!inRange('curve', i) || (k !== undefined && i >= k)) r.problems.push({ kind: 'curveRef', what, ref: i });
    else if (dim !== undefined && curveDim(i) !== dim) {
      r.problems.push({ kind: 'curveRef', what, ref: i, dim: curveDim(i), want: dim });
    }
  };

  for (let k = 0; k < n.curve; k++) {
    const dim = d.curve.dim[k]!, kind = nameOf(CURVE_KIND, d.curve.kind[k]!);
    const r = new Reader(d.pool.curveReal, d.curve.real[k]!, d.pool.curveInt, d.curve.int[k]!);
    if (dim !== 2 && dim !== 3) {
      say('error', 'brep.curveDimension', { ...at(k, d.curve.id), ...(kind ? { kind } : {}), dim });
      continue;
    }
    switch (kind) {
      case 'line': {
        const p = r.reals(2 * dim + 1);
        if (!p) break;
        r.want(p.slice(0, dim).every(Number.isFinite), { kind: 'notFinite', what: 'point' });
        r.want(isUnit(p.slice(dim, 2 * dim)), { kind: 'notUnit', what: 'direction' });
        r.positive(p[2 * dim], 'magnitude');
        break;
      }
      case 'circle': r.placement(dim); r.positive(r.reals(1)?.[0], 'radius'); break;
      case 'ellipse': case 'hyperbola': {
        r.placement(dim);
        const [a, b] = r.reals(2) ?? [];
        r.positive(a, 'first semi-axis');
        r.positive(b, 'second semi-axis');
        break;
      }
      case 'parabola': {
        r.placement(dim);
        const f = r.reals(1)?.[0];
        r.value(f !== undefined && f !== 0 && Number.isFinite(f), 'focal distance', f);
        break;
      }
      case 'bspline': {
        const h = r.ints(7);
        if (!h) break;
        const [degree, poles, nk, rational, closed, selfIntersect, form] = h as number[];
        r.flag(rational, 'rational');
        r.logical(closed, 'closed');
        r.logical(selfIntersect, 'self_intersect');
        r.value(form! >= 0 && form! < CURVE_FORMS.length, 'form', form);
        if (!(nk! >= 0 && poles! >= 0)) { r.problems.push({ kind: 'counts', knots: nk!, poles: poles! }); break; }
        const mults = r.ints(nk!), knots = r.reals(nk!), p = r.reals(poles! * dim);
        const w = rational ? r.reals(poles!) : [];
        if (!mults || !knots || !p || !w) break;
        r.knots(degree!, poles!, knots, mults);
        r.want(finite(p), { kind: 'notFinite', what: 'poles' });
        r.want(w.every((x) => x > 0 && Number.isFinite(x)), { kind: 'weights' });
        break;
      }
      case 'polyline': {
        const m = r.ints(1)?.[0];
        if (m === undefined) break;
        r.want(m >= 2, { kind: 'count', what: 'points', value: m });
        const p = m >= 0 ? r.reals(m * dim) : undefined;
        if (p) r.want(finite(p), { kind: 'notFinite', what: 'points' });
        break;
      }
      case 'trimmed': {
        const t = r.reals(2 + 2 * dim), h = r.ints(3);
        if (!t || !h) break;
        curveRef(r, h[0], k, dim, 'basis');
        for (const [j, p] of [[0, t.slice(2, 2 + dim)], [1, t.slice(2 + dim)]] as [number, number[]][]) {
          const hasParam = Number.isFinite(t[j]!), hasPoint = p.every(Number.isFinite);
          r.want(hasParam || hasPoint, { kind: 'trimNeither', trim: j + 1 });
          r.want(hasPoint || p.every(Number.isNaN), { kind: 'trimPartial', trim: j + 1 });
        }
        r.flag(h[1], 'sense');
        r.value(h[2]! >= 0 && h[2]! < TRIM_PREFERENCES.length, 'master representation', h[2]);
        break;
      }
      case 'composite': {
        const h = r.ints(2);
        if (!h) break;
        r.want(h[0]! >= 1, { kind: 'count', what: 'segments', value: h[0]! });
        r.logical(h[1], 'self_intersect');
        for (let j = 0; j < h[0]!; j++) {
          const s = r.ints(3);
          if (!s) break;
          curveRef(r, s[0], k, dim, 'segment curve');
          r.flag(s[1], 'same_sense');
          r.value(s[2]! >= 0 && s[2]! < TRANSITIONS.length, 'transition', s[2]);
        }
        break;
      }
      case 'offset': {
        const t = r.reals(dim === 3 ? 4 : 1), h = r.ints(2);
        if (!t || !h) break;
        r.value(Number.isFinite(t[0]!), 'distance', t[0]);
        if (dim === 3) r.want(isUnit(t.slice(1)), { kind: 'notUnit', what: 'reference direction' });
        curveRef(r, h[0], k, dim, 'basis');
        r.logical(h[1], 'self_intersect');
        break;
      }
      default: r.problems.push({ kind: 'value', field: 'kind', value: d.curve.kind[k]! });
    }
    report('curve', k, kind, r);
  }

  for (let k = 0; k < n.surface; k++) {
    const kind = nameOf(SURFACE_KIND, d.surface.kind[k]!);
    const r = new Reader(d.pool.surfaceReal, d.surface.real[k]!, d.pool.surfaceInt, d.surface.int[k]!);
    const surfaceRef = (i: number | undefined, what: 'basis' | 'reference surface') => {
      if (i === undefined || !inRange('surface', i) || i >= k) {
        r.problems.push({ kind: 'surfaceRef', what, ...(i !== undefined ? { ref: i } : {}) });
      }
    };
    switch (kind) {
      case 'plane': r.placement(3); break;
      case 'cylinder': case 'sphere': r.placement(3); r.positive(r.reals(1)?.[0], 'radius'); break;
      case 'cone': {
        r.placement(3);
        const [radius, a] = r.reals(2) ?? [];
        r.value(radius !== undefined && radius >= 0 && Number.isFinite(radius), 'radius', radius);
        r.want(a !== undefined && Math.abs(a) > 0 && Math.abs(a) < Math.PI / 2,
          { kind: 'semiAngle', ...(a !== undefined ? { value: a } : {}) });
        break;
      }
      case 'torus': {
        r.placement(3);
        const [major, minor] = r.reals(2) ?? [], h = r.ints(2);
        r.positive(major, 'major radius');
        r.positive(minor, 'minor radius');
        if (!h) break;
        r.flag(h[0], 'degenerate');
        r.flag(h[1], 'select_outer');
        if (h[0]) r.want(major! < minor!, { kind: 'torusRadii' });
        else r.want(h[1] === 0, { kind: 'selectOuter' });
        break;
      }
      case 'bspline': {
        const h = r.ints(11);
        if (!h) break;
        const [ud, vd, nu, nv, ku, kv, rational, uc, vc, si, form] = h as number[];
        r.flag(rational, 'rational');
        r.logical(uc, 'u_closed');
        r.logical(vc, 'v_closed');
        r.logical(si, 'self_intersect');
        r.value(form! >= 0 && form! < SURFACE_FORMS.length, 'form', form);
        if (!(nu! >= 0 && nv! >= 0 && ku! >= 0 && kv! >= 0)) { r.problems.push({ kind: 'negativeCounts' }); break; }
        const um = r.ints(ku!), vm = r.ints(kv!), uk = r.reals(ku!), vk = r.reals(kv!);
        const p = r.reals(nu! * nv! * 3), w = rational ? r.reals(nu! * nv!) : [];
        if (!um || !vm || !uk || !vk || !p || !w) break;
        r.knots(ud!, nu!, uk, um, 'u');
        r.knots(vd!, nv!, vk, vm, 'v');
        r.want(finite(p), { kind: 'notFinite', what: 'poles' });
        r.want(w.every((x) => x > 0 && Number.isFinite(x)), { kind: 'weights' });
        break;
      }
      case 'extrusion': {
        const t = r.reals(4), h = r.ints(1);
        if (!t || !h) break;
        r.want(isUnit(t.slice(0, 3)), { kind: 'notUnit', what: 'direction' });
        r.positive(t[3], 'magnitude');
        curveRef(r, h[0], undefined, 3, 'swept curve');
        break;
      }
      case 'revolution': {
        const t = r.reals(6), h = r.ints(1);
        if (!t || !h) break;
        r.want(t.slice(0, 3).every(Number.isFinite), { kind: 'notFinite', what: 'axis location' });
        r.want(isUnit(t.slice(3)), { kind: 'notUnit', what: 'axis direction' });
        curveRef(r, h[0], undefined, 3, 'swept curve');
        break;
      }
      case 'offset': {
        const t = r.reals(1), h = r.ints(2);
        if (!t || !h) break;
        r.value(Number.isFinite(t[0]!), 'distance', t[0]);
        surfaceRef(h[0], 'basis');
        r.logical(h[1], 'self_intersect');
        break;
      }
      case 'rectangularTrimmed': {
        const t = r.reals(4), h = r.ints(3);
        if (!t || !h) break;
        r.want(finite(t) && t[0] !== t[1] && t[2] !== t[3], { kind: 'bounds', values: t });
        surfaceRef(h[0], 'basis');
        r.flag(h[1], 'usense');
        r.flag(h[2], 'vsense');
        break;
      }
      case 'curveSwept': {
        const h = r.ints(3);
        if (!h) break;
        curveRef(r, h[0], undefined, 3, 'swept curve');
        curveRef(r, h[1], undefined, undefined, 'directrix');
        surfaceRef(h[2], 'reference surface');
        break;
      }
      case 'fixedReferenceSwept': {
        const t = r.reals(3), h = r.ints(2);
        if (!t || !h) break;
        r.want(isUnit(t), { kind: 'notUnit', what: 'fixed reference' });
        curveRef(r, h[0], undefined, 3, 'swept curve');
        curveRef(r, h[1], undefined, 3, 'directrix');
        break;
      }
      default: r.problems.push({ kind: 'value', field: 'kind', value: d.surface.kind[k]! });
    }
    report('surface', k, kind, r);
  }

  /** A field's value out of its range. */
  const field = (table: TableName, w: { row: number; id: number },
    f: BrepDiagnosticData['brep.field']['field'], value: number) => {
    say('error', 'brep.field', { table, ...w, field: f, value });
  };
  const tolerance = (t: TableName, k: number, x: number, ids: Uint32Array) => {
    if (!Number.isNaN(x) && !(x >= 0 && Number.isFinite(x))) {
      say('error', 'brep.tolerance', { table: t, ...at(k, ids), value: x });
    }
  };
  const pair = (t: TableName, k: number, r: Float64Array, ids: Uint32Array) => {
    const a = r[2 * k]!, b = r[2 * k + 1]!;
    if (!(Number.isNaN(a) && Number.isNaN(b)) && !(Number.isFinite(a) && Number.isFinite(b))) {
      say('error', 'brep.range', { table: t, ...at(k, ids), range: [a, b] });
    }
  };

  for (let k = 0; k < n.vertex; k++) {
    if (!finite(d.vertex.point.subarray(3 * k, 3 * k + 3))) {
      say('error', 'brep.vertexPoint', at(k, d.vertex.id));
    }
    tolerance('vertex', k, d.vertex.tolerance[k]!, d.vertex.id);
  }

  const e = d.edge;
  // An edge with neither a 3D curve nor vertices is defined by its uses' p-curves alone (a curve-bounded surface's
  // boundary, trims in parameter space): it needs uses, every one with a p-curve.
  const uses = new Int32Array(n.edge), bare = new Int32Array(n.edge);
  for (let k = 0; k < n.coedge; k++) {
    const g = d.coedge.edge[k]!;
    if (!inRange('edge', g)) continue;
    uses[g]!++;
    if (d.coedge.pcurve[k]! < 0) bare[g]!++;
  }
  for (let k = 0; k < n.edge; k++) {
    const w = at(k, e.id), c = e.curve[k]!, s = e.start[k]!, t = e.end[k]!;
    if (c !== -1 && (!inRange('curve', c) || curveDim(c) !== 3)) say('error', 'brep.edgeCurve', { ...w, curve: c });
    for (const v of [s, t]) {
      if (v !== -1 && !inRange('vertex', v)) {
        say('error', 'brep.refOutOfRange', { table: 'edge', ...w, ref: 'vertex', index: v });
      }
    }
    if ((s === -1) !== (t === -1)) say('warning', 'brep.edgeOneVertex', w);
    if (c === -1 && s === -1 && (!uses[k] || bare[k])) say('error', 'brep.edgeUndefined', { ...w, used: !!uses[k] });
    if (e.sameSense[k]! > 1) field('edge', w, 'same_sense', e.sameSense[k]!);
    pair('edge', k, e.range, e.id);
    tolerance('edge', k, e.tolerance[k]!, e.id);
  }

  const c = d.coedge;
  for (let k = 0; k < n.coedge; k++) {
    const w = at(k, c.id), p = c.pcurve[k]!;
    if (!inRange('edge', c.edge[k]!)) {
      say('error', 'brep.refOutOfRange', { table: 'coedge', ...w, ref: 'edge', index: c.edge[k]! });
    }
    if (c.orientation[k]! > ORIENTATION.external) field('coedge', w, 'orientation', c.orientation[k]!);
    if (p !== -1 && (!inRange('curve', p) || curveDim(p) !== 2)) say('error', 'brep.pcurve', { ...w, curve: p });
    pair('coedge', k, c.range, c.id);
  }

  // Ownership: every coedge in one loop, every loop in one face, every face use in one shell, every member in one
  // body.
  const owners = (t: TableName, count: number) => new Int32Array(count).fill(-1);
  const coedgeOwner = owners('coedge', n.coedge), loopOwner = owners('loop', n.loop);
  const faceUseOwner = owners('faceUse', n.faceUse), memberOwner = owners('member', n.member);
  /** The rows no parent holds. */
  const orphans = (table: BrepDiagnosticData['brep.orphan']['table'], o: Int32Array) => {
    for (let j = 0; j < o.length; j++) if (o[j] === -1) say('error', 'brep.orphan', { table, row: j });
  };
  const own = (o: Int32Array, child: TableName, first: number, count: number, table: TableName, k: number,
    ids: Uint32Array) => {
    if (!(count >= 0 && first >= 0 && first + count <= o.length)) {
      say('error', 'brep.childrenOutOfRange', { table, ...at(k, ids), child, first, count });
      return false;
    }
    for (let j = first; j < first + count; j++) {
      if (o[j] !== -1) { say('error', 'brep.childOwned', { table, ...at(k, ids), child, index: j }); return false; }
      o[j] = k;
    }
    return true;
  };

  const l = d.loop;
  /** A coedge's first and last vertex as it runs. */
  const ends = (j: number): [number, number] => {
    const g = c.edge[j]!, s = e.start[g]!, t = e.end[g]!;
    return c.orientation[j] === ORIENTATION.reversed ? [t, s] : [s, t];
  };
  for (let k = 0; k < n.loop; k++) {
    const w = at(k, l.id), kind = nameOf(LOOP_KIND, l.kind[k]!), first = l.first[k]!, count = l.count[k]!;
    if (l.bound[k]! > BOUND.inner) field('loop', w, 'bound', l.bound[k]!);
    if (kind === 'edge') {
      if (count < 1) { say('error', 'brep.loopEmpty', { ...w, count }); continue; }
      if (!own(coedgeOwner, 'coedge', first, count, 'loop', k, l.id)) continue;
      // Joined: each coedge ends where the next starts (where both vertices are known, and every use is forward
      // or reversed: internal and external edges needn't join).
      let joined = true;
      for (let j = 0; j < count && joined; j++) {
        const a = first + j, b = first + (j + 1) % count;
        if (!inRange('edge', c.edge[a]!) || !inRange('edge', c.edge[b]!)) { joined = false; break; }
        if (c.orientation[a]! > ORIENTATION.reversed || c.orientation[b]! > ORIENTATION.reversed) continue;
        const end = ends(a)[1], start = ends(b)[0];
        if (end !== -1 && start !== -1 && end !== start) {
          say('error', 'brep.loopOpen', { ...w, coedge: a, end, start });
          joined = false;
        }
      }
    } else if (kind === 'vertex') {
      if (count !== 1 || !inRange('vertex', first)) say('error', 'brep.vertexLoop', { ...w, vertex: first, count });
    } else field('loop', w, 'kind', l.kind[k]!);
  }
  orphans('coedge', coedgeOwner);

  const f = d.face;
  for (let k = 0; k < n.face; k++) {
    const w = at(k, f.id), first = f.firstLoop[k]!, count = f.loopCount[k]!;
    if (!inRange('surface', f.surface[k]!)) {
      say('error', 'brep.refOutOfRange', { table: 'face', ...w, ref: 'surface', index: f.surface[k]! });
    }
    if (f.sameSense[k]! > 1) field('face', w, 'same_sense', f.sameSense[k]!);
    tolerance('face', k, f.tolerance[k]!, f.id);
    if (!own(loopOwner, 'loop', first, count, 'face', k, f.id)) continue;
    let outer = 0;
    for (let j = first; j < first + count; j++) if (l.bound[j] === BOUND.outer) outer++;
    // Part 42 allows one; files with more are kept as they are, so a warning. The one outer bound comes first.
    if (outer > 1) say('warning', 'brep.outerBounds', { ...w, count: outer });
    if (outer === 1 && count > 0 && l.bound[first] !== BOUND.outer) say('error', 'brep.outerNotFirst', w);
  }
  orphans('loop', loopOwner);

  /** A shell's edges (the ones its faces bound with), whether it's closed by them, and its connected pieces. */
  const shellEdges = (k: number): { edges: Set<number>; closed: boolean; pieces: number } | undefined => {
    const sh = d.shell, uses = new Map<number, [number, number]>(), parent: number[] = [];
    const find = (i: number): number => parent[i] === i ? i : (parent[i] = find(parent[i]!));
    const byEdge = new Map<number, number>();
    let i = 0;
    for (let j = sh.first[k]!; j < sh.first[k]! + sh.count[k]!; j++, i++) {
      parent[i] = i;
      const fc = d.faceUse.face[j]!;
      if (!inRange('face', fc)) return undefined;
      for (let lp = f.firstLoop[fc]!; lp < f.firstLoop[fc]! + f.loopCount[fc]!; lp++) {
        if (!inRange('loop', lp) || l.kind[lp] !== LOOP_KIND.edge) continue;
        for (let q = l.first[lp]!; q < l.first[lp]! + l.count[lp]!; q++) {
          if (!inRange('coedge', q)) return undefined;
          const g = c.edge[q]!, o = c.orientation[q]!;
          const prev = byEdge.get(g);
          if (prev === undefined) byEdge.set(g, i);
          else parent[find(i)] = find(prev);
          if (o > ORIENTATION.reversed) continue;
          const u = uses.get(g) ?? [0, 0];
          u[o === ORIENTATION.forward ? 0 : 1]++;
          uses.set(g, u);
        }
      }
    }
    const roots = new Set(parent.map((_, j) => find(j)));
    // (Faces that bound with no edge: the source's claim stands.)
    const closed = uses.size ? [...uses.values()].every(([a, z]) => a === 1 && z === 1)
      : sh.kind[k] === SHELL_KIND.closed;
    return { edges: new Set(byEdge.keys()), closed, pieces: byEdge.size ? roots.size : 1 };
  };
  const s = d.shell;
  for (let k = 0; k < n.shell; k++) {
    const w = at(k, s.id), first = s.first[k]!, count = s.count[k]!;
    if (!nameOf(SHELL_KIND, s.kind[k]!)) field('shell', w, 'kind', s.kind[k]!);
    if (!nameOf(SHELL_DECLARED, s.declared[k]!)) field('shell', w, 'declared', s.declared[k]!);
    if (!own(faceUseOwner, 'faceUse', first, count, 'shell', k, s.id)) continue;
    let faces = true;
    for (let j = first; j < first + count; j++) {
      if (!inRange('face', d.faceUse.face[j]!)) {
        say('error', 'brep.refOutOfRange', { table: 'shell', ...w, ref: 'face', index: d.faceUse.face[j]! });
        faces = false;
      }
    }
    if (!faces) continue;
    // By topology: its faces connected through shared edges; closed exactly when every edge they bound with is used
    // twice, once each way.
    const edges = shellEdges(k);
    if (edges && edges.pieces > 1) say('error', 'brep.shellPieces', { ...w, pieces: edges.pieces });
    if (edges && (s.kind[k] === SHELL_KIND.closed) !== edges.closed) {
      say('error', 'brep.shellClosed', { ...w, declared: s.kind[k] === SHELL_KIND.closed ? 'closed' : 'open' });
    }
  }
  const b = d.body;
  for (let k = 0; k < n.body; k++) {
    const w = at(k, b.id), first = b.first[k]!, count = b.count[k]!;
    const kind = nameOf(BODY_KIND, b.kind[k]!);
    if (!kind) { field('body', w, 'kind', b.kind[k]!); continue; }
    if (!nameOf(BODY_KIND, b.declared[k]!)) field('body', w, 'declared', b.declared[k]!);
    if (kind === 'sheet' && count === 1 && s.kind[d.member.ref[first]!] === SHELL_KIND.closed) {
      say('error', 'brep.sheetClosed', w);
    }
    if (count < 1) say('error', 'brep.bodyEmpty', w);
    if (!own(memberOwner, 'member', first, count, 'body', k, b.id)) continue;
    const table: TableName = kind === 'wire' ? 'edge' : 'shell';
    for (let j = first; j < first + count; j++) {
      const m = d.member.ref[j]!;
      if (!inRange(table, m)) say('error', 'brep.refOutOfRange', { table: 'body', ...w, ref: table, index: m });
      else if (kind === 'solid' && s.kind[m] !== SHELL_KIND.closed) {
        say('warning', 'brep.solidOpenShell', { ...w, shell: m });
      }
    }
  }
  orphans('faceUse', faceUseOwner);
  orphans('member', memberOwner);
  // A body's open shells share no edge (they'd be one).
  for (let k = 0; k < n.body; k++) {
    if (b.kind[k] === BODY_KIND.wire) continue;
    const seen = new Map<number, number>();
    for (let j = b.first[k]!; j < b.first[k]! + b.count[k]!; j++) {
      const m = d.member.ref[j]!;
      if (!inRange('shell', m) || s.kind[m] !== SHELL_KIND.open) continue;
      for (const g of shellEdges(m)?.edges ?? []) {
        const other = seen.get(g);
        if (other !== undefined && other !== m) {
          say('error', 'brep.shellsShare', { ...at(k, b.id), shells: [other, m], edge: g });
          break;
        }
        seen.set(g, m);
      }
    }
  }

  const it = d.item, ir = d.pool.itemReal;
  for (let k = 0; k < n.item; k++) {
    const w = at(k, it.id), kind = nameOf(ITEM_KIND, it.kind[k]!), ref = it.ref[k]!;
    if (!kind) { field('item', w, 'kind', it.kind[k]!); continue; }
    if (kind === 'point') {
      if (!(ref >= 0 && ref + 3 <= ir.length) || !finite(ir.subarray(ref, ref + 3))) {
        say('error', 'brep.itemPoint', { ...w, at: ref });
      }
    } else if (!inRange(kind, ref)) say('error', 'brep.refOutOfRange', { table: 'item', ...w, ref: kind, index: ref });
  }

  // Copies: each fresh id once, a source and a path in range.
  const cp = d.copy, copyTwice = new Uint8Array(n.copy);
  const byCopyId = sortedBy(cp.id.subarray(0, n.copy));
  for (let i = 1; i < byCopyId.length; i++) {
    if (cp.id[byCopyId[i]!] === cp.id[byCopyId[i - 1]!]) copyTwice[byCopyId[i]!] = 1;
  }
  for (let k = 0; k < n.copy; k++) {
    const first = cp.first[k]!, count = cp.count[k]!;
    if (!cp.id[k] || !cp.source[k]) say('error', 'brep.copyIds', { row: k });
    if (copyTwice[k]) say('error', 'brep.copyIdTwice', { row: k, id: cp.id[k]! });
    if (!(first >= 0 && count >= 0 && first + count <= d.pool.copyPath.length)) {
      say('error', 'brep.copyPath', { row: k, first, count });
    } else if (d.pool.copyPath.subarray(first, first + count).some((x) => x === 0)) {
      say('error', 'brep.copyPathId', { row: k });
    }
  }

  // Every row has an id (a row-making site that gives none, and no withFreshIds after it, is said here), below the
  // counter (which, saturated at 2^32 - 1, bounds none), and no two rows of the part share one, whatever their tables,
  // but an item carrying the id of the row it refers to (ids.ts); every copy's id is a row's (an edit that removes a
  // row drops its copy). One sort of every id, not a hash keyed per row: a part's rows can pass a Map's or Set's limit.
  const next = d.part.nextId[0]!, past = (t: TableName, k: number, id: number) => {
    if (next < 0xffffffff && id >= next) say('error', 'brep.idPastCounter', { table: t, row: k, id, next });
  };
  let rows = 0;
  for (const t of ID_TABLES) rows += n[t];
  // Each id with its table (its place in ID_TABLES) and row, in table then row order.
  const ids = new Uint32Array(rows), tableOf = new Uint8Array(rows), rowOf = new Uint32Array(rows);
  let m = 0;
  ID_TABLES.forEach((t, ti) => {
    d[t].id.forEach((x, k) => {
      if (x === 0) return say('error', 'brep.noId', { table: t, row: k });
      past(t, k, x);
      if (t === 'item') {
        const of = ITEM_TABLE[d.item.kind[k]!], ref = d.item.ref[k]!;
        if (of && ref >= 0 && ref < n[of] && d[of].id[ref] === x) return;
      }
      ids[m] = x, tableOf[m] = ti, rowOf[m] = k, m++;
    });
  });
  // Each id's first holder (its smallest place: the sort keeps equal ids in place order); a later one is said.
  const byId = sortedBy(ids.subarray(0, m)), firstOf = new Uint32Array(m), twice = new Uint8Array(m);
  for (let i = 1, g = byId[0]!; i < byId.length; i++) {
    const at = byId[i]!;
    if (ids[at] !== ids[g]) g = at;
    else twice[at] = 1, firstOf[at] = g;
  }
  for (let at = 0; at < m; at++) {
    if (!twice[at]) continue;
    const was = firstOf[at]!;
    say('error', 'brep.duplicateId', { table: ID_TABLES[tableOf[at]!]!, row: rowOf[at]!, id: ids[at]!,
      firstTable: ID_TABLES[tableOf[was]!]!, first: rowOf[was]! });
  }
  /** Whether a row (an item through its row) has the id. */
  const held = (x: number) => {
    let lo = 0, hi = byId.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (ids[byId[mid]!]! < x) lo = mid + 1;
      else hi = mid;
    }
    return lo < byId.length && ids[byId[lo]!] === x;
  };
  for (let k = 0; k < n.copy; k++) {
    for (const x of [d.copy.id[k]!, d.copy.source[k]!]) if (x) past('copy', k, x);
    if (d.copy.id[k] && !held(d.copy.id[k]!)) say('error', 'brep.copyWithoutRow', { row: k, id: d.copy.id[k]! });
  }

  if (more) out.push(brepDiagnostic('warning', 'brep.more', { count: more }));
  return out;
}

/** The places of `xs` in the order of their values, equal values in the order of their places (the sort is stable). */
function sortedBy(xs: Uint32Array): Uint32Array {
  const order = new Uint32Array(xs.length);
  for (let i = 0; i < order.length; i++) order[i] = i;
  return order.sort((a, b) => xs[a]! - xs[b]!);
}
