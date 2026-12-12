// The demo models, offered in Load Demo or URL...: the mcad-step dataset (scripts/mcad-step.ts; its catalog.json and
// pictures scripts/mcad-catalog.ts's), its catalog fetched when the dialog opens (past the browser's cache: the
// service worker never caches it), a row per model: its picture, title, author and license, its size, parts and
// triangles at the meshing profile in use; a model in several files (one per AP) with a chooser for which. Choosing a
// row puts its file's URL in the dialog's field; a double-click loads it. Entries `disabled` aren't offered.
// `?demos=<url>` names another catalog. Below them, where the content root beside the page has a listing
// (content/content-listing.json, a static file: scripts/content-listing.ts writes it; none, nothing more), a row per
// file it lists, its path and size, chosen as a demo's. A filter field above them keeps the rows whose text has what's
// typed in it, ignoring case: all a row says as shown (a demo's title, author, license, figures and formats, and its
// name; a file's path and size).

import { compact } from './compact.ts';

declare const __KERNE_DEMOS_CATALOG__: string | undefined;

/** A catalog refused: `notRevision` a revision that isn't one, `notCatalog` JSON that isn't a catalog. */
export class CatalogError extends Error {
  readonly code: 'notRevision' | 'notCatalog';
  constructor(code: CatalogError['code'], message: string) {
    super(message);
    this.name = 'CatalogError';
    this.code = code;
  }
}

/** The dataset's catalog at a revision (a branch, tag or commit); throws if `rev` isn't one. */
export function datasetCatalog(rev = 'main'): string {
  if (!/^[\w][\w.-]*$/.test(rev)) {
    throw new CatalogError('notRevision', `not a revision of the dataset: ${JSON.stringify(rev)}`);
  }
  return `https://huggingface.co/datasets/ncotb/mcad-step/resolve/${rev}/catalog.json`;
}

/**
 * The catalog this build offers: the dataset's at the revision `DEMOS_REV` named when it was built (vite.config.ts),
 * else its main branch, so a model added or changed there is offered at once.
 */
export const DEFAULT_CATALOG = typeof __KERNE_DEMOS_CATALOG__ === 'string' ? __KERNE_DEMOS_CATALOG__
  : datasetCatalog();

/** The demo links of old (`?model=demo/<file>`, the models deployed with the viewer) and the dataset's files now. */
const LEGACY: Record<string, string> = {
  'demo/ohmm-ap242.step': 'models/ohmm.stpZ',
  'demo/rpbp-ap242.step': 'models/rpbp.stpZ',
};

export interface DemoFile {
  /** Relative to the catalog. */
  path: string;
  size: number;
  schema: string;
  parts: number;
  placed: number;
  faces: number;
  /** Placed, by profile (coarse, medium, fine). */
  triangles: Record<string, number>;
  sphere?: { radius: number };
}

export interface Demo {
  name: string;
  title: string;
  author: string;
  license: string;
  source: string;
  files: DemoFile[];
  /** Relative to the catalog. */
  thumbnail?: string;
}

const isNumber = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const isText = (x: unknown): x is string => typeof x === 'string' && x !== '';

/** The catalog's models (those disabled or malformed, and files malformed, left out); throws if it isn't a catalog. */
export function parseCatalog(json: unknown): Demo[] {
  const models = (json as { models?: unknown } | null)?.models;
  if (!Array.isArray(models)) throw new CatalogError('notCatalog', 'not a catalog of demo models');
  const out: Demo[] = [];
  for (const m of models as Record<string, unknown>[]) {
    if (!m || m.disabled === true || !isText(m.name) || !isText(m.title) || !Array.isArray(m.files)) continue;
    const files = (m.files as Record<string, unknown>[]).filter((f) => f && isText(f.path) && isNumber(f.size))
      .map((f): DemoFile => ({ path: f.path as string, size: f.size as number,
        schema: typeof f.schema === 'string' ? f.schema : '', parts: isNumber(f.parts) ? f.parts : 0,
        placed: isNumber(f.placed) ? f.placed : 0, faces: isNumber(f.faces) ? f.faces : 0,
        triangles: Object.fromEntries(Object.entries((f.triangles ?? {}) as Record<string, unknown>)
          .filter((e): e is [string, number] => isNumber(e[1]))),
        ...(isNumber((f.sphere as { radius?: unknown } | undefined)?.radius)
          ? { sphere: { radius: (f.sphere as { radius: number }).radius } } : {}) }));
    if (!files.length) continue;
    out.push({ name: m.name, title: m.title, author: typeof m.author === 'string' ? m.author : '',
      license: typeof m.license === 'string' ? m.license : '', source: typeof m.source === 'string' ? m.source : '',
      files, ...(isText(m.thumbnail) ? { thumbnail: m.thumbnail } : {}) });
  }
  return out;
}

/** A size as 512B, 8.2k, 23.4M or 8.2G (powers of 1000, as macOS and most file managers count). */
export function formatSize(bytes: number): string {
  return bytes < 1000 ? `${Math.round(bytes)}B` : compact(bytes);
}

