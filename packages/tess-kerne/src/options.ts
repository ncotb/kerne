// tess-kerne's options by name, without the module: what a host's settings (the viewer's page, a CLI's flags) need,
// importable without loading the WebAssembly.

/** The smallest angle refinement aims for by default, and the most it takes (more is clamped), in degrees (part.h). */
export const DEFAULT_MIN_ANGLE_DEGREES = 10;
/** The largest smallest angle refinement takes, in degrees: a larger one asked is clamped to it (part.h). */
export const MAX_MIN_ANGLE_DEGREES = 30;

/**
 * Init options (KerneInitOptions) that keep the faces tess-kerne would fail, for debugging: a face meshed past its
 * deflection, stopped at its point cap, or with triangles turned against its surface is kept as meshed instead of
 * failing (so no fallback meshes it, and its triangles can be seen). The faces failed for other causes (invalid input,
 * unsupported geometry) still fail. Meshes made so aren't to be cached beside normal ones: the cache keys on the
 * request, not on init options.
 */
export const KEEP_FAILING = {
  /** A face stopped at its point cap kept as meshed. */
  failCapped: false,
  /** A face with triangles turned against its surface kept as meshed. */
  failTurnedOver: false,
  /** No face's deviation checked, so none failed for it. */
  checkDeviation: false,
} as const;
