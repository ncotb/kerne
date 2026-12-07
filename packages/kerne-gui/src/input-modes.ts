// How the page adapts to the screen and its input, each detected (Auto) or set in Settings (docs/dev-notes.md):
// Layout, narrow (a phone's: the tree over the view, the controls closed at first) or wide; Touch behaviours, the
// adaptations to a finger (tap marks, a double tap's wider tolerance, the gnomon's larger targets, the tree's larger
// tab without its resize strip, dialogs that don't focus a field); Shortcut hints, the keys after the controls' names.
// Each a class on the root, which index.html's styles follow (`cv-narrow`, `cv-coarse`, `cv-hints`), set before the
// first paint by its inline script from the remembered settings (the same rules: keep them in step), then here.
// What stays each event's own whatever these say: a finger's long press opening the menu, a mouse's hover.

export type Layout = 'auto' | 'narrow' | 'wide';
export type Switch = 'auto' | 'on' | 'off';

export const NARROW_QUERY = '(max-width: 700px)';
const COARSE_QUERY = '(pointer: coarse)';
const FINE_QUERY = '(any-pointer: fine)';

/** The choices (Settings' Layout, Touch behaviours, Shortcut hints). */
export const modes: { layout: Layout; touch: Switch; hints: Switch } = { layout: 'auto', touch: 'auto', hints: 'auto' };

const media = (q: string) => typeof matchMedia === 'function' && matchMedia(q).matches;
const root = () => document.documentElement;

/** The narrow layout: chosen, or (auto) a window at most 700 CSS pixels wide. */
export function isNarrow(): boolean {
  return modes.layout === 'auto' ? media(NARROW_QUERY) : modes.layout === 'narrow';
}

/** Whether an event's pointer gets a finger's adaptations: chosen, or (auto) whether it's a finger. */
export function touchUi(pointerType: string): boolean {
  return modes.touch === 'auto' ? pointerType === 'touch' : modes.touch === 'on';
}

/** Whether the page gets a finger's adaptations: chosen, or (auto) whether the primary pointer is coarse. */
export function coarse(): boolean {
  return modes.touch === 'auto' ? media(COARSE_QUERY) : modes.touch === 'on';
}

/**
 * Whether the controls show their keys: chosen, or (auto) where some pointer is fine (a mouse or trackpad) or a
 * physical keyboard has been seen (`cv-keyboard`: a tablet's keyboard isn't told to the page any other way).
 */
export function hintsShown(): boolean {
  return modes.hints === 'auto' ? media(FINE_QUERY) || root().classList.contains('cv-keyboard')
    : modes.hints === 'on';
}

/** The root's classes as the choices and the media say now. */
export function applyModes(): void {
  const r = root().classList;
  r.toggle('cv-narrow', isNarrow());
  r.toggle('cv-coarse', coarse());
  r.toggle('cv-hints', hintsShown());
}

/** The lists listened to, kept: a MediaQueryList nothing refers to can be collected, its listeners with it. */
const listened: MediaQueryList[] = [];

/** Keeps the classes as the media change (a window resized past 700 pixels, a mouse plugged in). */
export function followMedia(): void {
  for (const q of [NARROW_QUERY, COARSE_QUERY, FINE_QUERY]) {
    const list = matchMedia(q);
    listened.push(list);
    list.addEventListener('change', applyModes);
  }
}
