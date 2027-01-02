// The viewer's entry point. See README.md and docs/dev-notes.md.

import './dispose-symbols.ts';
import { buildAutomation } from './automation.ts';
import { showBenchResults } from './bench.ts';
import { clearCacheForBuild } from './tessellation.ts';
import { buildUi } from './ui.ts';
import { VERSION } from './version.ts';
import { Viewer } from './viewer.ts';

// ?deterministic: one pixel per CSS pixel whatever the screen, so screenshots compare across machines.
const deterministic = new URLSearchParams(location.search).has('deterministic');
const viewer = new Viewer(document.getElementById('view')!, deterministic ? { pixelRatio: 1 } : {});
viewer.gnomonBox = document.getElementById('gnomon') ?? undefined;
// A new build: the mesh cache emptied before anything is meshed (tessellation.ts's clearCacheForBuild).
let storage: Storage | undefined;
try {
  storage = localStorage;
} catch { /* none: emptied each time */ }
viewer.waitBeforeMeshing(clearCacheForBuild(VERSION, storage));
// Served by kerne-cli serve, which marks the page so: a client of the server's session, its connection (a worker) in
// the model worker's place. ?pipeline=1, working alone: a client of a server of its own in a worker
// (local-server-worker.ts), its scenes made by kerne-pipeline as a server's are.
const served = !!document.querySelector('meta[name="kerne-session"]');
const alone = !served && new URLSearchParams(location.search).get('pipeline') === '1';
const client = served ? new Worker(new URL('./connection-worker.ts', import.meta.url), { type: 'module' })
  : alone ? new Worker(new URL('./local-server-worker.ts', import.meta.url), { type: 'module' }) : undefined;
if (client) viewer.remote = client;
const ui = buildUi(viewer, document.getElementById('status')!, document.getElementById('tree')!,
  document.getElementById('details')!, client, alone);
// ?controls=0: the controls hidden (kerne-gui shot, which renders the view alone: nothing then covers it, so fits
// centre in the whole view rather than beside the controls).
if (new URLSearchParams(location.search).get('controls') === '0') ui.gui.hide();
// The automation interface (automation.ts); viewer and ui for the browser check and the console.
const cadViewer = buildAutomation(viewer, ui, location);
Object.assign(globalThis, { viewer, ui, cadViewer });
// ?bench: once the model's loaded, the rendering benchmark (bench.ts), its results shown (a phone's too); ?bench=<n>
// in n rounds (a whole number from 1; else its default).
const benchRounds = new URLSearchParams(location.search).get('bench');
if (benchRounds !== null) {
  const n = Number(benchRounds);
  void (async () => {
    await cadViewer.ready;
    await cadViewer.idle();
    await showBenchResults(await cadViewer.bench(Number.isInteger(n) && n >= 1 ? { rounds: n } : {}));
  })();
}
