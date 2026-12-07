// What this browser remembers across reloads: the Settings dialog's values (ui.ts's settings controls) and nothing else
// that's a setting (docs/dev-notes.md). One localStorage key, JSON: each control's path within Settings (`Theme`,
// `B-Rep Meshing/Profile`) and its value, only for those the user set, in the dialog, away from their defaults, so a
// later build's defaults reach the rest. index.html's inline script reads it too, before the first paint (the theme,
// the background, the layout): keep the paths it reads in step with the controls' names.

export const SETTINGS_KEY = 'kerne-gui.settings';

export type Remembered = Record<string, unknown>;

/** What's remembered (nothing, if nothing is, or it can't be read or parsed). */
export function readSettings(): Remembered {
  try {
    const v = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Remembered : {};
  } catch {
    return {};
  }
}

/** Remembers these (none: forgets the key); without storage, nothing is. */
export function writeSettings(s: Remembered): void {
  try {
    if (Object.keys(s).length) localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
    else localStorage.removeItem(SETTINGS_KEY);
  } catch { /* not remembered */ }
}

/**
 * What to remember after the user changed the control at `changed`: its value, and every value remembered before that
 * the change moved (a side effect: Device's profile and edge lines, Profile's deflections, a reset button's), each
 * forgotten where it's back at its default. Values that differ from their defaults for another reason (the address's,
 * a replay's) and weren't remembered stay so.
 */
export function remembered(before: Remembered, now: ReadonlyMap<string, unknown>,
  defaults: ReadonlyMap<string, unknown>, changed?: string): Remembered {
  const out: Remembered = {};
  for (const [path, value] of now) {
    if (path !== changed && !(path in before)) continue;
    if (!same(value, defaults.get(path))) out[path] = value;
  }
  // (Paths no control has now: kept, as a build that has the control again reads them.)
  for (const [path, value] of Object.entries(before)) if (!now.has(path)) out[path] = value;
  return out;
}

const same = (a: unknown, b: unknown) => a === b || (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a)
  && Number.isNaN(b));

/** What a control takes: its default's type, and its choices, its range, or a colour (`#rrggbb`). */
export interface Takes {
  default: unknown;
  options?: readonly unknown[];
  min?: number;
  max?: number;
  color?: boolean;
}

/** Whether a remembered value fits its control (else its default stays: a malformed or stale entry). */
export function fits(value: unknown, c: Takes): boolean {
  if (typeof value !== typeof c.default || value === null) return false;
  if (c.options) return c.options.includes(value);
  if (typeof value === 'number') {
    return Number.isFinite(value) && (c.min === undefined || value >= c.min) && (c.max === undefined || value <= c.max);
  }
  if (c.color) return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
  return true;
}
