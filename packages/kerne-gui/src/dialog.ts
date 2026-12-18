// Modal dialogs (docs/dev-notes.md): the native <dialog> shown with showModal(), so the page behind is inert, one at a
// time, removed when closed: by a button or its x, never Escape (desktop browsers leave fullscreen on Escape, so a
// habit of pressing it to close dialogs would throw users out of fullscreen: `closedby="none"`, and the cancel event
// refused where that isn't known). A message with buttons, and a URL to type or paste, and About (about.ts), or
// controls of the caller's own. Dragged by the title (to see what's under it), kept with its title in the window.
// Styled in index.html (.cv-dialog).

import { coarse } from './input-modes.ts';

/**
 * The modals open, the latest last, each with what the browser's Back does to it (back.ts): the x, else a Cancel,
 * Close or OK button pressed, asking first where what was typed would be lost; a busy one kept.
 */
const openModals: { dialog: HTMLDialogElement; back: () => Promise<void> }[] = [];

/** Back on the latest modal, if one is open (back.ts); false if none is. */
export async function backOnModal(): Promise<boolean> {
  const top = openModals.at(-1);
  if (!top) return false;
  await top.back();
  return true;
}

export interface DialogButton {
  label: string;
  /** What the dialog resolves to when it's pressed. */
  value: string;
  /** The default (Enter), drawn as such. */
  primary?: boolean;
  /** Done when it's pressed, the dialog left open (Copy IDs: problems.ts). */
  action?: (button: HTMLButtonElement) => void;
  disabled?: boolean;
}

export interface DialogOptions {
  title: string;
  /** Which dialog it is, as a key (`data-key`): what tests and automation find it by, whatever its title says. */
  key: string;
  /**
   * Paragraphs: text, rows ([label, value], or more cells) shown as a table (file names, sizes, hashes: monospace; a
   * value's lines kept), or text with links (`{ text, href }` pieces, opened in a new tab; `{ text, action }` done on a
   * click, the dialog left open), or elements of the caller's own.
   */
  body: (string | HTMLElement | string[][] | { text: string; href?: string; action?: () => void; key?: string }[])[];
  /** None: no row of buttons (then give it `closeButton`: Escape doesn't close it). */
  buttons: DialogButton[];
  /** An x at the title's right that closes it (resolving with the button `close`). */
  closeButton?: boolean;
  /** Drawn as an error. */
  error?: boolean;
  /** Controls of the caller's own, after the body. */
  content?: HTMLElement;
  /** A text field (its value is what `showDialog` resolves to with, as `input`), for `askUrl`. */
  input?: { label: string; value?: string; placeholder?: string;
    /** Several lines (a textarea: pasted lines kept; ctrl/cmd-Enter presses the primary button), for Select by ID. */
    lines?: number;
    /**
     * Right under the title, which names it (its label then only for screen readers): kept in sight on a phone, whose
     * keyboard covers the dialog's lower part.
     */
    top?: boolean;
    /** Not focused when the dialog opens (the primary button is): a phone's keyboard comes up only when it's tapped. */
    noFocus?: boolean };
}

export interface DialogResult {
  /** The button pressed (`close` for the x), or undefined when closed otherwise (by the page). */
  button?: string;
  input?: string;
}

