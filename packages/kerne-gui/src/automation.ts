// The viewer driven from outside (docs/dev-notes.md): `window.cadViewer`, for scripts, the browser check,
// `kerne-gui shot` and the console, and the view carried in the page's address (view-state.ts). It works through the
// UI's operations (ui.ts), so the controls follow whatever it does, and names nodes by their paths (model.ts), which
// stay the same from one load to the next. Its interface is meant to stay stable: change it only by adding, and say so
// in `version`.
//
// At start it opens ?model= if there is one (as Load Demo or URL... reads what's typed: a path within the content
// root, a path on the server or a URL, sources.ts; ?url= is the same, for older links), then applies the view in the
// address (after #, or in the query as older links have it); `ready` settles after both.
// Then the address follows the model open (followed), so a reload doesn't open a model that was replaced.

import { sha256 } from '@ncotb/cad-scene';
import { parseIds } from './step-ids.ts';
import { VIEWS, type LookMotion, type ViewName } from './camera.ts';
import { askUrl, showDialog } from './dialog.ts';
import { catalogUrl, legacyDemo } from './demo.ts';
import { DEVICE_PROFILES } from './device.ts';
import { formatOf } from './formats.ts';
import { AXES, type SectionSettings } from './section.ts';
import { hex, Recorder, RECORDING_FORMAT, replay, type RecordedModel, type Recording, type ReplayOptions,
  type ReplayReport, type Session } from './recorder.ts';
import { divergenceText, replayed } from './replay-report.ts';
import { nodeForPick } from './selection.ts';
import { contentPath, fromFiles, fromUrl, pickFiles, typedUrl, type Source } from './sources.ts';
import type { RenderSettings } from './style.ts';
import type { Ui } from './ui.ts';
import { backendsFromQuery, deflectionFromQuery, deflectionQuery, fromQuery, healingFromQuery, importFromQuery,
  renderChanges, toQuery, type CameraState, type ViewState } from
  './view-state.ts';
import { TARGET, type TessellationSettings } from './tessellation.ts';
import type { EdgeDetection } from './edges.ts';
import type { LoadProgress, MeshedWith, Viewer } from './viewer.ts';
import { askPermission, filesOf, handlesOf, keepHandles, permission, takeHandles } from './file-handles.ts';
import { pushAll } from './arrays.ts';
import { addressProblemText, type AddressProblem } from './address-problems.ts';
import { reloadPage, setAddress } from './back.ts';
import { bench, type BenchResult } from './bench.ts';

export interface NodeInfo { path: string; kind: string; name: string; hidden: boolean }

/** Everything about the view and the model, as `state()` gives it. */
export interface FullState extends Required<Pick<ViewState, 'camera' | 'caps' | 'pick' | 'instances' | 'hidden'
  | 'shown' | 'opacity' | 'triangleEdges' | 'revealed' | 'unrevealed' | 'selected'>> {
  cut: NonNullable<ViewState['cut']>;
  render: RenderSettings;
  tree: { open: boolean; detail: boolean };
  /** The device's class (device.ts), as detected and as used (the user's choice, if any); and the meshing profile. */
  device: { detected: string; used: string; profile: string };
  /** The meshing settings (B-Rep Meshing's), for the next model meshed. */
  meshing: TessellationSettings;
  /** Mesh edge detection's values (edge-dialog.ts), for every load's detection too. */
  edgeDetection: EdgeDetection;
  /** Look Along an Axis's Fit and View's Look and fit (how a view that fits moves). */
  views: { fit: boolean; motion: LookMotion };
  /**
   * The model: its file's name and URL (if it came from one), counts, sphere and parts (STEP), and (STEP) the
   * meshing settings it was meshed with.
   */
  model?: { name: string; url?: string; format: string; triangles: number; objects: number; meshes: number;
    sphere?: { center: number[]; radius: number };
    parts?: { total: number; done: number; failed: number }; diagnostics: number;
    meshedWith?: MeshedWith };
}

