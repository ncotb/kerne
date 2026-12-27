import assert from 'node:assert/strict';
import { test } from 'node:test';
import { identity, type Scene } from '@ncotb/cad-scene';
import { hiddenPlacements } from '@ncotb/kerne-pipeline/hidden';
import { NodeModel } from '../src/model.ts';
import { SceneGraph } from '../src/scene-graph.ts';
import { scene, translation } from './fixtures.ts';

/** A node model's overrides as the session's: [path, override], sorted. */
const fromModel = (s: Scene) => new NodeModel(new SceneGraph(s, 'model').root).overrides()
  .map(({ path, ...o }) => [path, o]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));

/** kerne-pipeline's, the same. */
const fromPipeline = (s: Scene) => hiddenPlacements(s).map(([path, o]) => [path, o])
  .sort((a, b) => String(a[0]).localeCompare(String(b[0])));

test('hidden placements: the pipeline\'s overrides for a scene as loaded are the node model\'s', () => {
  // The fixture: a hidden occurrence (asm/hidden) with both its parts.
  const s = scene();
  assert.ok(fromModel(s).length > 0);
  assert.deepEqual(fromPipeline(s), fromModel(s));
  // Same-named siblings (`left`, `left:2`, `left:3`), the third hidden; a part reference hidden in every placement;
  // a root part hidden.
  const t = scene();
  t.components[0]!.children.push(
    { component: 1, transform: translation(400, 0, 0), sources: [], properties: {}, name: 'left' },
    { component: 1, transform: translation(500, 0, 0), sources: [], properties: {}, name: 'left' });
  t.overrides = [{ path: [0, 4], visible: false, sources: [] }];
  t.components[1]!.parts[1]!.visible = false;
  t.rootParts = [{ part: 0, transform: identity(), visible: false }];
  assert.ok(fromModel(t).some(([p]) => p === 'asm/left:3/plate'));
  assert.deepEqual(fromPipeline(t), fromModel(t));
});
