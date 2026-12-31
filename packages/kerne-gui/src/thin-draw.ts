// Thin meshes drawn as they are held (cad-scene's thin-mesh.ts): no float copy for the GPU.
//
// Positions on a part's 16-bit grid go to the GPU as the grid's numbers (a Uint16 attribute, not normalized, so the
// shader reads each number as it is), and the grid's offset and step go in the face object's own matrix, a uniform
// scale, so every material, the id and mask passes and the CPU's readers (three's attribute getters times the object's
// world matrix) see millimetres with no shader of their own. The face object is also the parent of the part's lines
// and dots, whose positions are plain millimetres: each such child carries the grid's inverse (inPartFrame), so its
// world matrix is what it would be without the grid. What borrows the face's own attributes (the selection's overlays,
// the hidden faces' geometries) is a child with no matrix of its own, or copies the face's world matrix.
//
// oct16 normals go as a 2-component attribute of signed normalized bytes (WebGL reads each as max(c / 127, -1), as
// cad-scene's octDecode does), decoded in the face material's vertex shader in place of three's `normal`
// (octNormalPatched), shaded smooth as with `normal` (three would shade flat without it). A material patched so draws
// only geometries with the attribute: the scene graph keeps the two
// kinds apart, and every copy of a face material is patched again (keepOctNormals: Material.clone copies userData but
// not onBeforeCompile).

import * as THREE from 'three';
import type { Mesh } from '@ncotb/cad-scene';

/** The attribute oct16 normals are drawn from. */
export const OCT_NORMAL = 'octNormal';

const OCT_DECODE = `vec3 objectNormal = vec3( ${OCT_NORMAL}, 1.0 - abs( ${OCT_NORMAL}.x ) - abs( ${OCT_NORMAL}.y ) );
if ( objectNormal.z < 0.0 ) objectNormal.xy = ( 1.0 - abs( ${OCT_NORMAL}.yx ) )
  * vec2( ${OCT_NORMAL}.x >= 0.0 ? 1.0 : -1.0, ${OCT_NORMAL}.y >= 0.0 ? 1.0 : -1.0 );
objectNormal = normalize( objectNormal );
#ifdef USE_TANGENT
  vec3 objectTangent = vec3( tangent.xyz );
#endif
`;

/** The materials patched (not userData's mark, which a clone copies without the patch). */
const patched = new WeakSet<THREE.Material>();

/**
 * Has a face material read its normals from OCT_NORMAL (once; before any other patch of its own: peel.ts), marked
 * so in its userData for its copies (keepOctNormals).
 */
export function octNormalPatched<M extends THREE.Material>(m: M): M {
  if (patched.has(m)) return m;
  patched.add(m);
  m.userData.octNormal = true;
  const own = m.onBeforeCompile.bind(m), key = m.customProgramCacheKey.bind(m);
  m.onBeforeCompile = (shader, renderer) => {
    own(shader, renderer);
    // (three flat-shades a lit material on a geometry without a `normal` attribute, defining FLAT_SHADED before the
    // shader's own text: undone at its top, so the decoded normals light it.)
    shader.vertexShader = `#undef FLAT_SHADED\nattribute vec2 ${OCT_NORMAL};\n`
      + shader.vertexShader.replace('#include <beginnormal_vertex>', OCT_DECODE);
    shader.fragmentShader = `#undef FLAT_SHADED\n${shader.fragmentShader}`;
  };
  m.customProgramCacheKey = () => `${key()}|oct`;
  m.needsUpdate = true;
  return m;
}

/** A face material's copy reads its normals as the original does. */
export function keepOctNormals<M extends THREE.Material>(from: THREE.Material, to: M): M {
  return from.userData.octNormal ? octNormalPatched(to) : to;
}

/** A face object's grid: the offset (minus the mesh's origin) and the step its positions are on; absent: floats. */
export interface DrawnGrid {
  min: readonly [number, number, number];
  step: number;
}

/** The grid a mesh is drawn on, or none (float positions). A grid of one point (step 0) is drawn at step 1. */
export function drawnGrid(mesh: Pick<Mesh, 'quantization'>): DrawnGrid | undefined {
  const q = mesh.quantization;
  return q && { min: q.min, step: q.step > 0 ? q.step : 1 };
}

/** Places a part's face object at its mesh's origin, on its grid where it has one (the object's userData.grid). */
export function placeFaces(obj: THREE.Object3D, mesh: Pick<Mesh, 'origin' | 'quantization'>): void {
  const grid = drawnGrid(mesh), [ox, oy, oz] = mesh.origin;
  if (!grid) {
    obj.position.set(ox, oy, oz);
    delete obj.userData.grid;
    return;
  }
  obj.position.set(ox + grid.min[0], oy + grid.min[1], oz + grid.min[2]);
  obj.scale.setScalar(grid.step);
  obj.userData.grid = grid;
}

/** The mesh's origin of a face object placeFaces placed (its position less the grid's offset). */
export function originOf(obj: THREE.Object3D): THREE.Vector3 {
  const grid = obj.userData.grid as DrawnGrid | undefined, p = obj.position.clone();
  return grid ? p.sub(new THREE.Vector3().fromArray(grid.min)) : p;
}

/**
 * A child of a face object whose positions are millimetres from the mesh's origin (lines, dots): given the grid's
 * inverse, so it's drawn where it would be without the grid. Returns the child.
 */
export function inPartFrame<O extends THREE.Object3D>(obj: THREE.Object3D, child: O): O {
  const grid = obj.userData.grid as DrawnGrid | undefined;
  if (grid) {
    child.scale.setScalar(1 / grid.step);
    child.position.set(-grid.min[0] / grid.step, -grid.min[1] / grid.step, -grid.min[2] / grid.step);
  }
  return child;
}
