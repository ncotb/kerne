// Geometry.partSize through the module (cg_model_part_size): each part's box worked out from how it's built, every
// extreme reached by a sample (a box's corners, a circle's quarter points, a torus's outer equator and top circle),
// so the diagonal is exact.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { BrepBuilder } from '../../cad-brep/src/index.ts';
import { MODELS } from '../../cad-brep/test/models.ts';
import { Geometry, GeometryError } from '../src/index.ts';

const built = fs.existsSync(path.join(import.meta.dirname, '../dist/cad_geom.wasm'));
const skip = built ? false : 'cad-geom\'s module not built (run packages/cad-geom/build.sh module)';

const sizeOf = async (b: BrepBuilder): Promise<number> => {
  using g = await Geometry.open(b.finish().buffer);
  return g.partSize();
};
const close = (got: number, want: number, what: string) =>
  assert.ok(Math.abs(got - want) <= 1e-9 * want, `${what}: ${got} against ${want}`);

test('partSize: a part\'s box\'s diagonal, its faces\' surfaces sampled', { skip }, async () => {
  // A unit cube; a cylinder's side, radius 2 from z = 0 to 5.
  close(await sizeOf(MODELS.cube()), Math.sqrt(3), 'cube');
  close(await sizeOf(MODELS.seamCylinder()), Math.sqrt(4 * 4 + 4 * 4 + 5 * 5), 'seamCylinder');
});

test('partSize: surface items count as faces over their domains, a whole plane adds nothing, points nothing; '
  + 'an empty part 0', { skip }, async () => {
  const position = { origin: [5, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
  const patch = (b: BrepBuilder, z: number) => b.addSurface({ kind: 'bspline', uDegree: 1, vDegree: 1,
    uKnots: [0, 1], vKnots: [0, 1], uMultiplicities: [2, 2], vMultiplicities: [2, 2],
    poles: [[[0, 0, z], [0, 1, z]], [[2, 0, z], [2, 1, z]]], uClosed: false, vClosed: false, selfIntersect: false,
    form: 'unspecified' });
  const items = (kinds: ('patch' | 'sphere' | 'torus' | 'plane' | 'point')[]) => {
    const b = new BrepBuilder();
    for (const k of kinds) {
      if (k === 'point') b.addItem({ kind: 'point', point: [100, 100, 100] });
      else b.addItem({ kind: 'surface', ref: k === 'patch' ? patch(b, 1)
        : k === 'sphere' ? b.addSurface({ kind: 'sphere', position, radius: 1 })
        : k === 'torus' ? b.addSurface({ kind: 'torus', position: { ...position, origin: [20, 0, 0] }, majorRadius: 3,
          minorRadius: 1 })
        : b.addSurface({ kind: 'plane', position }) });
    }
    return b;
  };
  // The patch: (0, 0, 1) to (2, 1, 1). The sphere: (4, -1, -1) to (6, 1, 1). The torus: (16, -4, -1) to (24, 4, 1).
  close(await sizeOf(items(['patch'])), Math.hypot(2, 1), 'patch');
  close(await sizeOf(items(['sphere'])), Math.sqrt(12), 'sphere');
  close(await sizeOf(items(['torus'])), Math.hypot(8, 8, 2), 'torus');
  close(await sizeOf(items(['patch', 'sphere', 'torus', 'plane', 'point'])), Math.hypot(24, 8, 2), 'all');
  // Beside a solid: the cube's (0, 0, 0) to (1, 1, 1) and the torus.
  const b = MODELS.cube();
  b.addItem({ kind: 'surface', ref: b.addSurface({ kind: 'torus', position: { ...position, origin: [20, 0, 0] },
    majorRadius: 3, minorRadius: 1 }) });
  close(await sizeOf(b), Math.hypot(24, 8, 2), 'cube and torus');
  assert.equal(await sizeOf(items(['plane', 'point'])), 0);
  assert.equal(await sizeOf(new BrepBuilder()), 0);
});

test('partSize after dispose: GeometryError \'disposed\'', { skip }, async () => {
  const g = await Geometry.open(MODELS.cube().finish().buffer);
  g.dispose();
  assert.throws(() => g.partSize(), (e) => e instanceof GeometryError && e.code === 'disposed');
});
