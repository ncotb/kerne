// The details below an import's parts (faces, edges, vertices, curves, points) carried when the import is made again
// from other source bytes: for each (part, detail) a key holds, the part's detail now that is the same thing, or
// none, with candidates (cad-scene's matchPartDetails, run per part as a pool job). A part is the same where the node
// matcher carried its number (ledger.ts); a part whose geometry key is the same keeps every detail's id, no job. For
// a text loaded without its binary, a save's anchors keep each held detail's evidence (fragmentEvidence, cad-scene's
// detailEvidence) and the details are found from it (anchoredDetails, matchAnchoredDetails).

import type { AnchoredMatchInput, DetailEvidence, DetailEvidenceInput, DetailEvidenceOutput, DetailMatchInput,
  DetailMatchOutput, DetailSide, Mesh, Part } from '@ncotb/cad-scene';
import type { DetailReport } from '@ncotb/kerne-optree';
import type { KernePoolBase } from '@ncotb/kerne-workers';
import type { Fragment } from './fragment.ts';
import { partIndexOf } from './optree-run.ts';
import type { PartStore } from './part-store.ts';

/** cad-scene's job in the pool's workers (its module: TIDY_MODULE's key). */
export const DETAIL_JOB_EXPORT = 'detailMatchJob';

/** A detail a key holds below a part of an import. */
export interface HeldDetail {
  /** The part's stable name (`a1.9`). */
  part: string;
  /** Its number in its import (the name's). */
  number: number;
  /** The detail below it (`faces/face#12`). */
  detail: string;
}

/** What became of an import's held details: the moved ones as triples, and per part the lost with candidates. */
export interface FragmentDetails {
  /** [part, before, after] for each held detail found at another id. */
  moved: [part: string, before: string, after: string][];
  /** Per part with a held detail: the lost ones and their candidates, the overlap tier's skips, the budget's end. */
  report: DetailReport[];
}

/** What the matching reads beside the fragments: the store, the earlier parts' kept meshes, the pool and its module. */
export interface DetailDeps {
  /** The part store the fragments' parts' geometry is in. */
  store: Pick<PartStore, 'get'>;
  /** The earlier part's mesh (the keep's, its arrays here) by its geometry key; undefined where none is. */
  meshOf: (key: string) => Mesh | undefined;
  /** The pool each part's job runs in. */
  pool: Pick<KernePoolBase, 'run'>;
  /** Each job's limits on wall and CPU time (ms, 0 none). */
  limits: { timeoutMs: number; cpuTimeoutMs: number };
  /** The specifier the workers import cad-scene by (TIDY_MODULE). */
  module: string;
}

/** A part of a fragment by its number (the one a graft gives it: partIndexOf), with its geometry key. */
function partOf(f: Fragment, number: number): { part: Part; key: string | undefined } | undefined {
  const k = partIndexOf(f.scene, number);
  return k === undefined ? undefined : { part: f.scene.parts[k]!, key: f.partKeys[k] };
}

/**
 * One side of a part as the job takes it: its B-rep model's buffer (the store's: the pool's input is copied to the
 * worker, not transferred, so the store's own is never detached), or its file meshes.
 */
function sideOf(deps: DetailDeps, p: { part: Part; key: string | undefined }, withMesh: boolean): DetailSide {
  const g = p.key === undefined ? undefined : deps.store.get(p.key);
  const model = (g?.brep ?? p.part.brep)?.model.buffer;
  const mesh = withMesh && p.key !== undefined ? deps.meshOf(p.key) : undefined;
  return { ...(model ? { model } : { fileMeshes: g?.meshesFromFile ?? p.part.meshesFromFile ?? [] }),
    ...(mesh ? { mesh } : {}), ...(p.part.detailIdsKept ? { idsKept: true } : {}) };
}

/** A part's report of `lost`, none with candidates. */
const bareReport = (part: string, lost: string[], failed?: string): DetailReport => ({ part, lost,
  candidateAt: new Int32Array(0), candidates: [], overlapSkipped: 0, ended: false, ...(failed ? { failed } : {}) });

/**
 * The held details of an import made again (`earlier` its fragment the keys are of, `now` the latest) matched, part
 * by part, each part's job in the pool under its limits; parts in the order of their names, details in the held order.
 */
export async function fragmentDetails(earlier: Fragment, now: Fragment, held: readonly HeldDetail[],
  deps: DetailDeps): Promise<FragmentDetails> {
  const byPart = new Map<string, HeldDetail[]>();
  for (const h of held) byPart.set(h.part, [...byPart.get(h.part) ?? [], h]);
  const moved: FragmentDetails['moved'] = [], report: DetailReport[] = [];
  const job = { module: deps.module, export: DETAIL_JOB_EXPORT };
  for (const part of [...byPart.keys()].sort()) {
    const hs = byPart.get(part)!, number = hs[0]!.number;
    const was = partOf(earlier, number), is = partOf(now, number);
    const details = [...new Set(hs.map((h) => h.detail))];
    if (!was || !is) {
      // (The part itself lost: each of its details with it.)
      report.push(bareReport(part, details));
      continue;
    }
    if (was.key !== undefined && was.key === is.key) continue;
    const input: DetailMatchInput = { was: sideOf(deps, was, true), now: sideOf(deps, is, false), held: details };
    let r: DetailMatchOutput;
    try {
      r = await deps.pool.run<DetailMatchOutput>(job, input, deps.limits);
    } catch (e) {
      // (A job that fails (its limits, a lost worker) loses its part's details, not the run: said by the error's code.)
      const code = (e as { code?: unknown }).code;
      report.push(bareReport(part, details, typeof code === 'string' ? code : 'error'));
      continue;
    }
    for (const [before, after] of r.moved) moved.push([part, before, after]);
    const rep = reportOf(part, r);
    if (rep) report.push(rep);
  }
  return { moved, report };
}

