// The optree pane, above the scene tree in the tree panel: a row per node of the session's optree with what became
// of it in the last run (optree-rows.ts), the rollback bar a row among them. A click selects (ctrl or cmd adds,
// shift a range); a group's triangle folds it; a row's context menu (right-click, or a long press) has the actions;
// a row dragged moves its node, the bar's row the bar: dropped in a gap between rows it goes there, on a group's
// row to the group's end. Every action is an edit the binding sends (refused ones said there). Styled in index.html
// (.optree-*).

import type { Outcome } from '@ncotb/kerne-optree';
import type { Optree, Problem } from '@ncotb/kerne-optree/text';
import type { TreeEdit, TreePlace } from '@ncotb/kerne-session';
import { LONG_PRESS_MS, type MenuEntry, showMenu } from './context-menu.ts';
import { allSuppressed, barEdit, gapPlace, intoPlace, linesOf, moveEdit, movesEdit, optreeRows, topmost,
  type OptreeRow } from './optree-rows.ts';

/** What the pane works with. */
export interface OptreeBinding {
  /** The session's optree, as it is. */
  tree(): Optree;
  /** The last run's outcomes, where they are this tree's run's. */
  outcomes(): readonly Outcome[] | undefined;
  /** Edits made (sent to the session); false where they can't be, said by the binding. */
  edit(edits: TreeEdit[]): boolean;
  /** A problem's words, for a failed row's tooltip. */
  words(problem: Problem): string;
  /** Edit... on an operation, Rename on a group, a name for a new group (undefined: cancelled). */
  editOperation(id: string): void;
  renameGroup(id: string, name: string): void;
  groupName(): Promise<string | undefined>;
  /** What was cut or copied last, as lines; and lines kept for a paste. */
  clip(): string;
  setClip(lines: string): void;
  /** The pane's own actions after Paste, shown in its menu where no row is asked (what a scene with nothing has). */
  own?(): MenuEntry[];
}

/** How far a pointer moves (px) before a press on a row is a drag of it. */
const DRAG_PX = 5;
/** A state's word in a row's tooltip. */
const STATE_WORDS: Readonly<Record<OptreeRow['state'], string>> = { ran: 'ran', failed: 'failed',
  suppressed: 'suppressed', rolledBack: 'below the rollback bar', unrun: 'not run yet' };

/** A drop's target: the gap above a row (rows' length: past the last), or a group's row (its end). */
type Drop = { gap: number } | { into: number };

/** The optree pane. */
export class OptreePanel {
  private readonly list: HTMLElement;
  private readonly mark: HTMLElement;
  private rows: OptreeRow[] = [];
  private readonly folded = new Set<string>();
  private selection: string[] = [];
  /** The row a shift-click's range starts from. */
  private anchor: string | undefined;
  private press: { row: number; x: number; y: number; dragging: boolean; menu?: ReturnType<typeof setTimeout>;
    drop?: Drop } | undefined;
  private readonly container: HTMLElement;
  private readonly binding: OptreeBinding;

  constructor(container: HTMLElement, binding: OptreeBinding) {
    this.container = container;
    this.binding = binding;
    container.classList.add('optree');
    this.list = document.createElement('div');
    this.list.className = 'optree-list';
    this.list.setAttribute('role', 'tree');
    this.mark = document.createElement('div');
    this.mark.className = 'optree-drop';
    this.mark.hidden = true;
    container.append(this.list, this.mark);
    container.addEventListener('pointerdown', this.down);
    container.addEventListener('pointermove', this.move);
    container.addEventListener('pointerup', this.up);
    container.addEventListener('pointercancel', this.cancel);
    container.addEventListener('contextmenu', this.context);
    container.addEventListener('dblclick', this.double);
    // (Focused by a press in it, so its keys are its own: the page's shortcuts don't see them.)
    container.tabIndex = -1;
    container.addEventListener('keydown', this.key);
    this.refresh();
  }

  /** The nodes selected, by id, as they were selected. */
  selected(): readonly string[] {
    return this.selection;
  }

