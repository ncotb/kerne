// Local files opened again after a reload without asking, where the browser gives file handles (Chrome and Edge's
// File System Access: showOpenFilePicker, and a drop's getAsFileSystemHandle; not Safari or Firefox, which give only
// Files, so their page asks to open the file again). A file's handle is noted as it's picked or dropped, kept in
// IndexedDB (a handle is structured-cloneable) under this tab's key as its model opens, and taken back after a
// reload: read again where the browser still grants reading it (as Chrome does while the tab stays open, or with
// "Allow on every visit"), else after one click on the page's own dialog (requestPermission needs the user's
// gesture). The handle names the file on disk: what's read is the file as it is then.

/** FileSystemHandle's permission calls (not in every TypeScript DOM library). */
export interface Permitted {
  queryPermission?(o: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
  requestPermission?(o: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
}
export type FileHandle = FileSystemFileHandle & Permitted;

/** What's kept for a tab: the model's file's name and the handles of its files (a .gltf's .bin too). */
export interface Kept { name: string; handles: FileHandle[]; at: number }

const DB = 'kerne-gui.files';
const STORE = 'reopen';
/** Session storage: this tab's key in the store (a duplicated tab shares it, as it shares the file's name). */
const TAB_KEY = 'kerne-gui.tab';
/** Tabs kept at most (the newest): a closed tab's entry is never taken. */
const MAX_KEPT = 8;

const noted = new WeakMap<Blob, FileHandle>();

/** Notes the handle a file was read from (a picker's, a drop's). */
export function noteHandle(file: Blob, handle: FileHandle): void {
  noted.set(file, handle);
}

/** The handles every one of these files was read from, or undefined where any has none. */
export function handlesOf(files: readonly Blob[]): FileHandle[] | undefined {
  const hs = files.map((f) => noted.get(f));
  return hs.length && hs.every((h) => h) ? hs as FileHandle[] : undefined;
}

const tabKey = (): string | undefined => {
  try {
    let k = sessionStorage.getItem(TAB_KEY);
    if (!k) sessionStorage.setItem(TAB_KEY, k = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`);
    return k;
  } catch {
    return undefined;
  }
};

const request = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});

async function withStore<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => Promise<T>): Promise<T | undefined> {
  if (typeof indexedDB === 'undefined') return undefined;
  try {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    const db = await request(open);
    try {
      return await f(db.transaction(STORE, mode).objectStore(STORE));
    } finally {
      db.close();
    }
  } catch {
    // (No IndexedDB, a private window's refusal: nothing kept, and after a reload the page asks.)
    return undefined;
  }
}

/** Keeps this tab's model's file handles (or, none given, forgets them: a URL's model, or files without handles). */
export async function keepHandles(name: string, handles: FileHandle[] | undefined): Promise<void> {
  const key = tabKey();
  if (!key) return;
  await withStore('readwrite', async (s) => {
    if (!handles) {
      await request(s.delete(key));
      return;
    }
    await request(s.put({ name, handles, at: Date.now() } satisfies Kept, key));
    // The oldest beyond MAX_KEPT gone.
    const keys = await request(s.getAllKeys()), all = await request(s.getAll()) as Kept[];
    const old = keys.map((k, i) => [k, all[i]!.at] as const).sort((a, b) => b[1] - a[1]).slice(MAX_KEPT);
    for (const [k] of old) await request(s.delete(k));
  });
}

/** This tab's kept handles, taken (gone from the store), if they're for the file named. */
export async function takeHandles(name: string): Promise<FileHandle[] | undefined> {
  const key = tabKey();
  if (!key) return undefined;
  return withStore('readwrite', async (s) => {
    const kept = await request(s.get(key)) as Kept | undefined;
    await request(s.delete(key));
    return kept?.name === name && kept.handles.length ? kept.handles : undefined;
  });
}

/** Whether reading every handle is granted now, needs asking (a click), or can't be had. */
export async function permission(handles: readonly FileHandle[]): Promise<'granted' | 'prompt' | 'denied'> {
  try {
    const states = await Promise.all(handles.map((h) => h.queryPermission?.({ mode: 'read' }) ?? 'granted'));
    return states.every((s) => s === 'granted') ? 'granted' : states.includes('denied') ? 'denied' : 'prompt';
  } catch {
    return 'denied';
  }
}

/** Asks the browser for reading each handle not granted yet (in a click's handling: it needs the user's gesture). */
export async function askPermission(handles: readonly FileHandle[]): Promise<boolean> {
  try {
    for (const h of handles) {
      if ((await h.queryPermission?.({ mode: 'read' }) ?? 'granted') === 'granted') continue;
      if (await h.requestPermission?.({ mode: 'read' }) !== 'granted') return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** The files the handles name, read now, each noted as from its handle (kept again as it opens). */
export async function filesOf(handles: readonly FileHandle[]): Promise<File[]> {
  return Promise.all(handles.map(async (h) => {
    const f = await h.getFile();
    noteHandle(f, h);
    return f;
  }));
}
