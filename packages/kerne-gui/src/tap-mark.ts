// Where a finger touched the view, shown for a moment (TAP_MARK_MS): a dot TAP_MARK_PX across that shrinks away (View's
// Tap marks and Tap mark ms: Viewer.tapMarks, tapMarkMs), so the user sees where it landed (small targets such as the
// view cube's faces), coloured by what the touch was taken as (index.html's .cv-tap-mark, colours apart from the
// gnomon's red, green and blue axes, its yellow highlight and its grey cube): a tap (magenta); a tap that slipped,
// moved too far to be one and too little to be a drag (cyan; not a pick); held, a long press (orange; the menu). Over
// the page, ignoring the pointer.

/** How long the mark shows by default, ms, and how wide it starts, CSS pixels (index.html's animation takes them). */
export const TAP_MARK_MS = 500;
export const TAP_MARK_PX = 5;

export type TapKind = 'tap' | 'moved' | 'held';

/** Shows the mark at a point (client pixels) for `ms`; removed when its animation ends, or after it should have. */
export function showTapMark(clientX: number, clientY: number, kind: TapKind = 'tap', ms = TAP_MARK_MS): HTMLElement {
  const mark = document.createElement('div');
  mark.className = `cv-tap-mark ${kind}`;
  mark.style.left = `${clientX}px`;
  mark.style.top = `${clientY}px`;
  mark.style.setProperty('--tap-mark-ms', `${ms}ms`);
  mark.style.setProperty('--tap-mark-px', `${TAP_MARK_PX}px`);
  document.body.append(mark);
  // (Also by a timer: a tab in the background runs no animations, so it'd never end.)
  const timer = setTimeout(() => mark.remove(), ms + 500);
  mark.addEventListener('animationend', () => {
    clearTimeout(timer);
    mark.remove();
  });
  return mark;
}

/** Taps' settings: marks shown and for how long; picks waiting for a double's second, and its limit (ms). */
export interface TapSettings {
  marks: boolean;
  markMs: number;
  wait: boolean;
  limitMs: number;
}

/** The sliders' ranges, ms. */
export const TAP_MARK_RANGE = [100, 3000] as const;
export const DOUBLE_TAP_RANGE = [150, 1000] as const;

/**
 * The settings as remembered in this browser (`stored`, JSON; any part missing, malformed or out of range its
 * default); waiting for a double on by default but in pages for checks (?check), whose checks pick and look at once.
 */
export function tapSettings(stored: string | null, search: string, limitMs = 400): TapSettings {
  let s: Partial<Record<keyof TapSettings, unknown>> = {};
  try {
    const v = JSON.parse(stored ?? '{}') as unknown;
    if (v && typeof v === 'object' && !Array.isArray(v)) s = v as typeof s;
  } catch { /* the defaults */ }
  const ms = (x: unknown, [lo, hi]: readonly [number, number], d: number) => typeof x === 'number' &&
    Number.isFinite(x) && x >= lo && x <= hi ? x : d;
  return { marks: typeof s.marks === 'boolean' ? s.marks : true, markMs: ms(s.markMs, TAP_MARK_RANGE, TAP_MARK_MS),
    wait: typeof s.wait === 'boolean' ? s.wait : !new URLSearchParams(search).has('check'),
    limitMs: ms(s.limitMs, DOUBLE_TAP_RANGE, limitMs) };
}