  /** Selects nodes (those the tree has). */
  select(ids: readonly string[]): void {
    this.selection = [...ids];
    this.refresh();
  }

  /** The rows as they are shown (for tests and automation). */
  shown(): readonly OptreeRow[] {
    return this.rows;
  }

  /** Drawn again from the binding's tree and outcomes: after either changed. */
  refresh(): void {
    const tree = this.binding.tree();
    this.rows = optreeRows(tree, this.binding.outcomes(), this.folded);
    // (What the tree no longer has isn't selected; what a folded group holds isn't shown and stays selected.)
    const ids = new Set(optreeRows(tree, undefined).map((r) => r.id));
    this.selection = this.selection.filter((id) => ids.has(id));
    const selected = new Set(this.selection);
    const drawn = document.createDocumentFragment();
    this.rows.forEach((r, i) => drawn.append(this.draw(r, i, selected.has(r.id))));
    this.list.replaceChildren(drawn);
  }

  private draw(r: OptreeRow, index: number, selected: boolean): HTMLElement {
    const row = document.createElement('div');
    row.className = `optree-row ${r.kind} ${r.state}${selected && r.kind !== 'bar' ? ' selected' : ''}`;
    row.dataset.row = String(index);
    row.dataset.id = r.id;
    row.dataset.state = r.state;
    row.setAttribute('role', 'treeitem');
    row.style.paddingLeft = `${4 + r.depth * 14}px`;
    if (r.kind === 'bar') {
      row.title = r.implied ? 'The rollback bar: at the end, everything runs. Drag it up to leave operations out.'
        : 'The rollback bar: the operations below it are not run. Drag it to move it.';
      const line = document.createElement('span');
      line.className = 'optree-bar';
      row.append(line);
      return row;
    }
    const expander = document.createElement('span');
    expander.className = `tree-expander${r.kind === 'group' ? (r.folded ? ' closed' : ' open') : ''}`;
    const state = document.createElement('span');
    state.className = 'optree-state';
    const name = document.createElement('span');
    name.className = 'optree-name';
    name.textContent = r.kind === 'group' ? r.text : `${r.type} ${r.text}`;
    const id = document.createElement('span');
    id.className = 'optree-id';
    id.textContent = r.id;
    row.append(expander, state, name, id);
    row.title = `${r.id}: ${STATE_WORDS[r.state]}${r.problem ? ` (${this.binding.words(r.problem)})` : ''}`;
    return row;
  }

  /** The row an event is on: its index, or undefined. */
  private rowAt(e: Event): number | undefined {
    const el = (e.target as HTMLElement | null)?.closest<HTMLElement>('.optree-row');
    return el && this.list.contains(el) ? Number(el.dataset.row) : undefined;
  }

  private readonly down = (e: PointerEvent): void => {
    const row = this.rowAt(e);
    if (row === undefined || e.button !== 0) return;
    const r = this.rows[row]!;
    if (r.kind === 'group' && (e.target as HTMLElement).classList.contains('tree-expander')) {
      if (this.folded.has(r.id)) this.folded.delete(r.id);
      else this.folded.add(r.id);
      return this.refresh();
    }
    this.press = { row, x: e.clientX, y: e.clientY, dragging: false };
    this.container.focus({ preventScroll: true });
    if (e.pointerType === 'touch') {
      this.press.menu = setTimeout(() => {
        const p = this.press;
        this.cancel();
        if (p) this.menu(p.row, p.x, p.y);
      }, LONG_PRESS_MS);
    }
    if (r.kind !== 'bar') this.click(r.id, e);
  };

  /** A click's selection: the row alone, toggled with ctrl or cmd, a range from the last one with shift. */
  private click(id: string, e: PointerEvent): void {
    if (e.shiftKey && this.anchor !== undefined) {
      const ids = this.rows.filter((r) => r.kind !== 'bar').map((r) => r.id);
      const a = ids.indexOf(this.anchor), b = ids.indexOf(id);
      if (a >= 0 && b >= 0) this.selection = ids.slice(Math.min(a, b), Math.max(a, b) + 1);
    } else if (e.ctrlKey || e.metaKey) {
      this.selection = this.selection.includes(id) ? this.selection.filter((x) => x !== id)
        : [...this.selection, id];
      this.anchor = id;
    } else {
      // (A press on one of several selected keeps them, for their menu; released unmoved, it selects the one: up.)
      if (!this.selection.includes(id)) this.selection = [id];
      this.anchor = id;
    }
    const selected = new Set(this.selection);
    for (const el of this.list.children) el.classList.toggle('selected', selected.has((el as HTMLElement).dataset.id!));
  }