/** A file's name for the format chooser: its AP from its name (`-ap203`), else its schema's first word. */
export function formatLabel(f: DemoFile): string {
  const ap = /-ap(\d+)(?:-|\.)/i.exec(f.path);
  return ap ? `AP${ap[1]}` : f.schema.split(/[_\s]/)[0] || f.path.split('/').pop()!;
}

/** A file's figures as a line: size, parts (placed), triangles at `profile` (medium if it has none), extent. */
export function figures(f: DemoFile, profile: string): string {
  const p = f.triangles[profile] !== undefined ? profile : 'medium';
  return [formatSize(f.size), `${f.parts.toLocaleString('en')} part${f.parts === 1 ? '' : 's'}` +
    (f.placed !== f.parts ? ` (${f.placed.toLocaleString('en')} placed)` : ''),
  ...(f.triangles[p] !== undefined ? [`${compact(f.triangles[p])} triangles (${p})`] : []),
  ...(f.sphere ? [`${Math.round(2 * f.sphere.radius).toLocaleString('en')} mm across`] : [])].join(' \u00b7 ');
}

/** The catalog this page offers: `?demos=` (a URL, or a path on its server), else the dataset's. */
export function catalogUrl(search = location.search): string {
  const given = new URLSearchParams(search).get('demos');
  return given ? new URL(given, document.baseURI).href : DEFAULT_CATALOG;
}

/** A demo link of old's model as the dataset's URL, else undefined. */
export function legacyDemo(given: string, catalog = DEFAULT_CATALOG): string | undefined {
  const rel = LEGACY[given];
  return rel ? new URL(rel, catalog).href : undefined;
}

/** The content root's listing, in the content root beside the page (scripts/content-listing.ts's). */
export const CONTENT_LISTING = 'content/content-listing.json';

/** A file below the content root: its path within it (relative to the listing), and its size. */
export interface ContentFile { path: string; size: number }

/** The listing's files (malformed ones left out); none if it isn't a listing. */
export function parseListing(json: unknown): ContentFile[] {
  const files = (json as { files?: unknown } | null)?.files;
  return Array.isArray(files) ? (files as Record<string, unknown>[]).filter((f) => f && isText(f.path) &&
    isNumber(f.size)).map((f) => ({ path: f.path as string, size: f.size as number })) : [];
}

/** The content root's files, fetched now: none where there's no listing or it can't be had. */
export async function fetchListing(url: string): Promise<ContentFile[]> {
  try {
    const r = await fetch(url, { cache: 'no-store' });
    return r.ok ? parseListing(await r.json()) : [];
  } catch {
    return [];
  }
}

/** The catalog, fetched now; throws with what went wrong. */
export async function fetchCatalog(url: string): Promise<Demo[]> {
  let r: Response;
  try {
    r = await fetch(url, { cache: 'no-store' });
  } catch (e) {
    throw new Error(`the server can't be reached (${(e as Error).message})`);
  }
  if (!r.ok) throw new Error(`${r.status === 404 ? 'there is no catalog' : 'the server refused it'} (${r.status})`);
  let json: unknown;
  try {
    json = await r.json();
  } catch {
    throw new Error('the catalog is not JSON');
  }
  return parseCatalog(json);
}

/**
 * The picker, for a dialog with a URL field (askUrl's): fetches the catalog at `url` and lists its models; choosing
 * a row (a click, Enter or Space on it, or its format chooser) puts its file's URL in the dialog's field, a
 * double-click also presses Load. `profile`: whose triangles each row gives.
 */
