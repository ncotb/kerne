// Geometry.elementary through the module (cg_surface_elementary): as1's half-cylinder (a rational cubic semicircle of
// radius 5 swept 200 along z, weights 1, 1/3, 1/3, 1) as a surface item, found a cylinder of radius 5 about the z
// axis; the same with a weight off by 1e-6, and a sphere surface (not a B-spline), undefined; a row out of range
// undefined. The native tests (native/test/elementary_test.cpp) cover the kinds and the residual's bound.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { BrepBuilder } from '../../cad-brep/src/index.ts';
import { Geometry } from '../src/index.ts';

const built = fs.existsSync(path.join(import.meta.dirname, '../dist/cad_geom.wasm'));
const skip = built ? false : 'cad-geom\'s module not built (run packages/cad-geom/build.sh module)';

const halfCylinder = (b: BrepBuilder, third: number) => {
  const row = (z: number): [number, number, number][] => [[-5, 0, z], [-5, -10, z], [5, -10, z], [5, 0, z]];
  return b.addSurface({ kind: 'bspline', uDegree: 1, vDegree: 3, uKnots: [0, 200], vKnots: [0, 30],
    uMultiplicities: [2, 2], vMultiplicities: [4, 4], poles: [row(200), row(0)],
    weights: [[1, third, third, 1], [1, third, third, 1]], uClosed: false, vClosed: false, selfIntersect: false,
    form: 'unspecified' });
};

test('Geometry.elementary: as1\'s half-cylinder a cylinder of radius 5 about the z axis, its residual tiny; a '
  + 'weight off by 1e-6, a sphere surface and a row out of range undefined', { skip }, async () => {
  const b = new BrepBuilder();
  const exact = halfCylinder(b, 1 / 3), off = halfCylinder(b, 1 / 3 + 1e-6);
  const sphere = b.addSurface({ kind: 'sphere', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] },
    radius: 1 });
  for (const ref of [exact, off, sphere]) b.addItem({ kind: 'surface', ref });
  using g = await Geometry.open(b.finish().buffer);
  const rows = [...Array(3).keys()];
  // (Surface rows in the order added: the builder keeps them.)
  const e = g.elementary(rows[0]!);
  assert.ok(e, 'the half-cylinder proven');
  assert.equal(e.kind, 'cylinder');
  assert.ok(Math.abs(e.radius - 5) <= 1e-12, `radius ${e.radius}`);
  assert.ok(Math.abs(Math.abs(e.axis[2]) - 1) <= 1e-12, `axis ${e.axis}`);
  assert.ok(Math.hypot(e.centre[0], e.centre[1]) <= 1e-11, `centre ${e.centre}`);
  assert.ok(e.residual >= 0 && e.residual <= 1e-11, `residual ${e.residual}`);
  assert.equal(e.second, 0);
  assert.equal(g.elementary(rows[1]!), undefined);
  assert.equal(g.elementary(rows[2]!), undefined);
  assert.equal(g.elementary(99), undefined);
});