/** Shows a modal dialog; resolves when it closes. */
export function showDialog(o: DialogOptions): Promise<DialogResult> {
  const dialog = document.createElement('dialog');
  dialog.className = `cv-dialog${o.error ? ' error' : ''}`;
  dialog.dataset.key = o.key;
  dialog.setAttribute('closedby', 'none');
  dialog.addEventListener('cancel', (e) => e.preventDefault());
  const form = document.createElement('form');
  form.method = 'dialog';
  const title = document.createElement('h2');
  title.className = 'drag';
  if (o.closeButton) {
    const text = document.createElement('span');
    text.textContent = o.title;
    const close = Object.assign(document.createElement('button'), { value: 'close', textContent: '\u00D7',
      className: 'close' });
    close.setAttribute('aria-label', 'Close');
    title.append(text, close);
  } else title.textContent = o.title;
  form.append(title);
  draggable(dialog, title);
  let field: HTMLInputElement | HTMLTextAreaElement | undefined;
  const fieldLabel = o.input && document.createElement('label');
  if (o.input?.top) form.append(fieldLabel!);
  for (const part of o.body) {
    if (part instanceof HTMLElement) {
      form.append(part);
      continue;
    }
    if (typeof part === 'string') {
      const p = document.createElement('p');
      p.textContent = part;
      form.append(p);
      continue;
    }
    if (part.length && !Array.isArray(part[0])) {
      const p = document.createElement('p');
      for (const piece of part as { text: string; href?: string; action?: () => void; key?: string }[]) {
        if (!piece.href && !piece.action) {
          p.append(piece.text);
          continue;
        }
        const a = document.createElement('a');
        a.textContent = piece.text;
        // (A link's key, what tests and automation find it by: `data-action`.)
        if (piece.key) a.dataset.action = piece.key;
        if (piece.action) {
          const action = piece.action;
          a.href = '#';
          a.addEventListener('click', (e) => {
            e.preventDefault();
            action();
          });
        } else {
          a.href = piece.href!;
          a.target = '_blank';
          a.rel = 'noopener';
        }
        p.append(a);
      }
      form.append(p);
      continue;
    }
    // (In a box that scrolls, for long lists: problems.ts.)
    const box = document.createElement('div');
    box.className = 'table';
    const table = document.createElement('table');
    for (const cells of part as string[][]) {
      const row = table.insertRow();
      for (const c of cells) row.insertCell().textContent = c;
    }
    box.append(table);
    form.append(box);
  }
  if (o.content) form.append(o.content);
  if (o.input) {
    const label = fieldLabel!;
    if (!o.input.top) label.textContent = o.input.label;
    if (o.input.lines) {
      const area = document.createElement('textarea');
      area.rows = o.input.lines;
      area.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          form.requestSubmit(buttons.querySelector<HTMLButtonElement>('button.primary'));
        }
      });
      field = area;
    } else {
      const input = document.createElement('input');
      input.type = 'text';
      field = input;
    }
    field.value = o.input.value ?? '';
    field.placeholder = o.input.placeholder ?? '';
    field.spellcheck = false;
    field.autocomplete = 'off';
    if (o.input.top) field.setAttribute('aria-label', o.input.label);
    label.append(field);
    if (!o.input.top) form.append(label);
  }
  const buttons = document.createElement('div');
  buttons.className = 'buttons';
  // The primary button first in the markup, so Enter in the field presses it; drawn last (row-reverse).
  for (const b of [...o.buttons].sort((x, y) => Number(!!y.primary) - Number(!!x.primary))) {
    const button = document.createElement('button');
    button.value = b.value;
    button.textContent = b.label;
    button.disabled = !!b.disabled;
    if (b.action) {
      const action = b.action;
      button.type = 'button';
      button.addEventListener('click', () => action(button));
    }
    if (b.primary) button.className = 'primary';
    buttons.append(button);
  }
  if (o.buttons.length) form.append(buttons);
  dialog.append(form);
  document.body.append(dialog);
  // Typed into (not filled by the page: a demo chosen): Back asks before losing it.
  let typed = false;
  field?.addEventListener('input', () => { typed = true; });
  const entry = { dialog, back: async () => {
    const dismiss = form.querySelector<HTMLButtonElement>('h2 button.close') ?? [...buttons.children]
      .find((b): b is HTMLButtonElement => ['cancel', 'close', 'ok'].includes((b as HTMLButtonElement).value) &&
        !(b as HTMLButtonElement).disabled);
    if (!dismiss) return;
    if (typed && field?.value.trim() && (await showDialog({ title: 'Discard what you typed?', key: 'discardTyped',
      body: ['Going back closes the dialog, and what you typed goes with it.'],
      buttons: [{ label: 'Discard', value: 'discard', primary: true }, { label: 'Keep', value: 'cancel' }] }))
      .button !== 'discard') return;
    if (dialog.open) dismiss.click();
  } };
  openModals.push(entry);
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      openModals.splice(openModals.indexOf(entry), 1);
      dialog.remove();
      resolve({ ...(dialog.returnValue ? { button: dialog.returnValue } : {}),
        ...(field ? { input: field.value.trim() } : {}) });
    });
    // The content's first control isn't focused where it's a <select> (iOS opens its picker whenever it's focused, and
    // an iPad with a keyboard isn't coarse: Settings' first pulldown popped its list open), nor on a touch screen at
    // all: the dialog itself takes the focus.
    const control = o.content?.querySelector<HTMLElement>('select, input');
    const own = control && (coarse() || control.tagName === 'SELECT') && !(o.input && !o.input.noFocus);
    // (With the field's noFocus, no field of the content's either, such as the demo picker's filter: the main button,
    // so a phone's keyboard comes up only when one is tapped.)
    const primary = buttons.querySelector<HTMLButtonElement>('button.primary');
    const first: HTMLElement | null = own ? dialog : o.input?.noFocus ? primary : field ?? control ?? primary;
    if (own) dialog.tabIndex = -1;
    // (Marked autofocus, so showModal focuses it rather than the first field: focusing that first would bring up a
    // phone's keyboard or picker even if focus moved on at once.)
    if (first) first.autofocus = true;
    dialog.showModal();
    first?.focus({ preventScroll: true });
  });
}

