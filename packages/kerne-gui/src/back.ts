// The browser's Back (a phone's back button or gesture too) inside the page (docs/dev-notes.md): a guard entry pushed
// onto the history at the user's first press or key (Chrome skips entries a page pushes before any, so Back would
// pass them), so Back lands on the entry under it, here, instead of leaving. There Back closes the latest modal
// (dialog.ts's backOnModal: its x, Cancel, Close or OK, asking first where what was typed would be lost), else the
// context menu, else asks whether to leave (`askLeave`, while `confirm` says so); the guard pushed again unless
// leaving. Closing the tab or reloading with a model open asks too (the browser's own prompt: beforeunload, which iOS
// Safari mostly ignores). The address the page keeps (setAddress) is the guard's, so pushing it again keeps it.

import { closeMenu, menuOpen } from './context-menu.ts';
import { backOnModal } from './dialog.ts';

export interface BackOptions {
  /** Whether Back with nothing open, and closing or reloading the page with a model, ask first (read each time). */
  confirm: () => boolean;
  /** Whether a model is open: closing or reloading asks only then. */
  hasModel: () => boolean;
  /** Asks whether to leave; true to leave. */
  askLeave: () => Promise<boolean>;
}

/** The guard entry's state, telling it from the page's own entry. */
const GUARD = { kerneBack: 1 };

let armed = false;
let leaving = false;
/** While Back is being handled: a press then (Leave in the dialog) mustn't push the guard back first. */
let handling = false;
let address: string | undefined;
/**
 * The dev server is about to reload the page (after a change) or has gone (it reloads it when it's back): closing isn't
 * asked about then, or Chrome brings the tab to the front for the prompt at each change while working elsewhere.
 */
let devReload = false;
import.meta.hot?.on('vite:beforeFullReload', () => { devReload = true; });
import.meta.hot?.on('vite:ws:disconnect', () => { devReload = true; });

/** The page's address now (replaceState on the entry it's on: the guard's once armed), kept for the guard. */
export function setAddress(url: string): void {
  address = url;
  history.replaceState(history.state, '', url);
}

/** Reloads the page as asked for (About's Reload): not asked about. */
export function reloadPage(): void {
  leaving = true;
  location.reload();
}

/** Installs the guard (once per page). */
export function installBack(o: BackOptions): void {
  const arm = () => {
    if (armed || leaving || handling) return;
    armed = true;
    history.pushState(GUARD, '', address ?? location.href);
  };
  for (const type of ['pointerdown', 'keydown'] as const) addEventListener(type, arm, { capture: true });
  // (Where there's no page before this one, Back goes nowhere: the guard back after a moment.)
  const leave = () => {
    leaving = true;
    history.back();
    setTimeout(() => { leaving = false; }, 1000);
  };
  addEventListener('popstate', (e) => {
    // (Forward onto the guard again: armed as it was.)
    if ((e.state as typeof GUARD | null)?.kerneBack) {
      armed = true;
      return;
    }
    if (!armed || leaving) return;
    armed = false;
    handling = true;
    void (async () => {
      const stay = await backOnModal() || (menuOpen() && (closeMenu(), true)) ||
        (o.confirm() && !await o.askLeave());
      handling = false;
      if (stay) arm();
      else leave();
    })();
  });
  addEventListener('beforeunload', (e) => {
    if (leaving || devReload || !o.confirm() || !o.hasModel()) return;
    e.preventDefault();
    e.returnValue = '';
  });
}
