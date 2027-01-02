// The viewer's controls, in lil-gui (docs/dev-notes.md): opening a local file or a URL (also by dropping files on
// the page, or ?model= in the page's address), full screen, zoom all, the views along the axes, the tree panel and
// hiding; a status line for what's loading and what went wrong. Every folder starts closed. The settings are in a
// lil-gui of their own shown in a modal (File's Settings...), the only ones remembered in this browser
// (settings-store.ts).

import * as THREE from 'three';
import { GUI } from 'three/addons/libs/lil-gui.module.min.js';
import { AppearanceKeys, describeTarget, type Diagnostic, otherModel, readAppearance, TARGETS, writeAppearance }
  from '@ncotb/cad-scene';
import { controlPath, installControlKeys, keyed, keyOf } from './control-keys.ts';
import { OpenError, openErrorCode, type Outcome } from './outcomes.ts';
import { AXIS_VIEWS, type Look, type LookMotion, type ViewName } from './camera.ts';
import { details } from './details.ts';
import { showAbout } from './about.ts';
import { catalogUrl, demoPicker } from './demo.ts';
import { VERSION } from './version.ts';
import { documentActivity, onReactivated, UpdateCheck, updateText } from './update-check.ts';
import { applyCustomBackground, applyTheme, hexColour, onSystemTheme, systemTheme, type ThemeChoice,
  VIEW_BACKGROUNDS } from './theme.ts';
import { askUrl, showBusy, showDialog } from './dialog.ts';
import { bench, showBenchResults } from './bench.ts';
import { installBack, reloadPage } from './back.ts';
import { formatIds, modelIds, nodesWithIds, parseIds, partsWithFaces, stepIdsOf } from './step-ids.ts';
import { count, faceCausesOf, itemDiagnostics, ofKind, problemCounts, showProblems, targetWarning }
  from './problems.ts';
import { loadSummary } from './load-summary.ts';
import { AXES, DEFAULT_SECTIONS, type SectionSettings } from './section.ts';
import { highlightForNode, highlightForPick, Highlighter, instancesOf, nodeForPick, nodesAlong, piecesOf, sphereOf,
  type PickLevel } from './selection.ts';
import { addSideHandle } from './side-handle.ts';
import { DEFAULT_RENDER, renderFor, type RenderSettings } from './style.ts';
import { DEVICE_PROFILES, type DeviceClass } from './device.ts';
import { applyModes, autoModes, followMedia, isNarrow, modes, modesApplied } from './input-modes.ts';
import { fits, readSettings, remembered, writeSettings } from './settings-store.ts';
import { HEAL_FIXES } from '@ncotb/cad-heal/options';
import { BACKEND_NAMES, defaultSettings, fallbackFor, knownBackends, MAX_DEFLECTION_ANGLE_DEGREES, profileSettings,
  TARGET_NAMES, timeoutFor, type TessellationSettings, importChanged, importChoicesOf } from './tessellation.ts';
import { MAX_MIN_ANGLE_DEGREES } from '@ncotb/tess-kerne/options';
import { ENCODING_NAMES, TEXT_ENCODINGS, type TextEncoding } from '@ncotb/step-import';
import { ICONS, nodeLabel, TreePanel } from './tree-panel.ts';
import { closePickList, showPickList } from './pick-list.ts';
import { clientInfo, showClientInfo } from './client-info.ts';
import { formatOf, INPUT_FORMATS } from './formats.ts';
import { gnomonShown } from './gnomon.ts';
import { choiceOf, defaultImportChoice, importLine, keptChoice, ownOf, type ImportChoice }
  from './import-choice.ts';
import { OptreePanel } from './optree-panel.ts';
import { linesOf, type OptreeRow } from './optree-rows.ts';
import { askPlacement, askStretch } from './scene-op-dialog.ts';
import { keptPlace, NO_PLACEMENT, opLine, placementChoice, subAssemblyText, unusedIds, type SceneOp }
  from './scene-ops.ts';
import { unplacedDefinitions } from './definitions.ts';
import { askImport } from './import-dialog.ts';
import { besideOf, contentUrl, fromFiles, fromUrl, handleTarget, hashOf, pickFiles, readAgain, saveFile,
  type SaveTarget, saveTarget, typedUrl, urlName, type Source } from './sources.ts';
import { askExport, type ExportChoice, rememberedExport, setExportMeshing, typedPast, type TypedRange }
  from './export-dialog.ts';
import { EXPORT_FORMATS, type ExportMeshing, exportMeshingOf, meshingOf, stepMeshesOf, writesMeshes }
  from './export-formats.ts';
import { appearanceOf, shownEdits } from './export-shown.ts';
import { cliCommand, shellLine } from './cli-command.ts';
import { DOUBLE_TAP_RANGE, TAP_MARK_RANGE, tapDefaults } from './tap-mark.ts';
import { DOUBLE_TAP_MS, visibleBox, WorkerLost, type Viewer } from './viewer.ts';
import { isLineKind, type AppearanceOverride, type NodeModel, type PathOverride, type Slot } from './model.ts';
import { LocalSession } from './session-host.ts';
import { connectedText, LOGIN_ASK_MS, RemoteSession, type LinkState } from './remote-session.ts';
import { OwnLayer, type LayerChange } from './override-layers.ts';
import { roundTrips, type FromConnection, type LoadMeasure, type RoundTrips, type ToConnection }
  from './connection.ts';
import { isRefused, sameJson, type Command, type Json, type Outcome as WorkOutcome,
  type OverrideChange, applyEdits, isEditFault, REFUSAL_MESSAGES, type RefusalData, sameRun, type TreeEdit }
  from '@ncotb/kerne-session';
import { decodeBlob } from '@ncotb/kerne-pipeline/blobs';
import { crossed } from '@ncotb/kerne-pipeline/pipeline-port';
import type { Outcome as RanOutcome } from '@ncotb/kerne-optree';
import { isProblem, leaves, type Optree } from '@ncotb/kerne-optree/text';
import { decodeImport } from '@ncotb/kerne-pipeline/import-op';
import { baseName, BINARY, fileOf, PACKED, pageTitle, savedNames, TEXT, treeFiles } from './tree-files.ts';
import type { Exported } from './export-model.ts';
import type { Pick } from './pick.ts';
import { appearanceOpen, closeAppearance, refreshAppearance, showAppearance } from './appearance-dialog.ts';
import { edgeRunShown, edgeValuesShown, showEdgeDetection, type EdgeRun } from './edge-dialog.ts';
import type { DetectOn, EdgeDetection } from './edges.ts';
import { compact } from './compact.ts';
import { closeMenu, type MenuEntry, showMenu } from './context-menu.ts';
import { fromKeyboard, nextTriangleEdges, shortcutOf } from './shortcuts.ts';
import { askScreenshot } from './screenshot-dialog.ts';
import { showLink } from './link-dialog.ts';
import { canCaptureTab, captureTab, composed, encode, modelRect, redrawWindow, type Rect } from './screenshot.ts';
import { filesOf, handlesOf, type FileHandle } from './file-handles.ts';

/** How many outcomes Ui.outcomes keeps. */
const OUTCOMES_KEPT = 50;

/** What the browser check reaches through `globalThis.ui`. */
/** A root a server offers files from: its number (an open's `root`), its name, and its models. */
export interface ServerRoot { index: number; name: string; files: { path: string; size: number }[] }

export interface Ui {
  /** Whether the server has another version (the title's badge, About). */
  updates: UpdateCheck;
  panel(): TreePanel | undefined;
  /** The selected nodes. */
  selected(): readonly number[];
  /** Selects nodes; `source`: the select event's, recorded (`id`: Select by ID's, when replaying it). */
  select(ids: readonly number[], source?: 'api' | 'id'): void;
  /** The selection settings. */
  selection: { level: PickLevel; multi: boolean; instances: boolean };
  hideSelected(): void;
  showSelected(): void;
  /** Reveals the selection (model.ts's Reveal), as Override Appearance's Reveal would, node by node. */
  revealSelected(): void;
  /** Hides everything but the selection and what holds it (NodeModel.others). */
  hideOthers(): void;
  /** Shows what Hide others hides (NodeModel.others), however it was hidden. */
  showOthers(): void;
  showAll(): void;
  /**
   * The selection made transparent at an opacity, or with `undefined` back to the file's: an override of opacity on
   * the nodes covering it (NodeModel.setOpacity).
   */
  setOpacity(alpha: number | undefined): void;
  zoomSelected(): void;
  /** Selects the parents of `ids` (by default the selection). */
  selectParent(ids?: readonly number[]): void;
  /**
   * Selects the children of `ids` (by default the selection): an assembly's placements, a part's faces, edges and
   * vertices groups, a group's faces, edges or vertices (turning on the tree's detail).
   */
  selectChildren(ids?: readonly number[]): void;
  /** Selects everything a click could at the pick level: every part, assembly or face, edge and curve shown. */
  selectAll(): void;
  /**
   * Inverts the selection at the pick level: selects what Select all would, less what's selected now (what's selected
   * that Select all wouldn't, at another level or hidden, is let go).
   */
  invertSelection(): void;
  /**
   * Selects the nodes with any of the STEP ids in the text (step-ids.ts's parseIds: `#12 345`), every placement;
   * faces through the tree's detail, turned on when an id is a face's. Says what wasn't found.
   */
  selectByIds(text: string): { selected: number; found: number[]; missing: number[]; bad: string[] };
  /**
   * The selection's details as the details panel shows them; `meshes`, as the context menu's Details shows them (a
   * part's mesh and a face's records too).
   */
  details(meshes?: boolean): string[];
  /**
   * Loads a model by URL, resolving with what the browser check's report has (`error` if it failed); `fetched`: its
   * bytes already fetched (from `fromUrl`), not fetched again; `subtree`: a node of its tree loaded alone (a tree
   * path).
   */
  openUrl(url: string, fetched?: Source, subtree?: string): Promise<Record<string, unknown>>;
  /**
   * Opens a model from local files (with a .gltf's .bin), as picked or dropped; `read`: already read (fromFiles);
   * `subtree` as openUrl's.
   */
  openFiles(files: File[], read?: Source, subtree?: string): Promise<Record<string, unknown>>;
  /**
   * The optree's file actions, where the viewer is its own server's client (`?pipeline=1`): `fresh`, an empty scene
   * in place of everything; `add`, a model's files imported into the scene as it is; `load`, a saved scene's files
   * (a packed file, or a text with its binary) in place of everything; `save`, the scene's files made, named, not
   * written anywhere. All but `save` resolve as openUrl does.
   */
  scenes?: {
    fresh(): Promise<Record<string, unknown>>;
    add(files: File[], choice?: Partial<ImportChoice>): Promise<Record<string, unknown>>;
    load(files: File[]): Promise<Record<string, unknown>>;
    save(request: { name: string; form: 'packed' | 'pair'; meshes?: boolean }):
      Promise<{ name: string; bytes: Uint8Array }[]>;
  };
  /**
   * An edit made again as a recording has it (the viewer as its own server's client): the files its imports read
   * given first, by their hashes; after a new scene with `fresh`. Resolves as openUrl does once its scene shows, at
   * once where the edit runs nothing.
   */
  /**
   * Where the viewer runs its own pipeline: settles once the page has joined its server's session (edits can't be
   * sent before).
   */
  joined?: Promise<void>;
  replayEdit?(edits: TreeEdit[], fresh: boolean, sources: { sha256: string; read(): Promise<Uint8Array> }[]):
    Promise<Record<string, unknown>>;
  /**
   * The optree pane, where the viewer is its own server's client: its rows as shown, edits of the optree sent (false
   * where one can't be made), its selection, and a row's menu (none: the pane's own).
   */
  optree?: {
    rows(): readonly OptreeRow[];
    edit(edits: TreeEdit[]): boolean;
    select(ids: readonly string[]): void;
    selected(): readonly string[];
    menu(row?: number): MenuEntry[];
  };
  /** The current model's URL, if it came from one. */
  currentUrl(): string | undefined;
  /** Settles once the tree, the highlight and the restored state have caught up with the meshes that arrived. */
  refreshed(): Promise<void>;
  /** Settles once the tree panel is done opening or closing. */
  treeSettled(): Promise<void>;
  /** Settles once the last model opened, by any means, has loaded or failed. */
  opened(): Promise<unknown>;
  /** The session's work under way, by its kind: an open's, meshing again, a detection run, an export. */
  working(): string | undefined;
  /** The current model's source: its name, size, SHA-256, and its File or URL. */
  source(): Source | undefined;
  /**
   * The kerne-cli convert command (its words) that makes the export these choices ask of the model shown, the same
   * bytes (cli-command.ts): Export's Copy CLI command. Where the choices apply the viewer's hiding and
   * opacity, it reads `<model>.appearance.json` beside the model, appearanceText's.
   */
  exportCommand(choice: ExportChoice): string[] | undefined;
  /** The model shown's appearance file (File's Save Appearance...): its overrides, the model, the reveal alpha. */
  appearanceText(): string | undefined;
  /**
   * An appearance file's overrides made the model's (File's Open Appearance...), the whole of them; its reveal alpha
   * Appearances' Reveal alpha. Resolves with what wasn't applied: the file's problems, the keys naming nothing.
   */
  applyAppearance(text: string): Promise<{ problems: Diagnostic[]; missing: string[] }>;
  /** These settings take effect through the controls (which follow). */
  setSections(s: SectionSettings): void;
  setRender(r: Partial<RenderSettings>): void;
  /** The meshing settings (B-Rep Meshing's), for the next model meshed or Mesh again; the controls follow. */
  setMeshing(s: Partial<TessellationSettings>): void;
  setTree(t: { open?: boolean; detail?: boolean }): void;
  setPickLevel(level: PickLevel): void;
  setInstances(on: boolean): void;
  /** Hides or shows nodes: an override of hiding on the nodes covering them (NodeModel.setHidden). */
  setHidden(ids: readonly number[], hidden: boolean): void;
  /** Exactly these overrides of these slots, by path (a state's: NodeModel.setOverrides); the paths not found. */
  setOverrides(list: readonly PathOverride[], slots?: readonly Slot[]): string[];
  /** One node's override exactly (the tree's Override Appearance...: NodeModel.setOverride), recorded. */
  setOverride(id: number, o: AppearanceOverride): void;
  /** The tree panel's state. */
  tree(): { open: boolean; detail: boolean };
  /** Look Along an Axis's Fit, and Settings' Look and fit (how a view that fits moves). */
  views(): { fit: boolean; motion: LookMotion };
  /** Sets them (the controls follow). */
  setViews(v: Partial<{ fit: boolean; motion: LookMotion }>): void;
  /**
   * Looks along a direction with an up (the world's), as a click on the view cube's corner or edge does: fitting as
   * Fit says, the other way with `shift`; recorded.
   */
  lookToward(dir: readonly number[], up: readonly number[], shift: boolean): void;
  /**
   * Rolls the view `degrees` about the line of sight (counterclockwise as seen; negative, clockwise), as a click on the
   * gnomon's origin box does; recorded.
   */
  roll(degrees: number): void;
  /** Mesh edge detection's values (edge-dialog.ts), for every load's detection too. */
  edgeDetection(): EdgeDetection;
  /** Mesh edge detection's values set, remembered in this browser (valid ones: edges.ts's detectionProblem). */
  setEdgeDetection(d: EdgeDetection): void;
  /** The B-rep meshing the page's later exports meet (Export's Meshing...: a replay of its choice). */
  setExportMeshing(m: ExportMeshing): void;
  /**
   * Mesh edge detection's Detect: edges detected again on every part with triangles, or (`selectionOnly`) the
   * selection's parts, those of them `on` says (by default those with no edges from the file); what it did, or why it
   * didn't.
   */
  detectEdges(d: EdgeDetection, selectionOnly: boolean, on?: DetectOn): Promise<EdgeRun>;
  /** No model to open at start: says how to open one. */
  empty(): void;
  /** Says something in the status line. */
  say(text: string, error?: boolean): void;
  /**
   * What an operation that finished has to say beyond the status line, in a modal with a list of `items` (not in the
   * browser check's plain ?check pages); resolves when it's closed. Never the console.
   */
  notice(key: string, title: string, intro: string, items?: readonly string[], error?: boolean): Promise<void>;
  /**
   * Whether Link to this view... spells out the settings whose defaults depend on the device (its Include device
   * defaults: the meshing profile and the edge style), even where they're this device's.
   */
  linkDeviceDefaults(): boolean;
  /** The view's address, for "Link to this view..." (set by the automation layer). */
  link?: () => string;
  /** Called with each model's source as an open (not Mesh again) reads it (set by the automation layer). */
  onSource?: (src: Source) => void;
  /**
   * A server's session, where the page is its client (kerne-cli serve): how the connection stands, how many times it
   * has joined, the number of the session's last event here, the users of the clients connected (one each), what the
   * network took (the server's round trips measured now, the last scene's telling), the files the server offers (its
   * roots'),
   * and a source of the server's opened for everyone (an `open` command: false where it couldn't be sent).
   */
  remote?: { state(): LinkState; joins(): number; seq(): number; connected(): string[];
    network(): Promise<{ roundTrips?: RoundTrips; scene?: LoadMeasure }>; roots(): Promise<ServerRoot[]>;
    open(source: Json): boolean; settled(): Promise<void>; quiet(): boolean };
  /** About's Reload (set by the automation layer; else a plain reload). */
  reload?: () => void;
  /** The controls (for the recorder, recorder.ts, and replay). */
  readonly gui: GUI;
  /** The settings' controls (Settings...), recorded and replayed as the rest are (their paths `Settings/...`). */
  readonly settings: GUI;
  /** Every control, the panel's and the settings'. */
  controls(): ReturnType<GUI['controllersRecursive']>;
  /** Every folder, the panel's and the settings'. */
  folders(): GUI[];
  /** The control at a path of keys (control-keys.ts's controlPath: `View/Render edges`), if there's one. */
  control(path: string): ReturnType<GUI['controllersRecursive']>[number] | undefined;
  /** The folder at a path of keys (`View/Section`), if there's one. */
  folder(path: string): GUI | undefined;
  /** Every folder's and control's path of keys, folders first, in the panel's order (the browser check pins it). */
  keys(): string[];
  /** How the operations ended (outcomes.ts), oldest first: the last OUTCOMES_KEPT. */
  outcomes(): Outcome[];
  /** Records how an operation ended (one of the automation layer's: a replay). */
  record(o: Outcome): void;
  /** Opens the Settings dialog; resolves when it's closed. */
  showSettings(): Promise<void>;
  /** Settings changed through their controls remembered (off while a replay sets them). */
  remember: boolean;
  /**
   * What acts on the selection leaves it selected rather than clearing it (`thenClear`): while an older recording,
   * made before the selection was cleared after, replays.
   */
  keepSelection: boolean;
  /** Mesh again (About's button), recorded as `About/Mesh again`. */
  meshAgain(): Promise<void>;
  /**
   * The file loaded again, the view kept, its models healed afresh as the settings ask (offered after a Mesh again
   * that turned healing or a fix off); recorded as `Mesh again/Load again`.
   */
  loadAgain(): Promise<void>;
  /** What happens, as it happens (for the recorder). */
  onEvent?: (e: UiEvent) => void;
  /** A click at a point of the page (client coordinates), as the view's own click handling does it. */
  pickAt(clientX: number, clientY: number, add: boolean): void;
}

/** What the UI reports as it happens: loads, selections (and where they came from), picks, the status line. */
/** A file an optree's import reads, as an edit's event names it: by its hash; from `url` where it came from one. */
export interface EditSource { name: string; sha256: string; size?: number; url?: string }

export type UiEvent =
  | { type: 'load'; url?: string; files?: File[]; subtree?: string }
  | { type: 'loaded'; report: Record<string, unknown> }
  | { type: 'select'; source: 'tree' | 'pick' | 'api' | 'id' | 'list' | 'double' | 'cleared'; ids: readonly number[] }
  | { type: 'pick'; clientX: number; clientY: number; add: boolean; id?: number; point?: number[] }
  | { type: 'status'; text: string; error: boolean }
  | { type: 'appearance'; id: number; override: AppearanceOverride }
  /** Mesh edge detection's values set. */
  | { type: 'detection'; detection: EdgeDetection }
  /** Export's Meshing... chosen, for the page's later exports (export-dialog.ts). */
  | { type: 'exportMeshing'; meshing: ExportMeshing }
  /** A view along a corner or an edge of the view cube (Viewer.onCubeLook), shift-clicked or not. */
  | { type: 'look'; dir: number[]; up: number[]; shift: boolean }
  /** The view rolled by a click on the gnomon's origin box (Viewer.onGnomonRoll): degrees, Viewer.roll's sense. */
  | { type: 'roll'; degrees: number }
  /** A run of Mesh edge detection, as it begins; `done` with what it did. */
  | { type: 'detect'; detection: EdgeDetection; selectionOnly: boolean; on: DetectOn; done: Promise<EdgeRun> }
  /**
   * An edit of the optree sent (the viewer as its own server's client): `fresh`, after a new scene (an import in
   * everything's place); `sources`, the files its imports read, which the page gave with it.
   */
  | { type: 'edit'; edits: TreeEdit[]; fresh?: boolean; sources?: EditSource[] }
  /** A run of the optree ended (the viewer as its own server's client): the operations that failed, by id. */
  | { type: 'ran'; failed: string[] }
  /** A new scene begun, or a saved scene's files loaded, in everything's place. */
  | { type: 'scene'; action: 'new' }
  | { type: 'scene'; action: 'load'; files: File[] }
  /** About's Mesh again pressed (or `Ui.meshAgain` called). */
  | { type: 'meshAgain' }
  /** Load again pressed (or `Ui.loadAgain` called). */
  | { type: 'loadAgain' };

/** How long the status line, and the details while nothing is selected, stay after they last changed. */
const HIDE_AFTER = 5000;
/** A status line longer than this many characters stays twice as long (a load's summary takes a while to read). */
const LONG_STATUS = 80;

/**
 * Shows an element again (fading it out after HIDE_AFTER with no change, by its `faded` class, unless `stay`): call it
 * whenever its content changes. `long`: a text longer than that, as it is when the time is up (the call may come
 * before the text is set), stays HIDE_AFTER more. Not faded while the pointer is over it or text in it is selected
 * (being copied): it fades HIDE_AFTER after the pointer leaves and the selection goes.
 */
function autoHide(el: HTMLElement, long = Infinity): (stay?: boolean) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const inUse = () => {
    const s = document.getSelection();
    return el.matches(':hover') || !!s && !s.isCollapsed && s.rangeCount > 0 &&
      el.contains(s.getRangeAt(0).commonAncestorContainer);
  };
  const fade = (then: () => void) => setTimeout(function wait() {
    if (inUse()) timer = setTimeout(wait, HIDE_AFTER);
    else then();
  }, HIDE_AFTER);
  return (stay = false) => {
    clearTimeout(timer);
    el.classList.remove('faded');
    timer = stay ? undefined : fade(() => {
      if ((el.textContent ?? '').length > long) timer = fade(() => el.classList.add('faded'));
      else el.classList.add('faded');
    });
  };
}

/** '1' once a physical keyboard has been seen in this browser (shortcuts.ts's fromKeyboard): the keys' hints shown. */
const KEYBOARD_KEY = 'kerne-gui.keyboard';

/** A control, as ordering it needs it. */
type Control = { domElement: HTMLElement };
/** lil-gui's insides that ordering its children needs: they're laid out in the order they're added. */
type Ordered = GUI & { $children: HTMLElement };

/** Lays out a folder's children, controls and folders mixed, in `order`: every one of them (else a caller's bug). */
function layOut(folder: GUI, order: readonly (Control | GUI)[]): void {
  const all = folder.children as unknown[];
  if (order.length !== all.length || !order.every((c) => all.includes(c))) throw new Error('layOut: not every child');
  const box = (folder as Ordered).$children;
  for (const c of order) box.append(c.domElement);
  const folders = order.filter((c): c is GUI => c instanceof GUI);
  (folder.controllers as unknown[]).splice(0, folder.controllers.length, ...order.filter((c) => !(c instanceof GUI)));
  folder.folders.splice(0, folder.folders.length, ...folders);
  all.splice(0, all.length, ...order);
}


