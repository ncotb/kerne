// Screenshot...: a modal with the image's format, what it shows (the model alone, the box of the pixels it covers in
// the view; or the whole window with its controls, redrawn or by the browser's tab capture where there is one), for
// the model as PNG a transparent background, the background colour (the view's own until one's chosen here), and the
// image's size in device pixels: its border, width, height and aspect ratio. What's shown, W x H at full size, is put
// inside the border, scaled down where it's larger, centred, on the background (screenshot.ts's placement). The size
// starts at full size, what's shown and its border (Full size, or another choice of what's shown, goes back to it); a
// border changed grows or shrinks the image with it. The choices but the size are kept for next time in this page
// (the border and the colour only once they've been set here); nothing is kept across reloads (settings-store.ts).

import { showDialog } from './dialog.ts';
import type { ImageFormat } from './screenshot.ts';

export type ScreenshotWhat = 'model' | 'window';
export type ScreenshotHow = 'redraw' | 'tab';

export interface ScreenshotChoice {
  format: ImageFormat;
  what: ScreenshotWhat;
  /** How the whole window is taken. */
  how: ScreenshotHow;
  /** The image's size in pixels. */
  width: number;
  height: number;
  /** The model alone, as PNG: a transparent background. */
  transparent: boolean;
  /** The background's pixels on each side, at least (what's shown is centred within). */
  border: number;
  /** The background, `#rrggbb`: around what's shown, and the view's (not for a transparent one). */
  background: string;
}

/** What's shown at full size, in device pixels. */
export interface ShotSize { width: number; height: number }

/** What can be taken: each kind's size (the model's absent when none of it shows). */
export interface ScreenshotSizes {
  model?: ShotSize;
  window: ShotSize;
  /** Whether the browser can capture its tab. */
  tab: boolean;
  /** The view's background now, `#rrggbb`: the dialog's until one's chosen in it. */
  background: string;
}

/** The border at first, the model's and the whole window's (device pixels). */
export const DEFAULT_BORDER: Record<ScreenshotWhat, number> = { model: 4, window: 0 };

/** The image's largest side (device pixels). */
export const MAX_SIDE = 10000;

/** The least aspect ratio (the field has three decimals). */
export const MIN_ASPECT = 0.001;

/** The image's size fields: width, height, their ratio (three decimals) and the border. */
export interface ShotFields { width: number; height: number; aspect: number; border: number }

const r3 = (x: number) => Math.round(x * 1000) / 1000;
/** A side as typed: whole, 1 to MAX_SIDE; `was` where it isn't a number. */
const side = (v: number, was: number) => Number.isFinite(v) ? Math.min(MAX_SIDE, Math.max(1, Math.round(v))) : was;
/** The border within the size: a pixel at least left inside it. */
const fitted = (f: ShotFields): ShotFields => ({ ...f, border: Math.max(0, Math.min(f.border,
  Math.floor((Math.min(f.width, f.height) - 1) / 2))) });

/** At full size: what's shown, `width` x `height`, with `border` around it. */
export function atFullSize(width: number, height: number, border: number): ShotFields {
  const w = side(width + 2 * border, 1), h = side(height + 2 * border, 1);
  return fitted({ width: w, height: h, aspect: r3(w / h), border });
}

/** The width typed: the ratio follows. */
export function withWidth(f: ShotFields, v: number): ShotFields {
  const width = side(v, f.width);
  return fitted({ ...f, width, aspect: r3(width / f.height) });
}

/** The height typed: the ratio follows. */
export function withHeight(f: ShotFields, v: number): ShotFields {
  const height = side(v, f.height);
  return fitted({ ...f, height, aspect: r3(f.width / height) });
}

/**
 * The ratio typed: its size, to three decimals, at least MIN_ASPECT; the height follows. Where the height is then cut
 * to its limits, the ratio is the size's.
 */
export function withAspect(f: ShotFields, v: number): ShotFields {
  if (!Number.isFinite(v)) return f;
  const aspect = Math.max(MIN_ASPECT, Math.abs(r3(v))), exact = Math.round(f.width / aspect);
  const height = side(exact, f.height);
  return fitted({ ...f, height, aspect: height === exact ? aspect : r3(f.width / height) });
}

/** The border typed: whole, at least 0; the image grows or shrinks by twice the change, the ratio following. */
export function withBorder(f: ShotFields, v: number): ShotFields {
  if (!Number.isFinite(v)) return f;
  const border = Math.max(0, Math.round(v)), d = border - f.border;
  const width = side(f.width + 2 * d, f.width), height = side(f.height + 2 * d, f.height);
  return fitted({ width, height, aspect: r3(width / height), border });
}

/**
 * The last choices made in this page (not remembered across reloads: settings-store.ts), but the size; the border and
 * the background only once they've been set in the dialog (till then, the default for what's shown, and the view's).
 */
type Kept = Pick<ScreenshotChoice, 'format' | 'what' | 'how' | 'transparent'> & { border?: number;
  background?: string };
let last: Kept | undefined;

function remembered(): Kept {
  return last ? { ...last } : { format: 'png', what: 'model', how: 'redraw', transparent: false };
}

