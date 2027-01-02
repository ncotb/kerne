// The meshing, healing and import settings a model is loaded and meshed with (the viewer's B-Rep Meshing, a session's
// settings): their type, defaults and the readers that turn them into what the library takes. The meshing settings
// are a profile of the library's (cad-scene's profiles.ts), or custom deflections. No pool here (tessellation.ts).

import { EDGE_ANGLE_RATIO, MESH_PROFILES, meshDeflections, TARGET_NAMES, TARGETS, type FullDeflections,
  type MeshProfile, type TargetName } from '@ncotb/cad-scene';
import { FIXES_OFF_BY_DEFAULT, HEAL_BY_DEFAULT, HEAL_FIXES, type HealFix, PCURVE_FIT_TOLERANCE } from
  '@ncotb/cad-heal/options';
import { DEFAULT_MIN_ANGLE_DEGREES } from '@ncotb/tess-kerne/options';
import { DEFAULT_IMPORT_CHOICES, type ImportChoices } from '@ncotb/importers';
import { DEFAULT_TIMEOUT_MS } from '@ncotb/kerne-workers';
import type { Slot } from './mesh-lending.ts';

/** The tessellation backends, by their short names. */
export type Backend = 'occt' | 'smlib' | 'kerne';

/** The backends, in the controls' order. */
export const BACKEND_NAMES: readonly Backend[] = ['occt', 'smlib', 'kerne'];

/**
 * Settings with a backend or fallback the viewer no longer has (in an older recording) given the default's instead,
 * quietly; the rest as they are.
 */
export function knownBackends<T extends Partial<Pick<TessellationSettings, 'backend' | 'fallback'>>>(m: T): T {
  const known = (b: unknown) => (BACKEND_NAMES as readonly unknown[]).includes(b);
  const d = defaultSettings('medium');
  return { ...m, ...(m.backend !== undefined && !known(m.backend) ? { backend: d.backend } : {}),
    ...(m.fallback !== undefined && m.fallback !== 'none' && !known(m.fallback) ? { fallback: d.fallback } : {}) };
}

/** The meshing settings (the viewer's Settings; a session's `settings`), each with its default in defaultSettings. */
export interface TessellationSettings {
  /** The primary backend. */
  backend: Backend;
  /** Meshes the parts `backend` fails, keeping the result with fewer problems; none, or `backend` itself: none. */
  fallback: Backend | 'none';
  /** A profile (meshed with its values exactly), or the deflections below. */
  profile: MeshProfile | 'custom';
  /** Millimetres: the profile's, or custom. */
  linearDeflection: number;
  /** Degrees, between faces' normals: the profile's, or custom. */
  angularDeflection: number;
  /** Degrees an edge's tangent may turn across a chord: the profile's, or custom (independent of the faces' angle). */
  edgeAngularDeflection: number;
  /**
   * What the meshes are for (cad-scene's targets.ts and README.md): its meshing limits asked of the
   * backends, the fallback asked where it says (a face in error; under analysis, any face missing a true limit), and a
   * face in error under it withheld (no triangles: drawn as failed) with an error naming it.
   */
  target: TargetName;
  /** The IndexedDB cache. */
  cache: boolean;
  /**
   * Seconds a part may take before its worker is stopped and the part counted failed; 0: no limit. By default the
   * target's (defaultTimeout: the pool's, 120, or analysis's, 900). A timeout cached answers only while the limit is
   * no longer than the one that ran out, so a longer limit tries the part again.
   */
  timeout: number;
  /**
   * Heal B-reps: each model healed (cad-heal) in the pool's workers before it's meshed, the scene's (and exports')
   * models then the healed ones; off, the models as imported.
   */
  heal: boolean;
  /** Under `heal`, each fix on or off (cad-heal's HEAL_FIXES). */
  healFixes: Record<HealFix, boolean>;
  /** Under `heal`, the tolerance (mm) healing's p-curves for bare uses are fitted within (cad-heal's
   * pcurveFitTolerance). */
  healFit: number;
  /**
   * tess-kerne's smallest angle in its triangles, degrees (the request's minAngle; 0 none); only asked where tess-kerne
   * is the backend or the fallback, and its own default (DEFAULT_MIN_ANGLE_DEGREES) not asked at all, so those meshes
   * and cache entries are the ones made without it.
   */
  minAngle: number;
  /**
   * Debugging: tess-kerne keeps the faces it would fail for their mesh (tess-kerne/options' KEEP_FAILING), so a
   * failing face's triangles can be seen (and no fallback meshes it); its meshes never cached.
   */
  keepFailing: boolean;
  /**
   * Thin meshes (cad-scene's thin-mesh.ts): each mesh's normals held as oct16, 2 bytes a vertex (tessellateScene's
   * octNormals), and under the rendering target its positions on a 16-bit grid where the grid's error is within
   * GRID_FRACTION of the part's deflection (quantizePositions). Absent (an older recording's): off.
   */
  octNormals: boolean;
  /** Positions on the part's grid under the rendering target (above). */
  quantizePositions: boolean;
  /**
   * The importers' choices (@ncotb/importers' ImportChoices, kerne-cli convert's --no-drop-degenerate,
   * --no-repair-nested-edges, --crease-angle): read as the file is, so a change takes loading it again.
   */
  dropDegenerate: boolean;
  /** STEP: an ORIENTED_EDGE nested in another, its loop not chaining there, read as the edge that joins the gap. */
  repairNestedEdges: boolean;
  /** Degrees. */
  creaseAngle: number;
  /**
   * tess-kerne's most triangles a face may take (init's capCeiling), or its own default (10M): set by the page for each
   * load, Settings' Triangle cap or the device's (capCeilingOf), never in the address. Meshes are cached under the
   * request, not this: the cache empties tess-kerne's entries when it changes (tess-cache's limitsOf).
   */
  capCeiling?: number;
  /**
   * A phone or tablet: the mesh cache's limit a handheld's (tess-cache's storageLimit); set by the page from its device
   * for each load, as capCeiling, never in the address or a recording.
   */
  handheld?: boolean;
  /**
   * The pool's workers for this work (workersOf): 0 or absent, the pipeline's own (PipelineOptions.workers). It
   * changes how fast, never what: no key, tessParams or saved file holds it (mesh-keep.ts' keepParams skips it). A
   * host may own it (PipelineOptions.hostSettings), a client's then never reaching the work.
   */
  workers?: number;
}

