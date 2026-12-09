// Stable keys for lil-gui's controls and folders, which recordings, the settings remembered, replay and the browser
// check find them by: a control's the first name it's given after it's added (its property's where it's given
// none), a folder's its title when added; neither changes when the label does (Reveal selected showing Exit reveal),
// so a label can be reworded, or translated, without breaking any of them. A label reworded on purpose keeps its old
// key by giving it (`keyed`); the browser check `control keys` pins the whole list, so a change to a key is seen.
// Installed once, before any control is made (ui.ts).

import { Controller, GUI } from 'three/addons/libs/lil-gui.module.min.js';

/** A control or folder with its key. */
export interface Keyed { key?: string }

const added = new WeakSet<object>();
let installed = false;

/** Makes each control and folder made from now on keep its key (as the file's comment says). */
export function installControlKeys(): void {
  if (installed) return;
  installed = true;
  const proto = Controller.prototype as unknown as { name(t: string): unknown } & Keyed;
  const name = proto.name;
  proto.name = function (this: Controller & Keyed, t: string) {
    // (The constructor names it its property first: the key is taken at the first name after `add`.)
    if (added.has(this)) {
      added.delete(this);
      this.key = t;
    }
    return name.call(this, t);
  };
  const gui = GUI.prototype as unknown as Record<'add' | 'addColor' | 'addFolder', (...a: unknown[]) => unknown>;
  for (const m of ['add', 'addColor'] as const) {
    const made = gui[m];
    gui[m] = function (this: GUI, ...a: unknown[]) {
      const c = made.apply(this, a) as Controller & Keyed;
      c.key = c._name;
      added.add(c);
      return c;
    };
  }
  const folder = gui.addFolder;
  gui.addFolder = function (this: GUI, ...a: unknown[]) {
    const f = folder.apply(this, a) as GUI & Keyed;
    f.key = f._title;
    return f;
  };
}

/** `c` given the key `key` (a label reworded on purpose keeping its old one). */
export function keyed<T extends object>(c: T, key: string): T {
  (c as Keyed).key = key;
  added.delete(c);
  return c;
}

/** A control's or folder's key: its own, else its label (one made before the keys were installed). */
export const keyOf = (c: { key?: string; _name?: string; _title?: string }): string => c.key ?? c._name ?? c._title
  ?? '';

/** A folder as a path needs it. */
type Up = { _title: string; key?: string; parent?: unknown; domElement?: HTMLElement };

/**
 * A control's or folder's path: its folders' keys below the top, then its own (`View/Section/Cut along X`); a
 * setting's from `Settings` (ui.ts's own lil-gui: `Settings/B-Rep Meshing/Profile`). Keys, not labels: a label can
 * change, the path can't. What recordings, replay and the browser check name controls by.
 */
export function controlPath(c: { key?: string; _name?: string; _title?: string; parent?: unknown }): string {
  const names = [keyOf(c)];
  for (let p = c.parent as Up | undefined; p; p = p.parent as Up | undefined) {
    if (p.parent || p.domElement?.classList.contains('cv-settings')) names.unshift(keyOf(p));
  }
  return names.join('/');
}
