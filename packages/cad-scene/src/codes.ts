// What a diagnostic says, for code: its `code` (a namespaced name) and its `data` (typed per code), beside the message
// for people. Logic tests the code and reads the data, never the message, so a message can be reworded or translated
// without changing what anything does. Each code's message is made by its builder here (DIAGNOSTIC_MESSAGES), shared
// by every producer, so the same thing is said the same way whichever backend says it.

/** A face that failed to mesh and why: tess-kerne's status (result.h's Status, by name) and the backend's cause. */
export interface FaceCause {
  face: number;
  status: string;
  /** None where the backend gave none. */
  cause?: string;
}

/** A face kept with defects, as TessellationResult.defects holds it. */
export interface FaceDefect {
  entityId: number;
  pastLimits: boolean;
  what: string;
}

/** A mesh edge at a manifold defect: its kind, the faces using it with how often, the model edges it may lie on. */
export interface DefectEdgeUse {
  kind: 'misoriented' | 'nonManifold';
  uses: [number, number][];
  on: number[];
}

/** Each code's data. Lists are whole (a message may name only the first few). */
export interface DiagnosticData {
  /**
   * Faces that failed to mesh: `count` of them, `faces` the ids known (every one, or fewer where a backend only
   * counts, none where it gives no ids).
   */
  'mesh.facesFailed': { count: number; faces: number[] };
  /** A mesh open along `count` model edges, `edges` their ids where known. */
  'mesh.openEdges': { count: number; edges?: number[] };
  /**
   * A mesh not a closed, oriented manifold over its closed shells: its mesh edges used once, used twice the same way
   * and used more than twice, its vertices whose triangles aren't one fan, the faces at them (ids, most first), and
   * the edges used twice the same way or more than twice.
   */
  'mesh.notManifold': { open: number; misoriented: number; nonManifold: number; vertices: number; faces: number[];
    edges: DefectEdgeUse[] };
  /** Each face that failed to mesh, with its status and cause (tess-kerne's). */
  'mesh.causes': { causes: FaceCause[] };
  /** Each face kept with defects (tess-kerne's keepDefects). */
  'mesh.keptDefects': { defects: FaceDefect[] };
  /** Faces SMLib meshed badly in their shells, meshed again alone, `improved` of them better so (kerne-smlib). */
  'smlib.retried': { retried: number; improved: number };
  /** Triangles SMLib made twice or folded back on themselves, removed (kerne-smlib). */
  'smlib.folded': { count: number };
}

/** A diagnostic's code: what it says, namespaced (`mesh.`, the meshes' defects; `smlib.`, kerne-smlib's own). */
export type DiagnosticCode = keyof DiagnosticData;

/** The opening words of mesh.causes' message: "<status>: <cause> <n> (#id, ...)" entries follow, joined by "; ". */
export const CAUSES_HEAD = 'faces failed to mesh, by cause: ';
/** The opening words of mesh.keptDefects' message: "<n> (#id (defects), ...)" follows. */
export const KEPT_HEAD = 'faces kept with defects: ';
/** Ids a message names, at most; its data has them all. */
export const IDS_NAMED = 10;
/** mesh.notManifold's edges a message describes, at most. */
export const EDGES_DESCRIBED = 3;

/** `#a, #b, ...`: the first IDS_NAMED of `ids`, then `, ...` if there are more. */
export function namedIds(ids: readonly number[]): string {
  return ids.slice(0, IDS_NAMED).map((i) => `#${i}`).join(', ') + (ids.length > IDS_NAMED ? ', ...' : '');
}

/**
 * A defect edge in words: where it lies and who uses it how often ("on edge #7, used 4 times: twice by #1, ..."; one
 * used twice the same way, "on edge #7, by #1 and #2").
 */
