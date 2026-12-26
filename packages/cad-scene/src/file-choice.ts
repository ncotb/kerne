// Choosing a part's mesh for a target from the meshes its file gave (Part.meshesFromFile), by their records: a mesh
// qualifies where triage, under the target at the limits in effect, would send none of its faces to the fallback, and
// the coarsest that qualifies (fewest triangles; the file's order on a tie) fills the target's slot. A B-rep part's
// mesh must also have a record of every face of the model, its distance and angle measured (a mesh nobody judged
// proves nothing), and, where it says what it was made with (tessParams), limits no looser than those in
// effect, since crit-area's verdict was judged at its own; a mesh whose tessParams give a position grid's step
// (thinMesh's quantized positions) serves only the rendering target. A part without a B-rep keeps the best of its
// file meshes even where it fails, with a summary of its faces in error: there's nothing else to draw or write.
// judgeFileMeshes gives the file meshes without records theirs first (cad-scene's judge-mesh.ts, in a pool's
// workers where there is one).

import { IdMap } from './coincident.ts';
import { CHECK } from './records.ts';
import { coded, type CriterionFaces } from './codes.ts';
import type { Diagnostic, Mesh, Part, Scene, TessellationParameters } from './scene.ts';
import { CRITERIA, deflectionFor, type FaceClasses, modelSize, resolveTarget, type Target,
  type TargetName, wantsFallback } from './targets.ts';
import { meshingLimits, TARGET_SLOTS } from './tessellate.ts';
import { fatMesh } from './thin-mesh.ts';
import type { FaceRecords } from './tessellator.ts';
import { type Triage, triagePart } from './triage.ts';
import type { MeshJudger } from './judge-mesh.ts';

/** What chooseFileMeshes takes. */
export interface FileChoiceOptions {
  /** The target whose slot is filled. */
  target: TargetName | Target;
  /** The linear deflection in effect, millimetres (floored per part where the target has a floor: deflectionFor). */
  linearDeflection: number;
  /** The surface angle in effect, radians. */
  angularDeflection: number;
  /** Fills `meshForExport` too (kerne-cli convert's). */
  forExport?: boolean;
  /** Where a B-rep part is triaged (crit-triangles' counts); default triagePart here, without counts. */
  triage?: Triage;
}

/** What chooseFileMeshes did. */
export interface FileChoice {
  /** Each part's chosen file mesh, by the part's index. */
  chosen: Map<number, Mesh>;
  /** The parts without a B-rep kept with a file mesh that has a face in error under the target, by index. */
  failing: number[];
  /** A target.summary warning for each part kept with faces failing. */
  diagnostics: Diagnostic[];
}

/** A mesh's triangles. */
const trianglesOf = (m: Mesh) => m.indices.length / 3;

/** Whether `made` asks no looser than the limits in effect (its deflection and surface angle at most theirs). */
function noLooser(made: TessellationParameters, linear: number, angular: number): boolean {
  const degrees = angular * 180 / Math.PI;
  // (Degrees stored as given and converted back: a hair's rounding allowed.)
  return made.deflectionLimitMillimeters <= linear * (1 + 1e-12)
    && made.surfaceAngleLimitDegrees <= degrees * (1 + 1e-12);
}

/**
 * Whether `records` has a row, its distance and angle measured, for every face of the model (a row without triangles
 * is crit-complete's, an error under every target).
 */
function covers(records: FaceRecords, faceIds: ArrayLike<number>): boolean {
  const row = new IdMap<number>();
  records.entityId.forEach((id, k) => row.set(id, k));
  const measured = (c: number) => c !== CHECK.unmeasured;
  for (let f = 0; f < faceIds.length; f++) {
    const k = row.get(faceIds[f]!);
    if (k === undefined || !measured(records.deflectionCheck[k]!) || !measured(records.surfaceAngleCheck[k]!)) {
      return false;
    }
  }
  return true;
}

