// Where healing is, as data (what consumers read), and the words a person is shown, made from it here only.

import type { HealFix } from './options.ts';

/**
 * Where healPart is: a fix as it starts (`fix` alone), a stage within a fix (loopSense's face bounds, orientShells'
 * faces and shells, with how far it is where a stage says so from within), or a stage that's no one fix's (the
 * curves' pass, every PROGRESS_EVERY coedges; the ranges; judging the measures; the healed model and its analysis).
 * `face` is a row; `coedge` and `edge` are ids.
 */
export type HealProgress =
  | { fix: HealFix; stage?: undefined }
  | { fix: 'loopSense'; stage: 'faceBounds'; flagged: boolean }
  | { fix: 'orientShells'; stage: 'faces'; done?: number; total?: number }
  | { fix: 'orientShells'; stage: 'shells'; done?: number }
  | { fix?: undefined; stage: 'curves'; done: number; total: number; face: number; coedge: number; edge: number }
  | { fix?: undefined; stage: 'judging'; done?: number; total?: number }
  | { fix?: undefined; stage: 'ranges' | 'finishing' };

/** Where healScene is: part `part` of the scene's `parts` as it starts, then where healing is in it (`at`). */
export interface HealSceneProgress {
  /** The part's index in the scene's `parts`, from 0. */
  part: number;
  /** How many parts the scene has (with models or not). */
  parts: number;
  /** Where healing is in the part; absent as the part starts. */
  at?: HealProgress;
}

/** A HealProgress in words. */
export function healProgressWords(p: HealProgress): string {
  switch (p.stage) {
    case undefined: return p.fix;
    case 'faceBounds': return `${p.fix}: face bounds${p.flagged ? ' (the faces flagged)' : ''}`;
    case 'faces': return `${p.fix}: faces${p.done === undefined ? '' : `, ${p.done} of ${p.total} measured`}`;
    case 'shells': return `${p.fix}: shells${p.done === undefined ? '' : `, ${p.done} faces' measures asked`}`;
    case 'curves': return `curves: coedge ${p.done} of ${p.total} (face ${p.face}, coedge #${p.coedge} (edge `
      + `#${p.edge}))`;
    case 'ranges': return 'ranges and vertexTolerance';
    case 'judging': return `judging measures${p.done === undefined ? '' : `: ${p.done} of ${p.total} faces`}`;
    case 'finishing': return 'the healed model and its analysis';
  }
}

/** A HealSceneProgress in words: the part, then where healing is in it after a colon. */
export function healSceneProgressWords(p: HealSceneProgress): string {
  return `part ${p.part} of ${p.parts}${p.at ? `: ${healProgressWords(p.at)}` : ''}`;
}
