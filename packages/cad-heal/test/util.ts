// Measures for the tests, independent of the pass (its own samples, cad-geom's evaluators), and what a diagnostic says
// by its data.

import assert from 'node:assert/strict';
import { ANALYSIS_COLUMNS, type BrepAnalysis, type BrepData, type BrepDiagnostic, COLUMNS, ID_TABLES, openBrep,
  validateBrep } from '@ncotb/cad-brep';
import { Geometry, type GeomModule } from '@ncotb/cad-geom';
import { type Diagnostic, type DiagnosticCode, type DiagnosticData, hasCode } from '@ncotb/cad-scene';

/** The face whose loops hold coedge c. */
export function faceOf(d: BrepData, c: number): number {
  for (let f = 0; f < d.face.surface.length; f++) {
    for (let l = d.face.firstLoop[f]!; l < d.face.firstLoop[f]! + d.face.loopCount[f]!; l++)
      if (c >= d.loop.first[l]! && c < d.loop.first[l]! + d.loop.count[l]!) return f;
  }
  throw new Error(`coedge ${c} in no face`);
}

/**
 * The largest distance, at 101 parameters over `range`, from coedge c's p-curve at t (through its face's surface,
 * the model's own p-curve or the face API's projection where it has none) to its edge's curve at t: the model's rule.
 */
export function sameParameterGap(module: GeomModule, d: BrepData, c: number, range: [number, number]): number {
  using g = new Geometry(module, new Uint8Array(d.buffer));
  const ci = d.edge.curve[d.coedge.edge[c]!]!, surface = d.face.surface[faceOf(d, c)]!;
  const ts = Array.from({ length: 101 }, (_, i) => range[0] + (range[1] - range[0]) * i / 100);
  const p = g.evalCoedge(c, ts, 0).values, C = g.evalCurve(ci, ts, 0).values, uv: number[] = [];
  for (let i = 0; i < ts.length; i++) uv.push(p[3 * i]!, p[3 * i + 1]!);
  const S = g.evalSurface(surface, uv, 0).values;
  let w = 0;
  for (let i = 0; i < ts.length; i++)
    w = Math.max(w, Math.hypot(S[3 * i]! - C[3 * i]!, S[3 * i + 1]! - C[3 * i + 1]!, S[3 * i + 2]! - C[3 * i + 2]!));
  return w;
}

/** Coedge c's p-curve's (u, v) at t (the model's own). */
export function uvAt(module: GeomModule, d: BrepData, c: number, t: number): [number, number] {
  using g = new Geometry(module, new Uint8Array(d.buffer));
  const v = g.evalCoedge(c, [t], 0).values;
  return [v[0]!, v[1]!];
}

/**
 * `x` with every number to `digits` significant digits (as Number(n.toPrecision(digits))), for comparing data with
 * literals whatever the last bits.
 */
export function rounded<T>(x: T, digits = 3): T {
  if (typeof x === 'number') return (Number.isFinite(x) ? Number(x.toPrecision(digits)) : x) as T;
  if (Array.isArray(x)) return x.map((y) => rounded(y, digits)) as T;
  if (x && typeof x === 'object') {
    return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, rounded(v, digits)])) as T;
  }
  return x;
}

/** A diagnostic's data, its code checked to be `code`. */
export function dataOf<C extends DiagnosticCode>(d: Diagnostic | undefined, code: C): DiagnosticData[C] {
  assert.ok(d && hasCode(d, code), `${code}: ${JSON.stringify(d)}`);
  return d.data;
}

/**
 * validateBrep's errors in a fix's output, but for rows without ids: a fix's new rows take their ids at healing's exit
 * (index.ts, withFreshIds), so only healPart's model must have none without.
 */
export const fixErrors = (d: BrepData): BrepDiagnostic[] => validateBrep(d).filter((x) => x.severity === 'error'
  && x.code !== 'brep.noId');

