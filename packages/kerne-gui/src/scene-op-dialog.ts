// The dialogs of the scene tree's actions that make operations (scene-ops.ts): a placement's numbers, with the
// component it goes under and a name where the action takes them; and a stretch.

import { GUI } from 'three/addons/libs/lil-gui.module.min.js';
import { showDialog } from './dialog.ts';
import type { PlacementChoice } from './scene-ops.ts';

/** What a placement's dialog is answered with. */
export interface PlacementAsked { at: PlacementChoice; under: string; name: string }

/**
 * Asks a placement (a position in mm, a turn's axis and degrees), starting from `start`; with `under`, the name of
 * the component it goes under too (empty: the root), and with `name` a name. Undefined if cancelled.
 */
export async function askPlacement(o: { key: string; title: string; start: PlacementChoice; under?: string;
  name?: string }): Promise<PlacementAsked | undefined> {
  const c = { ...o.start, under: o.under ?? '', name: o.name ?? '' };
  const gui = new GUI({ title: o.title, autoPlace: false });
  gui.domElement.classList.add('cv-settings');
  gui.$title.hidden = true;
  if (o.name !== undefined) gui.add(c, 'name').name('Name');
  if (o.under !== undefined) {
    gui.add(c, 'under').name('Under').domElement.title = 'The name of the component it goes under (as a1.3); '
      + 'empty: the root';
  }
  for (const k of ['x', 'y', 'z'] as const) gui.add(c, k).name(`${k.toUpperCase()} (mm)`);
  for (const k of ['axisX', 'axisY', 'axisZ'] as const) gui.add(c, k).name(`Turn axis ${k.slice(4)}`);
  gui.add(c, 'angle').name('Turn angle (degrees)');
  const box = document.createElement('div');
  box.className = 'cv-import-options';
  box.append(gui.domElement);
  const r = await showDialog({ key: o.key, title: o.title, body: [], content: box,
    buttons: [{ label: 'OK', value: 'ok', primary: true }, { label: 'Cancel', value: 'cancel' }] });
  gui.destroy();
  if (r.button !== 'ok') return undefined;
  const { under, name, ...at } = c;
  return { at, under, name };
}

/** What a stretch's dialog is answered with: a mirror's axis or a scale along each axis, and whether to switch. */
export interface StretchAsked { mirror?: 'x' | 'y' | 'z'; scale?: [number, number, number]; switch: boolean }

/**
 * Asks a stretch of a part (a copy of it is made): a mirror across an axis, or a scale along each; `switch`: whether
 * the placement it was asked on places the copy from then on. Undefined if cancelled.
 */
export async function askStretch(title: string): Promise<StretchAsked | undefined> {
  const c = { how: 'x', sx: 1, sy: 1, sz: 1, switch: true };
  const gui = new GUI({ title, autoPlace: false });
  gui.domElement.classList.add('cv-settings');
  gui.$title.hidden = true;
  const scales: { enable(on: boolean): unknown }[] = [];
  gui.add(c, 'how', { 'Mirror across X': 'x', 'Mirror across Y': 'y', 'Mirror across Z': 'z', Scale: 'scale' })
    .name('Stretch').onChange(() => { for (const k of scales) k.enable(c.how === 'scale'); });
  for (const k of ['sx', 'sy', 'sz'] as const) scales.push(gui.add(c, k).name(`Scale ${k[1]!.toUpperCase()}`));
  for (const k of scales) k.enable(false);
  gui.add(c, 'switch').name('This placement places the copy');
  const box = document.createElement('div');
  box.className = 'cv-import-options';
  box.append(gui.domElement);
  const r = await showDialog({ key: 'stretch', title, body: [], content: box,
    buttons: [{ label: 'OK', value: 'ok', primary: true }, { label: 'Cancel', value: 'cancel' }] });
  gui.destroy();
  if (r.button !== 'ok') return undefined;
  return c.how === 'scale' ? { scale: [c.sx, c.sy, c.sz], switch: c.switch }
    : { mirror: c.how as 'x' | 'y' | 'z', switch: c.switch };
}