/** A part's matching said as its report, where anything is lost, skipped, unanchored or ended; else undefined. */
function reportOf(part: string, r: DetailMatchOutput): DetailReport | undefined {
  const candidateAt = new Int32Array(r.lost.length ? r.lost.length + 1 : 0), candidates: string[] = [];
  r.lost.forEach((l, k) => {
    for (const c of l.candidates) candidates.push(c);
    candidateAt[k + 1] = candidates.length;
  });
  if (!r.lost.length && !r.overlapSkipped && !r.ended && !r.unanchored) return undefined;
  return { part, lost: r.lost.map((l) => l.detail), candidateAt: candidates.length ? candidateAt
    : new Int32Array(0), candidates, overlapSkipped: r.overlapSkipped, ended: r.ended,
  ...(r.unanchored ? { unanchored: r.unanchored } : {}) };
}

/** The job each part's evidence is written by at a save (cad-scene's detailEvidenceJob). */
export const EVIDENCE_JOB_EXPORT = 'detailEvidenceJob';
/** The job each part's held details are found from their evidence by (cad-scene's anchoredMatchJob). */
export const ANCHORED_JOB_EXPORT = 'anchoredMatchJob';

/** What a part's evidence job gave: its evidence and the held details it has no row for, or the job's error code. */
export type PartEvidence = DetailEvidenceOutput | { failed: string };

/**
 * The evidence of an import's held details (`held`, of `fragment`'s parts), part by part, each part's job in the pool
 * under its limits, parts in the order of their names: a part the fragment hasn't gets none (undefined).
 */
export async function fragmentEvidence(fragment: Fragment, held: readonly HeldDetail[],
  deps: Omit<DetailDeps, 'meshOf'>): Promise<Map<string, PartEvidence | undefined>> {
  const byPart = new Map<string, HeldDetail[]>();
  for (const h of held) {
    const l = byPart.get(h.part);
    if (l) l.push(h);
    else byPart.set(h.part, [h]);
  }
  const out = new Map<string, PartEvidence | undefined>(), job = { module: deps.module, export: EVIDENCE_JOB_EXPORT };
  for (const part of [...byPart.keys()].sort()) {
    const hs = byPart.get(part)!, p = partOf(fragment, hs[0]!.number);
    if (!p) { out.set(part, undefined); continue; }
    const input: DetailEvidenceInput = { side: sideOf({ ...deps, meshOf: () => undefined }, p, false),
      held: [...new Set(hs.map((h) => h.detail))] };
    try {
      out.set(part, await deps.pool.run<DetailEvidenceOutput>(job, input, deps.limits));
    } catch (e) {
      const code = (e as { code?: unknown }).code;
      out.set(part, { failed: typeof code === 'string' ? code : 'error' });
    }
  }
  return out;
}

/**
 * The held details of an import made from anchors (a text loaded without its binary, its source other bytes than
 * the anchors were written from), matched part by part from the evidence the anchors keep (`evidence`, by part name;
 * cad-scene's matchAnchoredDetails, each part's job in the pool under its limits). A part with held details but no
 * evidence has them all unanchored; a part `now` hasn't loses them.
 */
export async function anchoredDetails(now: Fragment, held: readonly HeldDetail[],
  evidence: ReadonlyMap<string, readonly DetailEvidence[]>, deps: Omit<DetailDeps, 'meshOf'>):
  Promise<FragmentDetails> {
  const byPart = new Map<string, HeldDetail[]>();
  for (const h of held) {
    const l = byPart.get(h.part);
    if (l) l.push(h);
    else byPart.set(h.part, [h]);
  }
  const moved: FragmentDetails['moved'] = [], report: DetailReport[] = [];
  const job = { module: deps.module, export: ANCHORED_JOB_EXPORT };
  for (const part of [...byPart.keys()].sort()) {
    const hs = byPart.get(part)!, is = partOf(now, hs[0]!.number);
    const details = [...new Set(hs.map((h) => h.detail))];
    if (!is) { report.push(bareReport(part, details)); continue; }
    const input: AnchoredMatchInput = { now: sideOf({ ...deps, meshOf: () => undefined }, is, false),
      evidence: evidence.get(part) ?? [], held: details };
    let r: DetailMatchOutput;
    try {
      r = await deps.pool.run<DetailMatchOutput>(job, input, deps.limits);
    } catch (e) {
      const code = (e as { code?: unknown }).code;
      report.push(bareReport(part, details, typeof code === 'string' ? code : 'error'));
      continue;
    }
    for (const [before, after] of r.moved) moved.push([part, before, after]);
    const rep = reportOf(part, r);
    if (rep) report.push(rep);
  }
  return { moved, report };
}