export interface CadViewer {
  /**
   * The interface's version: 6 (1 until 2026-10-30, when centring went: `centered` from states, `centroid` from the
   * model's; 2 until 2026-10-31, when hiding became overrides inherited down the tree: a state's `hidden` lists the
   * nodes hidden by an override of their own, not every hidden node, a hidden face per placement rather than per
   * part, with `shown` and `opacity` beside it; nodes' `hidden` whether they're hidden by any; 3 until 2026-11-01,
   * when a leaf product's placement became one part node, named as the placement, so paths lose a segment there:
   * `.../nut_3/nut` is `.../nut_3`; 4 until 2026-11-06, when the file's own node left the top of the tree, so paths
   * lose their first segment: `as1.stp/as1/plate_1` is `as1/plate_1`; 5 until 2026-12-09, when `apply`, `select`,
   * `hide` and `show` began to return what they couldn't use as records, not words; otherwise it changes only by
   * additions).
   */
  readonly version: number;
  /**
   * The scene as a file of kerne's own, where the viewer runs its own pipeline (`?pipeline=1`): a new scene, a
   * model's files imported into it, a saved scene's files loaded, the scene's files made (Ui's `scenes`).
   */
  scenes?: Ui['scenes'];
  /** The optree pane, where the viewer runs its own pipeline: its rows, edits, selection and menus (Ui's `optree`). */
  optree?: Ui['optree'];
  /**
   * Settles once the start (?model= and the view in the address) is done, and, where the viewer runs its own
   * pipeline, the page has joined its server's session.
   */
  readonly ready: Promise<void>;
  /** Opens a model by URL; resolves with its report once it's loaded (STEP: every part meshed), rejects if not. */
  load(url: string): Promise<Record<string, unknown>>;
  /** Resolves once nothing is loading, the tree panel isn't opening or closing, and the last frame wanted is drawn. */
  idle(): Promise<void>;
  state(): FullState;
  /** Applies a state (what's absent stays as it is); returns what couldn't be applied. */
  apply(state: ViewState): AddressProblem[];
  /** What the start's address couldn't use (none before the start is done). */
  addressProblems(): AddressProblem[];
  /** What a load or Mesh again is doing, as data (viewer.ts's LoadProgress), else what the last one did last. */
  progress(): LoadProgress;
  /** The view's address: the model's URL (if it came from one) and the state. */
  link(): string;
  /** The nodes, their paths and whether they're hidden (detail too when the tree shows it). */
  nodes(): NodeInfo[];
  /** These return the paths that name nothing. */
  select(paths: string[], opts?: { add?: boolean }): AddressProblem[];
  hide(paths: string[]): AddressProblem[];
  show(paths: string[]): AddressProblem[];
  showAll(): void;
  view(name: ViewName): void;
  zoomAll(): void;
  zoomSelected(): void;
  /** What's under a point of the view, given as fractions of its width and height from the top left. */
  pickAt(x: number, y: number): { path: string; point: number[]; cap?: string } | undefined;
  /** The view as a PNG data URL, drawn now; with `transparent`, its background transparent (the viewer's matte). */
  screenshot(opts?: { transparent?: boolean }): string;
  /**
   * The rendering benchmark on the model shown (bench.ts): what a frame costs as shown and with each of rendering's
   * costly parts away or added, transparency sorted and depth-peeled; the settings and overrides as they were after.
   * Rejects with no model. `rounds` (3) times through the cases, `frames` (30) timed in each case each time.
   */
  bench(opts?: { rounds?: number; frames?: number }): Promise<BenchResult>;
  /** Starts recording (recorder.ts), or stops and returns the recording. */
  record(on: boolean): Recording | undefined;
  /** The recording going on (a copy), else the last one stopped. */
  recording(): Recording | undefined;
  /** Replays a recording in this page; resolves with what diverged. */
  replay(recording: Recording, opts?: ReplayOptions): Promise<ReplayReport>;
}

const VERSION = 6;

/** The address's options that are the page's, not the model's or its view's: kept as the address follows models. */
const PAGE_OPTIONS = ['check', 'controls', 'deterministic', 'gnomon', 'cube', 'demos'];
/** Session storage: the name of the local file open, for the page after a reload. */
const LOCAL_FILE_KEY = 'kerne-gui.localFile';

/** The model's sphere in the world (what zoom all fits), where it has one. */
const sphereOf = (viewer: Viewer) => {
  const s = viewer.modelSphere();
  return s.isEmpty() ? {} : { sphere: { center: s.center.toArray(), radius: s.radius } };
};

