// The viewer's theme: Settings' Theme, Auto (the default: the system's, as it changes), Light or Dark. The page's
// colours are CSS variables (index.html) chosen by the root's data-theme, set before the first paint by index.html's
// inline script from what this browser remembers (settings-store.ts; the same rule as resolveTheme); the 3D view's
// background is the Viewer's: the theme's, or a colour of the user's own (Settings' Appearances' Custom background).

export type Theme = 'dark' | 'light';
export type ThemeChoice = 'auto' | Theme;

const SYSTEM_LIGHT = '(prefers-color-scheme: light)';

/** The 3D view's background (index.html's --view-bg, which shows before the first frame). */
export const VIEW_BACKGROUNDS: Readonly<Record<Theme, number>> = { dark: 0x404040, light: 0xffffff };
/** The browser's toolbar colour (the panels'). */
const BARS: Readonly<Record<Theme, string>> = { dark: '#1f1f1f', light: '#f4f4f4' };

/** The theme for a choice: auto is the system's, dark unless the system prefers light. */
export function resolveTheme(choice: ThemeChoice, systemLight: boolean): Theme {
  return choice === 'auto' ? (systemLight ? 'light' : 'dark') : choice;
}

/** The theme auto is now (the system's). */
export const systemTheme = (): Theme => resolveTheme('auto', matchMedia(SYSTEM_LIGHT).matches);

/** Sets the page's theme for a choice, and says which theme that is. */
export function applyTheme(choice: ThemeChoice): Theme {
  const theme = resolveTheme(choice, matchMedia(SYSTEM_LIGHT).matches);
  const root = document.documentElement;
  if (theme === 'light') root.dataset.theme = 'light';
  else delete root.dataset.theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', BARS[theme]);
  return theme;
}

const HEX = /^#[0-9a-f]{6}$/i;

/** The view's own background: whether it's used (else the theme's), and its colour, `#rrggbb`. */
export interface CustomBackground { on: boolean; color: string }

/**
 * Applies the custom background to the page (index.html's --view-bg, which shows before the first frame; the inline
 * script sets it so too).
 */
export function applyCustomBackground(b: CustomBackground): void {
  const style = document.documentElement.style;
  if (b.on && HEX.test(b.color)) style.setProperty('--view-bg', b.color);
  else style.removeProperty('--view-bg');
}

/** A colour as `#rrggbb`. */
export const hexColour = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

/** The lists listened to, kept: a MediaQueryList nothing refers to can be collected, its listeners with it. */
const listened: MediaQueryList[] = [];

/** Calls back when the system's preference changes (for auto). */
export function onSystemTheme(f: () => void): void {
  const q = matchMedia(SYSTEM_LIGHT);
  listened.push(q);
  q.addEventListener('change', f);
}
