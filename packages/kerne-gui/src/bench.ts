// The rendering benchmark (About's "rendering benchmark", `?bench`, `cadViewer.bench()`): what a frame of the model
// shown costs, as it's shown and with each of rendering's costly parts taken away or added: the defaults (the
// device's) with no opacity overrides; without ambient occlusion, SMAA or edges, with the other edge lines, AO at its
// fastest quality, and with none of AO, SMAA and edges; every part at alpha 0.3, sorted and depth-peeled at 1 to 8
// layers; half the parts at alpha 0.3, sorted and peeled (at the default maximum). Each case's frame drawn and waited
// for 30 times (Viewer.timeFrames) once it's settled (the peel's layers take a few frames). After, the render settings
// and the opacity overrides as they were.

import { showDialog } from './dialog.ts';
import type { NodeModel } from './model.ts';
import { DEFAULT_RENDER, renderFor, type RenderSettings } from './style.ts';
import type { Viewer } from './viewer.ts';

/** One case: its median and 90th percentile frame in ms, and the layers peeled (0: not peeling). */
export interface BenchRow {
  case: string;
  maxLayers?: number;
  peeled: number;
  median: number;
  p90: number;
}

export interface BenchResult {
  model: string;
  gpu: string;
  /** The drawing buffer, device pixels. */
  buffer: [number, number];
  device: string;
  parts: number;
  triangles: number;
  userAgent: string;
  rows: BenchRow[];
}

/** One case: its name, its settings over the defaults, its opacity (none: the model's as it is). */
interface Case {
  name: string;
  render?: Partial<RenderSettings>;
  /** 'shown': the settings and overrides as they are; else every part, or every other, at alpha 0.3; or none. */
  clear?: 'shown' | 'all' | 'half' | 'none';
}

/** The cases (the file's comment), for a device whose defaults are `base`. */
function cases(base: RenderSettings): Case[] {
  const other = base.edgeStyle === 'fat' ? 'thin' : 'fat';
  return [
    { name: 'as shown', clear: 'shown' },
    { name: 'defaults', clear: 'none' },
    { name: 'no ambient occlusion', render: { ao: false }, clear: 'none' },
    { name: 'no SMAA', render: { smaa: false }, clear: 'none' },
    { name: 'no edges', render: { edges: false }, clear: 'none' },
    { name: `${other} edges`, render: { edgeStyle: other }, clear: 'none' },
    { name: 'AO quality Performance', render: { aoQuality: 'Performance' }, clear: 'none' },
    { name: 'AO by GTAO', render: { aoMethod: 'gtao' }, clear: 'none' },
    { name: 'no AO, SMAA or edges', render: { ao: false, smaa: false, edges: false }, clear: 'none' },
    { name: 'all alpha=0.3, sorted', render: { peel: false }, clear: 'all' },
    ...[1, 2, 3, 4, 5, 6, 7, 8].map((k): Case => ({ name: 'all alpha=0.3, peeled',
      render: { peel: true, peelLayers: k }, clear: 'all' })),
    { name: 'half alpha=0.3, sorted', render: { peel: false }, clear: 'half' },
    { name: 'half alpha=0.3, peeled', render: { peel: true }, clear: 'half' },
  ];
}

/** Every case on the model shown; `progress` told before each (the cases done, of how many, the next's name). */
export async function bench(viewer: Viewer, model: NodeModel, progress: (done: number, of: number, next: string) =>
void = () => {}, frames = 30): Promise<BenchResult> {
  const shown = { ...viewer.render }, overrides = model.overrides();
  const base: RenderSettings = { ...DEFAULT_RENDER, ...renderFor(viewer.device) };
  const parts = model.nodes.filter((n) => n.kind === 'part').map((n) => n.id);
  // (Drawn until the viewer's idle a while: the peel's layers settle over a few frames and its queries' answers.)
  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      viewer.redraw();
      await viewer.frames.whenIdle();
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  let clear: Case['clear'] = 'shown';
  const setClear = (c: NonNullable<Case['clear']>) => {
    if (c === clear) return;
    clear = c;
    model.setOverrides(c === 'shown' ? overrides : [], ['opacity']);
    if (c !== 'shown' && c !== 'none') model.setOpacity(c === 'all' ? parts : parts.filter((_, i) => i % 2 === 0), 0.3);
    viewer.appearanceChanged();
  };
  const rows: BenchRow[] = [];
  const list = cases(base);
  try {
    for (const [i, c] of list.entries()) {
      progress(i, list.length, c.name);
      setClear(c.clear ?? 'none');
      const render = c.clear === 'shown' ? shown : { ...base, ...c.render };
      viewer.setRender(render);
      await settle();
      rows.push({ case: c.name, ...(render.peel && c.render?.peel ? { maxLayers: render.peelLayers } : {}),
        ...viewer.timeFrames(frames) });
    }
  } finally {
    setClear('shown');
    viewer.setRender(shown);
  }
  const gl = viewer.renderer.getContext();
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  let triangles = 0;
  viewer.display.traverse((o) => {
    const g = (o as { isMesh?: boolean; geometry?: { index: { count: number } | null } });
    if (g.isMesh && g.geometry?.index) triangles += g.geometry.index.count / 3;
  });
  const round = (x: number) => Math.round(x * 100) / 100;
  return { model: viewer.model?.name ?? '', gpu: String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL :
    gl.RENDERER)), buffer: [gl.drawingBufferWidth, gl.drawingBufferHeight], device: viewer.device,
  parts: parts.length, triangles, userAgent: navigator.userAgent,
  rows: rows.map((r) => ({ ...r, median: round(r.median), p90: round(r.p90) })) };
}

/** The results in a dialog: a table, and the whole as JSON to copy. */
export async function showBenchResults(r: BenchResult): Promise<void> {
  const json = JSON.stringify(r);
  await showDialog({ key: 'bench', title: 'Rendering benchmark', body: [
    `${r.model}: ${r.parts.toLocaleString()} parts, ${r.triangles.toLocaleString()} triangles, drawn at ` +
      `${r.buffer.join(' x ')} device pixels on ${r.gpu} (${r.device}). Each case's frame drawn 30 times, waited ` +
      'for: the median and the slowest tenth\'s start, in ms (the viewer draws at most 30 frames a second, 33 ms).',
    [['Case', 'Layers', 'Median', '90% ms'], ...r.rows.map((x) => [x.case, x.maxLayers ? `${x.peeled} of ${x.maxLayers}`
      : x.peeled ? String(x.peeled) : '', String(x.median), String(x.p90)])]],
  input: { label: 'Results (JSON)', value: json, lines: 4, noFocus: true },
  buttons: [{ label: 'Copy', value: 'copy', action: (b) => {
    void navigator.clipboard?.writeText(json).then(() => { b.textContent = 'Copied'; }, () => {});
  } }, { label: 'Close', value: 'close', primary: true }] });
}
