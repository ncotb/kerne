// Recording what someone does in the viewer, to download and replay, so bugs can be reproduced (docs/dev-notes.md).
// A recording is JSON: when it began, the browser and window, and events, each with `t`, milliseconds since it began:
//
//   state    the whole view (automation.ts's state()) and its link: at the start (after a load event for the model
//            already open, if any) and at the end
//   pointer  down, move (while pressed), up, cancel on the view: x and y in CSS pixels from its top left, buttons,
//            modifier keys, pointer type
//   wheel    on the view: x, y, deltaY
//   pick     a click or tap that picked: x, y, whether it added to the selection, the node picked (its path) and the
//            point (world mm), or nothing
//   select   the selection after a change: its paths, and where the change came from (tree, pick, api)
//   control  a control changed (its folder path and value) or a button pressed (no value; `shift` if shift-clicked)
//   appearance  a node's appearance override set exactly (the tree's Override Appearance...)
//   detection   Mesh edge detection's values set (remembered: every later load detects with them)
//   detect   a run of Mesh edge detection, as it began: its values, Selection only, and what it did once done
//   camera   the camera at the end of each drag or zoom
//   api      a call through the automation interface (cadViewer.hide, view, apply...): its method and arguments
//   load     a model opened: its URL (with the bytes' size and SHA-256 once loaded), or local files' names, sizes
//            and SHA-256s; loaded: its report
//   edit     an edit of the optree, where the viewer is its own server's client (an import is one, and no load):
//            its edits, and the files its imports read, by hash (their URLs, or local files' names and sizes)
//   ran      a run of the optree ended: the operations that failed (replay compares them with its own run's)
//   scene    a new scene begun, or a saved scene's local files loaded (their names, sizes and SHA-256s)
//   resize   the view's size, and the tree panel's width if dragged; status: the status line; error: an error in
//            the page
//
// Replaying applies them in order through the same operations, waiting for the viewer to be idle before each: the
// controls' values and buttons, selections from the tree or the API, Mesh edge detection's values and runs (each
// run's outcome compared with what it did then), loads (local files given again, matched by
// name, size and hash, or, in the page, the model checked by its hash and asked for if it isn't the one open:
// automation.ts), the camera as it was after each drag or zoom (pointer moves themselves can't be replayed
// in the page: the controls capture the pointer), and each pick at its recorded pixel through the view's own
// picking, compared with what was picked then. Divergences are reported: a pick landing elsewhere, a file missing,
// a control gone, an end state that differs. Pointer and wheel events, statuses and errors are kept for reading.
//
// In real time (the page's Replay recording..., for watching what was recorded), events keep their order above all:
// each starts only once the last is done (a load meshed, a button's work finished), so a step that takes longer than it
// did makes the replay slower, never out of order. Each then waits for its gap after the last as recorded (time spent
// on the last counts; a replay running late carries on from where it is rather than hurrying to catch up; pauses
// capped), the camera turns through each drag over the drag's time (interpolated from where it was to where the drag
// ended), a marker shows the pointer where it was pressed, and each control is shown as it changes: its folders opened
// (closed again when the replay ends), scrolled to, flashed.

import { sha256 } from '@ncotb/cad-scene';
import { controlPath } from './control-keys.ts';
import type { AddressProblem } from './address-problems.ts';
import { AXIS_VIEWS, interpolateCamera, legacyIso, upIso } from './camera.ts';
import { clientInfo, type ClientInfo } from './client-info.ts';
import { formatOf } from './formats.ts';
import { nodeForPick } from './selection.ts';
import { settingPath } from './settings-store.ts';
import { setSideWidth, sideWidth } from './side-handle.ts';
import { withEdgeAngle, type TessellationSettings } from './tessellation.ts';
import type { TreeEdit } from '@ncotb/kerne-session';
import type { EditSource, Ui, UiEvent } from './ui.ts';
import { type At, type Divergence, type EdgeFound, isStep, NOT_REPLAYED, type ReplayAborted } from './replay-report.ts';
import type { DetectOn, EdgeDetection } from './edges.ts';
import type { ExportMeshing } from './export-formats.ts';
import type { AppearanceOverride } from './model.ts';
import type { CameraState } from './view-state.ts';
import type { Viewer } from './viewer.ts';
import { pushAll } from './arrays.ts';

export const RECORDING_FORMAT = 'kerne-gui-recording';

