// Measures for the tests, independent of the pass (its own samples, cad-geom's evaluators), and what a diagnostic says
// by its data.

import assert from 'node:assert/strict';
import { type BrepData, type BrepDiagnostic, validateBrep } from '@ncotb/cad-brep';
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
