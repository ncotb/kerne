// Parts failing an export's target, and what the export does with them (the hosts' choice: kerne-cli convert's
// --failing-parts, the viewer's Export dialog): leave their meshes out (the default), refuse the export, or write them
// as they are. Read from each part's export mesh (Part.meshForExport), so after it's made and before writing.

import { coded } from './codes.ts';
import type { Diagnostic, Scene } from './scene.ts';
import { type TargetName, TARGETS } from './targets.ts';

/** What an export does with the parts failing its target. */
export type FailingParts = 'leaveOut' | 'refuse' | 'write';

/** The choices, the default first. */
export const FAILING_PARTS: readonly FailingParts[] = ['leaveOut', 'refuse', 'write'];

/**
 * The B-rep parts failing the target named, by their export mesh (`meshForExport`, which tessellateScene clears where a
 * part fails): none, or, under a target whose crit-manifold is an error (manufacturing, analysis), one with a face
 * withheld (`withheldFaces`: a hole) or not a closed, oriented manifold over its closed shells (`defectFaces`); by
 * index. Under rendering a face withheld leaves its part written with a hole. `kept`, the parts without a B-rep kept
 * with a file mesh that has a face in error (chooseFileMeshes' `failing`), are among them.
 */
export function failingParts(scene: Scene, target: TargetName, kept?: readonly number[]): number[] {
  const out: number[] = [];
  const manifold = TARGETS[target].levels['crit-manifold'].error !== undefined;
  const meshOnly = new Set(kept);
  scene.parts.forEach((part, i) => {
    if (!part.brep) {
      if (meshOnly.has(i)) out.push(i);
      return;
    }
    const m = part.meshForExport;
    if (!m || (manifold && (m.withheldFaces?.length || m.defectFaces?.length))) out.push(i);
  });
  return out;
}

/**
 * Of the parts failing the target (failingParts), those failing it for an export mesh not a closed, oriented manifold
 * over its closed shells (Mesh.defectFaces), under a target that makes that an error; by index.
 */
export function notManifoldParts(scene: Scene, failing: readonly number[], target: TargetName): number[] {
  if (TARGETS[target].levels['crit-manifold'].error === undefined) return [];
  return failing.filter((i) => scene.parts[i]!.meshForExport?.defectFaces?.length);
}

/** What applyFailing found and did. */
export interface FailingApplied {
  /** The parts failing the target (failingParts), by index. */
  failing: number[];
  /** Of those, the ones not a closed manifold (notManifoldParts). */
  notManifold: number[];
  /** Whether the export is refused: parts fail and the choice is `refuse`; the caller writes nothing. */
  refused: boolean;
  /**
   * `target.partsFailing` where parts fail: an error where refused, else a warning (their meshes left out, or written
   * with them).
   */
  diagnostic?: Diagnostic;
}

/**
 * The parts failing the target, dealt with as `choice` says: `leaveOut` deletes their export meshes (each part then
 * written without a mesh: glTF a node, STEP its exact geometry alone, 3MF and STL nothing), `write` keeps them,
 * `refuse` keeps them and says the export is refused. `kept` as failingParts'; the parts not counted as failing
 * otherwise (the mesh-only parts with a file mesh in error) only under `refuse`, as their meshes are the only shape
 * they have.
 */
export function applyFailing(scene: Scene, target: TargetName, choice: FailingParts = 'leaveOut',
  kept?: readonly number[]): FailingApplied {
  const failing = failingParts(scene, target, choice === 'refuse' ? kept : undefined);
  const notManifold = notManifoldParts(scene, failing, target);
  if (!failing.length) return { failing, notManifold, refused: false };
  const parts = failing.map((part) => {
    const id = scene.parts[part]!.sources[0]?.id;
    return id === undefined ? { part } : { part, id };
  });
  const refused = choice === 'refuse';
  if (choice === 'leaveOut') for (const i of failing) delete scene.parts[i]!.meshForExport;
  const diagnostic = coded(refused ? 'error' : 'warning', 'target.partsFailing', { target, parts, written: !refused,
    meshes: choice === 'write' });
  return { failing, notManifold, refused, diagnostic };
}