/**
 * The workers a work asks of the pool: the settings' where a whole number above 0, else `base`, the pipeline's own
 * (0, absent, or any other value: the default).
 */
export const workersOf = (s: Pick<TessellationSettings, 'workers'>, base: number): number =>
  Number.isInteger(s.workers) && s.workers! > 0 ? s.workers! : base;

/** The fixes as cad-heal has them by default. */
export function defaultFixes(): Record<HealFix, boolean> {
  return Object.fromEntries(HEAL_FIXES.map((f) => [f, !FIXES_OFF_BY_DEFAULT.includes(f)])) as Record<HealFix, boolean>;
}

/** The pool's default timeout, seconds (a target without its own: defaultTimeout). */
export const DEFAULT_TIMEOUT = DEFAULT_TIMEOUT_MS / 1000;

/** A profile's settings: its deflections shown in millimetres and degrees. */
export function profileSettings(profile: MeshProfile): Pick<TessellationSettings, 'profile' | 'linearDeflection' |
  'angularDeflection' | 'edgeAngularDeflection'> {
  const p = MESH_PROFILES[profile];
  // (Rounded back to the degrees the profile is defined in: 15, not 14.999999999999998.)
  const degrees = (r: number) => Number((r * 180 / Math.PI).toPrecision(12));
  return { profile, linearDeflection: p.linearDeflection, angularDeflection: degrees(p.angularDeflection),
    edgeAngularDeflection: degrees(p.edgeAngularDeflection) };
}

/**
 * An older recording's meshing settings (from before edges had an angle of their own), with the edges' angle they were
 * meshed with where they give the faces' without it: a profile's own, or custom, the faces' angle times
 * EDGE_ANGLE_RATIO, as meshing such deflections would (cad-scene's edgeAngle). Only for settings with no edges' angle
 * at all: settings set now keep the one in effect (the angles are independent).
 */
export function withEdgeAngle<T extends Partial<Pick<TessellationSettings, 'profile' | 'angularDeflection' |
  'edgeAngularDeflection'>>>(m: T): T {
  if (m.angularDeflection === undefined || m.edgeAngularDeflection !== undefined) return m;
  const edge = m.profile !== undefined && m.profile !== 'custom' ? profileSettings(m.profile).edgeAngularDeflection
    : EDGE_ANGLE_RATIO * m.angularDeflection;
  return { ...m, edgeAngularDeflection: edge };
}

