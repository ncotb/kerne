// What Details says of a part's mesh (details.ts): where it came from (the file's, or which backends made it, their
// versions on a line of their own: a version names its modules too), what it was made with (its tessParams), the faces
// withheld, the accuracy the file states, what its records measured over its faces (the worst distance and angle off
// the exact surfaces, and how each was found), and whether the part's measures are of the model it was made from; for
// one face, its own row of the records. Millimetres and degrees; ASCII only. A mesh on a grid (16-bit positions) was
// judged before it was put on it, so its distances are said with the grid's worst error added (positionError).

import { CHECK, positionError, type Measures, type Mesh } from '@ncotb/cad-scene';

const num = (n: number) => n.toLocaleString('en-US');
const mm = (x: number) => x.toLocaleString('en-US', { maximumSignificantDigits: 3 });
const deg = (x: number) => x.toLocaleString('en-US', { maximumFractionDigits: 2 });
const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

/** How a record's distance or angle was found, by CHECK's value. */
const HOW: Record<number, string> = { [CHECK.unmeasured]: 'unmeasured', [CHECK.measured]: 'measured',
  [CHECK.bounded]: 'bounded', [CHECK.sampled]: 'sampled', [CHECK.unmeasurable]: 'unmeasurable',
  [CHECK.notApplicable]: 'not applicable' };

/** The order the ways are counted in. */
const ORDER = [CHECK.measured, CHECK.bounded, CHECK.sampled, CHECK.notApplicable, CHECK.unmeasured,
  CHECK.unmeasurable];

/**
 * A part's mesh in lines: `files` its part's file meshes (where the mesh is one of them, which), `measures` its
 * part's.
 */
export function meshLines(mesh: Mesh, files: readonly Mesh[] = [], measures?: Measures): string[] {
  const out: string[] = [];
  const triangles = plural(mesh.indices.length / 3, 'triangle');
  const k = files.indexOf(mesh);
  const p = mesh.tessParams;
  if (k >= 0 || mesh.provenance === 'file') {
    out.push(`Mesh: the file's${files.length > 1 && k >= 0 ? ` (${num(k + 1)} of ${num(files.length)})` : ''}, `
      + triangles);
  } else if (p) {
    const fallback = p.fallbackBackend ? `, ${p.fallbackBackend} the fallback, which made `
      + (mesh.facesFromFallback === 'all' ? 'it all' : mesh.facesFromFallback?.length
        ? plural(mesh.facesFromFallback.length, 'face') : 'none of it') : '';
    out.push(`Mesh: tessellated by ${p.primaryBackend}${fallback}, ${triangles}`);
  } else out.push(`Mesh: ${triangles}`);
  if (p && mesh.provenance !== 'file' && k < 0) {
    out.push(`Versions: ${p.primaryBackend} ${p.primaryBackendVersion}${p.fallbackBackend ? `; ${p.fallbackBackend} `
      + (p.fallbackBackendVersion ?? '') : ''}`.trimEnd());
  }
  if (p) {
    out.push(`Made for ${p.target}: deflection ${mm(p.deflectionLimitMillimeters)} mm, surface angle `
      + `${deg(p.surfaceAngleLimitDegrees)} deg, edge angle ${deg(p.edgeAngleLimitDegrees)} deg, smallest corner `
      + `${deg(p.minTriCornerLimitDegrees)} deg${p.keepFailingFaces ? ', faces in error kept' : ''}`
      + `${p.octNormals ? ', oct16 normals' : ''}${p.positionStep ? `, positions on a ${mm(p.positionStep)} mm grid`
        : ''}`);
  }
  if (mesh.withheldFaces?.length) {
    out.push(`Withheld: ${plural(mesh.withheldFaces.length, 'face')} in error${p ? ` under ${p.target}` : ''}`);
  }
  const stated = mesh.statedAccuracy;
  if (stated && (stated.chordal !== undefined || stated.angular !== undefined)) {
    out.push(`The file states: ${[...(stated.chordal !== undefined ? [`chordal ${mm(stated.chordal)} mm`] : []),
      ...(stated.angular !== undefined ? [`angular ${deg(stated.angular)} deg`] : [])].join(', ')}`);
  }
  const r = mesh.faceTriageRecords;
  if (r && r.entityId.length) {
    out.push(worstLine('Off the surfaces', r.maxSurfaceDeflectionMillimeters, r.deflectionCheck, offBy(mesh)));
    out.push(worstLine('Normals off the surfaces', r.maxSurfaceAngleDeviationDegrees, r.surfaceAngleCheck,
      (x) => `${deg(x)} deg`));
  } else if (r) out.push('Judged: no faces named (the file names none)');
  else if (mesh.provenance) out.push('Not judged');
  if (measures?.sourceBrepHash !== undefined && mesh.sourceBrepHash !== undefined) {
    out.push(measures.sourceBrepHash === mesh.sourceBrepHash ? 'Measures: of the model this mesh is of'
      : 'Measures: of another model than this mesh\'s (healed since, or not yet)');
  }
  return out;
}

/** A distance off the surface as said: the grid's worst error added where the mesh is on one. */
function offBy(mesh: Mesh): (x: number) => string {
  const grid = positionError(mesh.tessParams);
  return grid ? (x) => `${mm(x + grid)} mm, the grid's ${mm(grid)} mm in it` : (x) => `${mm(x)} mm`;
}

/** The worst of a record's values over the faces that have one, and how many faces found it each way. */
function worstLine(what: string, values: Float64Array, checks: Uint8Array, unit: (x: number) => string): string {
  let worst = -Infinity;
  const counts = new Map<number, number>();
  for (let i = 0; i < checks.length; i++) {
    counts.set(checks[i]!, (counts.get(checks[i]!) ?? 0) + 1);
    if (Number.isFinite(values[i]!) && values[i]! > worst) worst = values[i]!;
  }
  const how = ORDER.flatMap((c) => (counts.get(c) ? [`${num(counts.get(c)!)} ${HOW[c]}`] : [])).join(', ');
  return `${what}: ${worst > -Infinity ? `worst ${unit(worst)}` : 'none found'} (${how})`;
}

/** One face's row of its mesh's records, in lines; none where the records have no row for it. */
export function faceRecordLines(mesh: Mesh | undefined, face: number): string[] {
  const r = mesh?.faceTriageRecords;
  if (!r) return [];
  const k = r.entityId.indexOf(face);
  if (k < 0) return [];
  const value = (x: number, check: number, unit: (v: number) => string) =>
    `${Number.isFinite(x) ? unit(x) : 'none'} (${HOW[check] ?? 'unknown'})`;
  return [`Off its surface: ${value(r.maxSurfaceDeflectionMillimeters[k]!, r.deflectionCheck[k]!, offBy(mesh!))}`,
    `Normals off its surface: ${value(r.maxSurfaceAngleDeviationDegrees[k]!,
    r.surfaceAngleCheck[k]!, (x) => `${deg(x)} deg`)}`];
}
