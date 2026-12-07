// Where a finger touched the view, shown for a moment (TAP_MARK_MS): a dot TAP_MARK_PX across that shrinks away
// (Settings' Tap marks and Tap mark ms: Viewer.tapMarks, tapMarkMs; Touch behaviours: input-modes.ts), so the user sees
// where it landed (small targets such as the view cube's faces), coloured by what the touch was taken as (index.html's
// .cv-tap-mark, colours apart from the gnomon's red, green and blue axes, its yellow highlight and its grey cube): a
// tap (magenta); a tap that slipped, moved too far to be one and too little to be a drag (cyan; not a pick); held, a
// long press (orange; the menu). Over the page, ignoring the pointer.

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
 * The settings' defaults (Settings, remembered as the rest are: settings-store.ts): marks shown; waiting for a double
 * on, but in pages for checks (?check), whose checks pick and look at once.
 */
export function tapDefaults(search: string, limitMs = 400): TapSettings {
  return { marks: true, markMs: TAP_MARK_MS, wait: !new URLSearchParams(search).has('check'), limitMs };
}