/**
 * Lets a dialog be moved by dragging its handle (a mouse, a pen or a finger), by a translation from where the browser
 * centres it, the handle kept in the window.
 */
export function draggable(dialog: HTMLElement, handle: HTMLElement): void {
  let at = { x: 0, y: 0 };
  let drag: { id: number; x: number; y: number; from: { x: number; y: number } } | undefined;
  const place = (x: number, y: number) => {
    at = { x, y };
    dialog.style.translate = `${x}px ${y}px`;
  };
  handle.addEventListener('pointerdown', (e) => {
    // (Not by a button in it: a close button.)
    if (e.button > 0 || (e.target as HTMLElement).closest('button')) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, from: at };
    try {
      handle.setPointerCapture(e.pointerId);
    } catch {
      // (A pointer the browser doesn't know as active: dragged while it stays over the handle.)
    }
    e.preventDefault();
  });
  handle.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const x = drag.from.x + e.clientX - drag.x, y = drag.from.y + e.clientY - drag.y;
    place(x, y);
    // (The handle kept in the window: at least 40 pixels of it across, all of it down.)
    const r = handle.getBoundingClientRect();
    const dx = Math.min(0, innerWidth - 40 - r.left) + Math.max(0, 40 - r.right);
    const dy = Math.min(0, innerHeight - r.bottom) + Math.max(0, -r.top);
    if (dx || dy) place(x + dx, y + dy);
  });
  const end = (e: PointerEvent) => { if (drag?.id === e.pointerId) drag = undefined; };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
}

/**
 * A modal that blocks the page until it's closed by the caller: a title and a line, as while
 * exporting (the page's meshes lent to the model worker meanwhile: viewer.ts). Returns its close, whose `tell` changes
 * the line (an export's progress).
 */
export function showBusy(key: string, title: string, text: string): (() => void) & { tell(text: string): void } {
  const dialog = document.createElement('dialog');
  dialog.className = 'cv-dialog';
  dialog.dataset.key = key;
  dialog.setAttribute('closedby', 'none');
  const h = document.createElement('h2');
  h.textContent = title;
  const p = document.createElement('p');
  p.textContent = text;
  dialog.append(h, p);
  dialog.addEventListener('cancel', (e) => e.preventDefault());
  document.body.append(dialog);
  // (Back leaves it: it ends with its work.)
  const entry = { dialog, back: async () => {} };
  openModals.push(entry);
  dialog.addEventListener('close', () => openModals.splice(openModals.indexOf(entry), 1));
  dialog.showModal();
  return Object.assign(() => {
    dialog.close();
    dialog.remove();
  }, { tell: (t: string) => { p.textContent = t; } });
}

/** Asks for a URL to load (typed or pasted); undefined if cancelled or left empty. */
export async function askUrl(o: { title?: string; body?: DialogOptions['body']; value?: string;
  /** Below the field: demo.ts's picker, which fills it. */
  content?: HTMLElement;
  /**
   * An optional Sub-tree field (a tree path: the node to load alone) under the URL's, starting with `value`; what it
   * holds when the dialog is answered goes to `set` (trimmed; '' for none).
   */
  subtree?: { value: string; set: (path: string) => void } } = {}): Promise<string | undefined> {
  let sub: HTMLInputElement | undefined;
  const body = [...o.body ?? []];
  if (o.subtree) {
    const label = document.createElement('label');
    label.textContent = 'Sub-tree (optional) ';
    sub = document.createElement('input');
    sub.type = 'text';
    sub.dataset.key = 'subtree';
    sub.value = o.subtree.value;
    sub.placeholder = 'a tree path (Copy Tree Path): only that node and what\'s beneath it';
    sub.spellcheck = false;
    sub.autocomplete = 'off';
    label.append(sub);
    body.push(label);
  }
  const r = await showDialog({ key: 'url', title: o.title ?? 'Load Demo or URL', body,
    ...(o.content ? { content: o.content } : {}),
    // (At the top, unfocused: on a phone it stays above the keyboard, which comes up only when it's tapped, as most
    // will choose a demo model instead.)
    input: { label: 'URL', value: o.value, placeholder: 'https://..., or a path within the content root', top: true,
      noFocus: true },
    buttons: [{ label: 'Load', value: 'load', primary: true }, { label: 'Cancel', value: 'cancel' }] });
  if (sub) o.subtree!.set(sub.value.trim());
  return r.button === 'load' && r.input ? r.input : undefined;
}