export function buildUi(viewer: Viewer, status: HTMLElement, treeElement: HTMLElement, detailsElement: HTMLElement,
  client?: Worker, alone = false): Ui {
  installControlKeys();
  const gui = new GUI({ title: `kerne ${VERSION}`.trim() });
  // The settings (File's Settings...): a lil-gui of their own, not placed on the page (the dialog shows it), its
  // controls above its folders, each remembered once the user changes it (the end of this function).
  const sgui = new GUI({ title: 'Settings', autoPlace: false });
  sgui.domElement.classList.add('cv-settings');
  // A badge after the version in the title while the server has another (update-check.ts: checked when the tab becomes
  // active again), saying which in its tooltip; a click on it opens About (which says so too, as touch screens have no
  // tooltips) and doesn't fold the controls as the title does. Set lil-gui's title only by this: its title() replaces
  // the badge.
  const updates = new UpdateCheck();
  const badge = document.createElement('span');
  badge.className = 'update-badge';
  badge.setAttribute('role', 'button');
  badge.hidden = true;
  badge.innerHTML = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" '
    + 'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 6.5A5.5 5.5 0 0 0 3.2 4.6"/>'
    + '<path d="M2.5 9.5a5.5 5.5 0 0 0 10.3 1.9"/><path d="M3 1.8v3h3"/><path d="M13 14.2v-3h-3"/></svg>';
  (gui as unknown as { $title: HTMLElement }).$title.append(badge);
  badge.addEventListener('click', (e) => {
    e.stopPropagation();
    void about();
  });
  updates.listeners.add((s) => {
    const t = updateText(s);
    badge.hidden = !t;
    badge.title = t ?? '';
    badge.setAttribute('aria-label', t ?? '');
    badge.classList.toggle('ready', s.ready);
  });
  onReactivated(documentActivity(), () => void updates.check());
  // What the tree panel covers of the view's left (on narrow screens it lies over the view; elsewhere the view starts
  // at its edge, past its 1-pixel border): zoom all and zoom selected fit between it and the window's right edge, the
  // controls not left out (Viewer.setCovered).
  const side = document.getElementById('side');
  const covered = () => {
    const v = viewer.renderer.domElement.getBoundingClientRect(), t = side?.getBoundingClientRect();
    const over = t && !document.body.classList.contains('tree-closed') ? Math.min(t.right, v.right) - v.left : 0;
    viewer.setCovered(over > 1 ? Math.round(over) : 0);
  };
  if (side) new ResizeObserver(covered).observe(side);
  new ResizeObserver(covered).observe(viewer.renderer.domElement);
  // Where events go (ui.onEvent), usable before `ui` exists (say is called while the controls are being built).
  const hooks: { onEvent?: (e: UiEvent) => void } = {};
  const statusShown = autoHide(status, LONG_STATUS);
  // The gnomon rides above the status while it shows, however many lines it wraps to (index.html's #gnomon, by
  // --status-height): its height followed as it changes, fades or empties, the view drawn again (the gnomon is drawn
  // where its box is). Not while the gnomon is held (Viewer.gnomonHeld: a pointer on it), which it follows when let go.
  const statusHeight = () => {
    if (viewer.gnomonHeld) return;
    const h = status.classList.contains('faded') || !status.textContent ? 0 : status.getBoundingClientRect().height;
    const now = `${Math.round(h)}px`;
    if (document.documentElement.style.getPropertyValue('--status-height') === now) return;
    document.documentElement.style.setProperty('--status-height', now);
    viewer.redraw();
  };
  new ResizeObserver(statusHeight).observe(status);
  // (While held, the status lets the pointer through: grown meanwhile, it can reach over the cube, and would take a
  // mouse resting there, ending the hold.)
  viewer.onGnomonHeld = (held) => {
    document.documentElement.classList.toggle('cv-gnomon-held', held);
    if (!held) statusHeight();
  };
  new MutationObserver(statusHeight).observe(status, { attributes: true, attributeFilter: ['class'],
    childList: true, characterData: true, subtree: true });
  // Opens under way (a load, Mesh again): the status line stays while there are any (meshing can go quiet for longer
  // than HIDE_AFTER on one slow part), with a spinner (its `busy` class), fading only after the last ends: a plain one
  // while the file is read, healing's while healing is under way, meshing's while meshing is (its `healing` and
  // `meshing` classes: Viewer.loadPhase, told by onPhase; index.html).
  let opens = 0;
  const phase = () => {
    status.classList.toggle('healing', viewer.loadPhase === 'healing');
    status.classList.toggle('meshing', viewer.loadPhase === 'meshing');
  };
  const say = (text: string, error = false) => {
    if (text !== status.textContent) statusShown(opens > 0);
    status.textContent = text;
    status.classList.toggle('error', error);
    hooks.onEvent?.({ type: 'status', text, error });
  };
  let last: Source | undefined;
  // The source an undo or a redo of an open is opening again, until its model shows (or it fails); and the source of
  // the model shown.
  let reopening: Source | undefined;
  let shownSource: Source | undefined;
  viewer.onStatus = (text) => say(text);

  // With ?check in the address, what happened goes into the body's data-report for the browser check
  // (test/browser-check.ts), which reads the DOM.
  const check = new URLSearchParams(location.search).has('check');
  // A load's errors in a modal once it's done (problems.ts; its warnings only counted), but not in the browser check's
  // pages, whose input it would block, unless one asks for it (?check=dialogs).
  const problemsDialog = !check || new URLSearchParams(location.search).get('check') === 'dialogs';
  /**
   * A model that couldn't be opened: said in the status line and in an error modal (not in the browser check's plain
   * ?check pages, as the problems dialog).
   */
  // How operations ended, as data (outcomes.ts): the status line and the dialogs say the same in words.
  const outcomes: Outcome[] = [];
  const record = (o: Outcome) => {
    outcomes.push(o);
    if (outcomes.length > OUTCOMES_KEPT) outcomes.shift();
  };
  const failed = (what: string, e: unknown) => {
    const message = (e as Error).message;
    record({ op: 'open', name: what, ok: false, code: openErrorCode(e),
      ...(e instanceof OpenError && e.status !== undefined ? { status: e.status } : {}) });
    say(`${what}: ${message}`, true);
    if (problemsDialog) void showDialog({ key: 'openFailed', title: `Could not open ${what}`, error: true,
      body: [message],
      buttons: [{ label: 'OK', value: 'ok', primary: true }] });
  };
  /**
   * What an operation that finished has to say beyond the status line (export's warnings, what Mesh again didn't find
   * again, replay's divergences...), in a modal, a list scrolling on its own; never in the console. Gated as the
   * problems dialog (?check pages: only with ?check=dialogs). Resolves when it's closed (at once where not shown).
   */
  const notice = async (key: string, title: string, intro: string, items: readonly string[] = [], error = false):
    Promise<void> => {
    if (!problemsDialog) return;
    await showDialog({ key, title, error, body: [intro, ...(items.length ? [items.map((i) => [i])] : [])],
      buttons: [{ label: 'OK', value: 'ok', primary: true }] });
  };
  // After a Mesh again that turned healing (`['healing']`) or fixes off: the models stay as they were healed, which
  // only loading the file again undoes; Load again offered.
  const healingKept = async (name: string, off: readonly string[]) => {
    if (!problemsDialog) return;
    const what = off[0] === 'healing' ? 'Turning healing off' : `Turning off ${off.join(', ')}`;
    const r = await showDialog({ key: 'healingKept', title: `${name}: still healed`, body: [`${what} undoes nothing `
      + 'already healed: the models were meshed again as they are' + (off[0] === 'healing' ? '.'
      : ', healed again with the fixes on.') + ' Load the file again to start from its models as the file has them, '
      + 'healed as the settings ask now.'],
    buttons: [{ label: 'Load again', value: 'load', primary: true }, { label: 'OK', value: 'ok' }] });
    if (r.button === 'load') await ui.loadAgain();
  };
  const report = (r: object) => { if (check) document.body.dataset.report = JSON.stringify(r); };
  // Meshing again (the same model, other settings) keeps the view: the camera and the planes (Viewer.load's `keep`),
  // the appearance overrides by their paths (set with the tree: a part's detail's by its path below the part, before
  // its mesh is there), and the selected nodes, restored as the nodes they name arrive (faces, edges and vertices only
  // with their part's mesh or model); what never arrives (a node gone, or a selected face, edge or vertex of a part
  // that fails this time) is counted in the status line, its paths in a modal once done (notice). The new tree is
  // expanded as the last was, and scrolled to the same row at its top, again as rows arrive above it, until the user
  // scrolls or clicks in it.
  let restore: { overrides: PathOverride[]; lost: string[]; selected: string[]; expanded: string[];
    top?: { path: string; offset: number } } | undefined;
  const restoreNodes = () => {
    const nodes = viewer.nodes;
    if (!restore || !nodes) return;
    if (!restore.selected.length) return;
    const sel = restore.selected.flatMap((p) => nodes.find(p) ?? []);
    if (sel.length !== selected.length) select(sel, 'api', false);
  };
  const anchorTree = () => {
    const id = restore?.top && viewer.nodes?.find(restore.top.path);
    if (id !== undefined && panel) panel.scrollToRow(id, restore!.top!.offset);
  };
  // The open model's file, for Save original... and Export... (their controls made with the File folder, below).
  let saving: Source | undefined;
  let saveControl: { enable(on?: boolean): unknown; disable(): unknown } | undefined;
  let appearanceControls: { enable(on?: boolean): unknown; disable(): unknown }[] = [];
  let exportControl: { enable(on?: boolean): unknown; disable(): unknown } | undefined;
  let screenshotControl: { enable(on?: boolean): unknown; disable(): unknown } | undefined;
  let undoControl: { enable(on?: boolean): unknown; disable(): unknown } | undefined;
  let redoControl: { enable(on?: boolean): unknown; disable(): unknown } | undefined;
  /**
   * The model meshed again, the view kept (Mesh again): from the model worker's models in place (healed again there
   * where the healing changed), or by loading the file again where the worker hasn't them (or `fresh`: Load again);
   * `as` the settings to mesh with instead of the controls' (a model lost with the model worker, made again as it
   * was: the controls back after). Healing or a fix turned off undoes nothing healed: once meshed in place, a dialog
   * says so and offers Load again.
   */
  /**
   * Work of the page's own (meshing again, a detection run, an export) as its session's (session-host.ts): done by
   * `run` once the session has begun it; undefined where the session refuses it for other work under way. Where the
   * session has no scene yet (the model still on its way), it's the page's doing alone.
   */
  const ownWork = <T>(cmd: Extract<Command, { type: 'mesh' | 'detect' | 'export' }>, run: () => Promise<T>,
    outcome?: (result: T) => WorkOutcome, stop?: () => void): Promise<T> | undefined => {
    const r = local!.work(cmd, run, outcome, stop);
    if (!isRefused(r)) return r;
    return r.code === 'session.nothingOpen' ? run() : undefined;
  };
  const meshAgain = async (as?: Partial<TessellationSettings>, fresh = false, told = false) => {
    if (!last) return;
    // (A server's scene is meshed there, for everyone: asked of it, and loaded again here once it says so, `told`.)
    if (remote && !told) {
      syncSettings();
      session.send({ type: 'mesh' });
      return;
    }
    if (remote) return meshHere(as, fresh);
    const name = last.name;
    const done = ownWork({ type: 'mesh' }, () => meshHere(as, fresh));
    if (!done) say(`${name}: being exported; mesh again once the file is made`, true);
    return done;
  };
  const meshHere = async (as: Partial<TessellationSettings> | undefined, fresh: boolean) => {
    if (!last) return;
    const nodes = viewer.nodes;
    const top = panel?.topRow();
    restore = { overrides: nodes?.overrides() ?? [], lost: [], selected: nodes ? selected.map((id) =>
      nodes.pathOf(id)) : [], expanded: nodes && panel ? panel.expanded().map((id) => nodes.pathOf(id)) : [],
      ...(nodes && top ? { top: { path: nodes.pathOf(top.id), offset: top.offset } } : {}) };
    const before = as ? Object.fromEntries(Object.keys(as).map((k) => [k, viewer.settings[k as keyof
      TessellationSettings]])) as Partial<TessellationSettings> : undefined;
    if (as) ui.setMeshing(as);
    // (What's turned off of the healing the models had, said after: healing itself, else the fixes.)
    const had = viewer.model?.meshedWith, s = viewer.settings;
    const off = as || fresh || !had?.heal ? [] : !s.heal ? ['healing'] : HEAL_FIXES.filter((f) => had.healFixes[f]
      && !s.healFixes[f]);
    // (Read with other importers' choices: from the file again.)
    if (had && importChanged(had, s)) fresh = true;
    const done = open(async () => last, last.name, true, { fresh, off });
    if (before) void done.finally(() => ui.setMeshing(before));
    return done;
  };
  // The model in the view: the box of the pixels it covers (Viewer.modelCover), looked for within its sphere's box in
  // the view (the tree panel, the controls and what else is over the view ignored: the model's drawn under them);
  // undefined when none of it is in the view.
  const modelArea = (): Rect | undefined => {
    const circle = viewer.modelCircle();
    const box = circle && modelRect(circle, viewRect());
    return box && viewer.modelCover(box);
  };
  // Screenshot...: what to take (screenshot-dialog.ts), where to save it asked while the dialog's click still lets
  // the page open the save dialog, then taken (the dialog gone), put on the image's background (composed) and
  // written. Tab capture asks the browser first, so it's taken first; if the save dialog then needs a click of its
  // own, a second dialog asks for one. Sizes in device pixels: the model's at the canvas's resolution (its pixels read
  // one to one), the window's at the screen's.
  const viewRect = (): Rect => {
    const r = viewer.renderer.domElement.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  };
  const canvasScale = () => viewer.renderer.domElement.width / viewRect().width;
  const screenshot = async () => {
    const model = viewer.model;
    if (!model) return;
    const area = modelArea(), k = canvasScale(), dpr = window.devicePixelRatio || 1;
    const win = { width: Math.round(window.innerWidth * dpr), height: Math.round(window.innerHeight * dpr) };
    const choice = await askScreenshot({
      ...(area ? { model: { width: Math.round(area.width * k), height: Math.round(area.height * k) } } : {}),
      window: win, tab: canCaptureTab(), background: `#${viewer.backgroundColor().toString(16).padStart(6, '0')}` });
    if (!choice) return;
    const ext = choice.format === 'png' ? '.png' : '.jpg';
    const name = `${model.name.replace(/\.[^.]*$/, '') || 'model'}${ext}`;
    const type = { description: choice.format === 'png' ? 'PNG image' : 'JPEG image', mime: `image/${choice.format}`,
      ext };
    const target = async () => {
      try {
        return await saveTarget(name, type);
      } catch (e) {
        if (!['SecurityError', 'NotAllowedError'].includes((e as Error).name)) throw e;
        const r = await showDialog({ key: 'saveScreenshot', title: 'Save the screenshot', body: [`${name} is taken.`],
          buttons: [{ label: 'Save...', value: 'save', primary: true }, { label: 'Cancel', value: 'cancel' }] });
        return r.button === 'save' ? saveTarget(name, type) : undefined;
      }
    };
    const background = parseInt(choice.background.slice(1), 16);
    // (Only the model, as PNG, has a transparent background.)
    const clear = choice.what === 'model' && choice.transparent && choice.format === 'png';
    try {
      const tab = choice.what === 'window' && choice.how === 'tab';
      let image = tab ? await captureTab() : undefined;
      const t = await target();
      if (!t) return;
      if (!image) {
        // (The dialog gone from the page before it's taken.)
        await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
        if (choice.what === 'model') {
          const now = modelArea();
          if (!now) throw new Error('the model is out of view');
          image = viewer.viewImage(now, Math.round(now.width * canvasScale()), { transparent: clear, background });
        } else {
          image = await redrawWindow(viewer.renderer.domElement, () => viewer.snapshot({ background }),
            Math.round(window.innerWidth * (window.devicePixelRatio || 1)));
        }
      }
      image = composed(image, choice.width, choice.height, choice.border, clear ? undefined : choice.background);
      const blob = await encode(image, choice.format, choice.background);
      await t.write([blob]);
      say(`${t.how} ${name} (${image.width} x ${image.height})`);
    } catch (e) {
      say(`screenshot ${name}: ${(e as Error).message}`, true);
      void showDialog({ key: 'screenshotFailed', title: `Could not take ${name}`, error: true,
        body: [(e as Error).message],
        buttons: [{ label: 'OK', value: 'ok', primary: true }] });
    }
  };
  // (With the model open: its file and author, objects and triangles, as they are now; its metadata.)
  // About's rendering benchmark (bench.ts): a busy note while it runs, its progress there (the share of cases done,
  // the case being drawn) and on the status line.
  const benchmark = async () => {
    const model = panel?.model;
    if (!model || viewer.loading) return say('the benchmark needs the model loaded and meshed', true);
    const what = 'Drawing the model in each case, in rounds: a few minutes.';
    const done = showBusy('benchmarking', 'Rendering benchmark', what);
    let r;
    try {
      r = await bench(viewer, model, (p) => {
        const pct = Math.round(100 * p.done / p.of);
        done.tell(`${what} ${pct}% (round ${p.round} of ${p.rounds}: ${p.next})`);
        say(`benchmark: ${pct}%`);
      });
    } finally {
      done();
    }
    say('benchmark done');
    await showBenchResults(r);
  };
  // A client's network, for About: the last scene's telling (the connection's), and the server's round trips now.
  let measured: LoadMeasure | undefined;
  const serverRoundTrips = async (n = 9): Promise<RoundTrips | undefined> => {
    const ms: number[] = [];
    for (let i = 0; i < n; i++) {
      const from = performance.now();
      const r = await fetch(new URL('session.json', document.baseURI), { cache: 'no-store' }).catch(() => undefined);
      if (!r?.ok) break;
      await r.arrayBuffer();
      ms.push(Math.round((performance.now() - from) * 10) / 10);
    }
    return roundTrips(ms);
  };
  const networkRows = async (): Promise<[string, string][]> => {
    const t = await serverRoundTrips(), l = measured;
    return [...t ? [['Server round trip', `${t.median} ms (${t.min} to ${t.max}, of ${t.n})`] as [string, string]]
      : [], ...l ? [['Scene received', `${(l.ms / 1000).toFixed(2)} s, ${l.blobs.toLocaleString()} blobs, `
      + `${(l.bytes / 1e6).toFixed(2)} MB`] as [string, string]] : []];
  };
  const about = async () => {
    const network = remote ? await networkRows() : [];
    const m = viewer.model, s = m && viewer.stats();
    const author = typeof m?.properties.author === 'string' ? ` (${m.properties.author})` : '';
    return showAbout(m && s ? { rows: [['File', m.name + author], ...m.subtree !== undefined
      ? [['Sub-tree', m.subtree] as [string, string]] : [],
      ['Objects', `${s.objects.toLocaleString()} (${s.meshes.toLocaleString()} meshes)`],
      ['Triangles', s.triangles.toLocaleString()], ...network], properties: m.properties, stretched: m.stretched,
    file: { name: m.name, ...(m.subtree !== undefined ? { subtree: m.subtree } : {}),
      ...(m.published ? { published: m.published } : {}) },
    problems: () => void showProblems(m.name, m.diagnostics ?? [], undefined, m.meshing, m.summary),
    benchmark: () => void benchmark() } : undefined,
    updates, () => ui.reload ? ui.reload() : reloadPage(),
    () => void showClientInfo(clientInfo(viewer.renderer, viewer.device)),
    () => viewer.clearCache().then(() => {
      record({ op: 'clearCache', ok: true });
      say('mesh cache cleared');
    }, (e: Error) => {
      record({ op: 'clearCache', ok: false });
      say(`mesh cache not cleared: ${e.message}`, true);
      throw e;
    })).then((r) => {
      if (r === 'meshAgain') void ui.meshAgain();
    });
  };
  // A node's path in the whole file: in a partial load (ModelInfo.subtree) the sub-tree's path, then the node's below
  // the loaded root, so it names the same node whichever way the file is loaded next.
  const filePath = (id: number) => {
    const p = viewer.nodes!.pathOf(id), sub = viewer.model?.subtree;
    if (sub === undefined) return p;
    const i = p.indexOf('/');
    return i < 0 ? sub : sub + p.slice(i);
  };
  const copyTreePath = async (id: number) => {
    const path = filePath(id);
    let ok = true;
    try { await navigator.clipboard.writeText(path); } catch { ok = false; }
    record({ op: 'copyPath', path, ok });
    say(ok ? `copied ${path}` : `couldn't copy to the clipboard: ${path}`, !ok);
  };
  // File's Export... (the whole model, its Sub-tree field empty), or a node's (its path in the model as loaded, the
  // file named after the node).
  const exportFile = async (subtree = '', nodeName?: string) => {
    const src = saving;
    const nodes = viewer.nodes, graph = viewer.graph;
    if (!src || !nodes || !graph) return;
    if (viewer.loading) return say(`${src.name}: still loading; export once it's meshed`, true);
    // (The session's rule, a server's too: an export waits for other work, as other work waits for it.)
    if (local && session.shared.work) return say(`${src.name}: busy; export once that's done`, true);
    const was = rememberedExport().meshing;
    const brep = graph.scene.parts.some((p) => p.brep);
    const choice = await askExport({ ...rememberedExport(), subtree }, (f) => exportMeshingOf(viewer.settings, f),
      brep, async (c) => {
        // Copy CLI command: the command copied, the appearance file it reads saved beside the model.
        const words = ui.exportCommand(c), text = c.shown ? ui.appearanceText() : undefined;
        if (!words) return;
        if (text !== undefined) {
          const name = words[words.indexOf('--appearance') + 1]!;
          const how = await saveFile(name, new TextEncoder().encode(text).buffer as ArrayBuffer);
          if (how === 'cancelled') return say(`not copied: the command reads ${name}, which wasn't saved`, true);
        }
        const line = shellLine(words);
        try {
          await navigator.clipboard.writeText(line);
          say(`copied: ${line}`);
        } catch {
          say(`the command (not copied: no clipboard here): ${line}`);
        }
      });
    if (!choice) return;
    // (Meshing...'s choice, kept for the page's later exports: recorded, so a replay keeps it too.)
    if (choice.meshing && JSON.stringify(choice.meshing) !== JSON.stringify(was)) {
      hooks.onEvent?.({ type: 'exportMeshing', meshing: { ...choice.meshing } });
    }
    const { shown, meshing: _m, target: _t, ...options } = stepMeshesOf(choice, brep);
    const f = EXPORT_FORMATS[choice.format];
    // The model's name without its extension (.stpZ, .glb, ...), or the node's.
    const base = (nodeName && choice.subtree ? nodeName.replace(/[\\/:*?"<>|]/g, '_') : src.name.replace(/\.[^.]*$/,
      '')) || 'model';
    const name = `${base}${f.ext}`;
    const fail = (e: unknown) => {
      say(`exporting ${name}: ${(e as Error).message}`, true);
      void showDialog({ key: 'exportFailed', title: `Could not export ${name}`, error: true,
        body: [(e as Error).message,
        ...(e instanceof WorkerLost ? [`The model's meshes were with it, so ${src.name} is being loaded and meshed ` +
          'again, the view as it was.'] : [])], buttons: [{ label: 'OK', value: 'ok', primary: true }] });
    };
    try {
      const target = await saveTarget(name, { description: f.label, mime: f.mime, ext: f.ext });
      if (!target) return;
      say(`exporting ${name}...`);
      // (A client's export is the server's work: what the page shows goes as its own overrides, laid there over the
      // session's.)
      const edits = shown && !remote ? shownEdits(graph.scene, nodes, graph, viewer.render.revealAlpha) : undefined;
      // (The page blocked meanwhile: its meshes are lent to the model worker, Viewer.exportModel.)
      const done = showBusy('exporting', `Exporting ${name}`, remote ? 'The server is making the file.'
        : 'The view is paused until the file is made.');
      let r;
      try {
        // (Its meshes meet the meshing chosen for it, else the viewer's, under the target chosen, else the format's;
        // parts with none that do are meshed for it, told as they are.)
        const request = { ...options, name: base, bin: `${base}.bin`, mtl: `${base}.mtl`,
          ...(writesMeshes(options) ? { meshing: meshingOf(choice, (x) => exportMeshingOf(viewer.settings, x)) }
            : {}) };
        r = remote ? await remoteExport({ ...request, ...(shown ? { applyShown: true, overrides: own!.entries() }
          : {}) }, (n, total) => done.tell(`Meshing ${n} of ${total} parts for the export.`))
          : await (ownWork({ type: 'export', request: { format: choice.format, name } }, () => viewer.exportModel({
            ...request, ...(edits ? { shown: { materials: edits.materials, overrides: edits.overrides } } : {}) },
          (n, total) => done.tell(`Meshing ${n} of ${total} parts for the export; the view is paused until the file `
            + 'is made.'))) ?? Promise.reject(new Error('other work is under way')));
      } finally {
        done();
      }
      // (Parts failing the meshing target, the export aborted by the dialog's choice: nothing written.)
      if (r.refused) {
        say(`${name} not exported: parts fail its target`, true);
        record({ op: 'export', name, ok: false, refused: true });
        await showDialog({ key: 'exportRefused', title: `${name} not exported`, error: true,
          body: ['Parts fail the export\'s target, and the export was to be refused so: nothing was written (the file '
            + 'chosen, where the browser made one, is left as it made it).', r.diagnostics.filter((d) =>
            d.severity !== 'info').map((d) => [d.message])], buttons: [{ label: 'OK', value: 'ok', primary: true }] });
        return;
      }
      await target.write(r.chunks as BlobPart[]);
      const size = r.chunks.reduce((n, c) => n + (typeof c === 'string' ? new Blob([c]).size : c.length), 0);
      const warnings = [...edits?.warnings ?? [], ...r.diagnostics.filter((d) => d.severity !== 'info')]
        .map((d) => d.message);
      let bin = '';
      const second = f.second;
      if (r.bin && second) {
        // (A second click, for the save dialog of the file beside it: a .gltf's .bin, an OBJ's .mtl.)
        const file = `${base}${second.ext}`;
        const again = await showDialog({ key: 'saveBin', title: `Save ${file}`,
          body: [`${name} names its ${second.label} ${file}: save it beside it, in the same folder.`],
          buttons: [{ label: `Save ${second.ext}...`, value: 'save', primary: true },
            { label: 'Skip', value: 'skip' }] });
        const t = again.button === 'save' ? await saveTarget(file, { description: second.label,
          mime: second.mime, ext: second.ext }) : undefined;
        if (t) {
          await t.write([r.bin as BlobPart]);
          bin = ` and ${file}`;
        } else bin = ` (not its ${file})`;
      }
      record({ op: 'export', name, ok: true, how: target.how === 'saved' ? 'saved' : 'downloaded', bytes: size,
        ...(r.bin ? { bin: bin.startsWith(' and') ? 'saved' as const : 'skipped' as const } : {}),
        warnings: warnings.length });
      const amount = size < 1e6 ? `${Math.max(1, Math.round(size / 1e3))} KB` : `${(size / 1e6).toFixed(1)} MB`;
      say(`${target.how === 'saved' ? 'exported' : 'downloaded'} ${name}${bin}, ${amount}` +
        (warnings.length ? `; ${count(warnings.length, 'warning')}: ${warnings[0]}` : ''), warnings.length > 0);
      if (warnings.length) void notice('exportWarnings', `Exported ${name}: ${count(warnings.length, 'warning')}`,
        'What couldn\'t be '
        + 'written as the view shows it, and the exporter\'s warnings:', warnings);
    } catch (e) {
      record({ op: 'export', name, ok: false, ...(e instanceof WorkerLost ? { lost: true as const } : {}) });
      fail(e);
      // The model worker lost with the page's meshes (Viewer.exportModel): the model made again as it was.
      // (The error dialog says so; the status line then follows the load.)
      if (e instanceof WorkerLost) void meshAgain(viewer.model?.meshedWith);
    }
  };
  // The last open's, however it began (a control, a dialog, a dropped file, cadViewer), for cadViewer.idle.
  let opening: Promise<unknown> = Promise.resolve();
  // (`again`, Mesh again's: `fresh` the file loaded again, not meshed in place; `off` what it turned off of the
  // healing the models had.)
  const open = (get: () => Promise<Source | undefined>, what: string, keep = false,
    again: { fresh: boolean; off: readonly string[] } = { fresh: false, off: [] }):
    Promise<Record<string, unknown>> => (opening = opened(get, what, keep, again));
  const opened = async (get: () => Promise<Source | undefined>, what: string, keep: boolean,
    again: { fresh: boolean; off: readonly string[] }): Promise<Record<string, unknown>> => {
    if (opens++ === 0) status.classList.add('busy');
    try {
      say(`loading ${what}...`);
      const src = await get();
      if (!src) {
        say('');
        return { cancelled: true };
      }
      if (remote && !src.remote) {
        throw new Error('this viewer shows a server\'s session: open one of the server\'s files');
      }
      const t = performance.now();
      syncSettings();
      let gen = viewer.nextLoad();
      last = src;
      if (!keep) {
        restore = undefined;
        if (!src.remote) ui.onSource?.(src);
      }
      // Mesh again: the model worker's scene meshed again in place where it can, else the file loaded again.
      let inPlace = false;
      // (Why Mesh again loaded the file again instead, said once it's done.)
      let fellBack = '';
      if (keep && !again.fresh) {
        try {
          inPlace = await viewer.meshAgain();
        } catch (e) {
          fellBack = (e as Error).message;
          gen = viewer.nextLoad();
        }
      }
      // (A file loaded again has no bytes kept: read again, checked against what it was when it loaded.)
      let changed = '';
      if (!inPlace && !src.bytes && !src.remote) {
        const again = await readAgain(src);
        if (!again.same) {
          changed = '; the file had changed since it was loaded: meshed as it is now';
          Object.assign(src, { size: again.bytes.byteLength, sha256: await hashOf(again.bytes) });
        }
        src.bytes = again.bytes;
      }
      if (!inPlace) await viewer.load(src, { keep });
      if (!viewer.latest(gen)) return { superseded: true };
      restoreNodes();
      panel?.refresh();
      anchorTree();
      // (Text encoding's Auto says the guess for this model.)
      relabelEncoding();
      const lost = restore ? { overrides: restore.lost, selected: restore.selected.filter((p) =>
        viewer.nodes?.find(p) === undefined) } : { overrides: [], selected: [] };
      restore = undefined;
      fitPlanes();
      const s = viewer.stats()!;
      const m = viewer.model!;
      // The summary (load-summary.ts; nothing of meshing for a model with nothing to mesh: a glTF's, a STEP file's
      // tessellated geometry), kept for the problems dialog.
      const diagnostics = m.diagnostics ?? [];
      const problems = problemCounts(diagnostics);
      const w = m.meshedWith;
      m.summary = loadSummary({ ms: performance.now() - t, triangles: s.triangles,
        ...(m.parts ? { parts: { total: m.parts.total, failed: m.parts.failed } } : {}),
        ...(m.meshing ? { meshing: m.meshing } : {}), ...(w ? { profile: w.profile } : {}),
        ...(w?.target ? { target: w.target } : {}),
        errors: ofKind(diagnostics, 'error').length, warnings: ofKind(diagnostics, 'warning').length });
      const errors = (m.diagnostics ?? []).some((d) => d.severity === 'error');
      const counts = [];
      if (lost.overrides.length) {
        counts.push(`${lost.overrides.length} appearance override${lost.overrides.length === 1 ? '' : 's'}`);
      }
      if (lost.selected.length) counts.push(`${lost.selected.length} selected`);
      const notRestored = counts.length ? `; ${counts.join(' and ')} not found again` : '';
      say(`${src.name}: ${m.summary}` + (problems ? ' (details from the About box)' : '') + notRestored + changed,
        !!changed);
      // Then the modals, one after another: the problems dialog by itself for errors only (warnings are only counted
      // here, and listed from About), what Mesh again didn't find again, and why it loaded the file again.
      const modals: (() => Promise<void>)[] = [];
      if (errors && problemsDialog) {
        modals.push(() => showProblems(src.name, m.diagnostics ?? [], undefined, m.meshing, m.summary));
      }
      if (notRestored) modals.push(() => notice('notFoundAgain', `${src.name}: not found again`,
        'Meshed again, these weren\'t found '
        + 'in the new meshes (such as the faces of a part that failed this time), so they were let go:',
      [...lost.overrides.map((p) => `appearance override: ${p}`), ...lost.selected.map((p) => `selected: ${p}`)]));
      if (fellBack) modals.push(() => notice('loadedAgain', `${src.name}: loaded again`,
        'Meshing again from the models already '
        + `read failed, so the file was read and meshed again: ${fellBack}`));
      if (inPlace && again.off.length) modals.push(() => healingKept(src.name, again.off));
      void modals.reduce((p, f) => p.then(f), Promise.resolve());
      const box = visibleBox(viewer.display);
      const r: Record<string, unknown> = { name: src.name, seconds: (performance.now() - t) / 1000, parts: m.parts,
        stats: s, box: [box.min.toArray(), box.max.toArray()],
        camera: { top: viewer.camera.top, target: viewer.controls.target.toArray() },
        ...(notRestored ? { notRestored: lost } : {}) };
      record({ op: 'open', name: src.name, ok: true, ...(changed ? { changed: true as const } : {}),
        ...(notRestored ? { notFoundAgain: lost } : {}), ...(fellBack ? { fellBack: true as const } : {}) });
      report(r);
      hooks.onEvent?.({ type: 'loaded', report: r });
      return r;
    } catch (e) {
      failed(what, e);
      if (reopening && reopening === last) {
        // An undo's or a redo's open that gave no model: the model still shown told to the session as opened, so it
        // and the view agree again (the step can be tried again: it's the undo of this open).
        reopening = undefined;
        session.failed();
        const nodes = viewer.nodes;
        if (shownSource && nodes) {
          last = shownSource;
          session.opened(shownSource, nodes.overrides().map(({ path, ...o }): OverrideChange => [path, o]));
          stepControls();
        }
      }
      report({ error: (e as Error).message, errorCode: openErrorCode(e) });
      hooks.onEvent?.({ type: 'loaded', report: { error: (e as Error).message } });
      return { error: (e as Error).message };
    } finally {
      if (--opens === 0) {
        status.classList.remove('busy');
        statusShown();
      }
    }
  };
  // (`subtree`: a node of the file's tree loaded alone, Source.subtree.)
  const openFiles = (files: File[], read?: Source, subtree?: string) => files.length ? (loadTold({
    type: 'load', files, ...(subtree ? { subtree } : {}) }), open(async () => {
    const src = read ?? await fromFiles(files);
    if (!src) {
      throw new OpenError('noModel', `no model among the files (${Object.values(INPUT_FORMATS)
        .flatMap((f) => f.extensions).join(', ')})`);
    }
    return subtree ? { ...src, subtree } : src;
  }, files.map((f) => f.name).join(', '))) : undefined;
  // Link to this view...'s option, off at first, kept for this page: the device's defaults spelled out in the link
  // (the profile, the edge style), so it shows the same on a phone as on a desktop.
  const linkDefaults = { on: false };
  // The view's address in a dialog (link-dialog.ts), with the option and Copy.
  const linkDialog = () => {
    const link = ui.link;
    if (!link) return;
    return showLink({ link, defaults: linkDefaults.on, setDefaults: (on) => { linkDefaults.on = on; } });
  };
  // (The viewer as its own server's client tells of the edit an open makes, with its sources, not of the open.)
  const loadTold = (e: Extract<UiEvent, { type: 'load' }>) => { if (!alone) hooks.onEvent?.(e); };
  // A model's URL (fetched here, unless the caller has fetched it already: replay checks its hash first).
  let lastUrl = '';
  const openUrl = (url: string, fetched?: Source, subtree?: string) => {
    lastUrl = url;
    loadTold({ type: 'load', url, ...(subtree ? { subtree } : {}) });
    if (alone) return importAlone(async () => fetched ?? fromUrl(url), urlName(url));
    // (Named by its file: a demo's URL is long and says nothing more; a failure's message gives the URL.)
    return open(async () => {
      const src = fetched ?? await fromUrl(url);
      return subtree ? { ...src, subtree } : src;
    }, urlName(url));
  };

  const file = gui.addFolder('File');
  /** The files picked, or none where the picker failed (said). */
  const pickedFiles = async (): Promise<File[]> => {
    try {
      return await pickFiles();
    } catch (e) {
      failed('a file', e);
      return [];
    }
  };
  if (alone) {
    // The scene as a file of kerne's own: New, Load..., Save, Save As...; Import... adds a model to it.
    file.add({ fresh: async () => { if (await mayLeave('A new scene')) await scenes.fresh(); } }, 'fresh').name('New');
    file.add({ loadScene: async () => {
      if (!await mayLeave('Loading another')) return;
      const files = await pickedFiles();
      if (files.length) await scenes.load(files);
    } }, 'loadScene').name('Load...');
    file.add({ saveScene: () => saveScene(false) }, 'saveScene').name('Save');
    file.add({ saveSceneAs: () => saveScene(true) }, 'saveSceneAs').name('Save As...');
  }
  file.add({ open: async () => {
    if (alone) return importAsked();
    const files = await pickedFiles();
    return remote ? uploadFiles(files) : openFiles(files);
  } }, 'open').name(alone ? 'Import...' : 'Open file...');
  // One node of a file's tree alone (Source.subtree): its tree path asked first (the last one offered again), then the
  // file picked.
  let lastFileSubtree = '';
  file.add({ openSubtree: async () => {
    const r = await showDialog({ key: 'openSubtree', title: 'Open File Subtree', body: ['The node of the file\'s tree '
      + 'to load alone, with what\'s beneath it, in its own frame: its tree path, as Copy Tree Path gives it.'],
    input: { label: 'Sub-tree', value: lastFileSubtree, placeholder: 'assembly/sub-assembly:2/part' },
    buttons: [{ label: 'Choose file...', value: 'choose', primary: true }, { label: 'Cancel', value: 'cancel' }] });
    const path = r.button === 'choose' ? r.input?.trim() : undefined;
    if (!path) return;
    lastFileSubtree = path;
    let files: File[];
    try {
      files = await pickFiles();
    } catch (e) {
      return failed('a file', e);
    }
    return remote ? uploadFiles(files, path) : openFiles(files, undefined, path);
  } }, 'openSubtree').name('Open File Subtree...').show(!alone);
  // What was typed is shown again next time; what's loaded (and recorded) is the URL it names.
  let lastTyped = '', lastSubtree = '';
  file.add({ load: async () => {
    if (remote && !alone) return loadFromServer();
    let subtree = lastSubtree;
    const typed = await askUrl({ value: lastTyped || lastUrl,
      content: demoPicker(catalogUrl(), viewer.settings.profile),
      subtree: { value: lastSubtree, set: (p) => { subtree = p; } } });
    if (!typed) return;
    [lastTyped, lastSubtree] = [typed, subtree];
    const url = typedUrl(typed);
    if (url) await openUrl(url, undefined, subtree || undefined);
    else failed(typed, new OpenError('notAUrl', 'not a URL, nor a path within the content root'));
  } }, 'load').name('Load Demo or URL...').show(!alone);
  // Import... (the viewer alone): the model's address or files and the import's choices asked, its import added to
  // the scene.
  const importAsked = async () => {
    const version = session.shared.optree.version;
    const probe = { name: 'x', size: 0, sha256: '0'.repeat(64) };
    const asked = await askImport({ start: importStart(version), url: lastTyped || lastUrl,
      picker: () => demoPicker(catalogUrl(), viewer.settings.profile), asDefaults: false,
      check: (c) => { const r = importLine(probe, c, version); return 'at' in r ? r.at : undefined; },
      defaults: () => defaultImportChoice(version) });
    if (!asked) return;
    if (asked.asDefaults) importDefaults = keptChoice(asked.choice, version);
    if ('url' in asked) {
      lastTyped = asked.url;
      const url = typedUrl(asked.url);
      if (!url) return failed(asked.url, new OpenError('notAUrl', 'not a URL, nor a path within the content root'));
      lastUrl = url;
      await importAlone(() => fromUrl(url), urlName(url), true, asked.choice);
    } else {
      const files = await pickedFiles();
      if (files.length) await scenes.add(files, asked.choice);
    }
  };
  // The open model's file (not an export), read again from its File or URL, where the user chooses, its name
  // suggested (the file's, or the URL's last segment); a .gltf's .bin and images aren't saved with it.
  saveControl = file.add({ save: async () => {
    const src = saving;
    if (!src) return;
    try {
      // Read again (no copy is kept), and saved as it is now only if it's what was loaded, or once confirmed.
      let again;
      try {
        again = src.remote !== undefined ? await readFromServer(src) : await readAgain(src);
      } catch (e) {
        record({ op: 'save', name: src.name, how: 'unreadable' });
        say(`saving ${src.name}: ${(e as Error).message}`, true);
        void showDialog({ key: 'readFailed', title: `Could not read ${src.name}`, error: true,
          body: [(e as Error).message],
          buttons: [{ label: 'OK', value: 'ok', primary: true }] });
        return;
      }
      if (!again.same) {
        const r = await showDialog({ key: 'sourceChanged', title: `${src.name} has changed`, error: true,
          body: [`${src.name} isn't what ` +
          `was loaded: ${src.file ? 'the file has changed on disk' : src.remote !== undefined
            ? 'the file has changed on the server\'s disk' : 'the server now gives another file'} since ` +
          '(another size or SHA-256). The model shown is the one loaded; saving writes the file as it is now.'],
          buttons: [{ label: 'Save anyway', value: 'save' }, { label: 'Cancel', value: 'cancel', primary: true }] });
        if (r.button !== 'save') {
          record({ op: 'save', name: src.name, how: 'notSaved' });
          return say(`${src.name}: not saved (it has changed since it was loaded)`);
        }
      }
      const how = await saveFile(src.name, again.bytes);
      record({ op: 'save', name: src.name, how });
      if (how === 'cancelled') return;
      const format = formatOf(src.name);
      const others = format === 'gltf' ? ' (only the .gltf: not its .bin or images)' : format === 'obj'
        ? ' (only the .obj: not its .mtl)' : '';
      say(`${how === 'saved' ? 'saved' : 'downloaded'} ${src.name}${others}`);
    } catch (e) {
      record({ op: 'save', name: src.name, how: 'failed' });
      say(`saving ${src.name}: ${(e as Error).message}`, true);
      void showDialog({ key: 'saveFailed', title: `Could not save ${src.name}`, error: true,
        body: [(e as Error).message],
        buttons: [{ label: 'OK', value: 'ok', primary: true }] });
    }
  } }, 'save').name('Save original...').disable();
  // The model exported: a format and its options (export-dialog.ts), where to save it asked at once (the dialog's click
  // lets the page open the save dialog), then made in the model worker (export-model.ts) and written; a .gltf with its
  // buffer beside it asks again for the .bin.
  exportControl = file.add({ export: () => exportFile() }, 'export').name('Export...').disable();
  // The viewer's hiding, opacity and reveal as an appearance file (cad-scene's; kerne-cli convert's --appearance reads
  // it), and one opened: its overrides the model's, the whole of them; what it couldn't apply said.
  appearanceControls = [file.add({ saveAppearance: async () => {
    const src = saving, text = ui.appearanceText();
    if (!src || text === undefined) return;
    const name = `${src.name.replace(/\.[^.]*$/, '') || 'model'}.appearance.json`;
    const how = await saveFile(name, new TextEncoder().encode(text).buffer as ArrayBuffer);
    if (how !== 'cancelled') say(`${how === 'saved' ? 'saved' : 'downloaded'} ${name}`);
  } }, 'saveAppearance').name('Save Appearance...').disable(), file.add({ openAppearance: async () => {
    let files: File[];
    try {
      files = await pickFiles();
    } catch (e) {
      return failed('a file', e);
    }
    const f = files[0];
    if (!f) return;
    const r = await ui.applyAppearance(await f.text());
    const items = [...r.problems.map((d) => d.message), ...r.missing.map((p) => `${p}: no such node`)];
    say(`${f.name}: ${items.length ? `applied, but for ${items.length}` : 'applied'}`, r.problems.some((d) =>
      d.severity === 'error'));
    if (items.length) await notice('appearanceOpened', `${f.name}: not all applied`, 'What wasn\'t:', items);
  } }, 'openAppearance').name('Open Appearance...').disable()];

  // Edit: a step back and forward in the session's changes (overrides; a selection a change cleared with them).
  const edit = gui.addFolder('Edit');
  undoControl = edit.add({ undo: () => stepBy('undo') }, 'undo').name('Undo').disable();
  redoControl = edit.add({ redo: () => stepBy('redo') }, 'redo').name('Redo').disable();

  // View: the tree's checkboxes, what's drawn, the view's own buttons, the zooms, then Section and Look Along an
  // Axis (laid out at the end, layOut, once all are made).
  const view = gui.addFolder('View');
  screenshotControl = view.add({ shot: () => screenshot() }, 'shot').name('Screenshot...').disable();
  const linkControl = view.add({ link: () => linkDialog() }, 'link').name('Link to this view...');
  const zoomAll = view.add({ all: () => viewer.zoomAll() }, 'all').name('Zoom all');
  // Enabled while something is selected.
  const zoomSelected = view.add({ zoom: () => ui.zoomSelected() }, 'zoom').name('Zoom selected').disable();
  // The view turned about the line of sight, counterclockwise (+) or clockwise as seen ([ and ]); keyed in ASCII.
  const rollPlus = keyed(view.add({ roll: () => viewer.roll(45) }, 'roll').name('Roll +45\u00b0'), 'Roll +45');
  const rollMinus = keyed(view.add({ roll: () => viewer.roll(-45) }, 'roll').name('Roll -45\u00b0'), 'Roll -45');
  // The file's axes over the view (gnomon.ts), and the view cube in the gnomon, shown with or without the axes
  // (Settings; the address's ?gnomon= and ?cube=, and pages for checks and shots, over them: gnomonShown, at the end).
  const axes = { on: true };
  const cube = { on: true };
  const showGnomon = () => {
    viewer.gnomon.showAxes = axes.on;
    viewer.gnomon.showCube = cube.on;
    viewer.showGnomon = axes.on || cube.on;
  };
  showGnomon();
  const gnomonChanged = () => {
    showGnomon();
    viewer.redraw();
  };
  // Taps: a finger's marked, and picks waiting for a double's second (Settings).
  const taps = tapDefaults(location.search, DOUBLE_TAP_MS);
  const applyTaps = () => Object.assign(viewer, { tapMarks: taps.marks, tapMarkMs: taps.markMs,
    waitForDouble: taps.wait, doubleTapMs: taps.limitMs });
  applyTaps();
  // How a view that fits moves (Viewer.lookAlong; Settings' Look and fit): zooming out to the whole model, orbiting,
  // zooming in; or at once.
  const looking: { fit: boolean; motion: LookMotion } = { fit: true, motion: 'steps' };
  const views = view.addFolder('Look Along an Axis');
  // Fit: each view fits the selection (else the model) as it turns; a shift-click (or shift with the key) the other
  // way.
  const fitControl = views.add(looking, 'fit').name('Fit');
  // (Whether the button's click is shifted: seen on the way down to it, before lil-gui's own handler calls it.)
  let shifted = false;
  views.domElement.addEventListener('click', (e) => { shifted = e.shiftKey; }, { capture: true });
  const lookAlong = (v: Look) => {
    const fit = looking.fit !== shifted;
    shifted = false;
    if (!fit) return viewer.setView(v);
    const s = selected.length && viewer.nodes ? sphereOf(piecesOf(viewer.nodes, selected)) : undefined;
    viewer.lookAlong(v, s && !s.isEmpty() ? s : viewer.modelSphere(), looking.motion);
  };
  const viewButtons = new Map<ViewName, HTMLElement>(), viewControls = new Map<ViewName, unknown>();
  for (const { view: v, name } of AXIS_VIEWS) {
    const c = views.add({ [v]: () => lookAlong(v) }, v).name(name);
    viewButtons.set(v, (c as unknown as { $button: HTMLElement }).$button);
    viewControls.set(v, c);
  }
  // A view's button pressed as a click would (shifted or not), so it's recorded as that control.
  const pressView = (v: ViewName, shiftKey: boolean) => viewButtons.get(v)!.dispatchEvent(new MouseEvent('click',
    { bubbles: true, cancelable: true, shiftKey }));
  // A click on the gnomon presses the view's button, as the user would (recorded as that control).
  viewer.onGnomonView = pressView;
  // A click on its origin box: the view rolled (recorded as a roll of its own: no button rolls 90 degrees).
  viewer.onGnomonRoll = (degrees) => {
    hooks.onEvent?.({ type: 'roll', degrees });
    viewer.roll(degrees);
  };
  // A click on a corner or an edge of the view cube: a view along it, as a button's (Fit, shift the other way).
  viewer.onCubeLook = (look, shift) => {
    hooks.onEvent?.({ type: 'look', dir: [...look.dir], up: [...look.up], shift });
    shifted = shift;
    lookAlong(look);
  };
  const setTheme = (c: ThemeChoice) => {
    const t = applyTheme(c);
    viewer.setTheme(t);
    return t;
  };
  // One button, saying which way it goes (as the page is now).
  const full = { toggle: () => void (document.fullscreenElement ? document.exitFullscreen().catch(() => {})
    : document.documentElement.requestFullscreen().catch((e: Error) => say(e.message, true))) };
  const fullControl = view.add(full, 'toggle').name('Enter fullscreen');
  const fullscreen = () => {
    fullControl.name(document.fullscreenElement ? 'Exit fullscreen' : 'Enter fullscreen');
    // Disabled where the page can't go full screen (iPhone, some embedded browsers).
    fullControl.enable(document.fullscreenEnabled || !!document.fullscreenElement);
    // Leaving full screen, a phone's browser can leave the page scrolled as its toolbar comes back, the top of the view
    // (the details box) under it (seen on a phone): back to the top, once now and once the toolbar has settled.
    if (!document.fullscreenElement) for (const t of [0, 400]) setTimeout(() => window.scrollTo(0, 0), t);
  };
  document.addEventListener('fullscreenchange', fullscreen);
  const theme = { choice: 'auto' as ThemeChoice };
  const first = setTheme(theme.choice);
  // Auto follows the system as it changes.
  onSystemTheme(() => { if (theme.choice === 'auto') setTheme('auto'); });
  fullscreen();
  file.add({ about: () => about() }, 'about').name('About...');
  file.add({ settings: () => showSettings() }, 'settings').name('Settings...');
  // A choice's first option (Auto, Detect) saying what it is now: renamed in place (lil-gui's options() would make a
  // new control, losing its handler, place and key).
  const relabelFirst = (c: unknown, text: string) => {
    const s = c as { _names: string[]; $select: HTMLSelectElement; updateDisplay(): void };
    s._names[0] = s.$select.options[0]!.textContent = text;
    s.updateDisplay();
  };
  const autoTheme = () => `Auto (${systemTheme()})`;
  const themeControl = sgui.add(theme, 'choice', { [autoTheme()]: 'auto', Light: 'light', Dark: 'dark' })
    .name('Theme').onChange((c: ThemeChoice) => setTheme(c));
  onSystemTheme(() => relabelFirst(themeControl, autoTheme()));
  // Filled once what they drive exists (below).
  const selFolder = gui.addFolder('Selection');

  // Section planes: the sliders span the model's box (with a margin); planes that are off start at its middle. A new
  // model starts with the defaults, every plane off (resetPlanes).
  const cut = viewer.sections.get();
  const sectionFolder = view.addFolder('Section');
  const sliders = new Map<string, { min(v: number): unknown; max(v: number): unknown; updateDisplay(): unknown }>();
  const recut = () => viewer.setSections(cut);
  for (const a of AXES) {
    sectionFolder.add(cut[a], 'on').name(`Cut along ${a.toUpperCase()}`).onChange(recut);
    sliders.set(a, sectionFolder.add(cut[a], 'at', -100, 100, 0.01).name(`${a.toUpperCase()} position (mm)`)
      .onChange(recut));
    sectionFolder.add(cut[a], 'flip').name(`Flip ${a.toUpperCase()}`).onChange(recut);
  }
  // How the cuts are drawn (Settings' Section): kept from model to model, as the other settings are.
  const sectionLook = sgui.addFolder('Section');
  sectionLook.add(cut, 'caps').name('Caps on closed parts').onChange(recut);
  const resetPlanes = () => {
    const d = DEFAULT_SECTIONS();
    for (const a of AXES) Object.assign(cut[a], d[a]);
    for (const c of sectionFolder.controllersRecursive()) c.updateDisplay();
    recut();
  };
  const fitPlanes = () => {
    const box = viewer.modelBox();
    if (box.isEmpty()) return;
    const margin = 0.05 * box.getSize(new THREE.Vector3()).length();
    for (const a of AXES) {
      const lo = box.min[a] - margin, hi = box.max[a] + margin;
      if (!cut[a].on) cut[a].at = (box.min[a] + box.max[a]) / 2;
      const s = sliders.get(a)!;
      s.min(lo);
      s.max(hi);
      s.updateDisplay();
    }
    recut();
  };

  const look = viewer.render;
  // (The selection's colour is the Highlighter's, made below.)
  let recolour = () => {};
  // A row under the mouse (the tree's, Pick...'s list's) and the list's cursor's row outlined in the highlight's
  // colour (the cursor's node alerted in it too: Viewer.nodeAlerts).
  const rowColours = (el: HTMLElement) => {
    for (const name of ['hovered', 'alert']) el.style.setProperty(`--row-${name}`, look.highlightColor);
  };
  const hoverColours = () => rowColours(treeElement);
  hoverColours();
  const restyle = () => {
    recolour();
    hoverColours();
    viewer.setRender(look);
  };
  const edgesControl = view.add(look, 'edges').name('Render edges').onChange(restyle);
  // The B-rep vertices, in the edges' colour, a little wider than them (vertex-points.ts).
  const verticesControl = view.add(look, 'vertices').name('Render vertices').onChange(restyle);
  const triangleEdges = view.add(look, 'triangleEdges', { Off: 'off', Selected: 'selected', All: 'all' })
    .name('Triangle edges').onChange(restyle);
  // Mesh edge detection... (edge-dialog.ts): its values kept for this page, every load's detection too.
  // The scene parts a selection covers: a selected node's part, every part below a selected assembly.
  const partsOf = (ids: readonly number[]) => {
    const m = viewer.nodes, out = new Set<number>();
    if (!m) return [];
    const walk = (id: number) => {
      const n = m.nodes[id]!;
      if (n.kind === 'assembly') return (n.children ?? []).forEach(walk);
      const p = m.nodes[m.partOf(id)]!;
      if (p.kind === 'part') out.add(p.object!.userData.part as number);
    };
    ids.forEach(walk);
    return [...out];
  };
  const setEdgeDetection = (d: EdgeDetection) => {
    viewer.edgeDetection = { ...d };
    edgeValuesShown(d);
    sending = true;
    try {
      session.send({ type: 'detection', values: plain(d) });
    } finally {
      sending = false;
    }
    stepControls();
    hooks.onEvent?.({ type: 'detection', detection: { ...d } });
  };
  // A client's run: the server's work (a `detect` command, with the session's values as `d` first), its edges shown
  // on every client as the scene's events bring them; followed here by the session's events of that work.
  let detecting: { id: number; work?: number; parts: number; resolve(r: EdgeRun): void } | undefined;
  const detectionEnded = (r: EdgeRun) => {
    const x = detecting;
    detecting = undefined;
    if (!r.error) say(r.text.toLowerCase().replace(/\.$/, ''));
    x?.resolve(r);
  };
  const remoteDetection = (d: EdgeDetection, parts: number[] | undefined, on: DetectOn) =>
    new Promise<EdgeRun>((resolve) => {
      if (detecting) detectionEnded({ text: 'Stopped (another run).', outcome: 'stopped', parts: detecting.parts });
      if (!sameJson(session.shared.detection ?? null, plain(d))) session.send({ type: 'detection', values: plain(d) });
      const id = remote!.post({ type: 'detect', request: { on, ...(parts ? { parts } : {}) } });
      if (!id) return resolve({ text: 'The server can\'t be reached.', error: true, outcome: 'stopped' });
      detecting = { id, parts: 0, resolve };
    });
  const runDetection = async (d: EdgeDetection, selectionOnly: boolean, on: DetectOn): Promise<EdgeRun> => {
    if (!viewer.model) return { text: 'No model open.', error: true, outcome: 'noModel' };
    if (viewer.loading) return { text: 'Still loading: detect once it\'s meshed.', error: true, outcome: 'loading' };
    const parts = selectionOnly ? partsOf(selected) : undefined;
    if (parts && !parts.length) return { text: 'Nothing selected.', error: true, outcome: 'nothingSelected' };
    if (remote) return remoteDetection(d, parts, on);
    // (A later run takes an earlier one's place.)
    if (session.shared.work?.kind === 'detect') session.send({ type: 'cancel' });
    const asked = ownWork({ type: 'detect', request: { on, ...(parts ? { parts } : {}) } }, () => viewer.detectEdges(
      parts, d, (k, n) => say(`detecting edges: ${k} of ${n} parts`), on), (x) => (x.stopped ? 'cancelled' : 'done'),
    () => viewer.stopDetection());
    if (!asked) return { text: 'Other work is under way: detect once it\'s done.', error: true, outcome: 'busy' };
    const r = await asked;
    if (r.stopped) {
      return { text: `Stopped after ${r.parts} parts (another run, or another model).`, outcome: 'stopped',
        parts: r.parts };
    }
    const text = `Detected ${r.segments.toLocaleString()} edge segments on ${r.parts.toLocaleString()} ` +
      `${r.parts === 1 ? 'part' : 'parts'}.`;
    say(text.toLowerCase().replace(/\.$/, ''));
    return { text, outcome: 'detected', parts: r.parts, segments: r.segments };
  };
  // (Shown in the panel and recorded as it begins, so what's selected meanwhile comes after it in a recording.)
  const detectEdges = (d: EdgeDetection, selectionOnly: boolean, on: DetectOn = 'bare') => {
    const done = runDetection({ ...d }, selectionOnly, on);
    edgeRunShown(d, selectionOnly, on, done);
    hooks.onEvent?.({ type: 'detect', detection: { ...d }, selectionOnly, on, done });
    return done;
  };
  const detectControl = view.add({ detect: () => showEdgeDetection({
    values: () => ({ ...viewer.edgeDetection }),
    remember: setEdgeDetection,
    run: detectEdges,
  }) }, 'detect').name('Mesh edge detection...');
  // A Settings folder's settings back to their defaults (as built, as the dialog's Defaults sets them), each set as the
  // user would (its change made, the remembered value forgotten); `now` overrides one that follows another setting.
  const useDefaults = (folder: GUI, now: (path: string) => unknown = () => undefined) => {
    for (const c of folder.controllersRecursive() as Setting[]) {
      if (typeof c.getValue() === 'function') continue;
      const path = pathIn(c), v = now(path) ?? defaults.get(path);
      if (v !== undefined && v !== c.getValue()) c.setValue(v);
    }
  };
  // Colours, widths and the background (folded, as every folder starts).
  const appearances = sgui.addFolder('Appearances');
  // What the pointer's over (outline.ts) and the selection (selection.ts).
  appearances.addColor(look, 'highlightColor').name('Highlight colour').onChange(restyle);
  appearances.add(look, 'highlightWidth', 0.5, 8, 0.25).name('Highlight width (pixels)').onChange(restyle);
  // What isn't revealed while something is (model.ts's Reveal): its opacity, whatever its own.
  appearances.add(look, 'revealAlpha', 0, 1, 0.01).name('Reveal alpha').onChange(restyle);
  appearances.addColor(look, 'selectionColor').name('Selection colour').onChange(restyle);
  // Alerts (Viewer.alerts: failed faces' outlines) drawn over everything.
  appearances.addColor(look, 'alertColor').name('Alert colour').onChange(restyle);
  // The view's background: the theme's, or the picker's while Custom background is on (the picker starting at the
  // theme's colour).
  const background = { on: false, color: hexColour(VIEW_BACKGROUNDS[first]) };
  const backdrop = () => {
    picker.enable(background.on);
    applyCustomBackground(background);
    viewer.setBackground(background.on ? parseInt(background.color.slice(1), 16) : undefined);
  };
  appearances.add(background, 'on').name('Custom background').onChange(backdrop);
  const picker = appearances.addColor(background, 'color').name('Background').onChange(backdrop);
  backdrop();
  // Fat lines (fat-edges.ts) or WebGL's own, one device pixel; the width only for fat ones.
  appearances.add(look, 'edgeStyle', { Fat: 'fat', Thin: 'thin' }).name('Edge lines')
    .onChange((s: string) => {
      edgeWidth.show(s === 'fat');
      restyle();
    });
  const edgeWidth = appearances.add(look, 'edgeWidth', 0.5, 6, 0.25).name('Edge width (pixels)').onChange(restyle);
  edgeWidth.show(look.edgeStyle === 'fat');
  // B-rep parts' edges no row of their model names (a tessellator's seams, a bare surface's boundary), grey.
  appearances.add(look, 'meshEdges').name('Mesh-made edges').onChange(restyle);
  // (Edge lines' default the device's, chosen or detected, as Device sets it.)
  appearances.add({ defaults: () => useDefaults(appearances, (path) => path !== 'Appearances/Edge lines' ? undefined
    : renderFor(viewer.device).edgeStyle ?? DEFAULT_RENDER.edgeStyle) }, 'defaults').name('Use appearance defaults');
  // (Keyed by its old title, Lighting: what's remembered and recorded keeps its paths.)
  const lighting = keyed(sgui.addFolder('Rendering'), 'Lighting');
  lighting.add(look, 'smaa').name('Antialiasing (SMAA)').onChange(restyle);
  lighting.add(look, 'shininess', 0, 100, 1).name('Shininess').onChange(restyle);
  lighting.add(look, 'specular', 0, 1, 0.05).name('Specular').onChange(restyle);
  lighting.add(look, 'ambient', 0, 5, 0.05).name('Ambient light').onChange(restyle);
  lighting.add(look, 'light', 0, 6, 0.05).name('Headlight').onChange(restyle);
  lighting.add(look, 'ao').name('Ambient occlusion').onChange(restyle);
  lighting.add(look, 'aoMethod', { N8AO: 'n8ao', GTAO: 'gtao' }).name('AO method').onChange(restyle);
  lighting.add(look, 'aoQuality', ['Performance', 'Low', 'Medium', 'High', 'Ultra']).name('AO quality')
    .onChange(restyle);
  lighting.add(look, 'aoIntensity', 0, 10, 0.1).name('AO intensity').onChange(restyle);
  lighting.add(look, 'aoRadius', 4, 128, 1).name('AO radius (pixels)').onChange(restyle);
  // Transparent faces depth-peeled (peel.ts); its layers' limit taken only while it's on.
  const peelControl = lighting.add(look, 'peel').name('Depth-peeled transparency');
  const peelLayers = lighting.add(look, 'peelLayers', 1, 16, 1).name('Maximum layers').onChange(restyle);
  peelControl.onChange((on: boolean) => {
    peelLayers.enable(on);
    restyle();
  });
  peelLayers.enable(look.peel);
  // (Keyed by its old label; it set the four lights alone then.)
  keyed(lighting.add({ defaults: () => useDefaults(lighting) }, 'defaults').name('Use rendering defaults'),
    'Reset lighting to defaults');
  sectionLook.add(look, 'capStyle', { 'Drawing (beige)': 'drawing', 'Part colours': 'parts' })
    .name('Cap style').onChange(restyle);
  sectionLook.add(look, 'hatchWidth', 0.25, 4, 0.01).name('Hatch width (pixels)').onChange(restyle);
  sectionLook.add({ defaults: () => useDefaults(sectionLook) }, 'defaults').name('Use section defaults');

  const step = sgui.addFolder('B-Rep Meshing');
  const settings = viewer.settings;
  // The deflections, taken only with the Custom profile (another profile sets them).
  const deflections: { enable(on: boolean): unknown }[] = [];
  // (Compact positions: taken under the rendering target alone.)
  const renderingOnly: { enable(on: boolean): unknown }[] = [];
  // (The backend before the Backend control's change: set at once, assign's, it's taken as chosen.)
  let backendWas = settings.backend, targetWas = settings.target;
  // The page's session (session-host.ts): overrides, the selection, the meshing settings and edge detection's values
  // change through it. `sending`: a command of this page's own is being sent, whose selection and settings it shows
  // itself; `clearing`: the change of overrides under way clears the selection after (thenClear), so its command
  // says so and an undo brings both back; `drafts`: the nodes (by path) a change shown without the session (a
  // slider being dragged) has touched.
  const plain = (x: unknown) => JSON.parse(JSON.stringify(x)) as Record<string, Json>;
  // A server's client (`client`, its connection) holds a copy of the server's session instead (remote-session.ts):
  // its commands go to the server, and everything they change is shown when the server's event says so, as every
  // other client's changes are. `awaiting`: a scene of the server's is opened and not shown yet, so the session's
  // overrides and selection, which are that scene's, aren't made on the model still shown; they're made whole once
  // it is (viewer.onModel). `selectAsked`: how each selection this page asked for is to be shown, by its paths.
  const remote = client ? new RemoteSession({ write: (text) => client.postMessage({ type: 'send', text } satisfies
    ToConnection), again: () => client.postMessage({ type: 'again' } satisfies ToConnection) }) : undefined;
  const local = remote ? undefined : new LocalSession<Source>(plain(settings), plain(viewer.edgeDetection));
  const session = remote ?? local!;
  // A client's appearance overrides are in two layers (override-layers.ts): the session's, everyone's, and the
  // page's own over them, which the node model shows merged. A change is the page's own unless it's made by
  // Override Appearance... with its Shared box on (`shareBox`; `sharing` while such a change is made): then it's
  // the session's, set to what the page shows of the node, and the page's own override of it is let go. (Not a
  // viewer that is its own server's only client: every override is its session's, so its scene's file has them.)
  const own = remote && !alone
    ? new OwnLayer((path) => session.shared.overrides.get(path) as AppearanceOverride | undefined) : undefined;
  const shareBox = { on: false };
  let sharing = false;
  /** What nodes show, by path: the session's override, with the page's own over it where it's a client. */
  const shownOf = (paths: Iterable<string>): LayerChange => (own ? own.sharedChanged(paths)
    : [...paths].map((p) => [p, (session.shared.overrides.get(p) ?? null) as AppearanceOverride | null]));
  /** Every override there is to show (a new tree's). */
  const shownAll = (): LayerChange => shownOf(new Set([...session.shared.overrides.keys(),
    ...(own?.entries() ?? []).map(([p]) => p)])).filter(([, o]) => o);
  /** The source the page's own overrides are of (a client's): another's opening lets them go. */
  let ownSource: Json | undefined;
  let awaiting = false;
  const selectAsked = new Map<string, { source: SelectSource; reveal: boolean }>();
  /** The source an `opened` event of a server's names, as the page holds one: nothing of it but its name. */
  const remoteSource = (source: Json): Source => {
    const s = (source ?? {}) as { files?: { path?: unknown; name?: unknown }[]; subtree?: unknown };
    const names = (Array.isArray(s.files) ? s.files : []).map((f) => (typeof f?.path === 'string'
      ? f.path.split('/').pop()! : typeof f?.name === 'string' ? f.name : '')).filter(Boolean);
    return { name: names.find((n) => formatOf(n)) ?? names[0] ?? 'model', size: 0, sha256: '', remote: source,
      ...(typeof s.subtree === 'string' ? { subtree: s.subtree } : {}) };
  };
  // A viewer working alone as the client of its own server (`alone`; local-server-worker.ts): its scene is an
  // optree's, opened when the session says a run of it began; the files it was given are kept for its server's asks
  // (a picked file read again when asked, an address fetched again, else the bytes): an import's source by its
  // SHA-256, a file of kerne's own to load by a key of the page's (`fileRef`).
  const given = new Map<string, () => Promise<Uint8Array>>();
  let refs = 0;
  /** A picked file as a `load` names it, the page's server's to ask for. */
  const fileRef = (f: File): Json => {
    const key = `file:${++refs}`;
    given.set(key, async () => new Uint8Array(await f.arrayBuffer()));
    return { name: f.name, key };
  };
  const treeSource = (): Source => ({ name: 'scene', size: 0, sha256: '', remote: { tree: true } });
  // (Resolved once the page has joined its server's session: a link's model is asked for before that.)
  let joinedNow!: () => void;
  const hasJoined = new Promise<void>((resolve) => (joinedNow = resolve));
  // (Those waiting for the scene an import of theirs makes: told the open's report, or its failure's.)
  let treeWaiters: ((r: Record<string, unknown>) => void)[] = [];
  const openTree = () => {
    const src = treeSource(), waiting = treeWaiters;
    treeWaiters = [];
    reopening = src;
    awaiting = true;
    // (The view and the panels kept where a scene is shown with something placed: one in an empty scene's place
    // opens as a first model does.)
    const scene = viewer.graph?.scene, placed = scene ? scene.roots.length + (scene.rootParts?.length ?? 0) : 0;
    void open(async () => src, src.name, !!panel?.model && placed > 0, { fresh: true, off: [] })
      .then((r) => {
        // (One that another run's scene took the place of: its waiters are that one's.)
        if (r.superseded) treeWaiters = waiting.concat(treeWaiters);
        else for (const f of waiting) f(r);
      });
  };
  /**
   * A source read (fromFiles, fromUrl) made the scene: a new optree with its import alone, or with `add` the optree
   * as it is with its import added. Resolves as an open does, with the report of the scene's showing.
   */
  const importAlone = (get: () => Promise<Source | undefined>, what: string, add = false,
    choice?: Partial<ImportChoice>): Promise<Record<string, unknown>> =>
    (opening = importedAlone(get, what, add, choice));
  // What Import... starts from: the choices last kept as the defaults in this page, else the format version's.
  let importDefaults: ImportChoice | undefined;
  const importStart = (version: number): ImportChoice => {
    const d = importDefaults ?? defaultImportChoice(version);
    return { ...d, fixes: { ...d.fixes } };
  };
  const importedAlone = async (get: () => Promise<Source | undefined>, what: string, add: boolean,
    choice?: Partial<ImportChoice>): Promise<Record<string, unknown>> => {
    say(`reading ${what}...`);
    try {
      const src = await get();
      if (!src) {
        throw new OpenError('noModel', `no model among the files (${Object.values(INPUT_FORMATS)
          .flatMap((f) => f.extensions).join(', ')})`);
      }
      const bytes = src.bytes, file = src.file, url = src.url;
      given.set(src.sha256, file ? async () => new Uint8Array(await file.arrayBuffer())
        : url ? async () => new Uint8Array(await (await fetch(url)).arrayBuffer())
          : async () => new Uint8Array(bytes!.slice(0)));
      // (The files it names beside it, a .gltf's buffers and an OBJ's materials: named in its line, asked for by
      // their hashes as it is.)
      const format = formatOf(src.name);
      const beside = format ? await besideOf(src, format) : [];
      for (const b of beside) given.set(b.sha256, b.read);
      await hasJoined;
      const start = importStart(session.shared.optree.version);
      const made = importLine({ name: src.name, ...(url ? { url } : {}), size: src.size, sha256: src.sha256,
        ...(beside.length ? { resources: beside.map((b) => ({ name: b.name, sha256: b.sha256 })) } : {}) },
      { ...start, ...choice, fixes: { ...start.fixes, ...choice?.fixes } }, session.shared.optree.version,
      freeIds(1)[0]);
      if ('at' in made) throw new Error(`not an import as chosen: ${made.at}`);
      const line = made.line;
      const anew = !add && session.shared.optree.nodes.length > 0;
      const edits: TreeEdit[] = [{ op: 'insert', text: line }];
      if ((anew && !session.send({ type: 'new' })) || !session.send({ type: 'edit', edits })) {
        throw new Error('the viewer\'s own server can\'t be reached');
      }
      hooks.onEvent?.({ type: 'edit', edits, ...(anew ? { fresh: true } : {}), sources: [{ name: src.name,
        sha256: src.sha256, size: src.size, ...(url ? { url } : {}) },
      ...beside.map((b) => ({ name: b.name, sha256: b.sha256 }))] });
      return await new Promise((resolve) => treeWaiters.push(resolve));
    } catch (e) {
      failed(what, e);
      report({ error: (e as Error).message, errorCode: openErrorCode(e) });
      return { error: (e as Error).message };
    }
  };
  /** A command that makes the scene again (`new`, `load`), sent: resolves as an open does, once its scene shows. */
  const sceneCommand = (command: Command): Promise<Record<string, unknown>> => (opening = (async () => {
    await hasJoined;
    if (!session.send(command)) return { error: 'the viewer\'s own server can\'t be reached' };
    return new Promise<Record<string, unknown>>((resolve) => treeWaiters.push(resolve));
  })());
  let treeSaving: { id: number; work?: number; resolve(end: { outcome: WorkOutcome; detail?: Json }): void;
    reject(e: Error): void } | undefined;
  /** The optree saved by the page's server: its files, named, as the request's form has them. */
  const saveTree = async (request: { name: string; form: 'packed' | 'pair'; meshes?: boolean }):
    Promise<{ name: string; bytes: Uint8Array }[]> => {
    const { outcome, detail } = await new Promise<{ outcome: WorkOutcome; detail?: Json }>((resolve, reject) => {
      if (treeSaving) return reject(new Error('another save is being made'));
      const id = remote!.post({ type: 'save', request: { ...request, file: { name: request.name,
        form: request.form } } });
      if (!id) return reject(new Error('the viewer\'s own server can\'t be reached'));
      treeSaving = { id, resolve, reject };
    });
    const d = (detail ?? {}) as { blob?: string; name?: string; second?: { blob: string; name: string };
      notes?: string; error?: string };
    // (What it noted is taken too, so the server lets it go.)
    const notes = d.notes ? await taken(d.notes) : undefined;
    if (outcome !== 'done' || !d.blob || !d.name) throw new Error(d.error ?? `the save ${outcome === 'cancelled'
      ? 'was stopped' : 'failed'}`);
    const files: { name: string; bytes: Uint8Array }[] = [];
    for (const f of [{ blob: d.blob, name: d.name }, ...(d.second ? [d.second] : [])]) {
      const bytes = await taken(f.blob);
      if (!bytes) throw new Error(`${f.name} wasn't kept`);
      files.push({ name: f.name, bytes });
    }
    const noted = notes ? (decodeBlob(notes) as unknown[]).length : 0;
    say(`${files.map((f) => f.name).join(', ')}: made${noted ? ` (${noted} ${noted === 1 ? 'note' : 'notes'})` : ''}`);
    return files;
  };
  // The page's title names the scene's file and marks unsaved changes.
  const appTitle = document.title;
  const retitle = () => {
    const title = pageTitle(appTitle, session.shared.file, session.shared.unsaved);
    if (document.title !== title) document.title = title;
  };
  /** Whether what isn't saved may go: asked where there is any. */
  const mayLeave = async (what: string): Promise<boolean> => {
    if (!session.shared.unsaved) return true;
    const r = await showDialog({ key: 'unsaved', title: 'Unsaved changes', body: ['The scene has changes that aren\'t '
      + `saved. ${what} discards them.`],
    buttons: [{ label: 'Discard them', value: 'go' }, { label: 'Cancel', value: 'cancel', primary: true }] });
    return r.button === 'go';
  };
  // The optree pane (the viewer alone), above the scene tree, a divider between them dragged: the session's optree
  // with the last run's outcomes, while they are its run's (an edit that changes what runs leaves them an earlier
  // tree's until its own run says).
  let optreePanel: OptreePanel | undefined, ranOutcomes: readonly RanOutcome[] | undefined;
  let shownTree: Optree | undefined;
  let clip = '';
  /** Edits of the optree sent; one the session would refuse is said instead, in its words. */
  const editTree = (edits: TreeEdit[]): boolean => {
    const r = applyEdits(session.shared.optree, edits);
    if (isEditFault(r)) {
      say(REFUSAL_MESSAGES['session.edit'](r as RefusalData['session.edit']), true);
      return false;
    }
    if (session.send({ type: 'edit', edits })) {
      hooks.onEvent?.({ type: 'edit', edits });
      return true;
    }
    say('the viewer\'s own server can\'t be reached', true);
    return false;
  };
  const replayEdit: NonNullable<Ui['replayEdit']> = (edits, fresh, sources) => (opening = (async () => {
    for (const source of sources) given.set(source.sha256, source.read);
    await hasJoined;
    const before = fresh ? undefined : session.shared.optree;
    const after = before && applyEdits(before, edits);
    if (after && isEditFault(after)) {
      return { error: REFUSAL_MESSAGES['session.edit'](after as RefusalData['session.edit']) };
    }
    if ((fresh && !session.send({ type: 'new' })) || !session.send({ type: 'edit', edits })) {
      return { error: 'the viewer\'s own server can\'t be reached' };
    }
    // (An edit that runs nothing, a group's name: no scene to wait for.)
    if (before && after && sameRun(before, after as typeof before)) return {};
    return new Promise<Record<string, unknown>>((resolve) => treeWaiters.push(resolve));
  })());
  /** The pane drawn again where the session's tree is another than it shows. */
  const treeShown = () => {
    const tree = session.shared.optree;
    if (!optreePanel || tree === shownTree) return;
    if (shownTree && !sameRun(shownTree, tree)) ranOutcomes = undefined;
    shownTree = tree;
    optreePanel.refresh();
  };
  const askedText = async (key: string, title: string, label: string, value: string, lines?: number) => {
    const r = await showDialog({ key, title, body: [], input: { label, value, ...(lines ? { lines } : {}) },
      buttons: [{ label: 'OK', value: 'ok', primary: true }, { label: 'Cancel', value: 'cancel' }] });
    return r.button === 'ok' ? r.input?.trim() || undefined : undefined;
  };
  /**
   * Edit... on an operation: an import in Import's dialog, with its settings (its source stays); any other, and an
   * import the dialog has no controls for, as its line (its id in it: what a change takes back).
   */
  const editOperation = async (id: string) => {
    const tree = session.shared.optree, version = tree.version;
    const op = leaves(tree.nodes).find((l) => l.operation.id === id)?.operation;
    const params = op?.type === 'import' ? decodeImport(op, version) : undefined;
    const start = params && !isProblem(params) ? choiceOf(params, version) : undefined;
    if (params && !isProblem(params) && start) {
      const line = (c: ImportChoice) => importLine(params.source, c, version, id);
      const asked = await askImport({ start, url: '', asDefaults: false, editing: `${id}: ${params.source.name}`,
        check: (c) => { const r = line(c); return 'at' in r ? r.at : undefined; },
        defaults: () => ({ ...defaultImportChoice(version), ...ownOf(start) }) });
      const made = asked && line(asked.choice);
      if (made && 'line' in made) editTree([{ op: 'change', text: made.line }]);
      return;
    }
    const text = await askedText('editOperation', `Edit ${id}`, 'Its line', linesOf(tree, [id]).trim(), 3);
    if (text) editTree([{ op: 'change', text }]);
  };
  if (alone) {
    const side = treeElement.parentElement!, pane = document.createElement('div');
    const divider = document.createElement('div');
    pane.id = 'optree';
    divider.id = 'optree-divider';
    side.classList.add('has-optree');
    side.prepend(pane, divider);
    // (The divider dragged: the pane's height, kept within the panel.)
    divider.addEventListener('pointerdown', (down) => {
      divider.setPointerCapture(down.pointerId);
      const move = (e: PointerEvent) => {
        const box = side.getBoundingClientRect();
        const h = Math.min(Math.max(e.clientY - box.top, 40), Math.max(40, box.height - 60));
        side.style.setProperty('--optree-h', `${Math.round(h)}px`);
      };
      const end = () => {
        divider.removeEventListener('pointermove', move);
        divider.removeEventListener('pointerup', end);
        divider.removeEventListener('pointercancel', end);
      };
      divider.addEventListener('pointermove', move);
      divider.addEventListener('pointerup', end);
      divider.addEventListener('pointercancel', end);
    });
    optreePanel = new OptreePanel(pane, {
      tree: () => session.shared.optree,
      outcomes: () => ranOutcomes,
      edit: editTree,
      words: (p) => p.message,
      editOperation: (id) => void editOperation(id),
      renameGroup: (id, name) => void askedText('renameGroup', 'Rename Group', 'Name', name).then((to) => {
        if (to && to !== name) editTree([{ op: 'rename', id, name: to }]);
      }),
      groupName: () => askedText('groupName', 'Group', 'Name', 'Group'),
      clip: () => clip,
      setClip: (lines) => {
        clip = lines;
        // (The system's clipboard too, where the page may write it: the lines are the text language's.)
        void navigator.clipboard?.writeText(lines).catch(() => {});
      },
      // (At the root: what a scene with no node to ask it on has.)
      own: () => [{ key: 'opSubAssembly', label: 'New Sub-assembly...', divider: true,
        action: () => newSubAssembly('') }],
    });
    viewer.onRan = (ran) => {
      ranOutcomes = ran;
      hooks.onEvent?.({ type: 'ran', failed: ran.filter((o) => o.status === 'failed').map((o) => o.operation) });
      shownTree = session.shared.optree;
      optreePanel?.refresh();
    };
  }
  /** The optree's file actions (File's, where the viewer is its own server's client). */
  const scenes = {
    fresh: () => {
      hooks.onEvent?.({ type: 'scene', action: 'new' });
      return sceneCommand({ type: 'new' });
    },
    add: (files: File[], choice?: Partial<ImportChoice>) => importAlone(() => fromFiles(files),
      files.map((f) => f.name).join(', '), true, choice),
    load: async (files: File[]): Promise<Record<string, unknown>> => {
      const ours = treeFiles(files);
      if (!ours) {
        const e = new OpenError('noModel', `a saved scene is one ${PACKED} file, or a ${TEXT} file with its ${BINARY}`);
        failed(files.map((f) => f.name).join(', ') || 'a saved scene', e);
        return { error: e.message };
      }
      hooks.onEvent?.({ type: 'scene', action: 'load', files });
      const r = await sceneCommand({ type: 'load', file: 'packed' in ours ? fileRef(ours.packed)
        : { text: fileRef(ours.text), ...(ours.binary ? { binary: fileRef(ours.binary) } : {}) } });
      // Save writes in place of what was loaded, where the browser gave the files' handles and they are every file
      // a save of that name writes (a pair's binary beside its text by the same name).
      const read = 'packed' in ours ? [ours.packed] : ours.binary ? [ours.text, ours.binary] : [ours.text];
      const handles = handlesOf(read), name = baseName(read[0]!.name);
      const form = 'packed' in ours ? 'packed' as const : 'pair' as const;
      const names = savedNames(name, form);
      if (!r.error && !r.superseded && handles && names.length === read.length
        && names.every((n, i) => n === read[i]!.name)) {
        savedTo = { name, form, targets: handles.map(handleTarget) };
      }
      return r;
    },
    save: saveTree,
  };
  /** Save (`ask`: Save As...): where asked first, while the click still allows a save dialog; then made and written. */
  // Where the scene was last saved by the browser's save dialog, or the files it was loaded from, for Save to write
  // there again without asking (the dialog's handles stay writable while the page lives; a loaded file's once the
  // browser has asked): gone with the scene (New, Load), and never a download's.
  let savedTo: { name: string; form: 'packed' | 'pair'; targets: SaveTarget[] } | undefined;
  const saveScene = async (ask: boolean) => {
    const last = fileOf(session.shared.file);
    let name = last?.name || 'scene', form: 'packed' | 'pair' = last?.form ?? 'packed';
    if (ask || last === undefined) {
      const r = await showDialog({ key: 'saveScene', title: 'Save Scene', body: ['One file holds everything '
        + `(${PACKED}). A pair is the operations as text (${TEXT}), for version control, and the binary beside it `
        + `(${BINARY}).`], input: { label: 'Name', value: name, placeholder: 'scene' },
      buttons: [{ label: `One file (${PACKED})`, value: 'packed', primary: true },
        { label: `Text and binary (${TEXT}, ${BINARY})`, value: 'pair' }, { label: 'Cancel', value: 'cancel' }] });
      if (r.button !== 'packed' && r.button !== 'pair') return;
      [name, form] = [baseName(r.input?.trim() || name), r.button];
    }
    try {
      let again = !ask && savedTo?.name === name && savedTo.form === form ? savedTo.targets : undefined;
      // (A loaded file's: the browser asked now, while the click allows it, whether it may be written; where it
      // may not, where the scene goes is asked as the first time.)
      for (const t of again ?? []) {
        if (t.ready && !await t.ready()) {
          again = savedTo = undefined;
          break;
        }
      }
      const targets: SaveTarget[] = again ?? [];
      if (!again) {
        for (const n of savedNames(name, form)) {
          const t = await saveTarget(n);
          if (!t) return say(`${n}: not saved`);
          targets.push(t);
        }
      }
      say(`saving ${name}...`);
      const files = await saveTree({ name, form });
      for (let i = 0; i < files.length && i < targets.length; i++) await targets[i]!.write([files[i]!.bytes.slice()]);
      savedTo = targets.every((t) => t.how === 'saved') ? { name, form, targets } : undefined;
      say(`${files.map((f) => f.name).join(', ')}: ${targets[0]!.how}`);
    } catch (e) {
      failed(`saving ${name}`, e);
    }
  };
  // A client's Save original...: the open source's file of the model's name as its server has it now
  // (`GET source/<n>`), which says by a header whether it's still what the open read.
  const readFromServer = async (src: Source): Promise<{ bytes: ArrayBuffer; same: boolean }> => {
    const files = (src.remote as { files?: { path?: unknown; name?: unknown }[] } | null)?.files;
    const named = (Array.isArray(files) ? files : []).findIndex((f) => (typeof f?.path === 'string'
      ? f.path.split('/').pop() : f?.name) === src.name);
    const r = await fetch(new URL(`source/${Math.max(0, named)}`, document.baseURI));
    if (!r.ok) throw new OpenError('unreadable', `the server no longer has ${src.name} (${r.status})`);
    return { bytes: await r.arrayBuffer(), same: r.headers.get('X-Kerne-Changed') !== '1' };
  };
  // A client's export: asked of the server (an `export` command), its progress and end told by the session's
  // events of that work, its file then fetched (`GET export/<hash>`: this user's alone) with what it said.
  type ExportEnd = { blob?: string; second?: { blob: string }; diagnostics?: string; refused?: boolean;
    error?: string };
  let exporting: { id: number; work?: number; tell(done: number, total: number): void;
    resolve(x: Exported): void; reject(e: Error): void } | undefined;
  const remoteExport = (request: object, tell: (done: number, total: number) => void) =>
    new Promise<Exported>((resolve, reject) => {
      if (exporting) return reject(new Error('another export is being made'));
      const id = remote!.post({ type: 'export', request: request as Json });
      if (!id) return reject(new Error('the server can\'t be reached'));
      exporting = { id, tell, resolve, reject };
    });
  const taking = new Map<number, (bytes: Uint8Array | undefined) => void>();
  let takes = 0;
  /** A blob an end named, taken from the page's own server, once; undefined where it wasn't kept. */
  const taken = (hash: string) => new Promise<Uint8Array | undefined>((resolve) => {
    const n = ++takes;
    taking.set(n, resolve);
    client!.postMessage({ type: 'take', n, hash } satisfies ToConnection);
  });
  const exported = async (outcome: string, d: ExportEnd): Promise<Exported> => {
    const bytes = async (path: string) => {
      if (alone) {
        const got = await taken(path.split('/').pop()!);
        if (!got) throw new Error('the export wasn\'t kept');
        return got;
      }
      const r = await fetch(new URL(path, document.baseURI));
      if (!r.ok) throw new Error(`the server didn't give the export (${r.status})`);
      return new Uint8Array(await r.arrayBuffer());
    };
    if (outcome === 'cancelled') throw new Error('the export was stopped');
    const diagnostics = d.diagnostics ? decodeBlob(await bytes(`blob/${d.diagnostics}`)) as Diagnostic[] : [];
    if (d.refused) return { chunks: [], diagnostics, refused: true };
    if (outcome !== 'done' || !d.blob) throw new Error(d.error ?? 'the export failed');
    return { chunks: [await bytes(`export/${d.blob}`)], diagnostics,
      ...(d.second ? { bin: await bytes(`export/${d.second.blob}`) } : {}) };
  };
  /** The session's selection as the model's nodes (those it has). */
  const sharedSelection = (nodes: NodeModel) => [...session.shared.selection].flatMap((p) => nodes.find(p) ?? []);
  let sending = false, clearing = false;
  const drafts = new Set<string>();
  /** The settings as they stand told to the session: after a control is set, and before they're used. */
  const syncSettings = () => {
    sending = true;
    try {
      session.settings(plain(settings));
    } finally {
      sending = false;
    }
    stepControls();
  };
  const shown = () => {
    backendWas = settings.backend;
    targetWas = settings.target;
    for (const c of sgui.controllersRecursive()) c.updateDisplay();
    for (const c of deflections) c.enable(settings.profile === 'custom');
    for (const c of renderingOnly) c.enable(settings.target === 'rendering');
  };
  // Settings set at once: the fixes' values into the object their checkboxes are bound to.
  const assign = (m: Partial<TessellationSettings>) => {
    const { healFixes, ...rest } = m;
    Object.assign(settings, rest);
    if (healFixes) Object.assign(settings.healFixes, healFixes);
    shown();
    syncSettings();
  };
  // The device's class (device.ts), detected or chosen (Settings): choosing one also sets its profile and its edge
  // lines (style.ts's renderFor).
  const device = { choice: 'auto' as DeviceClass | 'auto' };
  const deviceControl = sgui.add(device, 'choice', { [`Auto (${viewer.detectedDevice})`]: 'auto', Phone: 'phone',
    Tablet: 'tablet', Desktop: 'desktop' }).name('Device').onChange((c: DeviceClass | 'auto') => {
    viewer.device = c === 'auto' ? viewer.detectedDevice : c;
    Object.assign(settings, profileSettings(DEVICE_PROFILES[viewer.device]));
    look.edgeStyle = renderFor(viewer.device).edgeStyle ?? DEFAULT_RENDER.edgeStyle;
    edgeWidth.show(look.edgeStyle === 'fat');
    restyle();
    shown();
    syncSettings();
    // (Selected details' Auto follows the device.)
    relabelDetails();
    describe();
  });
  // (A backend chosen moves a default fallback to the new backend's: fallbackFor.)
  step.add(settings, 'backend', [...BACKEND_NAMES]).name('Backend').onChange((b: typeof settings.backend) => {
    const f = fallbackFor(b, backendWas, settings.fallback);
    backendWas = b;
    if (f !== settings.fallback) fallbackControl.setValue(f);
  });
  // (For the parts the backend fails; the backend itself counts as none.)
  const fallbackControl = step.add(settings, 'fallback', ['none', ...BACKEND_NAMES]).name('Fallback');
  // What the meshes are for: each face judged by it, the fallback asked and a face in error withheld (tessellation.ts).
  // (A target chosen moves a default timeout to the new target's: timeoutFor.)
  step.add(settings, 'target', Object.fromEntries(TARGET_NAMES.map((t) => [t[0]!.toUpperCase() + t.slice(1), t])))
    .name('Target').onChange((t: typeof settings.target) => {
      const s = timeoutFor(t, targetWas, settings.timeout);
      targetWas = t;
      if (s !== settings.timeout) timeoutControl.setValue(s);
      for (const c of renderingOnly) c.enable(t === 'rendering');
    });
  step.add(settings, 'profile', { Coarse: 'coarse', Medium: 'medium', Fine: 'fine', Custom: 'custom' })
    .name('Profile').onChange((p: typeof settings.profile) => {
      if (p !== 'custom') Object.assign(settings, profileSettings(p));
      shown();
    });
  // Any deflection moved: custom (the others as they were: the angles are independent).
  const custom = () => {
    settings.profile = 'custom';
    shown();
  };
  // (Typed values past the sliders, as kerne-cli takes them: any deflection above 0, angles to 180 degrees.)
  const deg = MAX_DEFLECTION_ANGLE_DEGREES;
  deflections.push(typedPast(step.add(settings, 'linearDeflection', 0.001, 10).name('Deflection (mm)')
    .onChange(custom)),
  typedPast(step.add(settings, 'angularDeflection', 1, deg).name('Surface angle (degrees)').onChange(custom), deg),
  typedPast(step.add(settings, 'edgeAngularDeflection', 1, deg).name('Edge angle (degrees)').onChange(custom), deg));
  // (Read by tess-kerne alone, where it's the backend or the fallback; so is the debugging switch below.)
  step.add(settings, 'minAngle', 0, MAX_MIN_ANGLE_DEGREES, 0.5).name('Min triangle corner (degrees)');
  // (Up to twice the longest target's default, analysis's.)
  const timeoutControl = step.add(settings, 'timeout', 0, 1800, 1).name('Timeout (s, 0: none)');
  step.add(settings, 'keepFailing').name('Keep faces that would fail');
  // Thin meshes (cad-scene's thin-mesh.ts): normals in 2 bytes under every target; positions on a 16-bit grid under
  // the rendering target alone (taken only there, so disabled under the others).
  step.add(settings, 'octNormals').name('Compact normals');
  renderingOnly.push(step.add(settings, 'quantizePositions').name('Compact positions'));
  // (A server's client meshes nothing: the cache, the cap and the workers are its server's, shown and not set.)
  const serverOwn: { name(n: string): unknown; disable(): unknown }[] = [];
  serverOwn.push(step.add(settings, 'cache').name('Cache (IndexedDB)'));
  // tess-kerne's most triangles a face: Auto (the device's, capCeilingOf: its own 10M, 2M on phones and tablets) or one
  // chosen; read only where kerne meshes.
  serverOwn.push(step.add({ capCeiling: 0 }, 'capCeiling', { Auto: 0,
    ...Object.fromEntries([1e6, 2e6, 5e6, 1e7, 2e7].map((n) => [`${n / 1e6}M triangles a face`, n])) })
    .name('Triangle cap').onChange((n: number) => {
    viewer.capCeiling = n || undefined;
  }));
  // Parts meshed at once, each in a worker: Auto (the device's, workerCount) or a count up to the cores; the viewer's
  // own, not the meshing's (not in links or replayed: a machine's). The viewer that is its own server's client sets
  // it as its session's `workers` setting, which its pipeline sizes each work's pool by (0: the count it began with).
  const cores = Math.max(1, navigator.hardwareConcurrency || 2);
  const workersChoice = { workers: 0 };
  const workersControl = step.add(workersChoice, 'workers', { Auto: 0, ...Object.fromEntries(Array.from(
    { length: cores }, (_, i) => [String(i + 1), i + 1])) }).name('Workers').onChange((n: number) => {
    if (alone) session.send({ type: 'settings', changes: { workers: n } });
    else viewer.workers = n || undefined;
  });
  serverOwn.push(workersControl);
  if (client) {
    for (const c of serverOwn) c.disable();
    serverOwn[0]!.name('Cache (the server\'s)');
    if (alone) workersControl.enable();
  }
  // The target's levels, criteria, meshing limits and fallback, as kerne-cli convert's --describe-target prints them
  // (keyed as it was first named).
  keyed(step.add({ describe: () => {
    const text = Object.assign(document.createElement('pre'), { className: 'cv-target',
      textContent: describeTarget(TARGETS[settings.target]) });
    void showDialog({ key: 'describeTarget', title: `The ${settings.target} target`, body: [text],
      buttons: [{ label: 'Close', value: 'close', primary: true }] });
  } }, 'describe').name('Describe target...'), 'Describe the target...');
  // Each folder's defaults button sets its own settings alone (the device's defaults; keyed as it was first named).
  const defaultsOf = () => defaultSettings(DEVICE_PROFILES[viewer.device]);
  keyed(step.add({ defaults: () => {
    const { heal: _h, healFixes: _f, healFit: _t, dropDegenerate: _d, repairNestedEdges: _r, creaseAngle: _c,
      ...meshing } = defaultsOf();
    assign(meshing);
  } }, 'defaults').name('Use Meshing Defaults'), 'Defaults');
  // Healing (cad-heal), before meshing; its fixes under a disclosure, closed.
  const healing = sgui.addFolder('B-Rep Healing');
  healing.add(settings, 'heal').name('Heal B-reps');
  const fixes = healing.addFolder('Healing fixes').close();
  for (const f of HEAL_FIXES) fixes.add(settings.healFixes, f);
  fixes.add(settings, 'healFit').name('Fit (mm)');
  healing.add({ defaults: () => {
    const { heal, healFixes, healFit } = defaultsOf();
    assign({ heal, healFixes, healFit });
  } }, 'defaults').name('Use Healing Defaults');
  // The importers' choices (@ncotb/importers' ImportChoices, kerne-cli convert's flags of the same names): the file
  // is read with them, so Mesh again loads it again where they changed.
  const reading = sgui.addFolder('Import');
  reading.add(settings, 'dropDegenerate').name('Drop degenerate triangles');
  reading.add(settings, 'repairNestedEdges').name('Repair nested edges (STEP)');
  reading.add(settings, 'creaseAngle', 0, 180, 1).name('Crease angle (3MF, STL, OBJ)');
  reading.add({ defaults: () => {
    const { dropDegenerate, repairNestedEdges, creaseAngle } = defaultsOf();
    assign({ dropDegenerate, repairNestedEdges, creaseAngle });
  } }, 'defaults').name('Use Import Defaults');
  shown();

  // The tree panel: a new one for each model; refreshed (at most once a frame) as meshes arrive.
  let panel: TreePanel | undefined;
  // The tree is closed until there's a model, then opens, unless the user has closed it (or on narrow screens,
  // phones, where it would cover the view: there it and these controls start closed, over the view when opened).
  const tree = { open: false, detail: false, closedByHand: false };
  let openControl: { setValue(v: boolean): unknown } | undefined;
  // Opened and closed eased when the user does it (the control, its key, the panel's tab), at once otherwise (a link,
  // the API, a model opening it).
  let instantly = false;
  const instant = (f: () => void) => {
    instantly = true;
    try { f(); } finally { instantly = false; }
  };
  const sidePanel = addSideHandle(treeElement.parentElement!, (open) => openControl?.setValue(open));
  const setOpen = (open: boolean) => sidePanel.show(open, instantly);
  sidePanel.show(tree.open, true);
  // The panel's width changed (opened, closed, dragged): drawn again, for the gnomon, which follows its edge where the
  // panel lies over the view (narrow screens: the view's size unchanged, nothing else would draw it).
  new ResizeObserver(() => viewer.redraw()).observe(treeElement.parentElement!);
  // The selection: the tree's and the 3D view's, one; highlighted, described, zoomed to.
  let selected: readonly number[] = [];
  type SelectSource = 'tree' | 'pick' | 'api' | 'id' | 'list' | 'double' | 'cleared';
  /**
   * The node of the tree's row under the mouse, or Pick...'s list's, if any (highlighted as the 3D view's hover is).
   */
  let treeHovered: number | undefined;
  /**
   * The node the tree's cursor moved to (tree-panel.ts's onCursor: a drag of it with a finger, keys, clicks, picks),
   * highlighted until the mouse moves onto something else (the latest wins; not rows scrolled under a still mouse, as
   * a key's move scrolls them): where touch screens have no hover, a drag of the cursor shows which geometry each
   * row is.
   */
  let cursorNode: number | undefined;
  // The node highlighted (the tree's cursor's, else under the mouse: the tree's row, else the view's pick at the pick
  // level), which Details describes while nothing is selected.
  let hoveredNode: number | undefined;
  /** Pick...'s list, while it's open (pick-list.ts). */
  let pickListShown: { redraw(): void } | undefined;
  // Reveal selected's name as the reveals now are, and the controls that act on the selection enabled only while
  // something is selected (set once the Selection folder is made).
  let selectionControls = () => {};
  // (Fat edges made again when its overlays change: a selected edge's are drawn fat too.)
  const highlighter = new Highlighter(() => viewer.fatEdges.invalidate());
  // (The caps of a part tinted as its faces are.)
  viewer.sections.tintOf = (mesh) => highlighter.tintOf(mesh);
  recolour = () => highlighter.setColor(parseInt(look.selectionColor.slice(1), 16));
  recolour();
  // Multi-select on by default; Selected details by the device (detailsOn).
  const selection = { level: 'part' as PickLevel, multi: true, instances: false,
    details: 'auto' as 'auto' | 'on' | 'off' };
  // Selected details shown: on, or by default (auto) except on a phone (Device's class: its screen narrow on its short
  // side, whichever way it's held), where the panel would cover much of the view.
  const detailsOn = () => selection.details === 'on' || selection.details === 'auto' && viewer.device !== 'phone';
  // The objects the highlight covered: a selected part's or face's mesh may arrive after it was selected (always so
  // when meshing again restores the selection: the selection comes back with the tree, the meshes later, each in a
  // new object); it's then highlighted (and described) again.
  let lit: readonly object[] = [];
  const litChanged = (pieces: readonly { object: object }[]) => pieces.length !== lit.length ||
    pieces.some((p, i) => p.object !== lit[i]);
  const highlight = () => {
    const nodes = viewer.nodes;
    lit = [];
    if (!nodes) return highlighter.clear();
    const others = selection.instances ? selected.filter((id) => nodes.nodes[id]!.kind === 'part').flatMap(
      (id) => instancesOf(nodes, id)) : [];
    const pieces = piecesOf(nodes, selected);
    lit = pieces.map((p) => p.object);
    highlighter.apply(pieces, piecesOf(nodes, others));
    viewer.triangleEdges.select(pieces);
    viewer.redraw();
  };
  // The failed faces' causes (problems.ts), read again only when the model's diagnostics change (a new list, or more
  // pushed onto it as meshing ends).
  let causesFor: { of: unknown; n: number; map: Map<number, string> } | undefined;
  const causes = () => {
    const d = viewer.model?.diagnostics ?? [];
    if (causesFor?.of !== d || causesFor.n !== d.length) causesFor = { of: d, n: d.length, map: faceCausesOf(d) };
    return causesFor.map;
  };
  // The details stay while they describe a selection, and fade as the status line does while there's none. Their x
  // dismisses them (faded) until what they say changes. (The x's glyph is index.html's, so the box's text is the
  // details' alone.)
  const detailsShown = autoHide(detailsElement);
  const detailsText = document.createElement('span');
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'close';
  dismiss.title = 'Close the details (they come back when they change)';
  dismiss.setAttribute('aria-label', 'Close the details');
  dismiss.addEventListener('click', () => detailsElement.classList.add('faded'));
  detailsElement.replaceChildren(dismiss, detailsText);
  // Details asked for by the context menu (Details, Selected details): shown whatever Selected details says, until the
  // selection changes.
  let asked: { ids: number[]; heading: string } | undefined;
  const describe = () => {
    const was = detailsElement.hidden;
    const on = !!asked || detailsOn();
    detailsElement.hidden = !on;
    if (!on || !viewer.nodes) return;
    // (Nothing selected: what's highlighted, kept shown while it is.)
    const lit = !asked && !selected.length && hoveredNode !== undefined;
    const ids = asked?.ids ?? (lit ? [hoveredNode!] : selected);
    // (A part's mesh and a face's records only where Details was asked for: several lines.)
    const text = details(viewer.nodes, ids, causes(), viewer.graph?.sources, asked?.heading ?? (lit ? 'Highlighted'
      : 'Selected'), !!asked).join('\n');
    if (text !== detailsText.textContent || was) detailsShown(ids.length > 0);
    detailsText.textContent = text;
  };
  /** The context menu's Details and Selected details: these nodes' details, shown (again, if dismissed). */
  const showDetailsOf = (ids: readonly number[], heading: string) => {
    asked = { ids: [...ids], heading };
    detailsElement.classList.remove('faded');
    detailsText.textContent = '';
    describe();
  };
  /**
   * Sets the selection; from the 3D view (or code), the tree follows. Told to the session (its paths), which tells
   * it back only where it changes there (an undo's, another client's: `onSession`), so shown here itself.
   */
  const select = (ids: readonly number[], source: SelectSource = 'api', reveal = true) => {
    const next = [...new Set(ids)], nodes = viewer.nodes;
    if (nodes && panel) {
      const paths = next.map((id) => nodes.pathOf(id));
      // (A server's client: shown when the server says it, as it was asked for here.)
      if (remote) {
        if (session.send({ type: 'select', mode: 'set', paths })) {
          selectAsked.set(JSON.stringify(paths), { source, reveal });
        }
        return;
      }
      sending = true;
      try {
        session.send({ type: 'select', mode: 'set', paths });
      } finally {
        sending = false;
      }
    }
    showSelection(next, source, reveal);
  };
  /** The selection as it now is, shown: the tree, the highlight, the details, the controls; recorded. */
  const showSelection = (ids: readonly number[], source: SelectSource, reveal: boolean) => {
    selected = [...ids];
    asked = undefined;
    // A selection made while meshing again replaces the one being restored.
    if (source !== 'api' && restore) restore.selected = [];
    if (source !== 'tree') panel?.select(selected, reveal);
    // Override Appearance..., if open, follows a selection of one node: it shows the node last right-clicked or last
    // selected alone, whichever came last; none or several selected leave it as it is.
    if (selected.length === 1 && appearanceOpen()) editAppearance(selected[0]!, false);
    hooks.onEvent?.({ type: 'select', source, ids: selected });
    // (Pick...'s list, if open, drawing the selection as the tree does.)
    pickListShown?.redraw();
    zoomSelected.enable(selected.length > 0);
    selectionControls();
    highlight();
    describe();
  };
  // A node's context menu, from a right-click or long press on its row in the tree or on it in the view. Hide and Show
  // set each node's own override's visibility, as Override Appearance... would, keeping the rest of it; Hide others and
  // Show others hide and show what those of Selection do (NodeModel.others); Remove Appearance Override (when one has
  // an override) clears them. Each on the node, or on the whole selection when the node is in it with others; Show all
  // as its button; Override Appearance... on the node alone; Make transparent and Restore opacity as Selection's
  // Transparency buttons (its Opacity), on the nodes as Hide. At once, recorded node by node (Hide and Show others as
  // the overrides they changed), the open panel following. Then Selection's actions: Select parent and Select children
  // on the same nodes as Hide, the rest (Hide selected and Show selected last) as their buttons.
  // A change recorded as the overrides it changed, node by node (a removed one as none), so a replay sets exactly
  // those: Hide others or Show others of nodes (NodeModel.others, by setHidden's rules), their opacity.
  const overridesRecorded = (change: (nodes: NodeModel) => void) => {
    const nodes = viewer.nodes;
    if (!nodes) return;
    const text = (o: object) => JSON.stringify(o);
    const before = new Map(nodes.overrides().map(({ path, ...o }) => [path, text(o)]));
    change(nodes);
    const changed: [string, AppearanceOverride][] = [];
    const after = new Set<string>();
    for (const { path, ...o } of nodes.overrides()) {
      after.add(path);
      if (before.get(path) !== text(o)) changed.push([path, o]);
    }
    for (const path of before.keys()) if (!after.has(path)) changed.push([path, {}]);
    for (const [path, override] of changed) {
      const t = nodes.find(path);
      if (t !== undefined) hooks.onEvent?.({ type: 'appearance', id: t, override });
    }
  };
  const othersRecorded = (hidden: boolean, ids: readonly number[]) =>
    overridesRecorded((nodes) => hideOthers(hidden, nodes.others(ids)));
  // (Edges, curves and points aren't made transparent: a wireframe stays as it is.)
  const opacityRecorded = (ids: readonly number[], alpha: number | undefined) =>
    overridesRecorded(() => appearance((m) => m.setOpacity(ids, alpha ?? 'default')));
  // A node's menu (the tree's row's, or the view's for what was clicked: `header` then, the node as its row shows it).
  // With `selection`, the menu of the selection (the view's background clicked while something's selected), `id` one
  // of it: its items act on all of it, its header says how many.
  // The Definitions section (the viewer alone), under the scene tree: the definitions placed nowhere, each with its
  // menu on a click (Instantiate..., Rename..., Remove); drawn with each scene.
  const definitionsPane = alone ? document.createElement('div') : undefined;
  if (definitionsPane) {
    definitionsPane.id = 'definitions';
    definitionsPane.hidden = true;
    treeElement.parentElement!.append(definitionsPane);
  }
  const definitionsShown = (nodes: NodeModel | undefined) => {
    const pane = definitionsPane, side = treeElement.parentElement!;
    if (!pane) return;
    const list = nodes && viewer.graph ? unplacedDefinitions(viewer.graph.scene) : [];
    const title = document.createElement('h3');
    title.textContent = `Definitions (${list.length})`;
    const rows = document.createDocumentFragment();
    rows.append(title);
    for (const d of list) {
      const name = d.id === undefined ? undefined : nodes!.stableName(d.id);
      const row = document.createElement('div');
      row.className = 'definition-row';
      row.dataset.name = name ?? '';
      row.innerHTML = `<span class="tree-icon">${ICONS[d.kind === 'part' ? 'part' : 'assembly']}</span>`;
      const label = document.createElement('span');
      label.textContent = d.name || d.kind;
      const id = document.createElement('span');
      id.className = 'optree-id';
      id.textContent = name ?? '';
      row.append(label, id);
      row.title = 'Placed nowhere: click for its actions';
      const menu = (e: MouseEvent) => {
        e.preventDefault();
        if (name) showMenu(e.clientX, e.clientY, definitionItems(name, d.name || d.kind));
      };
      row.addEventListener('click', menu);
      row.addEventListener('contextmenu', menu);
      rows.append(row);
    }
    pane.replaceChildren(rows);
    pane.hidden = !list.length;
    side.style.setProperty('--defs-h', `${list.length ? pane.offsetHeight : 0}px`);
  };
  // Ids for a text to insert that no operation of the tree has (scene-ops.ts's unusedIds says why).
  const freeIds = (count: number) => unusedIds(new Set(leaves(session.shared.optree.nodes)
    .map((l) => l.operation.id)), count);
  const operationMade = (op: SceneOp) => {
    const r = opLine(op, freeIds(1)[0]);
    if ('at' in r) say(`not an operation as given: ${r.at}`, true);
    else editTree([{ op: 'insert', text: r.line }]);
  };
  const definitionItems = (of: string, called: string): MenuEntry[] => [
    { key: 'opInstantiate', label: 'Instantiate...', action: () => void askPlacement({ key: 'opInstantiate',
      title: `Instantiate ${called}`, start: NO_PLACEMENT, under: '', name: '' }).then((a) => {
      if (a) operationMade({ type: 'instantiate', of, under: a.under, at: a.at, name: a.name });
    }) },
    { key: 'opRename', label: 'Rename...', action: () => void askedText('opRename', 'Rename', 'Name', called)
      .then((name) => { if (name && name !== called) operationMade({ type: 'rename', node: of, name }); }) },
    { key: 'opRemove', label: 'Remove', action: () => operationMade({ type: 'remove', node: of }) },
  ];
  // The actions that make operations (the viewer alone), on a placement's node whose names a run gave: each an
  // operation put in at the rollback bar, one that is no operation said instead.
  const operationItems = (nodes: NodeModel, id: number, targets: number[]): MenuEntry[] => {
    const names = alone ? nodes.operationNames(id) : {}, node = names.placement;
    if (alone && targets.length > 1) {
      // On several: Remove alone, a line each, in one edit. A node under another of them goes with that one.
      const chosen = new Set(targets), lines: string[] = [], ids = freeIds(targets.length);
      for (const t of targets) {
        let up = nodes.nodes[t]!.parent, inside = false;
        for (; nodes.nodes[up] && !inside; up = nodes.nodes[up]!.parent) inside = chosen.has(up);
        const name = inside ? undefined : nodes.operationNames(t).placement;
        const r = name === undefined ? undefined : opLine({ type: 'remove', node: name },
          ids[lines.length]);
        if (r && 'line' in r) lines.push(r.line);
      }
      if (!lines.length) return [];
      return [{ key: 'operations', label: 'Operations', divider: true, items: [{ key: 'opRemove',
        label: `Remove ${compact(lines.length)}`, action: () => editTree([{ op: 'insert', text: lines.join('\n') }]) }],
      }];
    }
    if (!node) return [];
    const n = nodes.nodes[id]!, matrix = n.object!.matrix.elements;
    const make = operationMade;
    const of = names.definition;
    // Reparent here: the selected nodes, where this one is an assembly that isn't of them nor under one: each under
    // its component, at the place that keeps it where it is in the world, by this placement of the component. (A
    // node under another of them goes with that one; one already here stays.)
    const chosen = new Set(selected), here: string[] = [];
    let inside = chosen.has(id);
    for (let up = n.parent; nodes.nodes[up] && !inside; up = nodes.nodes[up]!.parent) inside = chosen.has(up);
    if (n.kind === 'assembly' && of && !inside) {
      n.object!.updateWorldMatrix(true, false);
      const ids = freeIds(selected.length);
      for (const t of selected) {
        const m = nodes.nodes[t]!;
        let below = false;
        for (let up = m.parent; nodes.nodes[up] && !below; up = nodes.nodes[up]!.parent) below = chosen.has(up);
        const name = below || m.parent === id || !m.object ? undefined : nodes.operationNames(t).placement;
        if (name === undefined) continue;
        m.object!.updateWorldMatrix(true, false);
        const r = opLine({ type: 'reparent', node: name, under: of,
          at: keptPlace(n.object!.matrixWorld.elements, m.object!.matrixWorld.elements) }, ids[here.length]);
        if ('line' in r) here.push(r.line);
      }
    }
    return [{ key: 'operations', label: 'Operations', divider: true, items: [
      { key: 'opRename', label: 'Rename...', action: () => void askedText('opRename', 'Rename', 'Name', n.name)
        .then((name) => { if (name && name !== n.name) make({ type: 'rename', node, name }); }) },
      { key: 'opRemove', label: 'Remove', action: () => make({ type: 'remove', node }) },
      { key: 'opInstantiate', label: 'Instantiate...', disabled: !of, action: () => void askPlacement({
        key: 'opInstantiate', title: `Instantiate ${n.name}`, start: placementChoice(matrix),
        under: names.under ?? '', name: '' }).then((a) => {
        if (a) make({ type: 'instantiate', of: of!, under: a.under, at: a.at, name: a.name });
      }) },
      { key: 'opMove', label: 'Move...', action: () => void askPlacement({ key: 'opMove', title: `Move ${n.name}`,
        start: placementChoice(matrix) }).then((a) => { if (a) make({ type: 'move', node, at: a.at }); }) },
      { key: 'opReparent', label: 'Reparent...', action: () => void askPlacement({ key: 'opReparent',
        title: `Reparent ${n.name}`, start: placementChoice(matrix), under: names.under ?? '' }).then((a) => {
        if (a) make({ type: 'reparent', node, under: a.under, at: a.at });
      }) },
      ...(here.length ? [{ key: 'opReparentHere', label: `Reparent ${compact(here.length)} Selected Here`,
        action: () => void editTree([{ op: 'insert', text: here.join('\n') }]) }] : []),
      { key: 'opRetarget', label: 'Retarget...', action: () => void askedText('opRetarget', `Retarget ${n.name}`,
        'Definition (as a1.3)', of ?? '').then((to) => {
        if (to && to !== of) make({ type: 'retarget', node, to });
      }) },
      // (Inside an assembly; beside a part. Its dialog's Under says where, and takes another.)
      { key: 'opSubAssembly', label: 'New Sub-assembly...',
        action: () => newSubAssembly((n.kind === 'assembly' ? of : names.under) ?? '') },
      { key: 'opStretch', label: 'Stretch...', disabled: n.kind !== 'part' || !of,
        action: () => void askStretch(`Stretch ${n.name}`).then((a) => {
          if (a) make({ type: 'stretch', part: of!, ...(a.mirror ? { mirror: a.mirror } : {}),
            ...(a.scale ? { scale: a.scale } : {}), to: a.switch ? [node] : [] });
        }) },
    ] }];
  };
  /** New Sub-assembly...: its name and place asked, `under` the component its dialog starts at (empty: the root). */
  function newSubAssembly(under: string): void {
    void askPlacement({ key: 'opSubAssembly', title: 'New sub-assembly', start: NO_PLACEMENT, under,
      name: 'Sub-assembly' }).then((a) => {
      if (!a) return;
      const r = subAssemblyText(a.name, a.under, a.at, freeIds(2));
      if ('at' in r) say(`not an operation as given: ${r.at}`, true);
      else editTree([{ op: 'insert', text: r.text }]);
    });
  }
  const nodeMenu = (id: number, x: number, y: number, header = false, pick?: () => void, selection = false) => {
    const nodes = viewer.nodes, graph = viewer.graph;
    if (!nodes) return;
    // Its errors and warnings, and everything's in it (problems.ts's itemDiagnostics): an item only if there are any.
    const mine = graph ? itemDiagnostics(nodes, id, viewer.model?.diagnostics ?? [], (part) => {
      const m = graph.modelOf(part);
      return m && modelIds(m);
    }) : [];
    const errors = mine.filter((d) => d.severity === 'error').length;
    // (The target's warnings not counted, as the problems dialog's title doesn't: problems.ts.)
    const warnings = mine.filter((d) => d.severity === 'warning' && !targetWarning(d)).length;
    const name = nodes.nodes[id]!.name;
    const targets = selection || selected.length > 1 && selected.includes(id) ? [...selected] : [id];
    // (On the selection, every node of it: cleared after, as Selection's buttons do: thenClear.)
    const onSelected = selected.length > 0 && targets.length === selected.length &&
      targets.every((t) => selected.includes(t));
    const each = (o: (t: number) => AppearanceOverride) => {
      const list = targets.map((t) => [t, o(t)] as const);
      const act = () => {
        appearance((m) => { for (const [t, v] of list) m.setOverride(t, v); });
        for (const [t, v] of list) hooks.onEvent?.({ type: 'appearance', id: t, override: v });
      };
      if (onSelected) thenCleared(act);
      else act();
    };
    const opacity = (alpha: number | undefined) => {
      if (onSelected) thenCleared(() => opacityRecorded(targets, alpha));
      else opacityRecorded(targets, alpha);
    };
    // (On several: how many, `Hide 5`; Remove's those with an override, which it changes.)
    const many = (label: string, n: number) => (targets.length > 1 ? `${label} ${compact(n)}` : label);
    const overridden = targets.filter((t) => nodes.ownOverride(t)).length;
    // (Hide and Show greyed where they'd change nothing: every node already hidden or shown, itself or inherited.
    // Every node revealed already: Exit reveal in Reveal's place, every reveal gone, as Selection's.)
    const looks = targets.map((t) => nodes.look(t));
    const kind = nodes.nodes[id]!.kind, whole = kind === 'assembly' || kind === 'part';
    showMenu(x, y, [
      // What it's for first: everything along the line of sight (the view's), its details, its path and export.
      ...(pick ? [{ key: 'pick', label: 'Pick...', action: pick }] : []),
      { key: 'details', label: 'Details', action: () => selection ? showDetailsOf(targets, 'Selected')
        : showDetailsOf([id], 'Details') },
      // This node's path, and an export of it alone (an assembly or a part): on one node, not several.
      ...(targets.length > 1 ? [] : [{ key: 'copyTreePath', label: 'Copy Tree Path',
        action: () => void copyTreePath(id) },
        ...(whole ? [{ key: 'exportNode', label: 'Export...', action: () => void exportFile(nodes.pathOf(id),
          nodes.nodes[id]!.name) }] : [])]),
      // The tree's menu on a node with rows below it: its subtree's folding (this node's alone, not the selection's).
      ...(!header && nodes.hasChildren(id) ? [
        { key: 'expandAll', label: 'Expand all', action: () => panel?.expandAll(id) },
        { key: 'collapseAll', label: 'Collapse all', action: () => panel?.collapseAll(id) }] : []),
      // Visibility and appearance, folded: Hide and Show first, Override Appearance... last.
      { key: 'appearanceGroup', label: 'Visibility and appearance', items: [
        // Hide takes away a reveal first (a node can't be both).
        { key: 'hide', label: many('Hide', targets.length), disabled: looks.every((l) => l.hidden),
          action: () => each((t) => {
            const { reveal: _, ...own } = nodes.ownOverride(t) ?? {};
            return { ...own, hidden: true };
          }) },
        { key: 'show', label: many('Show', targets.length), disabled: looks.every((l) => !l.hidden),
          action: () => each((t) => ({ ...nodes.ownOverride(t), hidden: false })) },
        looks.every((l) => l.reveal === true) ? { key: 'exitReveal', label: 'Exit reveal',
          action: () => press(revealControl) }
          : { key: 'reveal', label: many('Reveal', targets.length),
            action: () => each((t) => ({ ...nodes.ownOverride(t), reveal: true })) },
        { key: 'hideOthers', label: 'Hide others', action: () => othersRecorded(true, targets) },
        { key: 'showOthers', label: 'Show others', action: () => othersRecorded(false, targets) },
        { key: 'showAll', label: 'Show all', action: () => press(showAllControl) },
        // (As Selection's Transparency buttons, at its Opacity, on these nodes.)
        { key: 'makeTransparent', label: many('Make transparent', targets.length),
          action: () => opacity(transparency.opacity) },
        { key: 'restoreOpacity', label: many('Restore opacity', targets.length),
          action: () => opacity(undefined) },
        ...(overridden ? [{ key: 'removeOverride', label: many('Remove Appearance Override', overridden),
          action: () => each(() => ({})) }] : []),
        ...(selection && targets.length > 1 ? [] : [{ key: 'overrideAppearance', label: 'Override Appearance...',
          action: () => editAppearance(id) }]),
      ] },
      // What acts on the selection, folded. (Those acting on it greyed while nothing is selected, as their buttons
      // are; Exit reveal not.)
      { key: 'selectionGroup', label: 'Selection', items: [
        { key: 'selectParent', label: 'Select parent', action: () => ui.selectParent(targets) },
        { key: 'selectChildren', label: 'Select children', action: () => ui.selectChildren(targets) },
        { key: 'selectNone', label: 'Select none', disabled: !selected.length, action: selectNone },
        { key: 'selectAll', label: 'Select all', action: () => ui.selectAll() },
        { key: 'invertSelection', label: 'Invert selection', disabled: !selected.length,
          action: () => ui.invertSelection() },
        { key: 'selectById', label: 'Select by ID...', action: () => void selectById() },
        { key: 'hideSelected', label: 'Hide selected', disabled: !selected.length, action: () => press(hideControl) },
        { key: 'showSelected', label: 'Show selected', disabled: !selected.length, action: () => press(showControl) },
        // (As Selection's Transparency buttons, whatever the menu was opened on: a part over the selection.)
        { key: 'makeSelectedTransparent', label: 'Make selected transparent', disabled: !selected.length,
          action: () => press(makeControl) },
        { key: 'restoreSelectedOpacity', label: 'Restore selected opacity', disabled: !selected.length,
          action: () => press(restoreControl) },
        { key: 'revealSelected', label: revealName(), disabled: !selected.length && !nodes.revealing,
          action: () => press(revealControl) },
        { key: 'selectedDetails', label: 'Selected details', disabled: !selected.length,
          action: () => showDetailsOf(selected, 'Selected') },
      ] },
      ...operationItems(nodes, id, targets),
      ...(!selection && errors + warnings ? [{ key: 'problems',
        label: `${count(errors, 'Error')}, ${count(warnings, 'Warning')}...`,
        action: () => void showProblems(name, mine, nodes.nodes[id]!.face ? name
          : `${name} and everything in it`) }] : []),
    ], !header ? undefined : selection && targets.length > 1 ? selectionLabel(targets.length) : nodeLabel(nodes, id));
  };
  // The selection's menu's header: how many are selected.
  const selectionLabel = (n: number) => {
    const el = document.createElement('div');
    el.textContent = `Selected: ${compact(n)}`;
    return el;
  };
  // The view's menu on its background: the selection's, or with nothing selected what acts on the whole model.
  const backgroundMenu = (x: number, y: number) => {
    if (selected.length) return nodeMenu(selected[0]!, x, y, true, undefined, true);
    showMenu(x, y, [
      { key: 'showAll', label: 'Show all', action: () => press(showAllControl) },
      { key: 'selectAll', label: 'Select all', action: () => ui.selectAll() },
      { key: 'selectById', label: 'Select by ID...', action: () => void selectById() },
      { key: 'zoomAll', label: 'Zoom all', action: () => press(zoomAll) },
    ]);
  };
  viewer.onModel = (nodes) => {
    // Save... saves the file of the model shown (a load that fails before showing its model leaves the last one).
    saving = last;
    // (A server's file isn't the page's to save.)
    saveControl?.enable(!!saving);
    exportControl?.enable(!!saving);
    for (const c of appearanceControls) c.enable(!!saving);
    screenshotControl?.enable(!!saving);
    panel?.dispose();
    closeMenu();
    closeAppearance();
    closePickList();
    highlighter.clear();
    selected = [];
    viewer.triangleEdges.select([]);
    zoomSelected.disable();
    panel = new TreePanel(treeElement, nodes);
    // (Once the viewer has the model's graph, which it takes right after telling of the model.)
    queueMicrotask(() => definitionsShown(nodes));
    panel.multi = () => selection.multi;
    panel.onSelect = (ids) => select(ids, 'tree');
    panel.onContextMenu = nodeMenu;
    panel.onHover = (id, moved) => {
      treeHovered = id;
      if (moved) cursorNode = undefined;
      hover();
    };
    panel.onCursor = (id) => {
      cursorNode = id;
      hover();
    };
    treeHovered = undefined;
    cursorNode = undefined;
    hoveredNode = undefined;
    if (tree.detail) panel.setDetail(true);
    drafts.clear();
    if (restore) {
      // Exactly the overrides before (the file's own hiding giving way to them): the session's, which it keeps
      // through a Mesh again; its selection gone till the nodes it named are back (restoreNodes).
      highlighter.clear();
      nodes.setOverrides([]);
      restore.lost = nodes.applyChanges(shownAll());
      if (remote) {
        // (The selection is the session's, everyone's: shown as it is, not asked for again.)
        awaiting = false;
        restore.selected = [];
        showSelection(sharedSelection(nodes), 'api', false);
      } else session.send({ type: 'select', mode: 'set', paths: [] });
      appearanceShown();
      panel.setExpanded(restore.expanded.flatMap((p) => nodes.find(p) ?? []));
      restoreNodes();
      anchorTree();
    } else {
      const own = nodes.overrides().map(({ path, ...o }): OverrideChange => [path, o]);
      if (remote) {
        // A server's scene: the session's overrides (the file's own among them) and selection, as they now are.
        reopening = undefined;
        awaiting = false;
        nodes.setOverrides([]);
        nodes.applyChanges(shownAll());
        appearanceShown();
        showSelection(sharedSelection(nodes), 'api', true);
      } else if (reopening && reopening === last) {
        // Opened again by an undo or a redo: the session's overrides and selection are what the open began with
        // (those restored, else the file's own, as it first opened).
        reopening = undefined;
        const restored = session.shared.restored;
        session.reopened(own);
        if (restored) {
          nodes.setOverrides([]);
          nodes.applyChanges([...session.shared.overrides] as [string, AppearanceOverride][]);
          appearanceShown();
          showSelection([...session.shared.selection].flatMap((p) => nodes.find(p) ?? []), 'api', true);
        }
      } else if (last) {
        reopening = undefined;
        session.opened(last, own);
      }
      shownSource = last;
      resetPlanes();
    }
    stepControls();
    if (!isNarrow() && !tree.closedByHand && !tree.open) instant(() => openControl?.setValue(true));
    selectionControls();
    describe();
  };
  let detailControl: { updateDisplay(): unknown; setValue(v: boolean): unknown } | undefined;
  /** The node picked at the pick level, or none (picking faces turns the tree's detail on). */
  const picked = (nodes: NodeModel, p: TreePanel, hit: Pick | undefined) => {
    detailToPick(nodes, p);
    return hit && nodeForPick(nodes, hit.object, hit.faceIndex, selection.level, hit.item);
  };
  /** Picking faces needs their nodes: the tree shows detail from then on. */
  const detailToPick = (nodes: NodeModel, p: TreePanel) => {
    if (selection.level !== 'detail' || nodes.hasDetail()) return;
    tree.detail = true;
    p.setDetail(true);
    detailControl?.updateDisplay();
  };
  // What the pointer's over, highlighted at the pick level (the last kept, for a change of level); or the tree's row
  // under the mouse, its node; or before both the tree's cursor's node.
  let hovering: Pick | undefined;
  const hover = () => {
    const nodes = viewer.nodes;
    const node = cursorNode ?? treeHovered;
    viewer.setHighlight(!nodes ? undefined : node !== undefined ? highlightForNode(nodes, node)
      : hovering ? highlightForPick(nodes, hovering, selection.level) : undefined);
    // The tree marks what the view highlights (its node at the pick level; the tree's detail left as it is, so a face
    // without its node is its part's), on its row or its nearest ancestor's drawn.
    const picked = nodes && hovering && node === undefined ? nodeForPick(nodes, hovering.object,
      hovering.faceIndex, selection.level, hovering.item) : undefined;
    panel?.markHovered(cursorNode ?? picked);
    const now = nodes ? node ?? picked : undefined;
    if (now === hoveredNode) return;
    hoveredNode = now;
    if (!selected.length) describe();
  };
  viewer.onHover = (hit) => {
    hovering = hit;
    cursorNode = undefined;
    hover();
  };
  // A right-click or long press on the view: the node there gets the tree's menu and the tree's focus (outlined), the
  // selection left as it is; on nothing (the background), the selection's menu, or with nothing selected the view's
  // (backgroundMenu), the cursor where it was, its node's highlight gone.
  const cursorOff = () => {
    cursorNode = undefined;
    hover();
  };
  viewer.onContextPick = (hit, at) => {
    const nodes = viewer.nodes;
    if (!nodes || !panel) return;
    const id = picked(nodes, panel, hit);
    if (id === undefined) {
      cursorOff();
      backgroundMenu(at.clientX, at.clientY);
      return;
    }
    panel.setFocus(id);
    nodeMenu(id, at.clientX, at.clientY, true, () => pickList(at.clientX, at.clientY));
  };
  // Pick...: everything along the line of sight through the point the view's menu was asked for, at the pick level
  // (pick-list.ts), the nodes there selected as the tree's rows are (recorded as the list's selections), the row
  // under the mouse highlighted as the tree's is, its cursor's node drawn as an alert until it closes.
  const pickList = (clientX: number, clientY: number) => {
    const nodes = viewer.nodes;
    if (!nodes || !panel) return;
    const picks = viewer.picksAt(clientX, clientY);
    detailToPick(nodes, panel);
    const ids = nodesAlong(nodes, picks, selection.level);
    if (!ids.length) {
      void showDialog({ key: 'pickNothing', title: 'Pick', body: ['Nothing is drawn along the line of sight there.'],
        buttons: [{ label: 'OK', value: 'ok', primary: true }] });
      return;
    }
    // (The highlight the menu's press left on its node, in the view and the tree, goes: the list's rows highlight.)
    cursorOff();
    pickListShown = showPickList({ model: nodes, ids, selected: () => selected, multi: () => selection.multi,
      style: rowColours,
      onSelect: (s) => {
        select(s, 'list', true);
        pickListShown?.redraw();
      },
      onHover: (h) => {
        treeHovered = h;
        cursorNode = undefined;
        hover();
      },
      onCursor: (c) => viewer.alertNodes([c]),
      onClose: () => {
        pickListShown = undefined;
        viewer.alertNodes([]);
      } });
  };
  // A double click or tap: on the model, closer in, centred on that point; off it, Zoom all (its button, so recordings
  // have it). The selection as it was before its first click, which was a pick (recorded as a selection of its own, so
  // a replay, which picks again, undoes it too).
  let beforePick: readonly number[] = [];
  viewer.onDoubleTap = (hit, at) => {
    if (at.firstPicked) select(beforePick, 'double', false);
    if (hit) viewer.zoomInAt(hit.point);
    else zoomAll.$button.click();
  };
  viewer.onPick = (hit, keys) => {
    const nodes = viewer.nodes;
    if (!nodes || !panel) return;
    const id = picked(nodes, panel, hit);
    beforePick = selected;
    // The tree's focus (outlined) on what was clicked; on nothing, where it was, its node's highlight gone.
    if (id !== undefined) panel.setFocus(id);
    else cursorOff();
    // What's picked is what the view then turns about, the view as it is.
    if (hit) viewer.orbitAbout(hit.point);
    const add = keys.add || selection.multi;
    hooks.onEvent?.({ type: 'pick', clientX: keys.clientX, clientY: keys.clientY, add, ...(id !== undefined ? { id }
      : {}), ...(hit ? { point: hit.point.toArray() } : {}) });
    if (id === undefined) return add ? undefined : select([], 'pick');
    // (Something selected, clicked again, comes out of the selection, adding or not.)
    select(selected.includes(id) ? selected.filter((s) => s !== id) : add ? [...selected, id] : [id], 'pick');
  };
  // Once a frame while meshes arrive; `refreshed` settles after (for cadViewer.idle).
  let refresh = false;
  let refreshed = Promise.resolve();
  viewer.onPhase = phase;
  viewer.onMeshes = () => {
    if (refresh) return;
    refresh = true;
    let done!: () => void;
    refreshed = new Promise((resolve) => { done = resolve; });
    requestAnimationFrame(() => {
      refresh = false;
      // Settled first, so a throw below can't leave idle() waiting; what awaits it runs after this callback anyway.
      done();
      restoreNodes();
      if (selected.length && viewer.nodes && litChanged(piecesOf(viewer.nodes, selected))) {
        highlight();
        describe();
      }
      panel?.refresh();
      anchorTree();
    });
  };
  viewer.onMeshFacts = () => describe();
  // Scrolling or clicking in the tree while meshing again ends keeping its top row.
  for (const e of ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const) {
    treeElement.addEventListener(e, () => { if (restore) delete restore.top; }, { passive: true });
  }
  // Hiding faces changes materials: the highlight comes off first, and goes back on after.
  const transparency = { opacity: 0.3 };
  /**
   * Override Appearance... (appearance-dialog.ts): one node's override set exactly, as chosen, in a panel that stays
   * open (its node the last asked for).
   */
  let fromPanel = false;
  const editAppearance = (id: number, focus = true) => {
    const nodes = viewer.nodes, graph = viewer.graph;
    const n = nodes?.nodes[id];
    if (!nodes || !n) return;
    showAppearance({
      describe: () => {
        // The file's opacity of what it draws: its part's or its face's material's; below an assembly, the first
        // part's (and whether its parts differ).
        const parts: number[] = [];
        const under = (m: number): void => {
          const k = nodes.nodes[m]!;
          if (k.kind === 'part') parts.push(m);
          else if (k.kind === 'assembly') for (const c of nodes.children(m)) under(c);
        };
        under(nodes.partOf(id));
        const alphas = parts.map((p) => graph?.fileOpacity(nodes.nodes[p]!.object!, n.face?.source) ?? 1);
        return { name: n.name, own: nodes.ownOverride(id), inherited: nodes.inherited(id),
          file: { alpha: alphas[0] ?? 1, varies: alphas.some((a) => a !== alphas[0]) },
          lines: isLineKind(n.kind) };
      },
      // As the slider moves, shown only; once made, set and recorded.
      set: (o, final) => {
        if (viewer.nodes !== nodes) return;
        fromPanel = true;
        sharing = shareBox.on;
        try {
          if (final) ui.setOverride(id, o);
          else appearance((m) => m.setOverride(id, o), true);
        } finally {
          fromPanel = false;
          sharing = false;
        }
      },
      ...(own ? { shared: { get: () => shareBox.on, set: (on: boolean) => { shareBox.on = on; } } } : {}),
    }, focus);
  };
  // A change of the appearance overrides: hiding (what's drawn) or opacity (materials).
  // Planned on the model (NodeModel.plan: what it would change), sent to the session, and made as the session's
  // event says (onSession). `draft`: shown at once without the session (a slider being dragged): the next change
  // sent starts from the session's overrides again.
  const appearance = (change: (model: NodeModel) => void, draft = false) => {
    if (!panel) return;
    const model = panel.model;
    // (Before the model draws anything: the highlight's materials stand in for the parts' own.)
    highlighter.clear();
    if (drafts.size && !draft) {
      model.applyChanges(shownOf(drafts));
      drafts.clear();
    }
    const changes = model.plan(change);
    if (draft) {
      for (const [path] of changes) drafts.add(path);
      model.applyChanges(changes);
      appearanceShown();
      return;
    }
    const clears = clearing && !ui.keepSelection && selected.length > 0;
    if (own && remote) {
      if (!sharing) {
        // The page's own: made here, at once, the selection it clears kept for its undo (the clearing itself is the
        // session's, asked after: thenClear).
        model.applyChanges(own.change(changes as LayerChange, remote.seq, clears ? selected.map((id) =>
          model.pathOf(id)) : undefined));
        appearanceShown();
        return;
      }
      model.applyChanges(own.drop(changes.map(([path]) => path)));
    }
    sending = true;
    try {
      session.send({ type: 'appearance', changes: changes as OverrideChange[], ...(clears ? { selection: [] } : {}) });
    } finally {
      sending = false;
    }
    // (Nothing changed there: still shown again, as a change that changes nothing was.)
    if (!changes.length) appearanceShown();
  };
  /** What the session says: overrides made on the model; a selection not this page's own doing shown. */
  session.onEvent = (ev) => {
    const model = panel?.model;
    treeShown();
    // (Another client come or gone: who is connected, said.)
    if (remote && (ev.type === 'joined' || ev.type === 'left') && ev.client !== remote.client) {
      say(connectedText(session.shared.clients));
    }
    // An open undone or redone: its source opened again (its model's coming told in viewer.onModel).
    // (A server's client opens whatever the session does, whoever asked.)
    if (ev.type === 'opened' && (remote || ev.undone)) {
      const src = remote ? remoteSource(ev.source) : local!.sourceOf(ev.source);
      own?.clear();
      ownSource = ev.source;
      if (src) {
        reopening = src;
        awaiting = !!remote;
        void open(async () => src, src.name);
      }
    }
    // A run of the optree begun (an edit's, a load's; meshing again, where the scene is a run's): its scene opened.
    if (remote && ev.type === 'began' && (ev.kind === 'run' || ev.kind === 'load'
      || (ev.kind === 'mesh' && session.shared.ran !== undefined))) openTree();
    if (alone) retitle();
    // (Another scene: a Save asks where again.)
    if (ev.type === 'reset') savedTo = undefined;
    if (remote && ev.stacks) stepControls();
    if (remote && detecting) {
      const x = detecting;
      if (ev.type === 'began' && ev.kind === 'detect' && ev.by?.client === remote.client) x.work ??= ev.work;
      else if (ev.type === 'work' && ev.work === x.work && ev.event.type === 'edges') {
        say(`detecting edges: ${++x.parts} parts`);
      } else if (ev.type === 'ended' && ev.work === x.work) {
        const n = x.parts.toLocaleString();
        detectionEnded(ev.outcome === 'done'
          ? { text: `Detected edges on ${n} ${x.parts === 1 ? 'part' : 'parts'}.`, outcome: 'detected', parts: x.parts }
          : { text: `Stopped after ${n} parts.`, outcome: 'stopped', parts: x.parts,
            ...(ev.outcome === 'failed' ? { error: true } : {}) });
      }
    }
    if (remote && treeSaving) {
      const x = treeSaving;
      if (ev.type === 'began' && ev.kind === 'save' && ev.by?.client === remote.client) x.work ??= ev.work;
      else if (ev.type === 'ended' && ev.work === x.work) {
        treeSaving = undefined;
        x.resolve({ outcome: ev.outcome, ...(ev.detail !== undefined ? { detail: ev.detail } : {}) });
      }
    }
    if (remote && exporting) {
      const x = exporting;
      if (ev.type === 'began' && ev.kind === 'export' && ev.by?.client === remote.client) x.work ??= ev.work;
      else if (ev.type === 'work' && ev.work === x.work && ev.event.type === 'export-progress') {
        x.tell(Number(ev.event.done), Number(ev.event.total));
      } else if (ev.type === 'ended' && ev.work === x.work) {
        exporting = undefined;
        exported(ev.outcome, (ev.detail ?? {}) as ExportEnd).then(x.resolve, x.reject);
      }
    }
    if (awaiting) return;
    if (ev.type === 'appearance' && model) {
      highlighter.clear();
      model.applyChanges(own ? own.sharedChanged(ev.changes.map(([path]) => path))
        : ev.changes as [string, AppearanceOverride | null][]);
      appearanceShown();
    }
    // (Settings and detection's values not this call's own setting: an undo's.)
    // (But the workers, a machine's: the control's own, below, never among the meshing's settings.)
    if (ev.type === 'settings' && !sending) {
      const { workers: _, ...meshing } = ev.changes as Partial<TessellationSettings> & { workers?: unknown };
      assign(meshing);
    }
    if (ev.type === 'settings' && 'workers' in ev.changes) {
      workersChoice.workers = Number(ev.changes.workers) || 0;
      workersControl.updateDisplay();
    }
    if (ev.type === 'detection' && !sending && ev.values) {
      viewer.edgeDetection = { ...ev.values as unknown as EdgeDetection };
      edgeValuesShown(viewer.edgeDetection);
    }
    const paths = ev.type === 'appearance' ? ev.selection : ev.type === 'selection' && ev.mode === 'set' ? ev.paths
      : undefined;
    if (paths && !sending && model) {
      // (One this page asked for: shown as it was asked, from the tree or the view.)
      const key = JSON.stringify(paths);
      const mine = remote && ev.type === 'selection' && ev.by?.client === remote.client
        ? selectAsked.get(key) : undefined;
      if (mine) selectAsked.delete(key);
      showSelection(paths.flatMap((p) => model.find(p) ?? []), mine?.source ?? 'api', mine?.reveal ?? true);
    }
  };
  // A session's client's: resolves once its commands are answered, no work of the session's is under way, and the
  // connection has posted all it had to say of that (a meshing again's `reload`, a load's end), so what the page
  // does about it has begun.
  let joins = 0;
  const synced = new Map<number, () => void>();
  let syncs = 0;
  const remoteSettled = async () => {
    if (!remote || !client) return;
    for (;;) {
      await remote.settled();
      const n = ++syncs;
      await new Promise<void>((resolve) => {
        synced.set(n, resolve);
        client.postMessage({ type: 'sync', n } satisfies ToConnection);
      });
      if (remote.quiet) return;
    }
  };
  if (remote && client) {
    // What the connection says beside the scene's events, which are the viewer's (connection.ts).
    client.addEventListener('message', (e: MessageEvent<FromConnection>) => {
      const m = e.data;
      if (m.type === 'wire') remote.message(m.text);
      else if (m.type === 'link') (m.state === 'closed' ? remote.closed() : remote.silent());
      else if (m.type === 'reload') void meshAgain(undefined, false, true);
      else if (m.type === 'measured') measured = m.measure;
      else if (m.type === 'blob') {
        taking.get(m.n)?.(m.bytes);
        taking.delete(m.n);
      } else if (m.type === 'source' || m.type === 'read') {
        // The page's own server asks for a file it was given: an import's source by its hash; none where it has none.
        const { id } = m;
        const key = m.type === 'source' ? m.named.sha256 : String((m.file as { key?: unknown } | null)?.key);
        const get = given.get(key);
        const name = m.type === 'source' ? m.named.name : String((m.file as { name?: unknown } | null)?.name ?? '');
        void (async () => {
          try {
            const bytes = await get?.();
            client.postMessage({ type: 'file', id, name, ...(bytes ? { bytes } : {}) } satisfies ToConnection,
              bytes ? [bytes.buffer as ArrayBuffer] : []);
          } catch (e) {
            client.postMessage({ type: 'file', id, error: crossed(e) } satisfies ToConnection);
          }
        })();
      } else if (m.type === 'kept') {
        if (m.n === keeps) keeping?.(m.ok);
        keeping = undefined;
      } else if (m.type === 'synced') {
        synced.get(m.n)?.();
        synced.delete(m.n);
      }
    });
    // Joined, or joined again: the session's settings and values are the page's, its scene opened.
    // (A scene kept through a join: asked of the connection, whose load of it must have been told to its end.)
    let keeps = 0, keeping: ((ok: boolean) => void) | undefined;
    remote.onJoined = (shared, sameScene) => {
      joins++;
      joinedNow();
      if (alone) retitle();
      selectAsked.clear();
      // (An export asked before the connection was lost: its end won't be told.)
      exporting?.reject(new Error('the connection was lost'));
      exporting = undefined;
      if (detecting) detectionEnded({ text: 'Stopped (the connection was lost).', outcome: 'stopped' });
      // (Joined again to the same source: the page's own overrides are still its.)
      const sameSource = sameJson(ownSource ?? null, shared.source ?? null);
      if (!sameSource) own?.clear();
      ownSource = shared.source;
      // (The viewer's own server began with the settings as they were when the page was built: what the address or
      // a call has set since is the page's, its one client's, and goes to the session now that it has joined.)
      if (alone) syncSettings();
      else assign(Object.fromEntries(shared.settings) as Partial<TessellationSettings>);
      if (shared.detection) {
        viewer.edgeDetection = { ...shared.detection as unknown as EdgeDetection };
        edgeValuesShown(viewer.edgeDetection);
      }
      stepControls();
      if (shared.source !== undefined) {
        const src = remoteSource(shared.source);
        const reopen = () => {
          reopening = src;
          awaiting = true;
          void open(async () => src, src.name);
        };
        // Joined again to the scene shown whole: it stays, the session's overrides and selection put on it as they
        // now are (changed, maybe, while the page was away).
        if (sameScene && sameSource && panel?.model && !awaiting && !viewer.loading) {
          keeping = (ok) => {
            const nodes = panel?.model;
            if (!ok || !nodes) return reopen();
            highlighter.clear();
            nodes.setOverrides([]);
            nodes.applyChanges(shownAll());
            appearanceShown();
            showSelection(sharedSelection(nodes), 'api', false);
          };
          client.postMessage({ type: 'keep', n: ++keeps } satisfies ToConnection);
        } else reopen();
      } else if (shared.scene !== undefined) openTree();
    };
    // Lost (the socket closed, or the server silent): the page waits behind a box until it's heard again.
    // A server that answers but asks for a login (started again: its logins are kept in memory) never takes the
    // socket back: asked while lost (`session.json`: 401), and the page loaded again, which the server sends to its
    // login.
    let lost: (() => void) | undefined;
    let asking: ReturnType<typeof setInterval> | undefined;
    const askLogin = () => void fetch(new URL('session.json', document.baseURI), { cache: 'no-store' }).then((r) => {
      if (r.status === 401 && lost) location.reload();
    }, () => undefined);
    remote.onState = (state) => {
      if (state === 'lost') {
        lost ??= showBusy('connectionLost', 'Connection lost', 'Waiting for the server...');
        asking ??= setInterval(askLogin, LOGIN_ASK_MS);
      } else if (lost) {
        lost();
        lost = undefined;
        clearInterval(asking);
        asking = undefined;
      }
    };
    remote.onRefused = (id, refusal) => {
      if (exporting?.id === id) {
        exporting.reject(new Error(refusal.message));
        exporting = undefined;
      } else if (treeSaving?.id === id) {
        treeSaving.reject(new Error(refusal.message));
        treeSaving = undefined;
      } else if (detecting?.id === id) {
        detectionEnded({ text: `The server refused it: ${refusal.message}`, error: true, outcome: 'stopped' });
      } else {
        say(`the server refused it: ${refusal.message}`, true);
        for (const f of treeWaiters.splice(0)) f({ error: refusal.message });
      }
    };
    client.postMessage((alone ? { type: 'local', settings: plain(settings), detection: plain(viewer.edgeDetection),
      defaults: { ...settings }, workers: viewer.workerCount() }
      : { type: 'connect', base: document.baseURI }) satisfies ToConnection);
  }
  /** The server's roots (a session's client's): what `GET roots` lists. */
  const serverRoots = async (): Promise<ServerRoot[]> => {
    const r = await fetch(new URL('roots', document.baseURI), { cache: 'no-store' });
    if (!r.ok) throw new Error(`the server's files can't be listed (${r.status})`);
    return ((await r.json()) as { roots: ServerRoot[] }).roots;
  };
  // A client's own files: each sent to the server (`POST upload`, named), then opened there for everyone, the first
  // with a format the model and the rest what it refers to, as the server's answers name them.
  const uploadFiles = async (files: File[], subtree?: string) => {
    if (!files.length) return;
    const what = files.map((f) => f.name).join(', ');
    say(`uploading ${what}...`);
    try {
      const entries: Json[] = [];
      for (const f of files) {
        const r = await fetch(new URL(`upload?name=${encodeURIComponent(f.name)}`, document.baseURI),
          { method: 'POST', body: f });
        const body = await r.json().catch(() => undefined) as { source?: { files?: Json[] }; message?: string }
          | undefined;
        const entry = r.ok ? body?.source?.files?.[0] : undefined;
        if (entry === undefined) throw new Error(body?.message ?? `the server refused the upload (${r.status})`);
        entries.push(entry);
      }
      if (!session.send({ type: 'open', source: { files: entries, ...(subtree ? { subtree } : {}) } })) {
        throw new Error('the server can\'t be reached');
      }
    } catch (e) {
      failed(what, e);
    }
  };
  // Load, for a server's client: one of the server's files, named as its root and path, opened for everyone.
  let lastServerFile = '';
  const loadFromServer = async () => {
    let roots: ServerRoot[];
    try {
      roots = await serverRoots();
    } catch (e) {
      return failed('the server\'s files', e);
    }
    const names = roots.flatMap((r) => r.files.map((f) => `${r.name}/${f.path}`));
    // The files that are models (a .gltf's .bin goes with it), each a row: a click names it in the field, a second
    // loads it; what's typed in the field narrows the rows.
    const list = document.createElement('ul');
    list.className = 'cv-files';
    const field = () => list.closest('dialog')?.querySelector<HTMLInputElement>('input[type=text], input:not([type])');
    for (const root of roots) {
      for (const f of root.files) {
        if (!formatOf(f.path)) continue;
        const name = `${root.name}/${f.path}`, row = document.createElement('li');
        const pick = Object.assign(document.createElement('button'), { type: 'button', textContent: name });
        pick.dataset.file = name;
        const size = Object.assign(document.createElement('span'), { textContent: f.size < 1e6
          ? `${Math.max(1, Math.round(f.size / 1e3))} KB` : `${(f.size / 1e6).toFixed(1)} MB` });
        pick.onclick = () => {
          const input = field();
          if (!input) return;
          if (input.value === name) return list.closest('dialog')?.querySelector<HTMLButtonElement>('button.primary')
            ?.click();
          input.value = name;
        };
        row.append(pick, size);
        list.append(row);
      }
    }
    const narrow = (e: Event) => {
      const typed = (e.target as HTMLInputElement).value.trim().toLowerCase();
      for (const row of list.children) {
        (row as HTMLElement).hidden = !!typed && !row.firstElementChild!.textContent!.toLowerCase().includes(typed);
      }
    };
    // (The field is the dialog's, there once it's shown.)
    setTimeout(() => field()?.addEventListener('input', narrow));
    const r = await showDialog({ key: 'loadFromServer', title: 'Load from the server', body: [list.children.length
      ? 'A file of the server\'s, opened for everyone connected:' : 'The server offers no models (its --root).',
    list], input: { label: 'File', value: lastServerFile, placeholder: names[0] ?? '' },
    buttons: [{ label: 'Load', value: 'load', primary: true }, { label: 'Cancel', value: 'cancel' }] });
    const typed = r.button === 'load' ? r.input?.trim() : undefined;
    if (!typed) return;
    lastServerFile = typed;
    const root = roots.find((x) => typed.startsWith(`${x.name}/`) && x.files.some((f) =>
      `${x.name}/${f.path}` === typed));
    if (!root) return failed(typed, new Error('not one of the server\'s files'));
    session.send({ type: 'open', source: { files: [{ root: root.index, path: typed.slice(root.name.length + 1) }] } });
  };
  /** A step back or forward in the session's changes (Edit's Undo and Redo); nothing where there's none. */
  const stepBy = (way: 'undo' | 'redo') => {
    // A client's own last change, where it's no older than the session's: taken back (or made again) here.
    const stacks = session.shared.stacks, model = panel?.model;
    if (own && remote && model && own.takes(way, way === 'undo' ? stacks.undoAt : stacks.redoAt)) {
      const r = own.step(way, remote.seq);
      if (r) {
        highlighter.clear();
        model.applyChanges(r.shown);
        appearanceShown();
        if (r.selection) select(r.selection.flatMap((p) => model.find(p) ?? []), 'api');
      }
      stepControls();
      return;
    }
    if (!session.send({ type: way })) return;
    stepControls();
  };
  // After a change of the appearance overrides: hiding (what's drawn) or opacity (materials).
  const appearanceShown = () => {
    if (!panel) return;
    viewer.appearanceChanged();
    selectionControls();
    panel.redraw();
    highlight();
    describe();
    // (The open Override Appearance... shows its node's override as it now is.)
    if (!fromPanel) refreshAppearance();
    stepControls();
  };
  /** What acts on the selection and clears it after: its change of overrides says so to the session. */
  const thenCleared = (act: () => void) => {
    clearing = true;
    try {
      act();
    } finally {
      clearing = false;
    }
    thenClear();
  };
  // What acts on the selection (Hide selected, Show selected, Reveal selected, Make transparent, Restore opacity, and
  // the menus' items on it) clears it after: its effect is then seen as it is, not under the selection's highlight.
  // Recorded as a selection (`cleared`), which replay applies (a menu's items replay as the overrides they set, not
  // as themselves); an older recording's replay keeps the selection (`keepSelection`), as it was made.
  const thenClear = () => {
    if (!ui.keepSelection && selected.length) select([], 'cleared');
  };
  /** Undo and Redo greyed where the session has nothing to take back or make again. */
  const stepControls = () => {
    undoControl?.enable(session.shared.stacks.undo !== null || (own?.top('undo') ?? -1) >= 0);
    redoControl?.enable(session.shared.stacks.redo !== null || (own?.top('redo') ?? -1) >= 0);
  };
  const hide = (hidden: boolean, ids: readonly number[] = selected) => appearance((m) => m.setHidden(ids, hidden));
  // Hide others and Show others (Selection's, and the menu's): every reveal gone, then the others hidden or shown.
  const hideOthers = (hidden: boolean, others: readonly number[]) => appearance((m) => {
    m.clearReveal();
    m.setHidden(others, hidden);
  });
  /**
   * What a click could select at the pick level (Select all): every part or assembly shown, or every face and edges and
   * vertices group shown (a line or point picked is its group: selection.ts's nodeForPick).
   */
  const everything = (): number[] | undefined => {
    const nodes = viewer.nodes;
    if (!nodes || !panel) return undefined;
    // Faces, edges and vertices need their nodes, as picking them does.
    if (selection.level === 'detail' && !nodes.hasDetail()) {
      tree.detail = true;
      panel.setDetail(true);
      detailControl?.updateDisplay();
    }
    // What's hidden can't be clicked, so it isn't selected.
    const shown = (id: number) => !nodes.hiddenInTree(id);
    const parts = nodes.nodes.filter((n) => n.kind === 'part' && shown(n.id)).map((n) => n.id);
    const ids = selection.level === 'part' ? parts : selection.level === 'assembly'
      ? parts.map((id) => nodes.nodes[id]!.parent >= 0 ? nodes.nodes[id]!.parent : id)
      : parts.flatMap((id) => nodes.children(id).flatMap((g) => nodes.nodes[g]!.kind === 'faces'
        ? nodes.children(g) : [g])).filter(shown);
    return ids;
  };
  const selectNone = () => select([]);
  // STEP ids typed or pasted (as the problems dialog's Copy IDs copies them).
  const selectById = async () => {
    const r = await showDialog({ key: 'selectById', title: 'Select by ID',
      body: ['STEP instance ids, separated by spaces: #123 or ' +
      '123. Every placement of a part is selected, and faces through the tree\'s detail.'],
    input: { label: 'IDs', placeholder: '#123 #456 789', lines: 4 },
    buttons: [{ label: 'Select', value: 'select', primary: true }, { label: 'Cancel', value: 'cancel' }] });
    if (r.button === 'select' && r.input) ui.selectByIds(r.input);
  };
  const ui: Ui = {
    ...(remote ? { remote: { state: () => remote.state, joins: () => joins, seq: () => remote.seq,
      connected: () => [...session.shared.clients.values()].sort(),
      network: async () => ({ roundTrips: await serverRoundTrips(), scene: measured }), roots: serverRoots,
      open: (source: Json) => session.send({ type: 'open', source }), settled: remoteSettled,
      quiet: () => remote.quiet } } : {}),
    updates,
    panel: () => panel,
    selected: () => selected,
    select: (ids, source = 'api') => select(ids, source),
    selection,
    hideSelected: () => thenCleared(() => hide(true)),
    showSelected: () => thenCleared(() => hide(false)),
    // (Exit reveal while anything is revealed: every reveal gone, the selection kept.)
    revealSelected: () => {
      if (viewer.nodes?.revealing) appearance((m) => m.clearReveal());
      else if (selected.length) thenCleared(() => appearance((m) => m.setRevealed(selected)));
    },
    hideOthers: () => {
      const nodes = viewer.nodes;
      if (nodes && selected.length) hideOthers(true, nodes.others(selected));
    },
    showOthers: () => {
      const nodes = viewer.nodes;
      if (nodes && selected.length) hideOthers(false, nodes.others(selected));
    },
    // (Edges, curves and points aren't made transparent: a wireframe stays as it is.)
    setOpacity: (alpha) => {
      if (!selected.length) return;
      thenCleared(() => appearance((m) => m.setOpacity(selected, alpha ?? 'default')));
    },
    // (Every reveal gone too, as with Hide others and Show others.)
    showAll: () => appearance((m) => {
      m.clearReveal();
      m.showAll();
    }),
    zoomSelected: () => {
      if (!viewer.nodes || !selected.length) return viewer.zoomAll();
      viewer.zoomTo(sphereOf(piecesOf(viewer.nodes, selected)));
    },
    selectParent: (ids = selected) => {
      const nodes = viewer.nodes;
      if (!nodes) return;
      select([...new Set(ids.map((id) => nodes.nodes[id]!.parent).filter((p) => p >= 0))]);
    },
    selectChildren: (ids = selected) => {
      const nodes = viewer.nodes;
      if (!nodes) return;
      // What the tree shows below each: a part's faces, edges and vertices only with its detail on (children() gives
      // none without). None at all: the selection as it was.
      const children = [...new Set(ids.flatMap((id) => nodes.children(id)))];
      if (children.length) select(children);
    },
    selectAll: () => {
      const ids = everything();
      // Shown in the tree, every branch it needs unfolded (before, nothing was revealed).
      if (ids) select(ids);
    },
    invertSelection: () => {
      const now = new Set(selected), ids = everything();
      if (ids) select([...new Set(ids)].filter((id) => !now.has(id)));
    },
    selectByIds: (text) => {
      const { ids, bad } = parseIds(text);
      const nodes = viewer.nodes;
      if (!nodes || !panel) return { selected: 0, found: [], missing: ids, bad };
      const wanted = new Set(ids);
      let found = nodesWithIds(nodes, wanted);
      const has = new Set(stepIdsOf(nodes, found));
      // Faces have nodes only with the tree's detail, made per part when first asked for: the detail turned on, and
      // the nodes made, for the parts with faces of the ids not found.
      const parts = partsWithFaces(nodes, new Set(ids.filter((id) => !has.has(id))));
      if (parts.length) {
        if (!nodes.hasDetail()) {
          tree.detail = true;
          panel.setDetail(true);
          detailControl?.updateDisplay();
        }
        for (const p of parts) nodes.children(p);
        found = nodesWithIds(nodes, wanted);
      }
      const hit = new Set(stepIdsOf(nodes, found));
      select(found, 'id');
      const missing = ids.filter((id) => !hit.has(id));
      say(`selected ${found.length} for ${ids.length - missing.length} of ${ids.length} IDs` +
        (missing.length ? `; not found: ${formatIds(missing, 60)}` : '') +
        (bad.length ? `; not IDs: ${bad.slice(0, 5).join(' ')}${bad.length > 5 ? ' ...' : ''}` : ''),
      !!(missing.length || bad.length) && !found.length);
      record({ op: 'selectById', found: [...hit], missing, bad });
      return { selected: found.length, found: [...hit], missing, bad };
    },
    details: (meshes = false) => (viewer.nodes ? details(viewer.nodes, selected, causes(), viewer.graph?.sources,
      'Selected', meshes) : []),
    openUrl,
    ...(alone ? { scenes, replayEdit, joined: hasJoined, optree: { rows: () => optreePanel!.shown(), edit: editTree,
      select: (ids: readonly string[]) => optreePanel!.select(ids), selected: () => optreePanel!.selected(),
      menu: (row?: number) => optreePanel!.menuItems(row) } } : {}),
    openFiles: async (files, read, subtree) => (await openFiles(files, read, subtree)) ?? { error: 'no files' },
    currentUrl: () => last?.url,
    refreshed: () => refreshed,
    treeSettled: () => sidePanel.settled(),
    opened: () => opening,
    working: () => session.shared.work?.kind,
    source: () => last,
    linkDeviceDefaults: () => linkDefaults.on,
    setSections: (s) => {
      for (const a of AXES) Object.assign(cut[a], s[a]);
      cut.caps = s.caps;
      for (const c of sectionFolder.controllersRecursive()) c.updateDisplay();
      recut();
    },
    setMeshing: (m) => assign(knownBackends(m)),
    setRender: (r) => {
      Object.assign(look, r);
      for (const c of [edgesControl, verticesControl, triangleEdges, ...sgui.controllersRecursive()]) c.updateDisplay();
      edgeWidth.show(look.edgeStyle === 'fat');
      restyle();
    },
    setTree: (t) => {
      if (t.detail !== undefined && t.detail !== tree.detail) detailControl?.setValue(t.detail);
      const open = t.open;
      if (open !== undefined && open !== tree.open) instant(() => openControl?.setValue(open));
    },
    setPickLevel: (level) => {
      selection.level = level;
      for (const c of selFolder.controllersRecursive()) c.updateDisplay();
      hover();
    },
    setInstances: (on) => {
      selection.instances = on;
      for (const c of selFolder.controllersRecursive()) c.updateDisplay();
      highlight();
    },
    setHidden: (ids, hidden) => hide(hidden, ids),
    setOverride: (id, o) => {
      appearance((m) => m.setOverride(id, o));
      hooks.onEvent?.({ type: 'appearance', id, override: o });
    },
    setOverrides: (list, slots) => {
      let missing: string[] = [];
      appearance((m) => { missing = m.setOverrides(list, slots); });
      return missing;
    },
    tree: () => ({ open: tree.open, detail: tree.detail }),
    views: () => ({ ...looking }),
    lookToward: (dir, up, shift) => viewer.onCubeLook!({ dir: [dir[0]!, dir[1]!, dir[2]!],
      up: [up[0]!, up[1]!, up[2]!] }, shift),
    roll: (degrees) => viewer.onGnomonRoll!(degrees),
    setViews: (v) => {
      Object.assign(looking, v);
      fitControl.updateDisplay();
      motionControl.updateDisplay();
    },
    edgeDetection: () => ({ ...viewer.edgeDetection }),
    setEdgeDetection,
    setExportMeshing: (m) => setExportMeshing(m),
    exportCommand: (choice) => {
      const src = saving, graph = viewer.graph;
      if (!src || !graph) return undefined;
      const c = stepMeshesOf(choice, graph.scene.parts.some((p) => p.brep));
      const base = src.name.replace(/\.[^.]*$/, '') || 'model';
      const { shown, meshing: _m, target: _t, ...request } = c;
      // (Read and healed as the model was, its MeshedWith; an older one's choices the importers' defaults.)
      const was = viewer.model?.meshedWith ?? viewer.settings;
      return cliCommand({ file: src.name, output: `${base}${EXPORT_FORMATS[c.format].ext}`, request,
        ...(writesMeshes(c) ? { meshing: meshingOf(c, (x) => exportMeshingOf(viewer.settings, x)) } : {}),
        read: { heal: was.heal, healFixes: was.healFixes, healFit: was.healFit, ...importChoicesOf(was) },
        encoding: viewer.encoding, ...(viewer.settings.capCeiling !== undefined
          ? { capCeiling: viewer.settings.capCeiling } : {}),
        ...(shown ? { appearance: `${base}.appearance.json` } : {}) });
    },
    appearanceText: () => {
      const src = saving, nodes = viewer.nodes;
      if (!src || !nodes) return undefined;
      return writeAppearance(appearanceOf(nodes), { name: src.name, sha256: src.sha256 }, viewer.render.revealAlpha);
    },
    applyAppearance: async (text) => {
      const graph = viewer.graph, r = readAppearance(text);
      if (!r.file || !graph) return { problems: r.diagnostics, missing: [] };
      // (Made on another model than the one shown: said.)
      const other = saving && otherModel(r.file, { name: saving.name, sha256: saving.sha256 });
      if (other) r.diagnostics.push(other);
      // (An id's key as the paths of the nodes it names, which the node model takes.)
      const keys = new AppearanceKeys(graph.scene), list: PathOverride[] = [], missing: string[] = [];
      for (const { node, ...o } of r.file.overrides) {
        if (!node.startsWith('#')) {
          list.push({ path: node, ...o });
          continue;
        }
        const t = keys.resolve(node);
        if (!t) missing.push(node);
        for (const n of t?.nodes ?? []) {
          const p = keys.paths.pathOf(n);
          if (p) list.push({ path: t!.detail ? `${p}/${t!.detail}` : p, ...o });
        }
      }
      for (const p of ui.setOverrides(list)) missing.push(p);
      if (r.file.revealAlpha !== undefined) ui.setRender({ revealAlpha: r.file.revealAlpha });
      return { problems: r.diagnostics, missing };
    },
    detectEdges,
    empty: () => {
      say(alone ? 'Import a file (or drop one here), an address or a demo model: File, Import...'
        : 'Open a file (or drop one here), or load one by URL; or try a demo model: File, Load Demo or URL...');
      report({ empty: true });
    },
    say,
    notice,
    gui,
    settings: sgui,
    controls: () => [...gui.controllersRecursive(), ...sgui.controllersRecursive()],
    folders: () => [...gui.foldersRecursive(), ...sgui.foldersRecursive()],
    control: (path) => [...gui.controllersRecursive(), ...sgui.controllersRecursive()].find((c) =>
      controlPath(c) === path),
    folder: (path) => [...gui.foldersRecursive(), ...sgui.foldersRecursive()].find((f) => controlPath(f) === path),
    outcomes: () => outcomes.map((o) => structuredClone(o)),
    record,
    keys: () => [...gui.foldersRecursive(), ...sgui.foldersRecursive(), ...gui.controllersRecursive(),
      ...sgui.controllersRecursive()].map(controlPath),
    showSettings: () => showSettings(),
    remember: true,
    keepSelection: false,
    meshAgain: async () => {
      hooks.onEvent?.({ type: 'meshAgain' });
      await meshAgain();
    },
    loadAgain: async () => {
      hooks.onEvent?.({ type: 'loadAgain' });
      await meshAgain(undefined, true);
    },
    get onEvent() { return hooks.onEvent; },
    set onEvent(f) { hooks.onEvent = f; },
    pickAt: (clientX, clientY, add) => viewer.onPick?.(viewer.pickAt(clientX, clientY), { add, clientX, clientY }),
  };
  // Selection: picking and selecting, then Details, hiding and showing, transparency. Tree: the panel.
  const pickControl = selFolder.add(selection, 'level', { 'Assembly': 'assembly', 'Part': 'part',
    'Face, edge, curve, vertex': 'detail' }).name('Pick').onChange(hover);
  // (Its name short, its longest choice not: the pulldown more of the row than lil-gui's 55%, whose shown choice wraps
  // out of sight past its width, so "Face, edge, curve, vertex" lost "vertex".)
  pickControl.domElement.style.setProperty('--name-width', '30%');
  selFolder.add(selection, 'multi').name('Multi-select');
  selFolder.add(selection, 'instances').name('All instances').onChange(highlight);
  const parentControl = selFolder.add({ parent: () => ui.selectParent() }, 'parent').name('Select parent');
  const childrenControl = selFolder.add({ children: () => ui.selectChildren() }, 'children').name('Select children');
  const noneControl = selFolder.add({ none: selectNone }, 'none').name('Select none');
  selFolder.add(ui, 'selectAll').name('Select all');
  const invertControl = selFolder.add(ui, 'invertSelection').name('Invert selection');
  selFolder.add({ byId: selectById }, 'byId').name('Select by ID...');
  const hideControl = selFolder.add(ui, 'hideSelected').name('Hide selected');
  const showControl = selFolder.add(ui, 'showSelected').name('Show selected');
  const revealControl = selFolder.add(ui, 'revealSelected').name('Reveal selected');
  // Reveal selected, or Exit reveal while anything is revealed (recorded by its key, Reveal selected's); its shortcut
  // key's hint kept.
  const revealName = () => viewer.nodes?.revealing ? 'Exit reveal' : 'Reveal selected';
  const nameReveal = () => {
    const name = revealName();
    if (revealControl._name === name) return;
    const key = revealControl.$name.querySelector('.cv-key');
    revealControl.name(name);
    if (key) revealControl.$name.append(key);
  };
  const hideOthersControl = selFolder.add(ui, 'hideOthers').name('Hide others');
  const showOthersControl = selFolder.add(ui, 'showOthers').name('Show others');
  const showAllControl = selFolder.add(ui, 'showAll').name('Show all');
  // Transparency: the selection at this opacity, or back to the file's (folded, as every folder starts).
  const transparent = selFolder.addFolder('Transparency');
  transparent.add(transparency, 'opacity', 0.05, 1, 0.05).name('Opacity');
  const makeControl = transparent.add({ make: () => ui.setOpacity(transparency.opacity) }, 'make')
    .name('Make transparent');
  const restoreControl = transparent.add({ restore: () => ui.setOpacity(undefined) }, 'restore')
    .name('Restore opacity');
  // Greyed while nothing is selected: each would do nothing (Invert selection would select all, as Select all does).
  // Exit reveal, Reveal selected's name while anything is revealed, stays enabled.
  selectionControls = () => {
    nameReveal();
    const any = selected.length > 0;
    for (const c of [parentControl, childrenControl, noneControl, invertControl, hideControl, showControl,
      hideOthersControl, showOthersControl, makeControl, restoreControl]) c.enable(any);
    revealControl.enable(any || !!viewer.nodes?.revealing);
  };
  selectionControls();
  // The tree panel's checkboxes, at the top of View (made here, once what they drive exists; Expand all and Collapse
  // all are its menu's, on a node's subtree).
  openControl = view.add(tree, 'open').name('Show the tree').onChange((open: boolean) => {
    setOpen(open);
    if (!open && viewer.nodes) tree.closedByHand = true;
  });
  detailControl = view.add(tree, 'detail').name('Faces, edges, curves, vertices')
    .onChange((on: boolean) => {
      panel?.setDetail(on);
      // (What the view highlights may now have its own row.)
      hover();
    });
  layOut(view, [openControl, detailControl, edgesControl, verticesControl, triangleEdges, detectControl,
    screenshotControl, linkControl, fullControl, zoomAll, zoomSelected, rollPlus, rollMinus,
    sectionFolder, views] as unknown as (Control | GUI)[]);

  // Settings' controls above its folders: the page's, then the folders (Interaction first).
  const auto = autoModes();
  const layoutControl = sgui.add(modes, 'layout', { [`Auto (${auto.layout})`]: 'auto', Narrow: 'narrow',
    Wide: 'wide' }).name('Layout').onChange(applyModes);
  // How the viewer takes input and answers it (folded, as every folder starts).
  const interaction = sgui.addFolder('Interaction');
  const touchControl = interaction.add(modes, 'touch', { [`Auto (${auto.touch})`]: 'auto', On: 'on', Off: 'off' })
    .name('Touch behaviours').onChange(applyModes);
  const hintsControl = interaction.add(modes, 'hints', { [`Auto (${auto.hints})`]: 'auto', On: 'on', Off: 'off' })
    .name('Shortcut hints').onChange(applyModes);
  // Their Autos say what they are as the media change (a window resized, a mouse plugged in, a keyboard seen).
  modesApplied.push(() => {
    const a = autoModes();
    relabelFirst(layoutControl, `Auto (${a.layout})`);
    relabelFirst(touchControl, `Auto (${a.touch})`);
    relabelFirst(hintsControl, `Auto (${a.hints})`);
  });
  const axesControl = interaction.add(axes, 'on').name('Axes').onChange(gnomonChanged);
  const cubeControl = interaction.add(cube, 'on').name('Cube').onChange(gnomonChanged);
  const motionControl = interaction.add(looking, 'motion', { Sequential: 'steps', Simultaneous: 'together' })
    .name('Look and fit');
  const tapControls = [interaction.add(taps, 'marks').name('Tap marks').onChange(applyTaps),
    interaction.add(taps, 'markMs', ...TAP_MARK_RANGE, 50).name('Tap mark ms').onChange(applyTaps),
    interaction.add(taps, 'wait').name('Wait for double tap').onChange(applyTaps),
    keyed(interaction.add(taps, 'limitMs', ...DOUBLE_TAP_RANGE, 10).name('Double tap limit ms'), 'Limit ms')
      .onChange(applyTaps)];
  const autoDetails = () => `Auto (${viewer.device === 'phone' ? 'off' : 'on'})`;
  const detailsControl = interaction.add(selection, 'details', { [autoDetails()]: 'auto', On: 'on', Off: 'off' })
    .name('Selected details').onChange(describe);
  // The browser's Back (back.ts): closes the latest dialog or the menu, else asks before leaving; closing or reloading
  // the page with a model open asks too (the browser's prompt). Off by default on check pages (their automation).
  const leaving = { confirm: !check };
  const confirmControl = interaction.add(leaving, 'confirm').name('Confirm before leaving');
  // (A scene of the viewer's own server: what would be lost is what isn't saved.)
  installBack({ confirm: () => leaving.confirm, hasModel: () => alone ? session.shared.unsaved : !!viewer.model,
    askLeave: async () => (await showDialog({ key: 'leave', title: 'Leave the viewer?',
      body: ['Going back leaves this page: the model and what you did with it here go with it.'],
      buttons: [{ label: 'Stay', value: 'cancel', primary: true }, { label: 'Leave', value: 'leave' }] }))
      .button === 'leave' });
  // Its Auto says what it is for the device, as Device changes.
  const relabelDetails = () => relabelFirst(detailsControl, autoDetails());
  // A STEP file's text encoding (Viewer.encoding): Detect guesses it per file, its label saying the guess for the
  // model shown (relabelEncoding); changed, the model's file is read again (Mesh again does, where it's changed).
  // (Keyed by its old label.)
  const encodingChoice = { encoding: viewer.encoding };
  const autoEncoding = () => {
    const t = viewer.model?.textEncoding;
    return t?.guessed ? `Detect (${ENCODING_NAMES[t.encoding]})` : 'Detect';
  };
  const encodingControl = keyed(sgui.add(encodingChoice, 'encoding', { Detect: 'auto', ...Object.fromEntries(
    TEXT_ENCODINGS.map((e) => [ENCODING_NAMES[e], e])) }).name('STEP text encoding'), 'Text encoding (STEP)')
    .onChange((e: TextEncoding | 'auto') => {
      viewer.encoding = e;
      if (viewer.model?.format === 'step') void meshAgain();
    });
  const relabelEncoding = () => relabelFirst(encodingControl, autoEncoding());
  const interactionDefaults = interaction.add({ defaults: () => useDefaults(interaction) }, 'defaults')
    .name('Use interaction defaults');
  layOut(interaction, [touchControl, hintsControl, detailsControl, motionControl, axesControl, cubeControl,
    ...tapControls, confirmControl, interactionDefaults] as unknown as Control[]);
  layOut(sgui, [encodingControl, themeControl, deviceControl, layoutControl, interaction, sectionLook, appearances,
    lighting, reading, healing, step] as unknown as (Control | GUI)[]);

  // What's remembered (settings-store.ts): each setting's path within Settings, its default (as built: the detected
  // device's, the page's for checks), what the user set away from it.
  // (By the controls' and folders' keys, which a label reworded keeps: control-keys.ts.)
  const pathIn = (c: { _name: string; parent: unknown }) => {
    const names = [keyOf(c)];
    for (let f = c.parent as { _title: string; parent?: unknown }; f.parent; f = f.parent as typeof f) {
      names.unshift(keyOf(f));
    }
    return names.join('/');
  };
  type Setting = ReturnType<GUI['controllersRecursive']>[number] & { _values?: unknown[]; _min?: number;
    _max?: number; _format?: unknown } & TypedRange;
  const valued = () => (sgui.controllersRecursive() as Setting[]).filter((c) => typeof c.getValue() !== 'function');
  const values = () => new Map(valued().map((c) => [pathIn(c), c.getValue()] as const));
  const defaults = values();
  let quiet = false;
  // (Each folder's own handler: the settings' top one is the recorder's.)
  for (const f of [step, healing, reading]) f.onFinishChange(() => syncSettings());
  sgui.onChange(({ controller }) => {
    if (quiet || !ui.remember) return;
    writeSettings(remembered(readSettings(), values(), defaults, pathIn(controller)));
  });
  // Each set as remembered, Settings' order (Device before the profile and the edge lines it sets, the profile
  // before the deflections, which are taken only with Custom: one disabled is left as its profile set it).
  const setAll = (to: (path: string) => unknown) => {
    quiet = true;
    try {
      for (const c of valued()) {
        const path = pathIn(c), v = to(path);
        if (v === undefined || c._disabled || v === c.getValue()) continue;
        if (fits(v, { default: defaults.get(path), options: c._values, min: c._typed?.min ?? c._min,
          max: c._typed?.max ?? c._max,
          color: c._format !== undefined })) c.setValue(v);
      }
    } finally {
      quiet = false;
    }
  };
  // Defaults: every setting as it was built, nothing remembered.
  const resetSettings = () => {
    setAll((path) => defaults.get(path));
    writeSettings({});
  };
  const stored = readSettings();
  setAll((path) => stored[path]);
  // The address's and the page's say over what's remembered: ?gnomon= and ?cube=, pages for checks and shots.
  axes.on = gnomonShown(location.search, axes.on ? '1' : '0');
  cube.on = gnomonShown(location.search, cube.on ? '1' : '0', 'cube');
  showGnomon();
  shown();
  applyModes();
  followMedia();
  // The tree's on narrow screens (phones) covers the view: there it and these controls start closed, over the view
  // when opened.
  if (isNarrow()) gui.close();
  for (const f of [...gui.foldersRecursive(), ...sgui.foldersRecursive()]) f.close();
  // A button pressed by the user (a real click) folds the controls away, its work done; other controls leave them open,
  // as do the menus and replays that press buttons (their clicks aren't the user's; the keys close them themselves).
  gui.domElement.addEventListener('click', (e) => {
    if (e.isTrusted && gui.controllersRecursive().some((c) => (c as { $button?: HTMLElement }).$button?.contains(
      e.target as Node))) gui.close();
  });
  // The Settings dialog: the settings' lil-gui in a box that scrolls; Defaults beside Close, asking first (a modal over
  // it), the dialog left open.
  const showSettings = async () => {
    const box = document.createElement('div');
    box.className = 'cv-settings-box';
    box.append(sgui.domElement);
    const askDefaults = async () => {
      const { button } = await showDialog({ key: 'defaults', title: 'Defaults',
        body: ['Set every setting back to its default and forget the ones you changed?'],
        // (Cancel the default, Enter's: what it does can't be undone.)
        buttons: [{ label: 'Set defaults', value: 'defaults' }, { label: 'Cancel', value: 'cancel', primary: true }] });
      if (button === 'defaults') resetSettings();
    };
    await showDialog({ key: 'settings', title: 'Settings', body: [], content: box,
      buttons: [{ label: 'Defaults', value: 'defaults', action: () => void askDefaults() },
        { label: 'Close', value: 'close', primary: true }] });
  };

  // The keyboard shortcuts (shortcuts.ts): each presses its control, or sets it and finishes the change, as a click
  // would (recorded as that control).
  const press = (c: unknown) => (c as { $button: HTMLElement }).$button.click();
  const set = (c: { setValue(v: unknown): unknown }, v: unknown) => {
    c.setValue(v);
    (c as unknown as { _callOnFinishChange(): void })._callOnFinishChange();
  };
  // Each control's key, greyed after its name (index.html's .cv-key; not on touch screens).
  const hint = (c: unknown, key: string) => (c as { $name: HTMLElement }).$name.append(Object.assign(
    document.createElement('span'), { className: 'cv-key', textContent: key }));
  // The gnomon's menu (a right-click or a long press on its axes or its cube): View's zoom and roll buttons and Look
  // Along an Axis's views, each pressing its button (recorded as that control).
  viewer.onGnomonMenu = ({ clientX, clientY }) => showMenu(clientX, clientY, [
    { key: 'zoomAll', label: 'Zoom all', action: () => press(zoomAll) },
    { key: 'zoomSelected', label: 'Zoom selected', disabled: !selected.length, action: () => press(zoomSelected) },
    { key: 'rollPlus', label: 'Roll +45\u00b0', action: () => press(rollPlus) },
    { key: 'rollMinus', label: 'Roll -45\u00b0', action: () => press(rollMinus) },
    ...AXIS_VIEWS.map(({ view: v, name }) => ({ key: `view.${v}`, label: name, action: () => pressView(v, false) })),
  ]);
  hint(zoomAll, 'f');
  hint(zoomSelected, 'f');
  hint(rollPlus, '[');
  hint(rollMinus, ']');
  for (const v of AXIS_VIEWS) hint(viewControls.get(v.view), v.key);
  hint(hideControl, 'h');
  hint(showControl, 's');
  hint(openControl, 't');
  hint(triangleEdges, 'g');
  hint(noneControl, 'Space');
  for (const c of [pickControl, detailControl, verticesControl]) hint(c, 'e');
  hint(revealControl, 'r');
  hint(undoControl, 'Ctrl+Z');
  hint(redoControl, 'Shift+Ctrl+Z');
  // The hints show as Shortcut hints says (input-modes.ts): by default where there's a mouse or trackpad, and once a
  // physical keyboard has been seen (a class on the page, remembered in this browser: a tablet's keyboard alone isn't
  // told to the page any other way).
  const keyboardSeen = () => {
    document.documentElement.classList.add('cv-keyboard');
    applyModes();
  };
  try {
    if (localStorage.getItem(KEYBOARD_KEY) === '1') keyboardSeen();
  } catch { /* not remembered */ }
  window.addEventListener('keydown', (e) => {
    if (!document.documentElement.classList.contains('cv-keyboard') && fromKeyboard(e)) {
      keyboardSeen();
      try {
        localStorage.setItem(KEYBOARD_KEY, '1');
      } catch { /* not remembered */ }
    }
    const s = shortcutOf(e);
    if (!s) return;
    e.preventDefault();
    // A key that presses a button folds the controls away, as the button pressed by the user does (above); one that
    // sets a control (t, e, g) or none (c) leaves them.
    if (['zoom', 'view', 'roll', 'hide', 'show', 'selectNone', 'reveal'].includes(s.type)) gui.close();
    if (s.type === 'zoom') press(selected.length ? zoomSelected : zoomAll);
    else if (s.type === 'view') pressView(s.view, s.shift);
    else if (s.type === 'roll') press(s.degrees > 0 ? rollPlus : rollMinus);
    else if (s.type === 'hide') press(hideControl);
    else if (s.type === 'show') press(showControl);
    else if (s.type === 'tree') set(openControl!, !tree.open);
    else if (s.type === 'selectNone') press(noneControl);
    else if (s.type === 'reveal') press(revealControl);
    else if (s.type === 'undo' || s.type === 'redo') {
      const c = s.type === 'undo' ? undoControl : redoControl;
      if (c && !(c as unknown as { _disabled: boolean })._disabled) press(c);
    }
    else if (s.type === 'centre') viewer.centreUnderMouse();
    else if (s.type === 'detail') {
      // Faces, edges, curves and vertices picked, shown in the tree and drawn; or parts, and neither.
      const on = selection.level !== 'detail';
      set(pickControl, on ? 'detail' : 'part');
      if (tree.detail !== on) set(detailControl!, on);
      if (look.vertices !== on) set(verticesControl, on);
    }
    else set(triangleEdges, nextTriangleEdges(look.triangleEdges, selected.length > 0));
  });

  // Dropped files, anywhere on the page: read from their handles where the browser gives them (file-handles.ts: opened
  // again after a reload), asked for while the drop is handled (the data is gone after), else as dropped.
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    const dropped = [...e.dataTransfer?.files ?? []];
    const items = [...e.dataTransfer?.items ?? []].filter((i) => i.kind === 'file') as (DataTransferItem &
      { getAsFileSystemHandle?(): Promise<FileSystemHandle | null> })[];
    const asked = items.length === dropped.length && items.every((i) => i.getAsFileSystemHandle)
      ? items.map((i) => i.getAsFileSystemHandle!()) : undefined;
    void (async () => {
      let files = dropped;
      try {
        const hs = asked && await Promise.all(asked);
        if (hs?.every((h) => h?.kind === 'file')) files = await filesOf(hs as FileHandle[]);
      } catch {
        // (As dropped.)
      }
      // (A scene's own files are loaded, asking first where changes would go; a model's are added to the scene.)
      if (alone && treeFiles(files)) {
        if (await mayLeave('Loading another')) await scenes.load(files);
      } else await (alone ? scenes.add(files) : remote ? uploadFiles(files) : openFiles(files));
    })();
  });

  // Opening ?model= at start is the automation layer's (automation.ts), which then applies the view in the address.
  return ui;
}