const select = (options: [string, string][], value: string, className: string) => {
  const s = Object.assign(document.createElement('select'), { className });
  for (const [v, t] of options) s.add(new Option(t, v));
  s.value = value;
  return s;
};
const field = (className: string, attrs: Record<string, string>) => {
  const input = document.createElement('input');
  input.type = 'number';
  input.className = className;
  for (const [k, v] of Object.entries(attrs)) input.setAttribute(k, v);
  return input;
};

/** Asks what to take; undefined if cancelled. */
export async function askScreenshot(sizes: ScreenshotSizes): Promise<ScreenshotChoice | undefined> {
  const kept = remembered();
  if (!sizes.model) kept.what = 'window';
  if (!sizes.tab) kept.how = 'redraw';
  // Labels left of their controls, a row each (a row hidden whole: index.html's .shot-grid).
  const grid = document.createElement('div');
  grid.className = 'shot-grid';
  let ids = 0;
  const row = (text: string, control: HTMLElement) => {
    const r = document.createElement('div');
    r.className = 'row';
    const l = document.createElement('label');
    l.textContent = text;
    control.id = l.htmlFor = `shot-${++ids}`;
    r.append(l, control);
    grid.append(r);
    return r;
  };
  const format = select([['png', 'PNG'], ['jpeg', 'JPEG']], kept.format, 'format');
  const what = select([['model', 'Model only'], ['window', 'Whole window']], kept.what, 'what');
  what.options[0]!.disabled = !sizes.model;
  const how = select([['redraw', 'Redrawn from the page'], ['tab', "The browser's tab capture (it asks first)"]],
    kept.how, 'how');
  // (Only PNG has transparency, and only the model alone has a background of its own to leave out.)
  const transparent = Object.assign(document.createElement('input'), { type: 'checkbox', checked: kept.transparent,
    className: 'transparent' });
  const colour = Object.assign(document.createElement('input'), { type: 'color', className: 'background',
    value: kept.background ?? sizes.background });
  let colourChosen = kept.background !== undefined;
  colour.addEventListener('input', () => { colourChosen = true; });
  const border = field('border', { min: '0', step: '1' });
  const width = field('width', { min: '1', max: String(MAX_SIDE), step: '1' });
  const height = field('height', { min: '1', max: String(MAX_SIDE), step: '1' });
  const aspect = field('aspect', { min: String(MIN_ASPECT), step: '0.001' });
  row('Format', format);
  row('Shows', what);
  const howRow = row('Taken as', how);
  const transparentRow = row('Transparent background', transparent);
  row('Background', colour);
  row('Border (px)', border);
  row('Width (px)', width);
  row('Height (px)', height);
  row('Aspect ratio', aspect);
  if (!sizes.model) {
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = 'The model is out of view, so only the whole window can be taken.';
    grid.append(note);
  }
  let borderChosen = kept.border !== undefined;
  const shown = () => what.value === 'model' ? sizes.model! : sizes.window;
  let f = atFullSize(shown().width, shown().height, kept.border ?? DEFAULT_BORDER[what.value as ScreenshotWhat]);
  const show = () => {
    howRow.hidden = what.value !== 'window' || !sizes.tab;
    transparentRow.hidden = what.value !== 'model' || format.value !== 'png';
    colour.disabled = what.value === 'model' && format.value === 'png' && transparent.checked;
    border.value = String(f.border);
    width.value = String(f.width);
    height.value = String(f.height);
    aspect.value = String(f.aspect);
  };
  const full = () => {
    f = atFullSize(shown().width, shown().height, f.border);
    show();
  };
  what.addEventListener('change', () => {
    if (!borderChosen) f = { ...f, border: DEFAULT_BORDER[what.value as ScreenshotWhat] };
    full();
  });
  for (const c of [how, transparent, format]) c.addEventListener('change', show);
  // (Each field taken as it's committed: left, or Enter; and any not yet, as Save is pressed.)
  const typed: [HTMLInputElement, (f: ShotFields, v: number) => ShotFields, keyof ShotFields][] = [
    [border, withBorder, 'border'], [width, withWidth, 'width'], [height, withHeight, 'height'],
    [aspect, withAspect, 'aspect']];
  const commit = (input: HTMLInputElement) => {
    const [, apply, key] = typed.find(([i]) => i === input)!;
    if (input.value === String(f[key])) return;
    if (input === border) borderChosen = true;
    f = apply(f, input.value.trim() === '' ? NaN : Number(input.value));
    show();
  };
  for (const [input] of typed) input.addEventListener('change', () => commit(input));
  show();
  const r = await showDialog({ key: 'screenshot', title: 'Screenshot', body: [], content: grid,
    buttons: [{ label: 'Save...', value: 'save', primary: true }, { label: 'Cancel', value: 'cancel' },
      { label: 'Full size', value: 'full', action: full }] });
  if (r.button !== 'save') return undefined;
  for (const [input] of typed) commit(input);
  const choice: ScreenshotChoice = { format: format.value as ImageFormat, what: what.value as ScreenshotWhat,
    how: how.value as ScreenshotHow, width: f.width, height: f.height, transparent: transparent.checked,
    border: f.border, background: colour.value };
  last = { format: choice.format, what: choice.what, how: choice.how, transparent: choice.transparent,
    ...(borderChosen ? { border: choice.border } : {}), ...(colourChosen ? { background: choice.background } : {}) };
  return choice;
}
