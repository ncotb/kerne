// What a replay acts on, and its outcome in words (the page's status line, `kerne-gui replay`): steps rather than
// events, as most events are kept only for reading ("replayed 342 of 1340 events" read as a replay cut short). No
// imports but types, so the command line can use it.

import type { RecordedEvent } from './recorder.ts';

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
  '(View|Tree)/(Expand|Collapse) all$|B-Rep Meshing/Clear cache|Selection/Select by ID|' +
  'Settings/(Theme|Layout|Touch behaviours|Shortcut hints|Reset to defaults)$)');

/**
 * Whether replay acts on an event (ReplayReport's `steps`): loads, controls but those above, calls, selections in
 * the tree, by id or in Pick...'s list (and a double click's, undoing its first click's pick), cameras, picks, states,
 * appearance overrides set in the tree, Mesh edge detection's values and runs, views along the view cube's corners and
 * edges. The rest are kept for reading: pointer moves, the wheel, statuses, and the selections a pick or a control
 * made, which replay makes again.
 */
export const isStep = (e: RecordedEvent) => (e.type === 'control' ? !NOT_REPLAYED.test(e.path) : e.type === 'select'
  ? e.source === 'tree' || e.source === 'id' || e.source === 'list' || e.source === 'double'
  : ['load', 'api', 'camera', 'pick', 'state', 'appearance', 'detection', 'detect', 'look'].includes(e.type));

/** A replay's outcome in words. */
export function replayed(r: { steps: number; applied: number; aborted?: string }): string {
  if (r.aborted === 'stopped') return `replay stopped after ${r.applied} of ${r.steps} steps`;
  return r.applied === r.steps ? `replayed all ${r.steps} steps` : `replayed ${r.applied} of ${r.steps} steps`;
}
