// What every Tessellator must do with a mesh's classes (cad-scene's split.ts), checked on cad-brep's test models whose
// topology is known by hand: the classes given (splitOfBy) and valid (checkSplitOf); where the array is absent, no two
// vertices at one position; the cube, the box with a void and the hexagonal pyramid (whose apex's copies a union-find
// joins as two groups before one) closed and oriented over the merged indices; the cylinder's side open only along its
// two circles (its seam paired); the whole sphere closed (its seam and poles paired) and the hemisphere open only along
// its equator. A backend's test runs `conformance` on its tessellator and expects no failures; and
// `touchingConformance`: shells touching at a point (two cubes sharing a corner, two cones tip to tip, each as two
// shells and as one pinched shell; two squares of one open shell touching at a corner), every fan at the point its own
// class.
import type { BrepData } from '@ncotb/cad-brep';
import { checkSplitOf, fansOf, mergedIndices, splitByPosition, TARGETS, topologyProblems } from '../src/index.ts';
import type { SplitOfProblem, TessellationRequest, TessellationResult, Tessellator } from '../src/index.ts';
import type { ManifoldProblem } from '../src/export-codes.ts';
import { cornerCubes, cornerSquares, cube, hexPyramid, seamCylinder, spheres, tipCones, withVoid }
  from '../../cad-brep/test/models.ts';

/** A model a backend failed on, and how. */
export type ConformanceFailure = { model: string } & (
  | { kind: 'noSplitOfBy' }
  | { kind: 'invalid'; problems: SplitOfProblem[] }
  | { kind: 'unpairedCoincident'; vertices: number }
  | { kind: 'notClosed'; problems: ManifoldProblem[] }
  | { kind: 'openElsewhere'; edges: number }
  | { kind: 'fansJoined'; vertices: number }
  | { kind: 'nothingMeshed' });

const request = (d: BrepData): TessellationRequest => ({ target: TARGETS.rendering, format: 'cad-brep',
  data: new Uint8Array(d.buffer),
  origin: [0, 0, 0], linearDeflection: 0.05, angularDeflection: 0.3, edgeAngularDeflection: 0.3 });

/** The merged mesh's edges used once, as vertex pairs (a sort of typed keys; the test models are small). */
function openEdges(r: TessellationResult): [number, number][] {
  const ix = mergedIndices(r), n = r.positions.length / 3;
  const keys: number[] = [];
  for (let t = 0; t < ix.length; t += 3) for (let k = 0; k < 3; k++) {
    const a = ix[t + k]!, b = ix[t + (k + 1) % 3]!;
    if (a !== b) keys.push(Math.min(a, b) * n + Math.max(a, b));
  }
  keys.sort((x, y) => x - y);
  const out: [number, number][] = [];
  for (let i = 0; i < keys.length;) {
    let j = i;
    while (j < keys.length && keys[j] === keys[i]) j++;
    if (j - i === 1) out.push([Math.floor(keys[i]! / n), keys[i]! % n]);
    i = j;
  }
  return out;
}

/** The checks every model gets: the classes given and valid, and none missing between coincident vertices. */
function classesOf(model: string, r: TessellationResult, out: ConformanceFailure[]): boolean {
  if (!r.indices.length) return out.push({ model, kind: 'nothingMeshed' }), false;
  if (r.splitOfBy !== 'topology' && r.splitOfBy !== 'position') return out.push({ model, kind: 'noSplitOfBy' }), false;
  const problems = checkSplitOf(r);
  if (problems.length) return out.push({ model, kind: 'invalid', problems }), false;
  if (!r.splitOf) {
    const coincident = splitByPosition(r.positions, r.indices).splitOf;
    let vertices = 0;
    if (coincident) for (let v = 0; v < coincident.length; v++) if (coincident[v] !== v) vertices++;
    if (vertices) return out.push({ model, kind: 'unpairedCoincident', vertices }), false;
  }
  return true;
}

/** The failures of a tessellator on the models (none if it conforms). */
export async function conformance(t: Tessellator): Promise<ConformanceFailure[]> {
  const out: ConformanceFailure[] = [];
  for (const [model, make] of [['cube', cube], ['withVoid', withVoid], ['hexPyramid', hexPyramid]] as const) {
    const r = await t.tessellate(request(make().finish()));
    if (!classesOf(model, r, out)) continue;
    const { problems } = topologyProblems(r);
    if (problems.length) out.push({ model, kind: 'notClosed', problems });
  }
  // Open only where the model is: each open edge's two ends on one of the given circles (its height and centre),
  // within rounding.
  type P = [number, number, number];
  const openOnly = async (model: string, d: BrepData, on: (p: P, q: P) => boolean) => {
    const r = await t.tessellate(request(d));
    if (!classesOf(model, r, out)) return;
    const at = (v: number): P => [r.positions[3 * v]! + r.origin[0],
      r.positions[3 * v + 1]! + r.origin[1], r.positions[3 * v + 2]! + r.origin[2]];
    const elsewhere = openEdges(r).filter(([a, b]) => !on(at(a), at(b))).length;
    if (elsewhere) out.push({ model, kind: 'openElsewhere', edges: elsewhere });
  };
  const near = (x: number, y: number) => Math.abs(x - y) < 1e-4;
  const circle = (z: number, x: number, radius: number) => (p: P) => near(p[2], z)
    && near(Math.hypot(p[0] - x, p[1]), radius);
  const bottom = circle(0, 0, 2), top = circle(5, 0, 2), equator = circle(0, 10, 1);
  await openOnly('seamCylinder', seamCylinder().finish(), (p, q) => (bottom(p) && bottom(q)) || (top(p) && top(q)));
  await openOnly('spheres', spheres().finish(), (p, q) => equator(p) && equator(q));
  return out;
}

/**
 * Shells touching at a point (cad-brep's cornerCubes and tipCones, each as two shells and as one pinched shell; and
 * cornerSquares, two faces of one open shell touching at a corner, of their own vertices or one shared): the
 * classes given and valid, and no vertex of the merged mesh in two fans (fansOf), the point's fans each their own
 * class, as the mesh-slots plan's section 2b asks of every producer.
 */
export async function touchingConformance(t: Tessellator): Promise<ConformanceFailure[]> {
  const out: ConformanceFailure[] = [];
  for (const pinched of [false, true]) {
    for (const [name, make] of [['cornerCubes', cornerCubes], ['tipCones', tipCones], ['cornerSquares',
      cornerSquares]] as const) {
      const model = `${name}${pinched ? (name === 'cornerSquares' ? ' shared' : ' pinched') : ''}`;
      const r = await t.tessellate(request(make(pinched).finish()));
      if (!classesOf(model, r, out)) continue;
      const joined = fansOf(mergedIndices(r), r.positions.length / 3).multiFan.length;
      if (joined) out.push({ model, kind: 'fansJoined', vertices: joined });
    }
  }
  return out;
}