/** Faces of class `cls` by criterion, for target.summary. */
function byCriterion(faces: readonly FaceClasses[], cls: 'error' | 'warn'): CriterionFaces[] {
  return CRITERIA.map((criterion) => ({ criterion, faces: faces.filter((f) => f.criteria[criterion].class === cls)
    .map((f) => f.entityId).sort((a, b) => a - b) })).filter((x) => x.faces.length);
}

/**
 * Fills each part's slot for the target (meshForRendering, ...; and meshForExport with `forExport`) with the coarsest
 * of its file meshes that meets the target at the limits in effect, as the file says (its records); parts without
 * file meshes, and B-rep parts none of whose file meshes qualify, are left as they are (to be tessellated). A part
 * without a B-rep takes its best whatever: one qualifying, else the one with the fewest faces failing (then the
 * coarsest), its faces in error said in a target.summary warning (`kept`) and the part in `failing` where there are
 * any; one without records as it is.
 */
export async function chooseFileMeshes(scene: Scene, opts: FileChoiceOptions): Promise<FileChoice> {
  const target = resolveTarget(opts.target);
  const slot = TARGET_SLOTS[target.name];
  const chosen = new Map<number, Mesh>();
  const failing: number[] = [];
  const diagnostics: Diagnostic[] = [];
  for (const [i, part] of scene.parts.entries()) {
    const files = part.meshesFromFile ?? [];
    if (!files.length) continue;
    const pick = await choose(part, files, target, opts);
    if (!pick) continue;
    part[slot] = pick.mesh;
    if (opts.forExport) part.meshForExport = pick.mesh;
    chosen.set(i, pick.mesh);
    if (pick.failing.length) {
      const source = part.sources[0];
      const ids = (cls: 'error' | 'warn') => pick.failing.filter((f) => f.overall === cls).map((f) => f.entityId)
        .sort((a, b) => a - b);
      if (ids('error').length) failing.push(i);
      diagnostics.push({ ...coded('warning', 'target.summary', { target: { name: target.name,
        minAngle: target.meshing.minAngle, ...(target.meshing.maxEdge !== undefined
          ? { maxEdge: target.meshing.maxEdge } : {}) }, withheld: [], kept: ids('error'), warned: ids('warn'),
        errors: byCriterion(pick.failing, 'error'), warnings: byCriterion(pick.failing, 'warn') }),
      ...(source ? { source } : {}) });
    }
  }
  return { chosen, failing, diagnostics };
}

/** What judgeFileMeshes takes. */
export interface FileJudgeOptions {
  /** Where each mesh is judged: a pool's (poolJudge), or judgeMeshJob on this thread. */
  judge: MeshJudger;
  /** The target in effect, whose deflection floor applies to a B-rep part's deflection. */
  target: TargetName | Target;
  /** The linear deflection in effect, millimetres: a mesh without tessParams is judged at it (floored). */
  linearDeflection: number;
  /**
   * The angular deflection in effect, radians: a mesh without tessParams is judged at it (the mesh judge's loose
   * corners; absent, none left out).
   */
  angularDeflection?: number;
  /** How many meshes are judged at once. Default 1. */
  concurrency?: number;
}

/**
 * Gives each file mesh without records (Part.meshesFromFile's) its records and defect faces, judged by `judge` against
 * its part's model as it is (none for a part without one; with one, the mesh's sourceBrepHash names it), at its own
 * deflections (tessParams) where it says them, else those in effect (the linear floored for a B-rep part); in the
 * parts' order however many are judged at once. A mesh whose judging fails is left without records (a
 * `pool.judgeFailed` warning: a B-rep part is then tessellated). Returns the diagnostics, the judges' and those
 * warnings.
 */