export type RecordedEvent = { t: number } & (
  | { type: 'state'; state: Record<string, unknown>; link: string }
  | { type: 'pointer'; phase: 'down' | 'move' | 'up' | 'cancel'; x: number; y: number; id: number;
    pointerType: string; button: number; buttons: number; mods: string }
  | { type: 'wheel'; x: number; y: number; deltaY: number; deltaMode: number }
  | { type: 'pick'; x: number; y: number; add: boolean; path: string | null; point?: number[] }
  | { type: 'select'; source: 'tree' | 'pick' | 'api' | 'id' | 'list' | 'double' | 'cleared'; paths: string[] }
  /** A node's appearance override set exactly (the tree's Override Appearance...). */
  | { type: 'appearance'; path: string; override: AppearanceOverride }
  | { type: 'control'; path: string; value?: unknown; shift?: true }
  /** Mesh edge detection's values set (edge-dialog.ts). */
  | { type: 'detection'; detection: EdgeDetection }
  /** Export's Meshing... chosen (export-dialog.ts): replayed as the page's later exports' meshing. */
  | { type: 'exportMeshing'; meshing: ExportMeshing }
  /** A view along a corner or an edge of the view cube (its direction and up in the world), shift-clicked or not. */
  | { type: 'look'; dir: number[]; up: number[]; shift?: true }
  /** The view rolled by a click on the gnomon's origin box: degrees, counterclockwise as seen (negative, clockwise). */
  | { type: 'roll'; degrees: number }
  /**
   * A run of Mesh edge detection; once done, what it did: `found` as data (what replay compares), `result` in words
   * (an older recording's alone, not compared). `on`: absent in older recordings, whose runs worked on every part.
   */
  | { type: 'detect'; detection: EdgeDetection; selectionOnly: boolean; on?: DetectOn; result?: string;
    error?: boolean; found?: EdgeFound }
  /** Older recordings' answer to a question Mesh again no longer asks (it heals again in place): ignored. */
  | { type: 'reload'; confirmed: boolean }
  | { type: 'camera'; camera: CameraState }
  | { type: 'api'; method: string; args: unknown[] }
  | { type: 'load'; url?: string; size?: number; sha256?: string; files?: { name: string; size: number;
    sha256?: string }[]; subtree?: string }
  | { type: 'loaded'; report: Record<string, unknown> }
  /**
   * An edit of the optree (the viewer as its own server's client): `fresh`, after a new scene; `sources`, the files
   * its imports read, by their hashes (from `url` where they came from one, else local files given again).
   */
  | { type: 'edit'; edits: TreeEdit[]; fresh?: true; sources?: EditSource[] }
  /** A run of the optree ended: the operations that failed, by id (what replay compares). */
  | { type: 'ran'; failed: string[] }
  /** A new scene begun, or a saved scene's local files loaded, in everything's place. */
  | { type: 'scene'; action: 'new' | 'load'; files?: { name: string; size: number; sha256?: string }[] }
  | { type: 'resize'; width: number; height: number; side?: number }
  | { type: 'status'; text: string; error: boolean }
  | { type: 'error'; message: string });

/** The tree panel's width, if dragged, as a recording carries it. */
const side = () => {
  const w = sideWidth();
  return w === undefined ? {} : { side: w };
};

/** An event without its time (each member of the union on its own). */
type Untimed<E> = E extends unknown ? Omit<E, 't'> : never;

export interface Recording {
  format: typeof RECORDING_FORMAT;
  version: 1;
  /** When it began (ISO 8601). */
  started: string;
  /**
   * Whether what acts on the selection (Hide selected, Make transparent, the menu's on it...) clears it after: true
   * since 2026-12-12; older recordings, without it, replay with the selection kept, as they were made.
   */
  selectionCleared?: true;
  userAgent: string;
  /** The page's address when it began. */
  page: string;
  /** The window (CSS pixels) and device pixels per CSS pixel; the view's size. */
  window: { width: number; height: number; scale: number };
  view: { width: number; height: number };
  /** The tree panel's width as dragged (side-handle.ts); absent, the default. Replay sets it (the view as wide). */
  side?: number;
  /** What it was recorded on (client-info.ts): device, browser, screen, GPU; absent in older recordings. */
  client?: ClientInfo;
  events: RecordedEvent[];
}

/** What the recorder and replay need of the automation layer. */
export interface Session {
  state(): Record<string, unknown> & { selected: string[] };
  link(): string;
  apply(state: Record<string, unknown>): AddressProblem[];
  idle(): Promise<void>;
  /** Calls an automation method again (replaying an `api` event). */
  call(method: string, args: unknown[]): unknown;
}

/** Controls whose changes aren't recorded (the recorder's own), and those replay leaves alone. */
const UNRECORDED = /^Recording\//;

/** A lil-gui folder (or the top panel, which has no parent), as far as the recorder needs it. */
interface Folder { _title: string; _closed: boolean; parent?: Folder; open(): unknown; close(): unknown }

interface Controller {
  _name: string;
  parent: Folder;
  domElement: HTMLElement;
  object: object;
  property: string;
  getValue(): unknown;
  setValue(v: unknown): unknown;
  $button?: HTMLElement;
}

export { controlPath };

/** About's Mesh again, recorded as a control's press (not a lil-gui one: replay calls Ui.meshAgain). */
export const MESH_AGAIN = 'About/Mesh again';
/**
 * Load again, offered after a Mesh again that turned healing or a fix off (it undoes nothing already healed):
 * recorded as a control's press, replay calling Ui.loadAgain.
 */
export const LOAD_AGAIN = 'Mesh again/Load again';

export const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

export class Recorder {
  private readonly viewer: Viewer;
  private readonly ui: Ui;
  private readonly session: Session;
  private rec?: Recording;
  private t0 = 0;
  /** Pointers pressed on the view (moves are kept only while pressed). */
  private readonly pressed = new Set<number>();