/** The targets, in the control's order (cad-scene's TARGET_NAMES). */
export { TARGET_NAMES };

/** The default target, and an older recording's (from before there was one). */
export const TARGET: TargetName = 'rendering';

/** cad-scene's module in the pool's workers: the key the viewer's tess-worker.ts gives it (its tidyJob, thinJob). */
export const TIDY_MODULE = '@ncotb/cad-scene';

/** kerne-workers' triage job in the pool's workers: the key tess-worker.ts gives it (poolTriage's module). */
export const TRIAGE_MODULE = '@ncotb/kerne-workers/triage-job';

/**
 * The target the settings mesh for: TARGET where they have none (an older recording's). Every meshing has one; with
 * tess-kerne's debugging switch on (keepsFailing) its faces in error are kept in the mesh (tessellateScene's
 * keepFailingFaces), not withheld.
 */
export const targetOf = (s: Partial<Pick<TessellationSettings, 'target'>>): TargetName => s.target ?? TARGET;

/** The largest surface and edge angle (degrees) the settings take, as kerne-cli convert's. */
export const MAX_DEFLECTION_ANGLE_DEGREES = 180;

/** A target's default timeout, seconds: its own limit (analysis's longer), else the pool's, as kerne-cli convert's. */
export const defaultTimeout = (target: TargetName): number =>
  (TARGETS[target].limits?.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000;

/**
 * A target chosen in place of `was`: the timeout that goes with it, the new target's default where `timeout` was the
 * old one's, else `timeout` as it is (one chosen, or 0: none).
 */
export const timeoutFor = (target: TargetName, was: TargetName, timeout: number): number =>
  timeout === defaultTimeout(was) ? defaultTimeout(target) : timeout;

/** A backend's default fallback, as kerne-cli convert's: tess-kerne for SMLib, else SMLib. */
export const defaultFallback = (backend: Backend): Backend => backend === 'smlib' ? 'kerne' : 'smlib';

/**
 * A backend chosen in place of `was`: the fallback that goes with it, the new backend's default where `fallback` was
 * the old one's (so SMLib chosen gets tess-kerne), else `fallback` as it is (one chosen, or none).
 */
export const fallbackFor = (backend: Backend, was: Backend, fallback: Backend | 'none'): Backend | 'none' =>
  fallback === defaultFallback(was) ? defaultFallback(backend) : fallback;

/**
 * The defaults: a profile (the device's: device.ts), tess-kerne with SMLib its fallback, cached, healed or not by
 * cad-heal's HEAL_BY_DEFAULT.
 */
export function defaultSettings(profile: MeshProfile): TessellationSettings {
  return { backend: 'kerne', fallback: defaultFallback('kerne'), ...profileSettings(profile), target: TARGET,
    cache: true,
    timeout: defaultTimeout(TARGET),
    heal: HEAL_BY_DEFAULT, healFixes: defaultFixes(), healFit: PCURVE_FIT_TOLERANCE,
    minAngle: DEFAULT_MIN_ANGLE_DEGREES, keepFailing: false, quantizePositions: true,
    ...DEFAULT_IMPORT_CHOICES };
}

/**
 * The importers' choices of settings (an older recording's without them: the importers' defaults). `octNormals` is
 * the meshing's own (Compact normals: file meshes and tessellated ones alike), so absent it's off, as thinOf has it.
 */
export const importChoicesOf = (s: Partial<ImportChoices>): ImportChoices => ({ ...DEFAULT_IMPORT_CHOICES,
  ...Object.fromEntries(Object.entries({ dropDegenerate: s.dropDegenerate, repairNestedEdges: s.repairNestedEdges,
    creaseAngle: s.creaseAngle }).filter(([, v]) => v !== undefined)), octNormals: !!s.octNormals });

/** Whether the file must be read again for these settings, its scene read under others. */
export const importChanged = (was: Partial<ImportChoices>, now: Partial<ImportChoices>): boolean => {
  const a = importChoicesOf(was), b = importChoicesOf(now);
  return a.dropDegenerate !== b.dropDegenerate || a.repairNestedEdges !== b.repairNestedEdges
    || a.creaseAngle !== b.creaseAngle || a.octNormals !== b.octNormals;
};

/** Whether tess-kerne meshes with these settings: as the backend or the fallback. */
export const usesKerne = (s: Pick<TessellationSettings, 'backend' | 'fallback'>) =>
  s.backend === 'kerne' || fallbackOf(s) === 'kerne';

/**
 * The request's minAngle the settings ask (radians), or none: tess-kerne not meshing, the setting absent (an older
 * recording's) or tess-kerne's own default.
 */
export function minAngleOf(s: Pick<TessellationSettings, 'backend' | 'fallback'> & Partial<Pick<TessellationSettings,
  'minAngle'>>): number | undefined {
  if (!usesKerne(s) || s.minAngle === undefined || s.minAngle === DEFAULT_MIN_ANGLE_DEGREES) return undefined;
  return s.minAngle * Math.PI / 180;
}

/**
 * The thin meshes the settings ask of tessellateScene: oct16 normals, and positions on a grid only under the
 * rendering target (tessellateScene quantizes under no other); each absent (an older recording's) off.
 */
export function thinOf(s: Partial<Pick<TessellationSettings, 'octNormals' | 'quantizePositions' | 'target'>>):
  { octNormals: boolean; quantizePositions: boolean } {
  return { octNormals: !!s.octNormals, quantizePositions: !!s.quantizePositions && targetOf(s) === 'rendering' };
}

/** Whether tess-kerne's debugging switch is on and tess-kerne meshes. */
export const keepsFailing = (s: Pick<TessellationSettings, 'backend' | 'fallback'> &
  Partial<Pick<TessellationSettings, 'keepFailing'>>) => !!s.keepFailing && usesKerne(s);

/**
 * The healing the settings ask for, as a key: '' for none (heal off, or an older recording's settings without it),
 * else the fixes on, in HEAL_FIXES's order, then the fit tolerance where it isn't the default (absent in an older
 * recording's).
 */
export function healingOf(s: Partial<Pick<TessellationSettings, 'heal' | 'healFixes' | 'healFit'>>): string {
  if (!s.heal) return '';
  const fixes = { ...defaultFixes(), ...s.healFixes }, fit = s.healFit ?? PCURVE_FIT_TOLERANCE;
  return HEAL_FIXES.filter((f) => fixes[f]).join(',') + (fit === PCURVE_FIT_TOLERANCE ? '' : `;fit=${fit}`);
}

/** The fallback the settings mean: none where it's the backend itself (or absent, as in an older recording). */
export function fallbackOf(s: Pick<TessellationSettings, 'backend' | 'fallback'>): Backend | undefined {
  return !s.fallback || s.fallback === 'none' || s.fallback === s.backend ? undefined : s.fallback;
}

/**
 * The limits a mesh from the file is chosen by under the settings (cad-scene's chooseFileMeshes and judgeFileMeshes):
 * their target (targetOf) and deflections (millimetres and radians).
 */
export function limitsOf(s: TessellationSettings): { target: TargetName; linearDeflection: number;
  angularDeflection: number } {
  const { linearDeflection, angularDeflection } = meshDeflections(deflectionsOf(s));
  return { target: targetOf(s), linearDeflection, angularDeflection };
}

/** Each target's slot on a part, the one the viewer draws under that target (cad-scene's tessellateScene fills it). */
export const SLOT_OF = { rendering: 'meshForRendering', manufacturing: 'meshForManufacturing',
  analysis: 'meshForAnalysis' } as const satisfies Record<TargetName, Slot>;

/** The slot the settings draw: their target's. */
export const slotOf = (s: TessellationSettings): Slot => SLOT_OF[targetOf(s)];

/**
 * What tessellateScene takes for the settings: the profile by name, or the custom deflections (in radians), both
 * angles given (the faces' alone would keep the default profile's edges' angle).
 */
export function deflectionsOf(s: TessellationSettings): { profile: MeshProfile } | FullDeflections {
  return s.profile !== 'custom' ? { profile: s.profile } : { linearDeflection: s.linearDeflection,
    angularDeflection: s.angularDeflection * Math.PI / 180,
    edgeAngularDeflection: s.edgeAngularDeflection * Math.PI / 180 };
}

/** What describe() adds to the backend's name while tess-kerne keeps the faces it would fail. */
export const KEPT_FAILING = '(debugging: tess-kerne keeps the faces it would fail)';
