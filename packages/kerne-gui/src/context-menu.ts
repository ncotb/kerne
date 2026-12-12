// A context menu (right-clicking a tree node for actions on it): a list of buttons at a point of the page, some in
// groups that open and close in place (closed at first), closed by choosing one, its x (top left: on a phone, with the
// tree over the view, nowhere else to press is obvious), a press elsewhere, scrolling elsewhere or the window losing
// focus; not by Escape, which desktop browsers take to leave fullscreen (a habit of pressing it here would throw users
// out of fullscreen). A menu taller than the window scrolls (its top row, the x and the header, kept at the top). One
// at a time; dragged by its top row (dialog.ts's draggable); styled in index.html (.cv-menu).

import { draggable } from './dialog.ts';

export interface MenuItem {
  label: string;
  /** What it does, as a key (`data-action`): what tests and automation find it by, whatever its label says. */
  key: string;
  /** A line above it, starting a group. */
  divider?: boolean;
  /** Shown greyed, not chosen (what it would do is done already). */
  disabled?: boolean;
  action: () => void;
}

/** Items in a group of their own, behind a button that opens and closes it in place (closed at first). */
export interface MenuGroup {
  label: string;
  /** Its button's key (`data-action`). */
  key: string;
  divider?: boolean;
  items: readonly MenuItem[];
}

export type MenuEntry = MenuItem | MenuGroup;

/** How long a finger stays down, unmoved, to open a context menu (a tree row's, the view's), in ms. */
export const LONG_PRESS_MS = 550;

let open: { close(): void } | undefined;

/**
 * Shows a menu at a point (client pixels), kept inside the window; closes any other first. `header`: a row above the
 * items saying what it's for (the view's menu: what was clicked), not an item.
 */
export function showMenu(x: number, y: number, items: readonly MenuEntry[], header?: HTMLElement): void {
  open?.close();
  const menu = document.createElement('div');
  menu.className = 'cv-menu';
  menu.setAttribute('role', 'menu');
  const close = () => {
    menu.remove();
    removeEventListener('pointerdown', outside, true);
    removeEventListener('blur', close);
    removeEventListener('wheel', outside, true);
    removeEventListener('resize', close);
    if (open === handle) open = undefined;
  };
  const handle = { close };
  // (The wheel too: a wheel over the menu scrolls it.)
  const outside = (e: Event) => { if (!menu.contains(e.target as Node)) close(); };
  // The top row: the x, then the header if any.
  const top = document.createElement('div');
  top.className = 'cv-menu-top';
  top.setAttribute('role', 'presentation');
  const x0 = Object.assign(document.createElement('button'), { type: 'button', className: 'close',
    title: 'Close the menu' });
  x0.dataset.action = 'close';
  x0.setAttribute('aria-label', 'Close the menu');
  x0.addEventListener('click', close);
  top.append(x0);
  if (header) {
    header.classList.add('cv-menu-header');
    header.setAttribute('role', 'presentation');
    top.append(header);
  }
  menu.append(top);
  // Dragged by its top row (not by its x): out of the way of what it's about, on a phone's small screen too.
  draggable(menu, top);
  const button = (item: MenuItem) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.textContent = item.label;
    b.dataset.action = item.key;
    if (item.divider) b.classList.add('divider');
    b.disabled = !!item.disabled;
    b.addEventListener('click', () => {
      close();
      item.action();
    });
    return b;
  };
  // (Kept inside the window, as it grows when a group opens.)
  const place = () => {
    const r = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(0, Math.min(x, innerWidth - r.width))}px`;
    menu.style.top = `${Math.max(0, Math.min(y, innerHeight - r.height))}px`;
  };
  for (const entry of items) {
    if (!('items' in entry)) {
      menu.append(button(entry));
      continue;
    }
    const g = document.createElement('button');
    g.type = 'button';
    g.className = 'group';
    g.setAttribute('role', 'menuitem');
    g.setAttribute('aria-expanded', 'false');
    g.textContent = entry.label;
    g.dataset.action = entry.key;
    if (entry.divider) g.classList.add('divider');
    const box = document.createElement('div');
    box.className = 'cv-menu-group';
    box.setAttribute('role', 'group');
    box.hidden = true;
    for (const item of entry.items) box.append(button(item));
    g.addEventListener('click', () => {
      box.hidden = !box.hidden;
      g.setAttribute('aria-expanded', String(!box.hidden));
      place();
    });
    menu.append(g, box);
  }
  // At most the window's height, scrolling past it (innerHeight, as the clamp below: CSS's vh can be taller on phones).
  menu.style.maxHeight = `${innerHeight}px`;
  document.body.append(menu);
  place();
  addEventListener('pointerdown', outside, true);
  addEventListener('blur', close);
  addEventListener('wheel', outside, true);
  addEventListener('resize', close);
  open = handle;
  menu.querySelector<HTMLButtonElement>('button[role=menuitem]:not(:disabled)')?.focus();
}

/** Whether a menu is shown. */
export const menuOpen = (): boolean => !!open;

/** Closes the menu shown, if any. */
export function closeMenu(): void {
  open?.close();
}