export function buildAutomation(viewer: Viewer, ui: Ui, location: Location): CadViewer {
  let busy: Promise<unknown> = Promise.resolve();
  const loadUrl = (url: string, subtree?: string) => {
    const p = ui.openUrl(url, undefined, subtree);
    busy = p;
    return p;
  };

  /** Paths to node ids, and the paths that name nothing. */
  const resolve = (paths: readonly string[]) => {
    const model = viewer.nodes;
    const ids: number[] = [];
    const missing: AddressProblem[] = [];
    for (const p of paths) {
      const id = model?.find(p);
      // (A B-rep part's mesh-made edge, which has no node: nothing, unremarked.)
      if (id === undefined) {
        if (!model?.meshMadeEdge(p)) missing.push({ kind: 'noNode', path: p });
      }
      else ids.push(id);
    }
    return { ids, missing };
  };

  const appearance = (): Pick<FullState, 'hidden' | 'shown' | 'opacity' | 'triangleEdges' | 'revealed' |
    'unrevealed'> => {
    const list = viewer.nodes?.overrides() ?? [];
    return { hidden: list.filter((o) => o.hidden === true).map((o) => o.path),
      shown: list.filter((o) => o.hidden === false).map((o) => o.path),
      opacity: list.flatMap((o) => o.transparent === undefined ? [] : [{ path: o.path,
        alpha: o.transparent ? o.alpha ?? 1 : 'default' as const }]),
      triangleEdges: list.flatMap((o) => o.triangleEdges === undefined ? [] : [{ path: o.path,
        on: o.triangleEdges }]),
      revealed: list.filter((o) => o.reveal === true).map((o) => o.path),
      unrevealed: list.filter((o) => o.reveal === false).map((o) => o.path) };
  };

  const state = (): FullState => {
    const model = viewer.nodes;
    const s = viewer.sections.get();
    const cut: FullState['cut'] = {};
    for (const a of AXES) if (s[a].on) cut[a] = { at: s[a].at, flip: s[a].flip };
    const m = viewer.model;
    const stats = viewer.stats();
    return {
      camera: viewer.cameraState() as CameraState, cut, caps: s.caps,
      render: { ...viewer.render }, tree: ui.tree(),
      device: { detected: viewer.detectedDevice, used: viewer.device, profile: viewer.settings.profile },
      meshing: { ...viewer.settings },
      edgeDetection: ui.edgeDetection(),
      views: ui.views(),
      pick: ui.selection.level, instances: ui.selection.instances,
      // The appearance overrides (model.ts), detail nodes' whether or not their nodes exist yet (made on demand).
      ...appearance(),
      selected: model ? ui.selected().map((id) => model.pathOf(id)) : [],
      ...(m && stats ? { model: { name: m.name, url: ui.currentUrl(), format: m.format, triangles: stats.triangles,
        objects: stats.objects, meshes: stats.meshes, ...sphereOf(viewer), parts: m.parts,
        diagnostics: (m.diagnostics ?? []).filter((d) => d.severity !== 'info').length,
        ...(m.meshedWith ? { meshedWith: { ...m.meshedWith } } : {}) } } : {}),
    };
  };

  /** What the start's address couldn't use, once the start is done. */
  let startProblems: AddressProblem[] = [];

  const apply = (st: ViewState): AddressProblem[] => {
    const problems: AddressProblem[] = [];
    if (st.tree) ui.setTree(st.tree);
    if (st.camera) viewer.setCamera(st.camera);
    else if (st.view) viewer.setView(st.view, { instant: true });
    if (st.cut || st.caps !== undefined) {
      const s: SectionSettings = viewer.sections.get();
      if (st.cut) for (const a of AXES) {
        const p = st.cut[a];
        s[a] = p ? { on: true, at: p.at, flip: p.flip } : { ...s[a], on: false };
      }
      if (st.caps !== undefined) s.caps = st.caps;
      ui.setSections(s);
    }
    if (st.render) ui.setRender(st.render);
    if (st.meshing) ui.setMeshing(st.meshing);
    if (st.pick) ui.setPickLevel(st.pick);
    if (st.instances !== undefined) ui.setInstances(st.instances);
    // Exactly these overrides of hiding (hidden and shown), and of opacity: the others gone (the file's hidden
    // placements' too, if not listed).
    const noNode = (paths: string[]) => pushAll(problems, paths.map((path) => ({ kind: 'noNode' as const, path })));
    if (st.hidden || st.shown) noNode(ui.setOverrides([...(st.hidden ?? []).map((path) => ({ path,
      hidden: true })), ...(st.shown ?? []).map((path) => ({ path, hidden: false }))], ['hidden']));
    if (st.triangleEdges) noNode(ui.setOverrides(st.triangleEdges.map(({ path, on }) => ({ path,
      triangleEdges: on })), ['triangleEdges']));
    if (st.revealed || st.unrevealed) noNode(ui.setOverrides([...(st.revealed ?? []).map((path) => ({ path,
      reveal: true })), ...(st.unrevealed ?? []).map((path) => ({ path, reveal: false }))], ['reveal']));
    if (st.opacity) noNode(ui.setOverrides(st.opacity.map(({ path, alpha }) => ({ path,
      ...(alpha === 'default' ? { transparent: false } : { transparent: true, alpha }) })), ['opacity']));
    if (st.selected) {
      const { ids, missing } = resolve(st.selected);
      pushAll(problems, missing);
      ui.select(ids);
    }
    return problems;
  };

  // A model below the content root is named by its path there, so the address works wherever the viewer is served
  // with that content (the dev server, a deployment's demo models); another from the same server by its path, so it
  // works however the server is reached.
  const modelParam = (from: string) => contentPath(from) ?? (from.startsWith(location.origin + '/')
    ? from.slice(location.origin.length) : from);

  // The address follows the model opened, so a reload (About's, or the browser's) never opens the one it replaced: a
  // URL's ?model= (what else the address said was about the model before, and goes), the page's own options kept; a
  // local file's none, the file's name kept in this tab's session storage (no copy of it, sources.ts), and its files'
  // handles where the browser gave them (file-handles.ts), so the page after a reload can open it again, or say to. Not
  // the start's model, which is the address's own (its view with it).
  let starting = true;
  // A URL with the address's page options added, as the address spells them (`?check` stays a bare flag).
  const withPageOptions = (url: URL) => {
    const options = location.search.slice(1).split('&').filter((p) => {
      try {
        return PAGE_OPTIONS.includes(decodeURIComponent(p.split('=')[0]!.replace(/\+/g, ' ')));
      } catch {
        return false;
      }
    });
    const search = [url.search.slice(1), ...options].filter((x) => x).join('&');
    return url.pathname + (search ? '?' + search : '') + url.hash;
  };
  const followed = (src: Source) => {
    if (starting) return;
    const url = new URL(location.pathname, location.origin);
    if (src.url) url.searchParams.set('model', modelParam(src.url));
    if (src.url && src.subtree !== undefined) url.searchParams.set('subtree', src.subtree);
    setAddress(withPageOptions(url));
    try {
      if (src.url) sessionStorage.removeItem(LOCAL_FILE_KEY);
      else sessionStorage.setItem(LOCAL_FILE_KEY, src.name);
    } catch {
      // Not kept: the page after a reload just has no model.
    }
    void keepHandles(src.name, src.file ? handlesOf([src.file, ...src.siblings?.values() ?? []]) : undefined);
  };
  ui.onSource = followed;
  // About's Reload: a URL's model with its view (the link's, the page's options kept); a local file's address as it
  // is (followed).
  ui.reload = () => {
    if (ui.currentUrl()) setAddress(withPageOptions(new URL(link())));
    reloadPage();
  };

  const link = (): string => {
    const s = state();
    // (Include device defaults: the settings whose defaults depend on the device spelled out, so the link shows the
    // same on another: the edge style here, the deflections below.)
    const spell = ui.linkDeviceDefaults();
    const render = { ...renderChanges(s.render), ...(spell ? { edgeStyle: s.render.edgeStyle } : {}) };
    const view: ViewState = { camera: s.camera, cut: s.cut, caps: s.caps, render, tree: s.tree, pick: s.pick,
      instances: s.instances, hidden: s.hidden, shown: s.shown, opacity: s.opacity, triangleEdges: s.triangleEdges,
      revealed: s.revealed, unrevealed: s.unrevealed,
      selected: s.selected };
    const url = new URL(location.pathname, location.origin);
    const from = ui.currentUrl();
    if (from) url.searchParams.set('model', modelParam(from));
    const subtree = ui.source()?.subtree;
    if (from && subtree !== undefined) url.searchParams.set('subtree', subtree);
    // Its deflections where they aren't the device's profile (or always, with Include device defaults), so the link
    // meshes it as it's shown.
    const m = viewer.model?.meshedWith;
    if (from && m) {
      for (const [k, v] of deflectionQuery(m, spell ? undefined : DEVICE_PROFILES[viewer.device])) {
        url.searchParams.set(k, v);
      }
      // Its target where it isn't the default, so the link meshes it for the same purpose.
      if (m.target && m.target !== TARGET) url.searchParams.set('target', m.target);
    }
    // The view after #, which no server sees: a long hide= or select= list would outgrow the request line servers take
    // (GitHub Pages refuses a query over about 8 KB, Node's dev server about 16 KB).
    url.hash = new URLSearchParams(toQuery(view)).toString();
    return url.href;
  };

  /**
   * The address's `part=` and `face=` (STEP ids, as Select by ID reads them: `#12`, `12`, several by spaces or
   * commas, or the parameter repeated): selected (the tree's detail turned on for faces, the nodes revealed) and
   * zoomed to; what names nothing, or isn't an id, said per parameter.
   */
  const goTo = async (params: URLSearchParams): Promise<AddressProblem[]> => {
    const given = { part: params.getAll('part').join(' '), face: params.getAll('face').join(' ') };
    if (!given.part.trim() && !given.face.trim()) return [];
    if (!viewer.nodes) return [{ kind: 'noModel' }];
    await ui.refreshed();
    const r = ui.selectByIds(`${given.part} ${given.face}`);
    const found = new Set(r.found), problems: AddressProblem[] = [];
    for (const k of ['part', 'face'] as const) {
      const { ids, bad } = parseIds(given[k]);
      const none = ids.filter((id) => !found.has(id));
      if (none.length) problems.push({ kind: 'nothingHas', param: k, ids: none });
      if (bad.length) problems.push({ kind: 'notIds', param: k, values: bad });
    }
    if (r.selected) ui.zoomSelected();
    return problems;
  };

  // The local file open before a reload, opened again (or asked for) once the start is done: then it's followed as any
  // open is (its name and handles kept for the next reload).
  let reopenAfter: string | undefined;
  const start = async () => {
    try {
      await opening();
      await ui.joined;
    } finally {
      starting = false;
      if (reopenAfter !== undefined) void reopen(ui, reopenAfter);
    }
  };
  const opening = async () => {
    // The local file open before a reload (followed), if any: said when the address names no model.
    let local: string | null = null;
    try {
      local = sessionStorage.getItem(LOCAL_FILE_KEY);
      sessionStorage.removeItem(LOCAL_FILE_KEY);
    } catch {
      // None.
    }
    // The view from after # and from the query (older links, `kerne-gui shot --state`), the fragment's first where
    // both give one.
    const params = new URLSearchParams([...new URLSearchParams(location.hash.slice(1)),
      ...new URLSearchParams(location.search)]);
    const { state: st, problems } = fromQuery(params);
    // Healing (heal=, healOn=, healOff=, healFit=) before the model opens: it decides the models meshed.
    const healing = healingFromQuery(params);
    if (healing.meshing) ui.setMeshing(healing.meshing);
    pushAll(problems, healing.problems);
    // The importers' choices (dropDegenerate=, repairNestedEdges=, creaseAngle=) likewise: the file is read with them.
    const reading = importFromQuery(params);
    if (reading.meshing) ui.setMeshing(reading.meshing);
    pushAll(problems, reading.problems);
    // The backends (backend=, fallback=, minAngle=, keepFailing=) likewise.
    const backends = backendsFromQuery(params, viewer.settings);
    if (backends.meshing) ui.setMeshing(backends.meshing);
    pushAll(problems, backends.problems);
    // The deflections (profile=, linearDeflection=, angularDeflection=, edgeAngularDeflection=) likewise.
    const deflection = deflectionFromQuery(params, viewer.settings);
    if (deflection.meshing) ui.setMeshing(deflection.meshing);
    pushAll(problems, deflection.problems);
    const given = params.get('model') ?? params.get('url');
    if (params.has('model') && params.has('url')) problems.push({ kind: 'modelAndUrl' });
    // (A demo link of old, `demo/<file>`, names the dataset's model now: demo.ts.)
    const url = given !== null ? legacyDemo(given, catalogUrl(`?${params}`)) ?? typedUrl(given) : undefined;
    if (given !== null && !url) {
      ui.empty();
      startProblems = [{ kind: 'notAUrl', value: given }];
      ui.say(`the address: ${addressProblemText(startProblems[0]!)}`, true);
      return;
    }
    if (url) {
      // (subtree=: a node of the model's tree loaded alone.)
      const r = await loadUrl(url, params.get('subtree') ?? undefined);
      if (r.error) return;
    } else {
      ui.empty();
      if (local !== null) reopenAfter = local;
    }
    // Recorded (?record began before it) as the call it is, so a replay applies the address's view too.
    if (Object.keys(st).length) recorder.api('apply', [st]);
    pushAll(problems, apply(st));
    // part= and face= last, once the model has meshed (with the address's backends and healing): selected as Select
    // by ID selects, revealed, zoomed to.
    pushAll(problems, await goTo(params));
    startProblems = problems;
    if (problems.length) ui.say(`the address: ${problems.map(addressProblemText).join('; ')}`, true);
  };

  const api: CadViewer = {
    version: VERSION,
    addressProblems: () => [...startProblems],
    progress: () => viewer.progress(),
    ready: Promise.resolve(),
    load: async (url) => {
      const r = await loadUrl(url);
      if (r.error) throw new Error(String(r.error));
      return r;
    },
    idle: async () => {
      // (A session's client: its commands answered and the session's work over first, which may open or mesh here.)
      for (let b = busy, o = ui.opened(); ; b = busy, o = ui.opened()) {
        await ui.remote?.settled();
        await Promise.all([b.catch(() => {}), o]);
        if (b === busy && o === ui.opened() && (ui.remote?.quiet() ?? true)) break;
      }
      await ui.refreshed();
      await ui.treeSettled();
      await viewer.frames.whenIdle();
    },
    state,
    apply,
    link,
    nodes: () => {
      const model = viewer.nodes;
      if (!model) return [];
      const out: NodeInfo[] = [];
      const visit = (id: number) => {
        const n = model.nodes[id]!;
        out.push({ path: model.pathOf(id), kind: n.kind, name: n.name, hidden: model.hiddenInTree(id) });
        model.children(id).forEach(visit);
      };
      model.roots.forEach(visit);
      return out;
    },
    select: (paths, opts = {}) => {
      const { ids, missing } = resolve(paths);
      ui.select(opts.add ? [...ui.selected(), ...ids] : ids);
      return missing;
    },
    hide: (paths) => {
      const { ids, missing } = resolve(paths);
      ui.setHidden(ids, true);
      return missing;
    },
    show: (paths) => {
      const { ids, missing } = resolve(paths);
      ui.setHidden(ids, false);
      return missing;
    },
    showAll: () => ui.showAll(),
    view: (name) => {
      if (!(name in VIEWS)) throw new Error(`no view ${name}: one of ${Object.keys(VIEWS).join(', ')}`);
      viewer.setView(name);
    },
    zoomAll: () => viewer.zoomAll(),
    zoomSelected: () => ui.zoomSelected(),
    pickAt: (x, y) => {
      const r = viewer.renderer.domElement.getBoundingClientRect();
      const hit = viewer.pickAt(r.left + x * r.width, r.top + y * r.height);
      const model = viewer.nodes;
      if (!hit || !model) return undefined;
      // As a click names it, at the pick level.
      const id = nodeForPick(model, hit.object, hit.faceIndex, ui.selection.level);
      return id === undefined ? undefined : { path: model.pathOf(id), point: hit.point.toArray(),
        ...(hit.cap ? { cap: hit.cap } : {}) };
    },
    ...(ui.scenes ? { scenes: ui.scenes } : {}),
    ...(ui.optree ? { optree: ui.optree } : {}),
    screenshot: (opts) => viewer.snapshot(opts),
    bench: async (opts) => {
      const model = ui.panel()?.model;
      if (!model) throw new Error('no model');
      return bench(viewer, model, undefined, opts);
    },
    record: () => undefined,
    recording: () => undefined,
    replay: async () => ({ events: 0, steps: 0, applied: 0, divergences: [] }),
  };
  // Recording: ?record starts it before anything loads; the controls' Recording folder.
  const session: Session = { state: () => ({ ...state() }), link, apply: (s) => apply(s as ViewState),
    idle: () => api.idle(), call: (method, args) => (api[method as keyof CadViewer] as (...a: unknown[]) => unknown)
      .apply(api, args) };
  const recorder = new Recorder(viewer, ui, session);
  // Calls that change the view are recorded (loads are, as loads).
  for (const m of ['select', 'hide', 'show', 'showAll', 'view', 'zoomAll', 'zoomSelected', 'apply'] as const) {
    const f = api[m] as (...a: unknown[]) => unknown;
    (api as unknown as Record<string, unknown>)[m] = (...args: unknown[]) => {
      recorder.api(m, args);
      return f.apply(api, args);
    };
  }
  let lastRecording: Recording | undefined;
  api.record = (on) => {
    if (on) {
      if (!recorder.recording) recorder.start();
      return undefined;
    }
    lastRecording = recorder.stop() ?? lastRecording;
    return lastRecording;
  };
  api.recording = () => recorder.snapshot() ?? lastRecording;
  api.replay = async (rec, opts) => {
    await busy.catch(() => {});
    const report = await replay(rec, viewer, ui, session, opts);
    ui.record({ op: 'replay', report: structuredClone(report) });
    return report;
  };
  addRecordingControls(ui, api, recorder);
  if (new URLSearchParams(location.search).has('record')) recorder.start();
  (api as { ready: Promise<void> }).ready = start();
  ui.link = link;
  return api;
}