  private readonly move = (e: PointerEvent): void => {
    const p = this.press;
    if (!p) return;
    if (!p.dragging) {
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < DRAG_PX) return;
      p.dragging = true;
      clearTimeout(p.menu);
      this.container.setPointerCapture(e.pointerId);
      this.container.classList.add('dragging');
    }
    p.drop = this.dropAt(e.clientY, this.rows[p.row]!.kind === 'bar');
    this.showDrop(p.drop);
  };

  /** Where a drop at a height of the page goes: a group's row's middle its end (not for the bar), else a gap. */
  private dropAt(y: number, bar: boolean): Drop {
    const els = this.list.children;
    for (let i = 0; i < els.length; i++) {
      const box = els[i]!.getBoundingClientRect();
      if (y >= box.bottom) continue;
      const r = this.rows[i]!;
      if (!bar && r.kind === 'group' && y > box.top + box.height / 4 && y < box.bottom - box.height / 4) {
        return { into: i };
      }
      return { gap: y < box.top + box.height / 2 ? i : i + 1 };
    }
    return { gap: els.length };
  }

  private showDrop(d: Drop | undefined): void {
    for (const el of this.list.children) el.classList.remove('drop-into');
    this.mark.hidden = !d || 'into' in d;
    if (!d) return;
    if ('into' in d) return this.list.children[d.into]!.classList.add('drop-into');
    const at = this.list.children[Math.min(d.gap, this.list.children.length - 1)] as HTMLElement | undefined;
    if (!at) return;
    const depth = this.rows[d.gap]?.depth ?? 0;
    this.mark.style.top = `${at.offsetTop + (d.gap >= this.list.children.length ? at.offsetHeight : 0) - 1}px`;
    this.mark.style.left = `${4 + depth * 14}px`;
  }

  private readonly up = (e: PointerEvent): void => {
    const p = this.press;
    this.cancel();
    if (!p) return;
    const r = this.rows[p.row]!;
    if (!p.dragging) {
      // (Released unmoved on one of several selected, no key held: that one alone.)
      if (r.kind !== 'bar' && !e.shiftKey && !e.ctrlKey && !e.metaKey && this.selection.length > 1) this.select([r.id]);
      return;
    }
    if (!p.drop) return;
    const tree = this.binding.tree();
    const to: TreePlace = 'into' in p.drop ? intoPlace(this.rows[p.drop.into]!) : gapPlace(tree, this.rows, p.drop.gap);
    // (One of several selected dragged: all of them, together.)
    const edits = r.kind === 'bar' ? [barEdit(tree, to)]
      : this.selection.length > 1 && this.selection.includes(r.id) ? movesEdit(tree, this.selection, to)
        : [moveEdit(tree, r.id, to)];
    const made = edits.filter((e): e is TreeEdit => !!e);
    if (made.length) this.binding.edit(made);
  };

  private readonly cancel = (): void => {
    clearTimeout(this.press?.menu);
    this.press = undefined;
    this.container.classList.remove('dragging');
    this.showDrop(undefined);
  };

  private readonly context = (e: MouseEvent): void => {
    e.preventDefault();
    this.cancel();
    const row = this.rowAt(e);
    this.menu(row, e.clientX, e.clientY);
  };

  private readonly double = (e: MouseEvent): void => {
    const row = this.rowAt(e), r = row === undefined ? undefined : this.rows[row];
    if (!r || (e.target as HTMLElement).classList.contains('tree-expander')) return;
    if (r.kind === 'operation') this.binding.editOperation(r.id);
    else if (r.kind === 'group') this.binding.renameGroup(r.id, r.text);
  };

  /** The selection's actions by key: Delete or Backspace; ctrl or cmd with X, C, V (pasted after the last selected). */
  private readonly key = (e: KeyboardEvent): void => {
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    const action = !mod && (e.key === 'Delete' || e.key === 'Backspace') ? 'delete'
      : mod && k === 'x' ? 'cut' : mod && k === 'c' ? 'copy' : mod && k === 'v' ? 'paste' : undefined;
    if (!action) return;
    // (On the last row selected that is shown, as its menu would be; none: the pane's own, Paste alone.)
    const shown = this.rows.map((r, i) => (r.kind !== 'bar' && this.selection.includes(r.id) ? i : -1))
      .filter((i) => i >= 0);
    const item = this.menuItems(shown.at(-1)).find((i) => i.key === action);
    e.preventDefault();
    e.stopPropagation();
    if (item && 'action' in item && !item.disabled) item.action();
  };

  /** The actions on a row (and the selection it is of), or with no row the pane's own (Paste, the binding's). */
  menuItems(row: number | undefined): MenuEntry[] {
    const r = row === undefined ? undefined : this.rows[row];
    const tree = this.binding.tree();
    if (r && r.kind !== 'bar' && !this.selection.includes(r.id)) this.select([r.id]);
    const node = r && r.kind !== 'bar' ? r : undefined;
    const ids = node ? topmost(tree, this.selection) : [];
    const one = node && ids.length === 1 ? node : undefined;
    const off = allSuppressed(tree, ids);
    const copy = () => this.binding.setClip(linesOf(tree, ids));
    // (Pasted after the row it is asked on, in its group; with none, above the bar as every new operation.)
    const paste = () => this.binding.edit([{ op: 'insert', text: this.binding.clip(),
      ...(node ? { at: { index: node.index + 1, ...(node.parent !== undefined ? { parent: node.parent } : {}) } }
        : {}) }]);
    return [
      { label: 'Edit...', key: 'editOperation', disabled: one?.kind !== 'operation',
        action: () => this.binding.editOperation(one!.id) },
      { label: off ? 'Unsuppress' : 'Suppress', key: 'suppress', disabled: !ids.length,
        action: () => this.binding.edit([{ op: 'suppress', ids, suppressed: !off }]) },
      { label: 'Delete', key: 'delete', disabled: !ids.length,
        action: () => this.binding.edit([{ op: 'remove', ids }]) },
      { label: 'Rename...', key: 'rename', disabled: one?.kind !== 'group',
        action: () => this.binding.renameGroup(one!.id, one!.text) },
      { label: 'Cut', key: 'cut', divider: true, disabled: !ids.length, action: () => {
        copy();
        this.binding.edit([{ op: 'remove', ids }]);
      } },
      { label: 'Copy', key: 'copy', disabled: !ids.length, action: copy },
      { label: 'Paste', key: 'paste', disabled: !this.binding.clip(), action: paste },
      { label: 'Group...', key: 'group', divider: true, disabled: !ids.length, action: () => {
        void this.binding.groupName().then((name) => {
          if (name) this.binding.edit([{ op: 'group', ids, name }]);
        });
      } },
      { label: 'Ungroup', key: 'ungroup', disabled: one?.kind !== 'group',
        action: () => this.binding.edit([{ op: 'ungroup', id: one!.id }]) },
      ...(node ? [] : this.binding.own?.() ?? []),
    ];
  }

  private menu(row: number | undefined, x: number, y: number): void {
    showMenu(x, y, this.menuItems(row));
  }

  /** Taken out of its container. */
  dispose(): void {
    this.cancel();
    this.container.removeEventListener('pointerdown', this.down);
    this.container.removeEventListener('pointermove', this.move);
    this.container.removeEventListener('pointerup', this.up);
    this.container.removeEventListener('pointercancel', this.cancel);
    this.container.removeEventListener('contextmenu', this.context);
    this.container.removeEventListener('dblclick', this.double);
    this.container.removeEventListener('keydown', this.key);
    this.list.remove();
    this.mark.remove();
    this.container.classList.remove('optree');
  }
}