/**
 * One way two models (or their analyses) differ: a column's value at `index`, or its length (`lengths`, actual's and
 * expected's); `table` and `column` '*' where only one of the two has an analysis.
 */
export interface FreshIdDifference {
  what: 'model' | 'analysis';
  table: string;
  column: string;
  index?: number;
  lengths?: [number, number];
}

/**
 * How `actual` differs from `expected` but for fresh ids (those at or above `base`, the source's counter): every
 * column alike, the ids below `base` equal, the fresh ids paired one to one in the order the id columns hold them
 * (each table's ids, then the copy table's ids, sources and paths), and `actual`'s counter at least `expected`'s (a
 * counter is never lowered: a model healed before keeps its first healing's). Their analyses, where given, alike but
 * for the model's hash, the source model they keep (`source.model`) compared as a model the same way. Empty where
 * they're the same; `fresh` the pairing, actual's id to expected's. Shared with corpus_checks/heal_again.ts.
 */
export function freshIdsApart(actual: { model: BrepData; analysis?: BrepAnalysis },
  expected: { model: BrepData; analysis?: BrepAnalysis }, base: number):
  { problems: FreshIdDifference[]; fresh: Map<number, number> } {
  const problems: FreshIdDifference[] = [], fresh = new Map<number, number>(), back = new Map<number, number>();
  const a = actual.model as unknown as Record<string, Record<string, ArrayLike<number>>>;
  const e = expected.model as unknown as Record<string, Record<string, ArrayLike<number>>>;
  const ids = new Set<string>([...ID_TABLES.map((t) => `${t}.id`), 'copy.id', 'copy.source', 'pool.copyPath']);
  // Paired where both are fresh and neither is paired with another; else equal.
  const paired = (x: number, y: number) => {
    if (x < base || y < base) return x === y;
    if ((fresh.get(x) ?? y) !== y || (back.get(y) ?? x) !== x) return false;
    fresh.set(x, y), back.set(y, x);
    return true;
  };
  const order = [...COLUMNS].sort((p, q) => +(p.table === 'copy' || p.table === 'pool')
    - +(q.table === 'copy' || q.table === 'pool'));
  for (const { table, column } of order) {
    const key = `${table}.${column}`, x = a[table]![column]!, y = e[table]![column]!;
    if (x.length !== y.length) {
      problems.push({ what: 'model', table, column, lengths: [x.length, y.length] });
      continue;
    }
    for (let k = 0; k < x.length; k++) {
      const same = ids.has(key) ? paired(x[k]!, y[k]!) : key === 'part.nextId' ? x[k]! >= y[k]! : Object.is(x[k], y[k]);
      if (!same) problems.push({ what: 'model', table, column, index: k });
    }
  }
  if (actual.analysis && expected.analysis) {
    const p = actual.analysis as unknown as Record<string, Record<string, ArrayLike<number>>>;
    const q = expected.analysis as unknown as Record<string, Record<string, ArrayLike<number>>>;
    for (const { table, column } of ANALYSIS_COLUMNS) {
      if (table === 'analysis' && column === 'model') continue;
      const x = p[table]![column]!, y = q[table]![column]!;
      // (The source model kept whole: a model, compared as one, its counter raised by healing as the model's is.)
      if (table === 'source' && column === 'model' && x.length && y.length) {
        const kept = freshIdsApart({ model: openBrep(x as Uint8Array) }, { model: openBrep(y as Uint8Array) },
          base);
        if (kept.problems.length) problems.push({ what: 'analysis', table, column });
      } else if (x.length !== y.length) {
        problems.push({ what: 'analysis', table, column, lengths: [x.length, y.length] });
      } else {
        for (let k = 0; k < x.length; k++) {
          if (!Object.is(x[k], y[k])) problems.push({ what: 'analysis', table, column, index: k });
        }
      }
    }
  } else if (!actual.analysis !== !expected.analysis) problems.push({ what: 'analysis', table: '*', column: '*' });
  return { problems, fresh };
}