const CLOSE = [{ label: 'Close', value: 'close', primary: true }];
const bytesText = (n: number | undefined) => n === undefined ? 'not recorded' : `${n.toLocaleString('en-US')} byte` +
  (n === 1 ? '' : 's');

/**
 * After a reload, the local file that was open. Where its handles were kept (file-handles.ts) and reading them is
 * granted, it's opened again at once; where the browser must ask, a dialog's Open (a click, the gesture the browser's
 * question needs) asks it first. Else (no handles: Safari, Firefox; refused, or the file gone) a dialog says to open
 * it again, its Open file... pressing File's (as a click on it would, recorded so), or Cancel. Not waited for: the
 * rest of the address applies meanwhile.
 */
async function reopen(ui: Ui, name: string): Promise<void> {
  const handles = await takeHandles(name);
  if (handles) {
    let granted = await permission(handles);
    if (granted === 'prompt') {
      const r = await showDialog({ key: 'reopen', title: 'Open the file again', closeButton: true,
        body: [`${name} was open from ` +
        'this computer before the page reloaded. The browser asks before the page reads it again.'],
      buttons: [{ label: 'Open', value: 'open', primary: true }, { label: 'Cancel', value: 'cancel' }] });
      if (r.button !== 'open') return;
      granted = await askPermission(handles) ? 'granted' : 'denied';
    }
    if (granted === 'granted') {
      try {
        await ui.openFiles(await filesOf(handles));
        return;
      } catch {
        // (Moved or deleted since: asked to open it again, below.)
      }
    }
  }
  const r = await showDialog({ key: 'reopen', title: 'Open the file again', closeButton: true,
    body: [`${name} was open from this ` +
    'computer before the page reloaded. The page can\'t read it again by itself: open it again to go on with it.'],
  buttons: [{ label: 'Open file...', value: 'file', primary: true }, { label: 'Cancel', value: 'cancel' }] });
  if (r.button !== 'file') return;
  const open = ui.control('File/Open file...');
  (open as unknown as { $button?: HTMLElement } | undefined)?.$button?.click();
}

