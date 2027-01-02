// The scene's definitions that are placed nowhere (an import's taken as definitions, a component made empty, what
// a Remove left): the tree panel's Definitions section lists them, to be placed (Instantiate...). No DOM here.

import type { Scene } from '@ncotb/cad-scene';

/** A definition placed nowhere. */
export interface Definition {
  /** A component or a part. */
  kind: 'component' | 'part';
  /** Its index among the scene's components or parts. */
  index: number;
  /** Its scene id, where the scene has ids: what a run's stable names name it by. */
  id?: number;
  /** Its name. */
  name: string;
}

/**
 * The components no occurrence places and the parts no part reference places, anywhere in the scene (a component
 * placed only within an unplaced one comes with that one, and isn't listed): components first, each in the scene's
 * order.
 */
export function unplacedDefinitions(scene: Scene): Definition[] {
  const component = new Uint8Array(scene.components.length), part = new Uint8Array(scene.parts.length);
  for (const o of scene.roots) component[o.component] = 1;
  for (const r of scene.rootParts ?? []) part[r.part] = 1;
  for (const c of scene.components) {
    for (const o of c.children) component[o.component] = 1;
    for (const r of c.parts) part[r.part] = 1;
  }
  const out: Definition[] = [];
  scene.components.forEach((c, index) => {
    if (component[index]) return;
    out.push({ kind: 'component', index, name: c.name, ...(c.id !== undefined ? { id: c.id } : {}) });
  });
  scene.parts.forEach((p, index) => {
    if (!part[index]) out.push({ kind: 'part', index, name: p.name, ...(p.id !== undefined ? { id: p.id } : {}) });
  });
  return out;
}