  constructor(viewer: Viewer, ui: Ui, session: Session) {
    this.viewer = viewer;
    this.ui = ui;
    this.session = session;
    const canvas = viewer.renderer.domElement;
    const at = (e: { clientX: number; clientY: number }) => {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const mods = (e: MouseEvent) => (e.ctrlKey ? 'c' : '') + (e.shiftKey ? 's' : '') + (e.altKey ? 'a' : '') +
      (e.metaKey ? 'm' : '');
    const pointer = (phase: 'down' | 'move' | 'up' | 'cancel') => (e: PointerEvent) => {
      if (phase === 'down') this.pressed.add(e.pointerId);
      else if (phase === 'move' && !this.pressed.has(e.pointerId)) return;
      else if (phase !== 'move') this.pressed.delete(e.pointerId);
      this.push({ type: 'pointer', phase, ...at(e), id: e.pointerId, pointerType: e.pointerType, button: e.button,
        buttons: e.buttons, mods: mods(e) });
    };
    // Capture, so the controls (which capture the pointer and stop nothing) can't hide them.
    canvas.addEventListener('pointerdown', pointer('down'), { capture: true });
    window.addEventListener('pointermove', pointer('move'), { capture: true });
    window.addEventListener('pointerup', pointer('up'), { capture: true });
    window.addEventListener('pointercancel', pointer('cancel'), { capture: true });
    canvas.addEventListener('wheel', (e) => this.push({ type: 'wheel', ...at(e), deltaY: e.deltaY,
      deltaMode: e.deltaMode }), { capture: true, passive: true });
    viewer.controls.addEventListener('end', () => this.push({ type: 'camera', camera: viewer.cameraGoal() }));
    new ResizeObserver(() => this.push({ type: 'resize', width: canvas.clientWidth, height: canvas.clientHeight,
      ...side() }))
      .observe(canvas);
    // Controls, the panel's and the settings': values when a change is finished, buttons when pressed.
    for (const g of [ui.gui, ui.settings]) {
      const gui = g as unknown as { onFinishChange(f: (e: { controller: Controller; value: unknown }) => void):
        unknown; controllersRecursive(): Controller[]; domElement: HTMLElement };
      gui.onFinishChange(({ controller, value }) => {
        const path = controlPath(controller);
        if (!UNRECORDED.test(path)) this.push({ type: 'control', path, value });
      });
      gui.domElement.addEventListener('click', (e) => {
        const c = gui.controllersRecursive().find((x) => x.$button?.contains(e.target as Node));
        if (c && !UNRECORDED.test(controlPath(c))) {
          this.push({ type: 'control', path: controlPath(c), ...(e.shiftKey ? { shift: true as const } : {}) });
        }
      }, { capture: true });
    }
    const previous = ui.onEvent;
    ui.onEvent = (e) => {
      previous?.(e);
      this.uiEvent(e);
    };
    window.addEventListener('error', (e) => this.push({ type: 'error', message: String(e.message) }));
    window.addEventListener('unhandledrejection', (e) => this.push({ type: 'error',
      message: String((e.reason as Error)?.message ?? e.reason) }));
  }

  get recording(): boolean {
    return this.rec !== undefined;
  }

  start(): void {
    const canvas = this.viewer.renderer.domElement;
    this.t0 = performance.now();
    this.rec = { format: RECORDING_FORMAT, version: 1, started: new Date().toISOString(), selectionCleared: true,
      userAgent: navigator.userAgent, page: location.href,
      window: { width: innerWidth, height: innerHeight, scale: devicePixelRatio },
      view: { width: canvas.clientWidth, height: canvas.clientHeight }, ...side(),
      client: clientInfo(this.viewer.renderer, this.viewer.device), events: [] };
    // The model already open, as a load, so replay opens it first.
    // (Its size and SHA-256 as it loaded: the page keeps no copy of the file.)
    const src = this.ui.source();
    const sub = src?.subtree !== undefined ? { subtree: src.subtree } : {};
    if (src?.url) this.push({ type: 'load', url: src.url, size: src.size, sha256: src.sha256, ...sub });
    else if (src) this.push({ type: 'load', files: [{ name: src.name, size: src.size, sha256: src.sha256 }], ...sub });
    this.push({ type: 'state', state: this.session.state(), link: this.session.link() });
  }

  /** Ends the recording (with the state at the end) and returns it. */
  stop(): Recording | undefined {
    const rec = this.rec;
    if (!rec) return undefined;
    this.push({ type: 'state', state: this.session.state(), link: this.session.link() });
    this.rec = undefined;
    return rec;
  }

  /** A call through the automation interface. */
  api(method: string, args: unknown[]): void {
    this.push({ type: 'api', method, args: structuredClone(args) });
  }

  /** The recording so far (a copy), or the last one stopped. */
  snapshot(): Recording | undefined {
    return this.rec && structuredClone(this.rec);
  }

  private push(e: Untimed<RecordedEvent>): void {
    if (!this.rec) return;
    this.rec.events.push({ t: Math.round((performance.now() - this.t0) * 10) / 10, ...e } as RecordedEvent);
  }

  private uiEvent(e: UiEvent): void {
    if (!this.rec) return;
    const model = this.viewer.nodes;
    const paths = (ids: readonly number[]) => model ? ids.map((id) => model.pathOf(id)) : [];
    if (e.type === 'load') {
      const files = e.files?.map((f) => ({ name: f.name, size: f.size } as { name: string; size: number;
        sha256?: string }));
      this.push({ type: 'load', ...(e.url ? { url: e.url } : {}), ...(files ? { files } : {}),
        ...(e.subtree ? { subtree: e.subtree } : {}) });
      // Hashed meanwhile; the event is already in its place.
      e.files?.forEach((f, k) => void f.arrayBuffer().then((b) => sha256(new Uint8Array(b))).then((h) => {
        files![k]!.sha256 = hex(h);
      }));
    } else if (e.type === 'loaded') {
      // A model loaded by URL: its size and hash as it loaded, now that it has, into its load event.
      const load = this.rec.events.findLast((x) => x.type === 'load');
      const src = this.ui.source();
      if (load?.type === 'load' && load.url && load.size === undefined && src?.url && !e.report.error) {
        Object.assign(load, { size: src.size, sha256: src.sha256 });
      }
      this.push({ type: 'loaded', report: e.report });
    }
    else if (e.type === 'select') this.push({ type: 'select', source: e.source, paths: paths(e.ids) });
    else if (e.type === 'pick') {
      const r = this.viewer.renderer.domElement.getBoundingClientRect();
      this.push({ type: 'pick', x: e.clientX - r.left, y: e.clientY - r.top, add: e.add,
        path: e.id !== undefined && model ? model.pathOf(e.id) : null, ...(e.point ? { point: e.point } : {}) });
    } else if (e.type === 'appearance') {
      if (model) this.push({ type: 'appearance', path: model.pathOf(e.id), override: e.override });
    } else if (e.type === 'detection') this.push({ type: 'detection', detection: e.detection });
    else if (e.type === 'exportMeshing') this.push({ type: 'exportMeshing', meshing: e.meshing });
    else if (e.type === 'look') {
      this.push({ type: 'look', dir: e.dir, up: e.up, ...(e.shift ? { shift: true as const } : {}) });
    }
    else if (e.type === 'roll') this.push({ type: 'roll', degrees: e.degrees });
    else if (e.type === 'detect') {
      // What it did, once done, into its event (already in its place).
      const ev: Untimed<Extract<RecordedEvent, { type: 'detect' }>> = { type: 'detect', detection: e.detection,
        selectionOnly: e.selectionOnly, on: e.on };
      this.push(ev);
      const rec = this.rec;
      void e.done.then((r) => {
        const x = rec.events.findLast((y) => y.type === 'detect' && y.detection === ev.detection);
        if (x?.type === 'detect') Object.assign(x, { result: r.text, ...(r.error ? { error: true } : {}),
          found: { outcome: r.outcome, ...(r.parts !== undefined ? { parts: r.parts } : {}),
            ...(r.segments !== undefined ? { segments: r.segments } : {}) } });
      }, () => undefined);
    } else if (e.type === 'edit') {
      this.push({ type: 'edit', edits: e.edits, ...(e.fresh ? { fresh: true } : {}),
        ...(e.sources ? { sources: e.sources } : {}) });
    } else if (e.type === 'ran') this.push({ type: 'ran', failed: e.failed });
    else if (e.type === 'scene') {
      const files = e.action === 'load' ? e.files.map((f) => ({ name: f.name, size: f.size } as { name: string;
        size: number; sha256?: string })) : undefined;
      this.push({ type: 'scene', action: e.action, ...(files ? { files } : {}) });
      // (Hashed meanwhile, as a load's files.)
      if (e.action === 'load') {
        e.files.forEach((f, k) => void f.arrayBuffer().then((b) => sha256(new Uint8Array(b))).then((h) => {
          files![k]!.sha256 = hex(h);
        }));
      }
    } else if (e.type === 'meshAgain') this.push({ type: 'control', path: MESH_AGAIN });
    else if (e.type === 'loadAgain') this.push({ type: 'control', path: LOAD_AGAIN });
    else this.push({ type: 'status', text: e.text, error: e.error });
  }
}

/**
 * What a load event opened: the model file's name, size and SHA-256 (as recorded; older recordings of URLs have
 * neither), and its URL if it came from one.
 */
export interface RecordedModel { name: string; size?: number; sha256?: string; url?: string }

/** The model a load event opened (of local files, the one in a model format; the others are its .bin, images). */
export function recordedModel(e: Extract<RecordedEvent, { type: 'load' }>): RecordedModel {
  if (e.url) {
    const name = decodeURIComponent(new URL(e.url, location.href).pathname.split('/').pop() || e.url);
    return { name, url: e.url, ...(e.size !== undefined ? { size: e.size } : {}),
      ...(e.sha256 ? { sha256: e.sha256 } : {}) };
  }
  const f = e.files?.find((x) => formatOf(x.name)) ?? e.files?.[0];
  return f ? { ...f } : { name: '' };
}

export interface ReplayOptions {
  /**
   * Opens each model the recording loads, in place of `files` and `urls` (the page's Replay recording...: the model
   * open already if its hash matches, else asked for in dialogs); false stops the replay, as `aborted`.
   */
  openModel?: (model: RecordedModel, at: string) => Promise<boolean>;
  /** Local files the recording opened, given again (matched by name, size and hash). */
  files?: File[];
  /**
   * Gives a local file an edit's imports or a loaded scene read that isn't among `files` (the page's Replay
   * recording... asks for it in a dialog): the file, which the asker has checked against the recorded hash, or
   * nothing, which stops the replay, as `aborted`. Asked once for each file.
   */
  askFile?: (file: RecordedModel, at: string) => Promise<File | undefined>;
  /** URLs to use instead of the recorded ones (or for local files, by name): `{ "part.stp": "/content/part.stp" }`. */
  urls?: Record<string, string>;
  /**
   * Keep the recording's pace, for someone watching (see the file's comment), rather than going as fast as it can.
   */
  realtime?: boolean;
  /** In real time, the longest wait between two events (milliseconds; default 3000): longer pauses are cut short. */
  maxPause?: number;
  /** Stops the replay (as `aborted`). */
  signal?: AbortSignal;
}

export interface ReplayReport {
  events: number;
  /**
   * The events replay acts on: loads, controls (but File's and the like), calls, selections in the tree or by id,
   * cameras, picks, states. The others are kept for reading (pointer moves, the wheel, statuses, the selections a
   * pick or a control made, which replay makes again).
   */
  steps: number;
  /** Events applied (the others are kept for reading: pointer moves, wheel, statuses...). */
  applied: number;
  /** Where it didn't go as recorded (replay-report.ts's divergenceText says each). */
  divergences: Divergence[];
  /** Why the replay stopped early (stopped, or `openModel` or `askFile` declined), if it did. */
  aborted?: ReplayAborted;
  /**
   * In real time: each event's index, when it was due (the recording's gaps, each cut to maxPause, from the last
   * event's due time, or from when it was applied where that was late) and when it was applied, in ms from the
   * replay's start. What tests judge the schedule by, apart from the host's load, which makes events late.
   */
  timing?: { event: number; due: number; at: number }[];
}

/** Replays a recording in this page (see the file's comment). */
export async function replay(rec: Recording, viewer: Viewer, ui: Ui, session: Session, opts: ReplayOptions = {}):
  Promise<ReplayReport> {
  if (rec?.format !== RECORDING_FORMAT || rec.version !== 1) throw new Error('not a kerne-gui recording (v1)');
  const divergences: Divergence[] = [];
  let applied = 0;
  const canvas = viewer.renderer.domElement;
  // The view's size as recorded, as it changes (the tree opening, the window resized): picks need the same.
  const recorded = { ...rec.view };
  // The tree panel as wide as it was, so the view is (laid out, and the viewer resized, by the next frames).
  const widen = async (side: number | undefined) => {
    setSideWidth(side);
    for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
  };
  await widen(rec.side);
  // Meshed as it was: the model open when it began with the settings it had been meshed with (or, with none open,
  // the meshing settings then), set before anything loads; the first state then sets the controls' own.
  const first = rec.events.find((e) => e.type === 'state') as Extract<RecordedEvent, { type: 'state' }> | undefined;
  const meshing = (first?.state.model as { meshedWith?: object } | undefined)?.meshedWith ?? first?.state.meshing;
  // (Recordings from before healing have no heal: as imported; from before edges had an angle of their own, the one
  // they were meshed with.)
  if (meshing) session.apply({ meshing: withEdgeAngle({ heal: false, ...meshing } as Partial<TessellationSettings>) });
  // Mesh edge detection's values too, which every load detects with (recordings before 2026-11-27 have none).
  const detection = first?.state.edgeDetection as EdgeDetection | undefined;
  if (detection) ui.setEdgeDetection(detection);
  // Fit and Look and fit as they were (recordings before 2026-11-27 have none: their views turned alone).
  ui.setViews((first?.state.views as ReturnType<Ui['views']> | undefined) ?? { fit: false });
  const controls = () => ui.controls() as unknown as Controller[];
  const resolve = (paths: string[]) => paths.map((p) => viewer.nodes?.find(p)).filter((x) => x !== undefined);
  const open = async (e: Extract<RecordedEvent, { type: 'load' }>, at: At) => {
    if (e.url) return ui.openUrl(opts.urls?.[e.url] ?? e.url, undefined, e.subtree);
    const wanted = e.files ?? [];
    const byUrl = wanted.map((f) => opts.urls?.[f.name]);
    if (wanted.length && byUrl.every((u) => u)) return ui.openUrl(byUrl[0]!, undefined, e.subtree);
    const found: File[] = [];
    for (const f of wanted) {
      const candidates = (opts.files ?? []).filter((g) => g.name === f.name && g.size === f.size);
      let match: File | undefined;
      for (const g of candidates) {
        if (!f.sha256 || hex(await sha256(new Uint8Array(await g.arrayBuffer()))) === f.sha256) { match = g; break; }
      }
      if (match) found.push(match);
      else divergences.push({ kind: 'fileNotGiven', at, name: f.name, size: f.size });
    }
    return found.length ? ui.openFiles(found, undefined, e.subtree) : undefined;
  };
  // The files `askFile` gave, by hash (by name where none was recorded), and whether it gave none for one.
  const asked = new Map<string, File>();
  let declined = false;
  /** A recorded local file among those given, else asked for: by its name, its size where recorded, and its hash. */
  const givenFile = async (f: { name: string; size?: number; sha256?: string }, at: At): Promise<File | undefined> => {
    const candidates = (opts.files ?? []).filter((g) => g.name === f.name && (f.size === undefined ||
      g.size === f.size));
    for (const g of candidates) {
      if (!f.sha256 || hex(await sha256(new Uint8Array(await g.arrayBuffer()))) === f.sha256) return g;
    }
    const known = asked.get(f.sha256 ?? f.name);
    if (known) return known;
    if (opts.askFile) {
      const got = await opts.askFile({ ...f }, `event ${at.event} (${at.type}, ${at.t} ms)`);
      if (got) asked.set(f.sha256 ?? f.name, got);
      else declined = true;
      return got;
    }
    divergences.push({ kind: 'fileNotGiven', at, name: f.name, size: f.size ?? 0 });
    return undefined;
  };
  /** An edit made again: each source its imports read from its URL, else from the local files given. */
  const edit = async (e: Extract<RecordedEvent, { type: 'edit' }>, at: At): Promise<boolean> => {
    const sources: { sha256: string; read(): Promise<Uint8Array> }[] = [];
    for (const s of e.sources ?? []) {
      const url = s.url ? opts.urls?.[s.url] ?? s.url : opts.urls?.[s.name];
      const file = url ? undefined : await givenFile(s, at);
      if (!url && !file) return false;
      sources.push({ sha256: s.sha256, read: async () => new Uint8Array(url ? await (await fetch(url)).arrayBuffer()
        : await file!.arrayBuffer()) });
    }
    if (!ui.replayEdit) return false;
    await ui.replayEdit(e.edits, !!e.fresh, sources);
    return true;
  };
  const last = rec.events.findLastIndex((e) => e.type === 'state');
  const steps = rec.events.filter(isStep).length;
  const maxPause = opts.maxPause ?? 3000;
  const signal = opts.signal;
  const timing: NonNullable<ReplayReport['timing']> = [];
  const timed = () => (opts.realtime ? { timing } : {});
  const stopped = (): ReplayReport => ({ events: rec.events.length, steps, applied, divergences,
    aborted: { kind: 'stopped' }, ...timed() });
  const notOpened = (at: At): ReplayReport => ({ events: rec.events.length, steps, applied, divergences,
    aborted: { kind: 'notOpened', at }, ...timed() });
  const sleep = (ms: number) => new Promise<void>((done) => {
    const t = setTimeout(done, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); done(); }, { once: true });
  });
  const show = opts.realtime ? new Show(viewer) : undefined;
  // In real time: when the next event is due, and the recorded time of the last.
  const start = performance.now();
  let due = start;
  let previous = 0;
  // (The settings a replay sets aren't remembered: the user's stay as they were.)
  const remember = ui.remember, keep = ui.keepSelection;
  ui.remember = false;
  ui.keepSelection = !rec.selectionCleared;
  try {
  for (const [k, e] of rec.events.entries()) {
    if (signal?.aborted) return stopped();
    // Only what's applied waits for the viewer (pointer moves, statuses... are many and change nothing).
    if (APPLIED.has(e.type)) await session.idle();
    const path = e.type === 'control' ? legacyPath(e.path, viewer) : '';
    const control = e.type === 'control' && !NOT_REPLAYED.test(path) ? controls().find((x) =>
      controlPath(x) === path) : undefined;
    // A control's folders opened during the wait before it changes, so it changes on time.
    if (show && control) await show.reveal(control);
    if (opts.realtime) {
      due += Math.min(Math.max(0, e.t - previous), maxPause);
      previous = e.t;
      const now = performance.now();
      if (due > now) await sleep(due - now);
      // (Late, before the wait or by a timer that fired late: the next gap from now, not caught up.)
      const was = due, woke = performance.now();
      due = Math.max(due, woke);
      if (signal?.aborted) return stopped();
      timing.push({ event: k, due: was - start, at: woke - start });
    }
    const at: At = { event: k, type: e.type, t: e.t };
    if (show && (e.type === 'pointer' || e.type === 'camera')) show.event(rec.events, k, maxPause);
    if (e.type === 'load') {
      if (!opts.openModel) await open(e, at);
      else if (!(await opts.openModel(recordedModel(e), `event ${k} (${e.type}, ${e.t} ms)`))) {
        return notOpened(at);
      }
      applied++;
    } else if (e.type === 'control') {
      if (NOT_REPLAYED.test(e.path)) continue;
      if (path === MESH_AGAIN || path === LOAD_AGAIN) {
        await (path === MESH_AGAIN ? ui.meshAgain() : ui.loadAgain());
        applied++;
        continue;
      }
      const c = control;
      if (!c) { divergences.push({ kind: 'noControl', at, path: e.path }); continue; }
      show?.flash(c);
      // A button's work done (Mesh again: its load) before the next event, whatever the pace; shift-clicked as it was.
      if (c.$button && e.shift) c.$button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true,
        shiftKey: true }));
      else if (c.$button) await (c.getValue() as () => unknown).call(c.object);
      else c.setValue(legacyValue(path, e.value));
      applied++;
    } else if (e.type === 'edit') {
      if (await edit(e, at)) applied++;
      else if (declined) return notOpened(at);
    } else if (e.type === 'ran') {
      // A run ended there: the one here has by now (every row's outcome said), its failures compared.
      const rows = () => ui.optree?.rows() ?? [];
      for (let t = 0; t < 200 && rows().some((r) => r.state === 'unrun'); t++) {
        await sleep(50);
        await session.idle();
      }
      const now = rows().filter((r) => r.kind === 'operation' && r.state === 'failed').map((r) => r.id).sort();
      const recorded = [...e.failed].sort();
      if (ui.optree && JSON.stringify(now) !== JSON.stringify(recorded)) {
        divergences.push({ kind: 'ran', at, now, recorded });
      }
    } else if (e.type === 'scene') {
      if (e.action === 'new') await ui.scenes?.fresh();
      else {
        const found: File[] = [];
        for (const f of e.files ?? []) {
          const g = await givenFile(f, at);
          if (g) found.push(g);
        }
        if (declined) return notOpened(at);
        if (found.length !== (e.files ?? []).length) continue;
        await ui.scenes?.load(found);
      }
      if (ui.scenes) applied++;
    } else if (e.type === 'api') {
      await session.call(e.method, e.args);
      applied++;
    } else if (e.type === 'appearance') {
      const [id] = resolve([e.path]) as number[];
      if (id === undefined) divergences.push({ kind: 'noNode', at, path: e.path });
      else {
        ui.setOverride(id, e.override);
        applied++;
      }
    } else if (e.type === 'detection') {
      ui.setEdgeDetection(e.detection);
      applied++;
    } else if (e.type === 'exportMeshing') {
      ui.setExportMeshing(e.meshing);
      applied++;
    } else if (e.type === 'look') {
      ui.lookToward(e.dir, e.up, !!e.shift);
      applied++;
    } else if (e.type === 'roll') {
      ui.roll(e.degrees);
      applied++;
    } else if (e.type === 'detect') {
      // Done before the next event, whatever the pace; what it did compared with what it did then.
      const r = await ui.detectEdges(e.detection, e.selectionOnly, e.on ?? 'all');
      // (Compared by what it did, as data; an older recording's, in words only, not compared.)
      const now: EdgeFound = { outcome: r.outcome, ...(r.parts !== undefined ? { parts: r.parts } : {}),
        ...(r.segments !== undefined ? { segments: r.segments } : {}) };
      if (e.found && JSON.stringify(now) !== JSON.stringify(e.found)) {
        divergences.push({ kind: 'detected', at, now, recorded: e.found });
      }
      applied++;
    } else if (e.type === 'select' && (e.source === 'tree' || e.source === 'id' || e.source === 'list' ||
      e.source === 'double' || e.source === 'cleared')) {
      // Selections by pick and through the interface come back with their pick and api events; Pick...'s list's
      // (ui.ts), a double click's undoing its first click's pick, and the clearing after what acted on the selection
      // (ui.ts's thenClear: a menu's items replay as their overrides), as the selections they made.
      ui.select(resolve(e.paths) as number[], e.source === 'id' ? 'id' : 'api');
      applied++;
    } else if (e.type === 'camera') {
      show?.stopTurning();
      viewer.setCamera(e.camera);
      applied++;
    } else if (e.type === 'resize') {
      Object.assign(recorded, { width: e.width, height: e.height });
      if (e.side !== sideWidth()) await widen(e.side);
    } else if (e.type === 'pick') {
      // What the view's own picking finds at the recorded pixel now, then the click itself.
      if (Math.abs(canvas.clientWidth - recorded.width) > 0.5 || Math.abs(canvas.clientHeight - recorded.height) >
        0.5) divergences.push({ kind: 'viewSize', at, width: canvas.clientWidth, height: canvas.clientHeight,
        recordedWidth: recorded.width, recordedHeight: recorded.height });
      const r = canvas.getBoundingClientRect();
      const [cx, cy] = [r.left + e.x, r.top + e.y];
      const model = viewer.nodes;
      const hit = viewer.pickAt(cx, cy);
      const id = hit && model ? nodeForPick(model, hit.object, hit.faceIndex, ui.selection.level,
        hit.item) : undefined;
      const path = id !== undefined && model ? model.pathOf(id) : null;
      if (path !== e.path) divergences.push({ kind: 'picked', at, x: e.x, y: e.y, path, recorded: e.path ?? null });
      ui.pickAt(cx, cy, e.add);
      applied++;
    } else if (e.type === 'state' && k !== last) {
      // The view as it was then (at the start).
      pushAll(divergences, session.apply(e.state).map((problem) => ({ kind: 'state' as const, at, problem })));
      applied++;
    } else if (e.type === 'state') {
      // The end: the view as it was then.
      await session.idle();
      const now = session.state() as Record<string, unknown>;
      // (Hidden and shown paths in any order.)
      const text = (key: string, v: unknown) => JSON.stringify((key === 'hidden' || key === 'shown') &&
        Array.isArray(v) ? [...v].sort() : v);
      for (const key of ['cut', 'caps', 'render', 'meshing', 'tree', 'pick', 'instances', 'hidden', 'shown',
        'opacity', 'triangleEdges', 'revealed', 'unrevealed', 'edgeDetection', 'views', 'selected']) {
        // (Recordings before 2026-10-27 have no meshing, those before 2026-10-31 no shown, opacity nor triangle
        // edges.)
        // (Nor those before 2026-11-27 edge detection, nor those before 2026-11-28 reveal.)
        if (e.state[key] === undefined && ['meshing', 'shown', 'opacity', 'triangleEdges', 'edgeDetection', 'views',
          'revealed', 'unrevealed'].includes(key)) continue;
        // (The meshing settings recorded only: those before 2026-10-28 have no timeout.)
        if (key === 'meshing') now[key] = Object.fromEntries(Object.keys(e.state[key] as object).map((k) =>
          [k, (now[key] as Record<string, unknown>)[k]]));
        if (text(key, now[key]) !== text(key, e.state[key])) divergences.push({ kind: 'end', key, now: now[key],
          recorded: e.state[key] });
      }
      const [a, b] = [now.camera, e.state.camera] as CameraState[];
      const far = (x: number[], y: number[], tol: number) => x.some((v, i) => Math.abs(v - y[i]!) > tol);
      const scale = Math.max(1e-9, b!.height);
      if (far(a!.position, b!.position, 1e-6 * scale) || far(a!.target, b!.target, 1e-6 * scale) ||
        far(a!.up, b!.up, 1e-6) || Math.abs(a!.height - b!.height) > 1e-6 * scale) {
        divergences.push({ kind: 'endCamera', now: a!, recorded: b! });
      }
      applied++;
    }
  }
  } finally {
    show?.dispose();
    ui.remember = remember;
    ui.keepSelection = keep;
  }
  return { events: rec.events.length, steps, applied, divergences, ...timed() };
}