export function demoPicker(url: string, profile: string,
  listing = new URL(CONTENT_LISTING, document.baseURI).href): HTMLElement {
  const box = document.createElement('div');
  box.className = 'demos';
  const said = document.createElement('p');
  said.textContent = 'Fetching the demo models...';
  const list = document.createElement('div');
  list.className = 'demo-list';
  list.setAttribute('role', 'listbox');
  // (Shown, at its full height, while the catalog comes: the dialog opens at the size it keeps once the rows are in,
  // rather than growing a moment later. Hidden when there's nothing to list.)
  // (A search field: the dialog's URL field is its text one. Enter in it filters, never loads.)
  const filter = document.createElement('input');
  filter.type = 'search';
  filter.className = 'demo-filter';
  filter.placeholder = 'Filter';
  filter.setAttribute('aria-label', 'Filter the models');
  // (Paths and names: no capital, correction or spelling a phone's keyboard would add.)
  filter.autocomplete = 'off';
  filter.spellcheck = false;
  filter.autocapitalize = 'off';
  filter.setAttribute('autocorrect', 'off');
  box.append(said, filter, list);
  let contentHead: HTMLElement | undefined, contentCount = 0;
  const applyFilter = () => {
    const q = filter.value.trim().toLowerCase();
    let shown = 0;
    for (const row of list.querySelectorAll<HTMLElement>('.demo')) {
      // (Read as shown now: a demo's figures follow its format.)
      const text = `${row.dataset.name ?? ''} ${row.textContent ?? ''}`.toLowerCase();
      row.hidden = !!q && !text.includes(q);
      if (!row.hidden && row.classList.contains('content')) shown++;
    }
    if (contentHead) {
      contentHead.hidden = !shown;
      contentHead.textContent = `Content root (${q ? `${shown} of ` : ''}${contentCount} file` +
        `${contentCount === 1 ? '' : 's'}):`;
    }
  };
  filter.addEventListener('input', applyFilter);
  filter.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
  const field = () => box.closest('form')?.querySelector<HTMLInputElement>('input[type="text"]');
  const choose = (fileUrl: string, load: boolean) => {
    for (const r of list.children) r.setAttribute('aria-selected', 'false');
    const f = field();
    if (f) f.value = fileUrl;
    if (load) f?.form?.requestSubmit(f.form.querySelector<HTMLButtonElement>('button.primary'));
  };
  // (Both asked at once; the content root's rows below the demos', whichever comes first. The count is of both.)
  const files = fetchListing(listing);
  let demoCount = 0;
  const count = (more = 0) => {
    const n = demoCount + more;
    said.textContent = n ? `Demo models (${n}):` : 'There are no demo models.';
  };
  const demos = fetchCatalog(url).then((models) => {
    demoCount = models.length;
    count();
    if (!models.length) return;
    for (const m of models) list.append(demoRow(m, url, profile, choose));
    applyFilter();
  }, (e: Error) => {
    said.textContent = `Could not fetch the demo models: ${e.message}.`;
    said.className = 'failed';
  });
  void demos.then(() => files).then((fs) => {
    if (fs.length) {
      const head = document.createElement('div');
      head.className = 'demo-head';
      head.setAttribute('role', 'presentation');
      [contentHead, contentCount] = [head, fs.length];
      // (Where the demos couldn't be fetched, that's still said.)
      if (!said.classList.contains('failed')) count(fs.length);
      list.append(head);
      for (const f of fs) list.append(contentRow(f, new URL(f.path.split('/').map(encodeURIComponent).join('/'),
        listing).href, choose));
      applyFilter();
    }
    list.hidden = !list.children.length;
  });
  return box;
}

/** A content root file's row: its path and size; `choose` given its URL, and whether to load it. */
function contentRow(f: ContentFile, url: string, choose: (url: string, load: boolean) => void): HTMLElement {
  const row = document.createElement('div');
  row.className = 'demo content';
  row.tabIndex = 0;
  row.setAttribute('role', 'option');
  row.setAttribute('aria-selected', 'false');
  row.dataset.path = f.path;
  const name = document.createElement('div');
  name.className = 'demo-path';
  name.textContent = f.path;
  const size = document.createElement('div');
  size.className = 'demo-figures';
  size.textContent = formatSize(f.size);
  row.append(name, size);
  const pick = (load: boolean) => {
    choose(url, load);
    row.setAttribute('aria-selected', 'true');
  };
  row.addEventListener('click', () => pick(false));
  row.addEventListener('dblclick', () => pick(true));
  row.addEventListener('keydown', (e) => {
    if (e.target !== row || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    pick(e.key === 'Enter');
  });
  return row;
}

/** A model's row; `choose` given its chosen file's URL, and whether to load it. */
function demoRow(m: Demo, catalog: string, profile: string, choose: (url: string, load: boolean) => void):
  HTMLElement {
  const row = document.createElement('div');
  row.className = 'demo';
  row.tabIndex = 0;
  row.setAttribute('role', 'option');
  row.setAttribute('aria-selected', 'false');
  row.dataset.name = m.name;
  const img = document.createElement('img');
  img.alt = '';
  img.loading = 'lazy';
  img.decoding = 'async';
  if (m.thumbnail) img.src = new URL(m.thumbnail, catalog).href;
  const text = document.createElement('div');
  const title = document.createElement('div');
  title.className = 'demo-title';
  title.textContent = m.title;
  const who = document.createElement('div');
  who.className = 'demo-who';
  who.textContent = [m.author, m.license].filter(Boolean).join(' \u00b7 ');
  const line = document.createElement('div');
  line.className = 'demo-figures';
  text.append(title, who, line);
  let file = m.files.find((f) => /-ap242\./i.test(f.path)) ?? m.files[0]!;
  const show = () => { line.textContent = figures(file, profile); };
  show();
  const pick = (load: boolean) => {
    choose(new URL(file.path, catalog).href, load);
    row.setAttribute('aria-selected', 'true');
  };
  if (m.files.length > 1) {
    const select = document.createElement('select');
    select.setAttribute('aria-label', `${m.title}: format`);
    for (const f of m.files) select.add(new Option(formatLabel(f), f.path, false, f === file));
    // (Its own clicks don't choose the row twice.)
    select.addEventListener('click', (e) => e.stopPropagation());
    select.addEventListener('dblclick', (e) => e.stopPropagation());
    select.addEventListener('change', () => {
      file = m.files.find((f) => f.path === select.value)!;
      show();
      pick(false);
    });
    text.append(select);
  }
  row.append(img, text);
  row.addEventListener('click', () => pick(false));
  row.addEventListener('dblclick', () => pick(true));
  row.addEventListener('keydown', (e) => {
    if (e.target !== row || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    pick(e.key === 'Enter');
  });
  return row;
}
