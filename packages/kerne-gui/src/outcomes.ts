// How the viewer's operations ended, as data (Ui.outcomes): what tests and automation read, the status line and the
// dialogs saying the same in words. An open's failure carries its kind (OpenError's code), whatever its message says.

import type { OpenErrorCode } from '@ncotb/kerne-pipeline/open-error';
import type { ReplayReport } from './recorder.ts';

export { OpenError, type OpenErrorCode, openErrorCode } from '@ncotb/kerne-pipeline/open-error';

/** How an operation ended. */
export type Outcome =
  /**
   * A model opened (or meshed again): `changed` where the file read again wasn't what was loaded; `notFoundAgain` the
   * overrides' and selection's paths not found in the new meshes; `fellBack` where meshing again in place failed and
   * the file was loaded again.
   */
  | { op: 'open'; name: string; ok: true; changed?: true; notFoundAgain?: { overrides: string[]; selected: string[] };
    fellBack?: true }
  /** An open that failed, and why. */
  | { op: 'open'; name: string; ok: false; code: OpenErrorCode; status?: number }
  /** Save original...: saved (by the save dialog), downloaded, cancelled, not saved (changed, declined), or failed. */
  | { op: 'save'; name: string; how: 'saved' | 'downloaded' | 'cancelled' | 'notSaved' | 'unreadable' | 'failed' }
  /**
   * Export...: written (by the save dialog) or downloaded, `bytes` of it, its .bin saved beside it or skipped, and
   * how many warnings; or failed.
   */
  | { op: 'export'; name: string; ok: true; how: 'saved' | 'downloaded'; bytes: number; bin?: 'saved' | 'skipped';
    warnings: number }
  /**
   * An export that failed: `lost` where the model worker stopped with the page's meshes (made again then); `refused`
   * where parts failed its target and the export was to be refused so.
   */
  | { op: 'export'; name: string; ok: false; lost?: true; refused?: true }
  /** Select by ID: the ids found, those not found, and the tokens that aren't ids. */
  | { op: 'selectById'; found: number[]; missing: number[]; bad: string[] }
  /** About's Clear mesh cache: cleared or not. */
  | { op: 'clearCache'; ok: boolean }
  /** Copy Tree Path: the path (the whole file's, in a partial load), and whether the clipboard took it. */
  | { op: 'copyPath'; path: string; ok: boolean }
  /** A replay's report: its steps, those applied, its divergences, and why it stopped early if it did. */
  | { op: 'replay'; report: ReplayReport };