/**
 * Makes sure the model a recording loaded is open, for replaying it in the page: if the model open has the recorded
 * SHA-256 (the hash alone decides), nothing to do; else a dialog names the model (name, size, hash, URL) and offers
 * Open file... and Open URL... (its URL filled in, if it had one). What's picked is hashed before it's loaded: a file
 * with another hash isn't loaded, and an error dialog says both hashes; closing it stops the replay. With no hash
 * recorded (a URL in a recording made before 2026-10-25), any model picked is taken.
 */
async function openRecordedModel(ui: Ui, want: RecordedModel): Promise<boolean> {
  const current = ui.source();
  if (current && want.sha256 && current.sha256 === want.sha256) return true;
  const recorded: [string, string][] = [['Name', want.name], ['Size', bytesText(want.size)],
    ['SHA-256', want.sha256 ?? 'not recorded'], ...(want.url ? [['URL', want.url] as [string, string]] : [])];
  // True if the file read is the recorded model (by its SHA-256, as it was read); else says so (the replay stops).
  const matches = async (src: Source) => {
    const name = src.name, got = src.sha256;
    if (!want.sha256 || got === want.sha256) return true;
    await showDialog({ key: 'notRecordedModel', title: 'Not the recorded model', error: true, buttons: CLOSE, body: [
      `${name} isn't the model the recording was made with (their SHA-256 hashes differ), so it wasn't loaded and ` +
      'the replay stops.', 'The recording\'s model:', recorded, 'The file opened:',
      [['Name', name], ['Size', bytesText(src.size)], ['SHA-256', got]]] });
    return false;
  };
  for (;;) {
    const r = await showDialog({ key: 'openRecordedModel', title: 'Open the recorded model',
      body: [current ? 'The recording was made with ' +
      'another model than the one open. Open it to replay the recording:' : 'Open the model the recording was ' +
      'made with to replay it:', recorded], buttons: [{ label: 'Open file...', value: 'file', primary: true },
      { label: 'Open URL...', value: 'url' }, { label: 'Cancel', value: 'cancel' }] });
    if (r.button === 'file') {
      const files = await pickFiles();
      if (!files.length) continue;
      // Of several files (a .gltf with its .bin), the model's: read and hashed once, then opened as read.
      const src = await fromFiles(files);
      if (!src) continue;
      if (!(await matches(src))) return false;
      return !('error' in ((await ui.openFiles(files, src)) ?? {}));
    }
    if (r.button === 'url') {
      const typed = await askUrl({ title: 'Open the recorded model by URL', body: [recorded], value: want.url });
      if (!typed) continue;
      const url = typedUrl(typed);
      let src;
      try {
        if (!url) throw new Error(`not a URL nor a path within the content root: ${typed}`);
        src = await fromUrl(url);
      } catch (e) {
        await showDialog({ key: 'notLoaded', title: 'Not loaded', error: true, buttons: CLOSE,
          body: [(e as Error).message] });
        continue;
      }
      if (!(await matches(src))) return false;
      return !('error' in await ui.openUrl(url, src));
    }
    return false;
  }
}

