// A scene's own hidden placements as a session's overrides (kerne-session's OverrideChange): each placed part the
// scene hides (partInstances' `visible`: an override on its path or its part reference) by its tree path (cad-scene's
// TreePaths), `{ hidden: true }`. The viewer's node model starts from the same (kerne-gui's model.ts gives a node
// whose group scene-graph.ts made invisible its own `hidden: true`, and scene-graph.ts makes only placed parts' groups
// invisible, by partInstances' `visible`); kerne-gui's hidden-placements test checks the two agree.

import { partInstances, type PartRef, type Scene, TreePaths } from '@ncotb/cad-scene';

/** A node's path and its override, as kerne-session's OverrideChange (without the dependency). */
export type HiddenOverride = [path: string, override: { hidden: true }];

/** The scene's hidden placements, in partInstances' order. */
export function hiddenPlacements(scene: Scene): HiddenOverride[] {
  const paths = new TreePaths(scene), out: HiddenOverride[] = [];
  // (Each component's references' indices, made once: a component placed many times isn't searched each time.)
  const index = new Map<number, Map<PartRef, number>>();
  const indexOf = (component: number, refs: readonly PartRef[]) => {
    let m = index.get(component);
    if (!m) index.set(component, (m = new Map(refs.map((r, i) => [r, i]))));
    return m;
  };
  for (const pi of partInstances(scene)) {
    if (pi.visible) continue;
    let component = -1, refs: readonly PartRef[] = scene.rootParts ?? [];
    if (pi.path.length) {
      component = scene.roots[pi.path[0]!]!.component;
      for (const i of pi.path.slice(1)) component = scene.components[component]!.children[i]!.component;
      refs = scene.components[component]!.parts;
    }
    const ref = indexOf(component, refs).get(pi.ref);
    const path = ref === undefined ? undefined : paths.pathOf({ path: pi.path, ref });
    if (path !== undefined) out.push([path, { hidden: true }]);
  }
  return out;
}
