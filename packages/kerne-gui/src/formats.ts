// Which importer a file goes to, by its extension; each importer gives the scene in millimetres, Z up
// (each importer's README).

export type Format = 'step' | 'gltf' | 'glb' | '3mf';

export const EXTENSIONS: Record<string, Format> = {
  '.stp': 'step', '.step': 'step', '.p21': 'step', '.stpz': 'step', '.glb': 'glb', '.gltf': 'gltf', '.3mf': '3mf',
};

/** The format a file name's extension says, or undefined. */
export function formatOf(name: string): Format | undefined {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? undefined : EXTENSIONS[name.slice(dot).toLowerCase()];
}