/**
 * A local file a recording's edit or scene read, asked for in a dialog that names it (the page's replay): what's
 * picked is hashed, and a file with another hash isn't taken, an error dialog saying both hashes; that, or
 * Cancel, stops the replay.
 */
async function askRecordedFile(want: RecordedModel): Promise<File | undefined> {
  const recorded: [string, string][] = [['Name', want.name], ['Size', bytesText(want.size)],
    ['SHA-256', want.sha256 ?? 'not recorded']];
  for (;;) {
    const r = await showDialog({ key: 'openRecordedFile', title: 'Choose a recorded file',
      body: ['The recording reads a file from this device here. Choose it to go on replaying:', recorded],
      buttons: [{ label: 'Choose file...', value: 'file', primary: true }, { label: 'Cancel', value: 'cancel' }] });
    if (r.button !== 'file') return undefined;
    const files = await pickFiles();
    const file = files.find((f) => f.name === want.name) ?? files[0];
    if (!file) continue;
    const got = hex(await sha256(new Uint8Array(await file.arrayBuffer())));
    if (!want.sha256 || got === want.sha256) return file;
    await showDialog({ key: 'notRecordedFile', title: 'Not the recorded file', error: true, buttons: CLOSE, body: [
      `${file.name} isn't the file the recording read (their SHA-256 hashes differ), so it wasn't taken and the `
      + 'replay stops.', 'The recording\'s file:', recorded, 'The file chosen:',
      [['Name', file.name], ['Size', bytesText(file.size)], ['SHA-256', got]]] });
    return undefined;
  }
}