/** Controls renamed or moved: their paths in older recordings, and now (then FOLDERS_MOVED's, for the rest). */
const MOVED: Readonly<Record<string, string>> = {
  // (Recorded by its label while revealing, before controls had keys: the one control, its key its first name.)
  'Selection/Exit reveal': 'Selection/Reveal selected',
  'Selection/Details': 'Settings/Selected details',
  'Selection/Opacity': 'Selection/Transparency/Opacity',
  'Selection/Make transparent': 'Selection/Transparency/Make transparent',
  'Selection/Restore opacity': 'Selection/Transparency/Restore opacity',
  // (Rendering's before its folders.)
  ...Object.fromEntries(['Highlight colour', 'Highlight width (pixels)', 'Reveal alpha', 'Selection colour',
    'Alert colour', 'Custom background', 'Background', 'Edge lines', 'Edge width (pixels)']
    .map((n) => [`Rendering/${n}`, `Settings/Appearances/${n}`])),
  ...Object.fromEntries(['Shininess', 'Specular', 'Ambient light', 'Headlight', 'Reset lighting to defaults']
    .map((n) => [`Rendering/${n}`, `Settings/Lighting/${n}`])),
  ...Object.fromEntries(['Ambient occlusion', 'AO intensity', 'AO radius (pixels)', 'AO quality']
    .map((n) => [`Rendering/${n}`, `Settings/Ambient Occlusion/${n}`])),
  // (Into Settings.)
  'File/Theme': 'Settings/Theme',
  'File/Device': 'Settings/Device',
  'B-Rep Meshing/Device': 'Settings/Device',
  ...Object.fromEntries(['View/Axes', 'View/Cube', 'View/Tap marks', 'View/Tap mark ms', 'View/Look and fit',
    'Selection/Wait for double tap', 'Selection/Limit ms', 'Selection/Selected details',
    'Rendering/Antialiasing (SMAA)'].map((p) => [p, `Settings/${p.slice(p.indexOf('/') + 1)}`])),
  ...Object.fromEntries(['Caps on closed parts', 'Cap style', 'Hatch width (pixels)']
    .map((n) => [`Section/${n}`, `Settings/Section/${n}`])),
  'B-Rep Meshing/Angle (degrees)': 'Settings/B-Rep Meshing/Surface angle (degrees)',
  'B-Rep Meshing/Mesh again': MESH_AGAIN,
  // (Into View.)
  'Rendering/Edges': 'View/Render edges',
  'Rendering/Vertices': 'View/Render vertices',
};

