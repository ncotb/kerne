// Screenshot...: a modal with the image's format, what it shows (the model, cropped to its pixels on screen with a
// border around them, or the whole window with its controls, redrawn or by the browser's tab capture where there is
// one) and its width in device pixels, starting at full size, what it shows on screen at the screen's resolution
// (Full size goes back to it), at most the window's (the model's at most the view's, whose pixels it's read from),
// for the model as PNG a transparent background, and the view's background colour in the image (the view's own until
// one's chosen here). The choices but the width are kept for next time in this page: the width depends on the
// window.

import { showDialog } from './dialog.ts';
import type { ImageFormat } from './screenshot.ts';

export type ScreenshotWhat = 'model' | 'window';
export type ScreenshotHow = 'redraw' | 'tab';

export interface ScreenshotChoice {
  format: ImageFormat;
  what: ScreenshotWhat;
  /** How the whole window is taken. */
  how: ScreenshotHow;
  /** The image's width in pixels. */
  width: number;
  /** The model alone, as PNG: a transparent background. */
  transparent: boolean;
  /** The model alone: the view's pixels around the model's at full size (device pixels; scaled with the image). */
  border: number;
  /** The view's background in the image, `#rrggbb` (not for a transparent one or the tab's capture). */
  background: string;
}

/** One kind's size in device pixels: at full size, the widest offered, the image's height at a width. */
export interface ShotSize { width: number; height: number; max: number; heightAt(width: number): number }

/** What can be taken: each kind's size (the model's, with a border, absent when none of it shows). */
export interface ScreenshotSizes {
  model?: (border: number) => ShotSize;
  window: ShotSize;
  /** Whether the browser can capture its tab. */
  tab: boolean;
  /** The view's background now, `#rrggbb`: the dialog's until one's chosen in it. */
  background: string;
}

/** The model's border at first (device pixels). */
export const DEFAULT_BORDER = 4;

/** The largest width offered (browsers' canvases are limited to about 16k pixels a side). */
export const MAX_WIDTH = 16384;

/**
 * The last choices made in this page (not remembered across reloads: settings-store.ts), but the width; the
 * background only once one's been chosen in the dialog (till then, the view's as it is).
 */
let last: Omit<ScreenshotChoice, 'width' | 'background'> & { background?: string } | undefined;

function remembered(): Omit<ScreenshotChoice, 'width' | 'background'> & { background?: string } {
  return last ? { ...last } : { format: 'png', what: 'model', how: 'redraw', transparent: false,
    border: DEFAULT_BORDER };
}

const labelled = (text: string, control: HTMLElement) => {
  const l = document.createElement('label');
  l.textContent = text;
  l.append(control);
  return l;
};
const select = (options: [string, string][], value: string) => {
  const s = document.createElement('select');
  for (const [v, t] of options) s.add(new Option(t, v));
  s.value = value;
  return s;
};

/** Asks what to take; undefined if cancelled. */
export async function askScreenshot(sizes: ScreenshotSizes): Promise<ScreenshotChoice | undefined> {
  const kept = remembered();
  if (!sizes.model) kept.what = 'window';
  if (!sizes.tab) kept.how = 'redraw';
  const box = document.createElement('div');
  const format = select([['png', 'PNG'], ['jpeg', 'JPEG']], kept.format);
  const what = select([['model', 'The model (cropped to it)'], ['window', 'The whole window, with its controls']],
    kept.what);
  what.options[0]!.disabled = !sizes.model;
  const how = select([['redraw', 'Redrawn from the page'], ['tab', "The browser's tab capture (it asks first)"]],
    kept.how);
  const howRow = labelled('Taken as', how);
  // (Only PNG has transparency, and only the model alone has a background of its own to leave out.)
  const transparent = Object.assign(document.createElement('input'), { type: 'checkbox', checked: kept.transparent });
  const transparentRow = document.createElement('label');
  transparentRow.className = 'check';
  transparentRow.append(transparent, 'Transparent background');
  const border = Object.assign(document.createElement('input'), { type: 'number', min: '0', step: '1',
    value: String(kept.border), className: 'border' });
  const borderRow = labelled('Border (pixels)', border);
  const colour = Object.assign(document.createElement('input'), { type: 'color', className: 'background',
    value: kept.background ?? sizes.background });
  let colourChosen = kept.background !== undefined;
  colour.addEventListener('input', () => { colourChosen = true; });
  const colourRow = labelled('Background', colour);
  const width = Object.assign(document.createElement('input'), { type: 'number', min: '1', step: '1' });
  const full = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Full size',
    className: 'full-size' });
  // (The field and Full size on one line; the label's text focuses the field.)
  const row = document.createElement('div');
  row.className = 'width-row';
  row.append(width, full);
  const widthRow = labelled('Width (pixels)', row);
  const height = document.createElement('p');
  height.className = 'note';
  box.append(labelled('Format', format), labelled('Shows', what), howRow, transparentRow, colourRow, borderRow,
    widthRow, height);
  if (!sizes.model) {
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = 'The model is out of view, so only the whole window can be taken.';
    box.append(note);
  }
  // The width starts at full size, and follows a change of what's shown until it's typed in (Full size: back to it).
  let edited = false;
  const margin = () => {
    const v = Math.round(Number(border.value));
    return Number.isFinite(v) && v >= 0 ? v : DEFAULT_BORDER;
  };
  const size = () => what.value === 'model' ? sizes.model!(margin()) : sizes.window;
  const most = () => Math.max(1, Math.min(MAX_WIDTH, Math.round(size().max)));
  const value = () => {
    const v = Math.round(Number(width.value));
    return Number.isFinite(v) && v >= 1 ? Math.min(most(), v) : Math.round(size().width);
  };
  const show = () => {
    howRow.hidden = what.value !== 'window' || !sizes.tab;
    transparentRow.hidden = what.value !== 'model' || format.value !== 'png';
    border.disabled = what.value !== 'model';
    colour.disabled = what.value === 'model' ? format.value === 'png' && transparent.checked : how.value === 'tab';
    width.max = String(most());
    if (!edited) width.value = String(Math.round(size().width));
    const s = size(), w = value();
    const wider = what.value === 'model' && w > s.width ? '; wider: more of the view around it' : '';
    height.textContent = `Height: ${s.heightAt(w)} pixels (full size ${Math.round(s.width)} x ${Math.round(s.height)}`
      + `${wider}; at most ${most()} wide)`;
  };
  full.addEventListener('click', () => {
    edited = false;
    show();
  });
  what.addEventListener('change', show);
  how.addEventListener('change', show);
  transparent.addEventListener('change', show);
  border.addEventListener('input', show);
  border.addEventListener('change', () => {
    border.value = String(margin());
    show();
  });
  format.addEventListener('change', show);
  width.addEventListener('input', () => {
    edited = true;
    show();
  });
  width.addEventListener('change', () => {
    width.value = String(value());
    show();
  });
  show();
  const r = await showDialog({ key: 'screenshot', title: 'Screenshot', body: [], content: box,
    buttons: [{ label: 'Save...', value: 'save', primary: true }, { label: 'Cancel', value: 'cancel' }] });
  if (r.button !== 'save') return undefined;
  const choice: ScreenshotChoice = { format: format.value as ImageFormat, what: what.value as ScreenshotWhat,
    how: how.value as ScreenshotHow, width: value(), transparent: transparent.checked, border: margin(),
    background: colour.value };
  last = { format: choice.format, what: choice.what, how: choice.how, transparent: choice.transparent,
    border: choice.border, ...(colourChosen ? { background: choice.background } : {}) };
  return choice;
}