/** The controls' Recording folder: record (a switch), download the recording, replay one (opening its model). */
function addRecordingControls(ui: Ui, api: CadViewer, recorder: Recorder): void {
  const folder = ui.gui.addFolder('Recording');
  const state = { on: recorder.recording };
  const toggle = folder.add(state, 'on').name('Record').onChange((on: boolean) => {
    api.record(on);
    ui.say(on ? 'recording' : `recorded ${api.recording()?.events.length ?? 0} events: Download recording`);
  });
  folder.add({ download: () => {
    const rec = api.recording();
    if (!rec) return ui.say('nothing recorded yet', true);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(rec, null, 1)], { type: 'application/json' }));
    a.download = `kerne-gui-recording-${rec.started.replace(/[:.]/g, '-')}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  } }, 'download').name('Download recording');
  folder.add({ replay: async () => {
    // The recording alone; its models are opened as it loads them (openRecordedModel).
    const files = await pickFiles();
    if (!files.length) return;
    const f = files[0]!;
    const rec = f.name.toLowerCase().endsWith('.json') ? await f.text().then((t) => JSON.parse(t) as Recording,
      () => undefined) : undefined;
    if (rec?.format !== RECORDING_FORMAT) {
      return void showDialog({ key: 'notARecording', title: 'Not a recording', error: true, buttons: CLOSE,
        body: [`${f.name} isn't a ` +
        'kerne-gui recording (the .json file that Download recording saves).'] });
    }
    if (recorder.recording) toggle.setValue(false);
    ui.say('replaying...');
    // At the recording's pace, so what happens can be watched; Stop replay ends it.
    const stopping = new AbortController();
    stop.enable();
    stop.object.stop = () => stopping.abort();
    try {
      const r = await api.replay(rec, { openModel: (m) => openRecordedModel(ui, m), askFile: askRecordedFile,
        realtime: true, signal: stopping.signal });
      if (r.aborted?.kind === 'stopped') return ui.say(replayed(r));
      if (r.aborted) return ui.say('replay stopped: a recorded file wasn\'t opened', true);
      const n = r.divergences.length;
      ui.say(`${replayed(r)}; ${n ? `${n} divergence${n === 1 ? '' : 's'}` : 'as recorded'}`, n > 0);
      if (n) void ui.notice('replayDivergences', `Replay: ${n} divergence${n === 1 ? '' : 's'}`,
        'Where the replay didn\'t go as '
        + 'recorded:', r.divergences.map(divergenceText), true);
    } catch (e) {
      ui.say(`replay: ${(e as Error).message}`, true);
    } finally {
      stop.disable();
    }
  } }, 'replay').name('Replay recording...');
  const stop = folder.add({ stop: () => {} }, 'stop').name('Stop replay').disable();
  folder.close();
}