export async function judgeFileMeshes(scene: Scene, opts: FileJudgeOptions): Promise<Diagnostic[]> {
  const target = resolveTarget(opts.target);
  const todo: { part: Part; mesh: Mesh }[] = [];
  for (const part of scene.parts) {
    for (const mesh of part.meshesFromFile ?? []) if (!mesh.faceTriageRecords) todo.push({ part, mesh });
  }
  const said: Diagnostic[][] = [];
  let next = 0;
  const one = async (k: number) => {
    const { part, mesh } = todo[k]!;
    const model = part.brep?.model, source = part.sources[0];
    const deflection = mesh.tessParams?.deflectionLimitMillimeters
      ?? (model ? deflectionFor(target, opts.linearDeflection, modelSize(model)) : opts.linearDeflection);
    const made = mesh.tessParams?.surfaceAngleLimitDegrees;
    const angularDeflection = made !== undefined ? made * Math.PI / 180 : opts.angularDeflection;
    try {
      const out = await opts.judge({ mesh: fatMesh(mesh), deflection,
        ...(angularDeflection !== undefined ? { angularDeflection } : {}),
        ...(model ? { model: new Uint8Array(model.buffer) } : {}),
        ...(model && part.brep!.analysis ? { analysis: new Uint8Array(part.brep!.analysis.buffer) } : {}) });
      mesh.faceTriageRecords = out.records;
      if (out.defectFaces.length) mesh.defectFaces = out.defectFaces;
      if (out.sourceBrepHash !== undefined) mesh.sourceBrepHash = out.sourceBrepHash;
      said[k] = out.diagnostics.map((d) => (d.source || !source ? d : { ...d, source }));
    } catch (e) {
      said[k] = [{ ...coded('warning', 'pool.judgeFailed', { error: e instanceof Error ? e.message : String(e) }),
        ...(source ? { source } : {}) }];
    }
  };
  const lane = async () => { while (next < todo.length) await one(next++); };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? 1, todo.length)) }, lane));
  return said.flat();
}

/** A part's choice among its file meshes: the mesh and its faces failing (none where it qualifies); or none. */
async function choose(part: Part, all: readonly Mesh[], target: Target, opts: FileChoiceOptions):
  Promise<{ mesh: Mesh; failing: FaceClasses[] } | undefined> {
  // (Positions moved to a grid, by their tessParams, serve rendering alone.)
  const files = target.name === 'rendering' ? all : all.filter((m) => m.tessParams?.positionStep === undefined);
  if (!files.length) return undefined;
  const model = part.brep?.model;
  const linear = model ? deflectionFor(target, opts.linearDeflection, modelSize(model)) : opts.linearDeflection;
  const context = { linearDeflection: linear, angularDeflection: opts.angularDeflection };
  const judged: { mesh: Mesh; k: number; failing: FaceClasses[] }[] = [];
  for (const [k, mesh] of files.entries()) {
    const records = mesh.faceTriageRecords;
    if (!records) continue;
    if (model && (!covers(records, model.face.id) || (mesh.tessParams
      && !noLooser(mesh.tessParams, opts.linearDeflection, opts.angularDeflection)))) continue;
    const input = { records, target, context, request: model ? { data: new Uint8Array(model.buffer),
      ...(part.brep!.analysis ? { analysis: new Uint8Array(part.brep!.analysis.buffer) } : {}),
      linearDeflection: linear, angularDeflection: opts.angularDeflection, ...meshingLimits(target),
      ...(target.meshing.minAngle !== undefined ? { minAngle: target.meshing.minAngle } : {}) }
      : { data: new Uint8Array(), linearDeflection: linear, angularDeflection: opts.angularDeflection } };
    // (Counted only where there's a model to count from.)
    const out = model && opts.triage ? await opts.triage(input) : await triagePart(input);
    judged.push({ mesh, k, failing: out.faces.filter((f) => wantsFallback(f, target)) });
  }
  const coarsest = (a: { mesh: Mesh; k: number }, b: { mesh: Mesh; k: number }) =>
    trianglesOf(a.mesh) - trianglesOf(b.mesh) || a.k - b.k;
  const passing = judged.filter((x) => !x.failing.length).sort(coarsest);
  if (passing.length) return { mesh: passing[0]!.mesh, failing: [] };
  if (model) return undefined;
  const failing = judged.sort((a, b) => a.failing.length - b.failing.length || coarsest(a, b));
  if (failing.length) return { mesh: failing[0]!.mesh, failing: failing[0]!.failing };
  // No records: the coarsest, as it is.
  const bare = files.map((mesh, k) => ({ mesh, k })).sort(coarsest);
  return { mesh: bare[0]!.mesh, failing: [] };
}
