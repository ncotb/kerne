// What a replay acts on, and its outcome: as data (its divergences, why it stopped) and in words (the page's status
// line and notice, `kerne-gui replay`): steps rather than events, as most events are kept only for reading ("replayed
// 342 of 1340 events" read as a replay cut short). No imports but types and the address problems' words (which import
// nothing), so the command line can use it.

import { addressProblemText, type AddressProblem } from './address-problems.ts';
import type { CameraState } from './view-state.ts';
import type { EdgeOutcome } from './edge-dialog.ts';
import type { RecordedEvent } from './recorder.ts';

/** The recorded event a divergence is at: its index, type and time in the recording. */
export interface At { event: number; type: string; t: number }

/** What Mesh edge detection did: its outcome and counts (edge-dialog.ts's EdgeRun, as recorded). */
export interface EdgeFound { outcome: EdgeOutcome; parts?: number; segments?: number }

/** Where a replay didn't go as recorded, as data (divergenceText says it). */
export type Divergence =
  /** A recorded local file not given to the replay. */
  | { kind: 'fileNotGiven'; at: At; name: string; size: number }
  /** A control the recording names that this viewer hasn't. */
  | { kind: 'noControl'; at: At; path: string }
  /** A node the recording names that this model hasn't. */
  | { kind: 'noNode'; at: At; path: string }
  /** Mesh edge detection did otherwise than recorded. */
  | { kind: 'detected'; at: At; now: EdgeFound; recorded: EdgeFound }
  /** A run of the optree failed other operations than recorded (their ids). */
  | { kind: 'ran'; at: At; now: string[]; recorded: string[] }
  /** The view's size not the recorded one, at a pick (picked at the recorded pixel all the same). */
  | { kind: 'viewSize'; at: At; width: number; height: number; recordedWidth: number; recordedHeight: number }
  /** A pick found another node than recorded (null: nothing). */
  | { kind: 'picked'; at: At; x: number; y: number; path: string | null; recorded: string | null }
  /** A recorded state that couldn't be applied whole. */
  | { kind: 'state'; at: At; problem: AddressProblem }
  /** The end: a part of the state not as recorded. */
  | { kind: 'end'; key: string; now: unknown; recorded: unknown }
  /** The end: the camera not where it was recorded. */
  | { kind: 'endCamera'; now: CameraState; recorded: CameraState };

/** Why a replay stopped early: stopped, or the recorded model not opened (the load's event). */
export type ReplayAborted = { kind: 'stopped' } | { kind: 'notOpened'; at: At };

const atText = (a: At) => `event ${a.event} (${a.type}, ${a.t} ms)`;
const foundText = (f: EdgeFound) => f.outcome === 'detected' ? `detected ${f.segments} edge segments on ${f.parts} `
  + `${f.parts === 1 ? 'part' : 'parts'}` : f.outcome === 'stopped' ? `stopped after ${f.parts} parts` : f.outcome;

/** A divergence in words, as the replay's notice and `kerne-gui replay` say it. */
export function divergenceText(d: Divergence): string {
  switch (d.kind) {
    case 'fileNotGiven': return `${atText(d.at)}: ${d.name} (${d.size} bytes) wasn't given`;
    case 'noControl': return `${atText(d.at)}: no control ${d.path}`;
    case 'noNode': return `${atText(d.at)}: no node at ${d.path}`;
    case 'ran': return `${atText(d.at)}: failed ${d.now.join(', ') || 'nothing'}, recorded `
      + `${d.recorded.join(', ') || 'nothing'}`;
    case 'detected': return `${atText(d.at)}: ${foundText(d.now)}, recorded ${foundText(d.recorded)}`;
    case 'viewSize': return `${atText(d.at)}: the view is ${d.width}x${d.height}, recorded `
      + `${d.recordedWidth}x${d.recordedHeight}: the pick is at the recorded pixel`;
    case 'picked': return `${atText(d.at)}: at (${d.x.toFixed(1)}, ${d.y.toFixed(1)}) picked ${d.path ?? 'nothing'}, `
      + `recorded ${d.recorded ?? 'nothing'}`;
    case 'state': return `${atText(d.at)}: ${addressProblemText(d.problem)}`;
    case 'end': return `the end: ${d.key} is ${JSON.stringify(d.now)}, recorded ${JSON.stringify(d.recorded)}`;
    case 'endCamera': return `the end: the camera is ${JSON.stringify(d.now)}, recorded ${JSON.stringify(d.recorded)}`;
  }
}

/**
 * Controls replay leaves alone: File's (but Device in older recordings, which sets the meshing profile), View's
 * Screenshot..., Link to this view... and fullscreen button (File's in older recordings), and the settings of the page
 * rather than the view: Theme, Layout, Touch behaviours, Shortcut hints, older recordings' Reset to defaults (now the
 * dialog's Defaults, not recorded). (Select by ID's dialog: the selection it made is replayed, as a select event.
 * View's Copy link and Include device defaults: older recordings', of what's now Link to this view..., which changes
 * nothing shown. Older recordings' Expand all and Collapse all: the tree's folding, which recordings don't keep; now
 * the tree menu's, on a node's subtree.)
 */
export const NOT_REPLAYED = new RegExp('^(File/(?!Device$)|View/Copy link|View/Include device defaults|' +
  'View/(Enter|Exit) full ?screen$|View/Screenshot\\.\\.\\.$|View/Link to this view\\.\\.\\.$|' +
  '(View|Tree)/(Expand|Collapse) all$|B-Rep Meshing/(Clear cache|Describe the target\\.\\.\\.$|Workers$)|' +
  'Selection/Select by ID|' +
  'Settings/(Theme|Layout|(Interaction/)?(Touch behaviours|Shortcut hints)|Reset to defaults)$)');

/**
 * Whether replay acts on an event (ReplayReport's `steps`): loads, controls but those above, calls, selections in the
 * tree, by id or in Pick...'s list (and a double click's, undoing its first click's pick), cameras, picks, states,
 * appearance overrides set in the tree, Mesh edge detection's values and runs, views along the view cube's corners and
 * edges, rolls by the gnomon's origin box. The rest are kept for reading: pointer moves, the wheel, statuses, and the
 * selections a pick or a control made, which replay makes again.
 */
export const isStep = (e: RecordedEvent) => (e.type === 'control' ? !NOT_REPLAYED.test(e.path) : e.type === 'select'
  ? e.source === 'tree' || e.source === 'id' || e.source === 'list' || e.source === 'double' || e.source === 'cleared'
  : ['load', 'edit', 'scene', 'api', 'camera', 'pick', 'state', 'appearance', 'detection', 'exportMeshing', 'detect',
    'look', 'roll']
    .includes(e.type));

/** A replay's outcome in words. */
export function replayed(r: { steps: number; applied: number; aborted?: ReplayAborted }): string {
  if (r.aborted?.kind === 'stopped') return `replay stopped after ${r.applied} of ${r.steps} steps`;
  return r.applied === r.steps ? `replayed all ${r.steps} steps` : `replayed ${r.applied} of ${r.steps} steps`;
}