/** Folders moved whole: an older path's start, and now. */
const FOLDERS_MOVED: readonly [RegExp, string][] = [
  [/^Rendering\/(Appearances|Lighting|Ambient Occlusion)\//, 'Settings/$1/'],
  [/^B-Rep Meshing\//, 'Settings/B-Rep Meshing/'],
  [/^Tree\//, 'View/'],
  [/^Rendering\/(Triangle edges|Mesh edge detection\.\.\.)$/, 'View/$1'],
  [/^Section\//, 'View/Section/'],
];

/** A control's recorded value as the control takes it now: Selected details' on or off, once a checkbox. */
export function legacyValue(path: string, value: unknown): unknown {
  if (path === 'Settings/Interaction/Selected details' && typeof value === 'boolean') return value ? 'on' : 'off';
  return value;
}

/**
 * A recorded control's path now: one renamed or moved (MOVED, FOLDERS_MOVED; then a setting moved within Settings
 * since, settings-store.ts's settingPath) at its new place; Look Along an Axis's Iso (recordings before 2026-11-27:
 * `iso`, the world's) and Iso X, Y and Z (before 2026-11-29: the file's axis up) the button that looks the same
 * (legacyIso), where one does.
 */
export function legacyPath(path: string, viewer?: Viewer): string {
  let p = MOVED[path] ?? path;
  if (p === path) {
    const f = FOLDERS_MOVED.find(([from]) => from.test(p));
    if (f) p = p.replace(f[0], f[1]);
  }
  if (p.startsWith('Settings/')) p = `Settings/${settingPath(p.slice('Settings/'.length))}`;
  if (p !== path) return p;
  const old = { Iso: 'iso', 'Iso X': 'isoX', 'Iso Y': 'isoY', 'Iso Z': 'isoZ' } as const;
  const m = /^View\/Look Along an Axis\/(Iso|Iso X|Iso Y|Iso Z)$/.exec(path);
  if (!m || !viewer) return path;
  // (`iso` was Iso of the file's axis up: the file's Iso Z or Iso Y, as upIso has it.)
  const view = old[m[1] as keyof typeof old], axes = viewer.gnomon.axesInWorld;
  const now = legacyIso(view === 'iso' ? upIso(axes) : view, axes);
  const name = AXIS_VIEWS.find((v) => v.view === now)?.name;
  return name ? `View/Look Along an Axis/${name}` : path;
}

/** The events replay applies (and so waits for the viewer before). */
const APPLIED = new Set<RecordedEvent['type']>(['load', 'edit', 'scene', 'ran', 'control', 'api', 'select', 'camera',
  'pick', 'state',
  'detection', 'exportMeshing', 'detect', 'look', 'roll']);

/** What a replay in real time shows besides the events themselves: the pointer, and the camera turning in drags. */
class Show {
  private readonly viewer: Viewer;
  private readonly marker = document.createElement('div');
  private hide?: ReturnType<typeof setTimeout>;
  private turning?: number;

  constructor(viewer: Viewer) {
    this.viewer = viewer;
    this.marker.className = 'replay-pointer';
    this.marker.hidden = true;
    document.body.append(this.marker);
  }

  event(events: readonly RecordedEvent[], k: number, maxPause: number): void {
    const e = events[k]!;
    if (e.type !== 'pointer') return;
    const r = this.viewer.renderer.domElement.getBoundingClientRect();
    this.marker.style.left = `${r.left + e.x}px`;
    this.marker.style.top = `${r.top + e.y}px`;
    clearTimeout(this.hide);
    if (e.phase === 'up' || e.phase === 'cancel') {
      this.hide = setTimeout(() => { this.marker.hidden = true; }, 300);
      return;
    }
    this.marker.hidden = false;
    if (e.phase !== 'down') return;
    // A press: the camera where the drag ends (the next camera event), reached over the drag's recorded time.
    const end = events.slice(k + 1).find((x) => x.type === 'camera');
    if (end?.type === 'camera') this.turn(end.camera, Math.min(end.t - e.t, maxPause));
  }

  private turn(to: CameraState, ms: number): void {
    this.stopTurning();
    const from = this.viewer.cameraState();
    const start = performance.now();
    const step = () => {
      const f = Math.min(1, (performance.now() - start) / Math.max(1, ms));
      this.viewer.setCamera(interpolateCamera(from, to, f));
      this.turning = f < 1 ? requestAnimationFrame(step) : undefined;
    };
    this.turning = requestAnimationFrame(step);
  }

  stopTurning(): void {
    if (this.turning !== undefined) cancelAnimationFrame(this.turning);
    this.turning = undefined;
  }

  /** The folders opened to show controls, to close again at the end. */
  private readonly opened: Folder[] = [];

  /** Shows a control about to change: its folders (and the panel) opened, the control scrolled to. */
  async reveal(c: Controller): Promise<void> {
    const closed: Folder[] = [];
    for (let f: Folder | undefined = c.parent; f; f = f.parent) if (f._closed) closed.unshift(f);
    for (const f of closed) {
      f.open();
      this.opened.push(f);
    }
    // While lil-gui's folders open (their animation), so the control is seen before it changes.
    if (closed.length) await new Promise((r) => setTimeout(r, 250));
    c.domElement.scrollIntoView({ block: 'nearest' });
  }

  /** Flashes a control as it changes. */
  flash(c: Controller): void {
    c.domElement.classList.remove('replay-flash');
    void c.domElement.offsetWidth;
    c.domElement.classList.add('replay-flash');
  }

  dispose(): void {
    this.stopTurning();
    clearTimeout(this.hide);
    this.marker.remove();
    for (const f of this.opened.reverse()) f.close();
  }
}