function edgeWords(e: DefectEdgeUse): string {
  const where = e.on.length ? `on edge ${e.on.map((x) => `#${x}`).join(' or ')}`
    : e.uses.length === 1 ? `inside face #${e.uses[0]![0]}` : 'on no edge its faces share';
  const n = e.uses.reduce((t, [, k]) => t + k, 0);
  const times = (k: number) => (k === 1 ? 'once' : k === 2 ? 'twice' : `${k} times`);
  const by = e.uses.map(([f, k]) => `${times(k)} by #${f}`).join(', ');
  return e.kind === 'misoriented' ? `${where}, by ${e.uses.map(([f]) => `#${f}`).join(' and ')}`
    : `${where}, used ${n} times: ${by}`;
}

/** Each code's message from its data: the one wording every producer gives. */
export const DIAGNOSTIC_MESSAGES: { readonly [C in DiagnosticCode]: (data: DiagnosticData[C]) => string } = {
  'mesh.facesFailed': ({ count, faces }) => `${count} faces failed to mesh`
    + (faces.length ? `: ${namedIds(faces)}` : ''),
  'mesh.openEdges': ({ count }) => `${count} edges along which the meshes of the faces they join don't meet: the mesh `
    + 'is open there',
  'mesh.notManifold': (x) => {
    const edges = x.open + x.misoriented + x.nonManifold;
    const kinds = [[x.open, 'used once'], [x.misoriented, 'used twice the same way'], [x.nonManifold,
      'used more than twice']].filter(([k]) => k).map(([k, w]) => `${k} ${w}`);
    const described = x.edges.slice(0, EDGES_DESCRIBED).map(edgeWords).join('; ')
      + (x.edges.length > EDGES_DESCRIBED ? '; ...' : '');
    const what = [edges ? `${edges} mesh ${edges === 1 ? 'edge' : 'edges'} (${kinds.join(', ')}${described
      ? `: ${described}` : ''})` : '',
    x.vertices ? `${x.vertices} ${x.vertices === 1 ? 'vertex' : 'vertices'} whose triangles aren't one fan` : '']
      .filter((s) => s).join(' and ');
    return `not a closed, oriented manifold over its closed shells: ${what}; faces ${namedIds(x.faces)}`;
  },
  'mesh.causes': ({ causes }) => {
    const by = new Map<string, number[]>();
    for (const c of causes) {
      const k = `${c.status}: ${c.cause ?? 'cause not given'}`;
      by.set(k, [...(by.get(k) ?? []), c.face]);
    }
    return CAUSES_HEAD + [...by].map(([k, ids]) => `${k} ${ids.length} (${ids.map((i) => `#${i}`).join(', ')})`)
      .join('; ');
  },
  'mesh.keptDefects': ({ defects }) => `${KEPT_HEAD}${defects.length} (`
    + `${defects.map((k) => `#${k.entityId} (${k.what})`).join(', ')})`,
  'smlib.retried': ({ retried, improved }) => `${retried} faces meshed badly in their shells, meshed again alone, `
    + `unhealed, healed, with shorter edges or larger (${improved} better so)`,
  'smlib.folded': ({ count }) => `${count} triangles SMLib made twice or folded back on themselves removed`,
};

/** `code`'s message for `data`. */
export function messageOf<C extends DiagnosticCode>(code: C, data: DiagnosticData[C]): string {
  return (DIAGNOSTIC_MESSAGES[code] as (d: DiagnosticData[C]) => string)(data);
}

/** A diagnostic with a code: its message made from its data. */
export type CodedDiagnostic<C extends DiagnosticCode = DiagnosticCode> = { [K in C]: {
  severity: 'error' | 'warning' | 'info';
  message: string;
  code: K;
  data: DiagnosticData[K];
} }[C];

/** A diagnostic of `code` with `data`, its message the code's (the source added by the caller where it has one). */
export function coded<C extends DiagnosticCode>(severity: 'error' | 'warning' | 'info', code: C,
  data: DiagnosticData[C]): CodedDiagnostic<C> {
  return { severity, message: messageOf(code, data), code, data } as CodedDiagnostic<C>;
}

/** Whether `d` has code `code` (its `data` then that code's). */
export function hasCode<C extends DiagnosticCode>(d: { code?: DiagnosticCode }, code: C):
  d is CodedDiagnostic<C> {
  return d.code === code;
}
