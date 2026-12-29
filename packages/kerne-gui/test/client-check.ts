// The viewer as a server's client (docs/dev-notes.md), checked in headless Chrome against a real `kerne-cli serve`:
// two pages on one session. Run from the repository's root, after the viewer is built (`npx vite build` in
// packages/kerne-gui): `node packages/kerne-gui/test/client-check.ts`. CLIENT_DIR: the build to serve (by default the
// checkout's, packages/kerne-gui/dist). Prints a line per check and exits 1 if any fails.
//
// A page in a background tab draws nothing new (a load waits for a frame), so each page is brought to the front
// before it's expected to show a scene, and nothing here waits for a frame.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchChrome, type Tab } from '../server/headless.ts';

const repo = path.resolve(import.meta.dirname, '../../..');
const step = path.join(repo, 'test_corpus/third_party/gkv311-opencascade-dataset/step/as1-oc-214-mat.stp');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerne-client-check-'));
fs.mkdirSync(path.join(dir, 'models'));
fs.copyFileSync(step, path.join(dir, 'models', 'as1.stp'));
// (Not a model, which the server doesn't list, and a name in capitals, which Load's narrowing must find.)
fs.writeFileSync(path.join(dir, 'models', 'Notes.TXT'), 'notes');
fs.writeFileSync(path.join(dir, 'models', 'Zeta.STP'), 'not read');
const port = 5197, url = `http://127.0.0.1:${port}/`;
let serverLog = '';
const serve = (...more: string[]) => {
  const s = spawn(process.execPath, [path.join(repo, 'packages/kerne-cli/bin/kerne-cli.ts'), 'serve', '--port',
    String(port), '--root', path.join(dir, 'models'), ...(process.env.CLIENT_DIR ? ['--client',
      process.env.CLIENT_DIR] : []), ...more], { stdio: ['ignore', 'pipe', 'pipe'] });
  s.stdout.on('data', (c) => { serverLog += c; });
  s.stderr.on('data', (c) => { serverLog += c; });
  return s;
};
const server = serve();
let second: ReturnType<typeof serve> | undefined;

let failed = 0;
const expect = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, expected ` +
    JSON.stringify(want)}`);
};

// In the page: the overrides the node model shows, the selection's paths, and a model shown whole.
const OVERRIDES = 'viewer.nodes.overrides()';
const SELECTED = 'ui.selected().map((id) => viewer.nodes.pathOf(id))';
const shows = (name: string) => `!!(globalThis.viewer && viewer.model && viewer.model.name === '${name}'
  && viewer.model.parts && viewer.model.parts.total === 5 && viewer.model.parts.done === 5
  && !document.getElementById('status').classList.contains('busy'))`;
const press = (name: string) => `(() => { const c = ui.controls().find((c) => c.key === '${name}');
  c.getValue().call(c.object); })()`;
/** Waits until the expression is as wanted (JSON), then says so; what it was, if it never is. */
const until = async (tab: Tab, name: string, expression: string, want: unknown) => {
  const w = JSON.stringify(want);
  await tab.waitFor(`JSON.stringify(${expression}) === ${JSON.stringify(w)}`, 30000);
  expect(name, await tab.evaluate(expression), want);
};
const settle = () => new Promise((r) => setTimeout(r, 500));
// The first part in the tree: as1's nut, the first placement of its rod assembly.
const NUT = 'as1/rod-assembly_1/nut_1';
const nutId = `viewer.nodes.find('${NUT}')`;

const chrome = await launchChrome(path.join(dir, 'chrome'));
const consoles: string[] = [];
chrome.events.add((e) => {
  if (e.method === 'Runtime.exceptionThrown') consoles.push(JSON.stringify(e.params).slice(0, 600));
  if (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error') {
    consoles.push(JSON.stringify(e.params.args).slice(0, 600));
  }
});
try {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${url}session.json`)).ok) break;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  const front = (t: Tab) => chrome.send('Page.bringToFront', {}, t.sessionId);
  const a = await chrome.open(url, { width: 1000, height: 700 });
  await chrome.send('Runtime.enable', {}, a.sessionId);
  await until(a, 'a page served by the server is its client, live', `globalThis.ui && ui.remote && ui.remote.state()`,
    'live');
  expect('nothing is open at first', await a.evaluate('!!viewer.model'), false);
  expect('the server\'s roots listed', await a.evaluate('ui.remote.roots()'),
    [{ index: 0, name: 'models', files: [{ path: 'Zeta.STP', size: 8 },
      { path: 'as1.stp', size: fs.statSync(step).size }] }]);
  // One of the server's files opened: shown, its five parts meshed.
  // Load from the server...: its models listed; a click names one in the field, a second loads it.
  const picked = await a.evaluate(`(async () => {
    const load = ui.controls().find((c) => c.key === 'Load Demo or URL...' || c.key === 'Load from the server...');
    void load.getValue().call(load.object);
    let d;
    for (let t = 0; t < 100 && !(d = document.querySelector('dialog[data-key=loadFromServer]')); t++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    const rows = [...d.querySelectorAll('ul.cv-files li')];
    const listed = rows.map((r) => r.firstElementChild.dataset.file);
    const input = d.querySelector('input');
    input.value = 'nothing like it';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const narrowed = rows.filter((r) => !r.hidden).length;
    const shown = (typed) => {
      input.value = typed;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return rows.filter((r) => !r.hidden).map((r) => r.firstElementChild.dataset.file);
    };
    const matched = [shown('AS1'), shown('zeta')];
    const row = rows.find((r) => r.firstElementChild.dataset.file === 'models/as1.stp');
    row.firstElementChild.click();
    const named = input.value;
    row.firstElementChild.click();
    return { listed, narrowed, matched, named };
  })()`);
  expect('Load lists the server\'s models; one is picked by clicks', picked,
    { listed: ['models/Zeta.STP', 'models/as1.stp'], narrowed: 0, matched: [['models/as1.stp'], ['models/Zeta.STP']],
      named: 'models/as1.stp' });
  await until(a, 'a file of the server\'s opened and shown', shows('as1.stp'), true);
  const triangles = await a.evaluate('viewer.stats().triangles') as number;
  expect('it has triangles', triangles > 1000, true);
  // A second page joins: the same scene, no file read by it.
  const b = await chrome.open(url, { width: 1000, height: 700 });
  await chrome.send('Runtime.enable', {}, b.sessionId);
  await until(b, 'a page joining is shown the scene', shows('as1.stp'), true);
  expect('the same triangles', await b.evaluate('viewer.stats().triangles'), triangles);
  expect('both pages are connected', await b.evaluate('ui.remote.connected().length'), 2);
  await until(a, 'the first page is told so', `document.getElementById('status').textContent`, '2 connected');
  // The selection is everyone's, shown when the server says so.
  // A part's B-rep model: not held until something reads it, then fetched, for that page alone.
  const HELD = 'viewer.graph.scene.parts.flatMap((p, i) => viewer.graph.modelOf(i) ? [i] : [])';
  const NUT_PART = `viewer.nodes.nodes[${nutId}].object.userData.part`;
  const face = `(() => { viewer.nodes.setDetail(true); const faces = viewer.nodes.children(${nutId})
    .map((g) => viewer.nodes.children(g)).flat().filter((k) => viewer.nodes.nodes[k].kind === 'face');
    return faces[0]; })()`;
  expect('no part\'s B-rep model is held at first', await a.evaluate(HELD), []);
  expect('a face\'s geometry is unknown without it', await a.evaluate(`viewer.nodes.geometryKind(${face}) ?? null`),
    null);
  await until(a, 'reading it fetches the part\'s model', `typeof viewer.nodes.geometryKind(${face})`, 'string');
  expect('that part\'s alone', await a.evaluate(`JSON.stringify(${HELD}) === JSON.stringify([${NUT_PART}])`), true);
  expect('and not on the other page', await b.evaluate(HELD), []);
  await a.evaluate(`ui.select([${nutId}])`);
  await until(a, 'a selection is shown where it was made', SELECTED, [NUT]);
  await until(b, 'and on the other page', SELECTED, [NUT]);
  // Hide selected is the page's own: the other page's part stays shown; the selection, shared, is cleared for both.
  await a.evaluate('ui.hideSelected()');
  await until(a, 'Hide selected hides on its own page', OVERRIDES, [{ path: NUT, hidden: true }]);
  await until(b, 'and clears the selection for both', SELECTED, []);
  await settle();
  expect('the other page hides nothing', await b.evaluate(OVERRIDES), []);
  // The page's Undo takes back its own hide, and the selection it cleared comes back for both.
  await a.evaluate(press('Undo'));
  await until(a, 'Undo takes back the page\'s own hide', OVERRIDES, []);
  await until(b, 'and brings the selection back for both', SELECTED, [NUT]);
  // Override Appearance... with its Shared box on: hidden for everyone.
  expect('Override Appearance has a Shared box, off', await a.evaluate(`(async () => {
    ui.panel().onContextMenu(${nutId}, 100, 100);
    await new Promise((r) => setTimeout(r, 100));
    [...document.querySelectorAll('.cv-menu button[role=menuitem]')].find((x) => x.dataset.action
      === 'overrideAppearance').click();
    await new Promise((r) => setTimeout(r, 100));
    const d = document.querySelector('dialog[data-key=appearance]'), label = d.querySelector('label.shared');
    const box = label.querySelector('input'), was = [!label.hidden, box.checked];
    box.click();
    const v = d.querySelector('select');
    v.value = 'hide';
    v.dispatchEvent(new Event('change'));
    return was; })()`), [true, false]);
  await until(a, 'a shared hide is shown where it was made', OVERRIDES, [{ path: NUT, hidden: true }]);
  await until(b, 'and on the other page', OVERRIDES, [{ path: NUT, hidden: true }]);
  // The other page shows it again for itself alone.
  await b.evaluate('ui.showAll()');
  await until(b, 'Show all shows a shared hide on its own page', OVERRIDES, [{ path: NUT, hidden: false }]);
  await settle();
  expect('and not on the other', await a.evaluate(OVERRIDES), [{ path: NUT, hidden: true }]);
  // Its Undo is first its own Show all, then the session's hide, for both.
  await b.evaluate(press('Undo'));
  await until(b, 'Undo takes back the page\'s own change first', OVERRIDES, [{ path: NUT, hidden: true }]);
  await settle();
  expect('which leaves the other page as it was', await a.evaluate(OVERRIDES), [{ path: NUT, hidden: true }]);
  await b.evaluate(press('Undo'));
  await until(b, 'then the session\'s', OVERRIDES, []);
  await until(a, 'for both', OVERRIDES, []);
  // A file of the page's own: uploaded, opened for both. The page's own overrides were the last model's: let go
  // (the file dropped is the same one, so its paths are the same).
  await b.evaluate(`ui.setHidden([${nutId}], true)`);
  await until(b, '(a part hidden, the page\'s own)', OVERRIDES, [{ path: NUT, hidden: true }]);
  const b64 = fs.readFileSync(step).toString('base64');
  await b.evaluate(`(() => { const bytes = Uint8Array.from(atob('${b64}'), (c) => c.charCodeAt(0));
    const dt = new DataTransfer(); dt.items.add(new File([bytes], 'dropped.stp'));
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt })); })()`);
  await until(b, 'a dropped file is uploaded and shown', shows('dropped.stp'), true);
  expect('the page\'s own overrides of the model before are let go', await b.evaluate(OVERRIDES), []);
  await front(a);
  await until(a, 'and on the other page', shows('dropped.stp'), true);
  // Undo, the session's: the open, so the first model again for both.
  await a.evaluate(press('Undo'));
  await until(a, 'Undo of an open shows the model before', shows('as1.stp'), true);
  await front(b);
  await until(b, 'on the other page too', shows('as1.stp'), true);
  // Exports are the server's, downloaded: whole, then as the page shows it with a part hidden for itself alone.
  const exportIt = (shown: boolean) => `(async () => {
    const files = [];
    window.showSaveFilePicker = async (o) => { const f = { name: o.suggestedName }; files.push(f);
      return { createWritable: async () => ({ write: async (d) => { f.bytes = new Uint8Array(await d.arrayBuffer()); },
        close: async () => {} }) }; };
    const wait = async (f) => { for (let i = 0; i < 400; i++) { const x = f(); if (x) return x;
      await new Promise((r) => setTimeout(r, 25)); } };
    const exp = ui.controls().find((c) => c.key === 'Export...');
    const done = exp.getValue().call(exp.object);
    const d = await wait(() => document.querySelector('dialog.cv-dialog'));
    const f = d.querySelector('select[data-key=format]');
    f.value = 'glb';
    f.dispatchEvent(new Event('change'));
    const box = d.querySelector('input[data-key=shown]');
    box.checked = ${shown};
    box.dispatchEvent(new Event('change'));
    d.querySelector('button.primary').click();
    await done;
    const b = files[0].bytes;
    const json = JSON.parse(new TextDecoder().decode(b.subarray(20, 20 + new DataView(b.buffer, b.byteOffset)
      .getUint32(12, true))));
    return { name: files[0].name, magic: new TextDecoder().decode(b.subarray(0, 4)), meshes: json.meshes.length,
      nodes: json.nodes.length }; })()`;
  const whole = await b.evaluate(exportIt(false)) as { nodes: number };
  expect('an export is made by the server and saved', { ...whole, nodes: 0 },
    { name: 'as1.glb', magic: 'glTF', meshes: 5, nodes: 0 });
  await b.evaluate(`ui.select([${nutId}])`);
  await until(b, '(the part selected)', SELECTED, [NUT]);
  await b.evaluate('ui.hideSelected()');
  await until(b, '(and hidden, the page\'s own)', OVERRIDES, [{ path: NUT, hidden: true }]);
  const shown = await b.evaluate(exportIt(true)) as { nodes: number };
  expect('exported as shown, the page\'s own hidden part is left out', shown.nodes, whole.nodes - 1);
  // Mesh edge detection is the server's work: asked by one page, its edges shown on both.
  const FOUND = 'viewer.graph.scene.parts.flatMap((p, i) => viewer.graph.hasFoundEdges(i) ? [i] : [])';
  expect('no edges detected at first', [await a.evaluate(FOUND), await b.evaluate(FOUND)], [[], []]);
  const run = await a.evaluate(`ui.detectEdges({ ...viewer.edgeDetection }, false, 'all')
    .then((r) => ({ outcome: r.outcome, parts: r.parts, error: !!r.error }))`);
  expect('a detection run is made by the server', run, { outcome: 'detected', parts: 5, error: false });
  await until(a, 'its edges are shown where it was asked', FOUND, [0, 1, 2, 3, 4]);
  await front(b);
  await until(b, 'and on the other page', FOUND, [0, 1, 2, 3, 4]);
  // Mesh again is the server's work, followed in place: both pages keep their scene's objects and the model held.
  const TRIANGLES = 'viewer.stats().triangles';
  const idle = `!document.getElementById('status').classList.contains('busy')`;
  await front(a);
  await a.evaluate('viewer.graph.kept = 1');
  await b.evaluate('viewer.graph.kept = 1');
  const heldBefore = await a.evaluate(HELD), fine = await a.evaluate(TRIANGLES) as number;
  const first = await a.evaluate('viewer.settings.profile') as string;
  await a.evaluate(`(ui.setMeshing({ profile: viewer.settings.profile === 'coarse' ? 'fine' : 'coarse' }),
    void ui.meshAgain(), 1)`);
  await a.waitFor(`${TRIANGLES} !== ${fine} && ${idle}`, 60000);
  const again = await a.evaluate(TRIANGLES) as number;
  expect('Mesh again meshes with the other profile', again !== fine, true);
  expect('in place where it was asked', await a.evaluate('viewer.graph.kept'), 1);
  expect('told that meshing alone: each part once', await a.evaluate('viewer.model.parts'),
    { total: 5, done: 5, failed: 0 });
  expect('the model it held kept', await a.evaluate(HELD), heldBefore);
  await front(b);
  await until(b, 'the other page has the same meshes', TRIANGLES, again);
  await b.waitFor(idle, 30000);
  expect('in place too', await b.evaluate('viewer.graph.kept'), 1);
  await front(a);
  // cadViewer.idle waits for the server: a command's answer, the work it started, and what the page does about it.
  const SHOWN = `({ triangles: ${TRIANGLES}, idle: ${idle}, quiet: ui.remote.quiet() })`;
  expect('idle after Mesh again: the first profile\'s meshes shown, with no other wait', await a.evaluate(
    `(ui.setMeshing({ profile: '${first}' }), void ui.meshAgain(), cadViewer.idle().then(() => ${SHOWN}))`),
  { triangles: fine, idle: true, quiet: true });
  await front(b);
  expect('idle on the other page, which asked nothing: the same', await b.evaluate(
    `cadViewer.idle().then(() => ${SHOWN})`), { triangles: fine, idle: true, quiet: true });
  await front(a);
  expect('idle after a command that changes nothing', await a.evaluate(
    `(ui.select(ui.selected()), cadViewer.idle().then(() => ${SHOWN}))`),
  { triangles: fine, idle: true, quiet: true });
  expect('the cache, the cap and the workers are the server\'s: not set here', await a.evaluate(
    `['Cache (IndexedDB)', 'Triangle cap', 'Workers'].map((k) => {
      const c = ui.controls().find((c) => c.key === k);
      return c && [c._name, c._disabled]; })`),
  [['Cache (the server\'s)', true], ['Triangle cap', true], ['Workers', true]]);
  // What the network took, for About: the server's round trips and the last scene's telling.
  const net = await a.evaluate('ui.remote.network()') as { roundTrips?: { n: number; min: number; median: number;
    max: number }; scene?: { ms: number; blobs: number; bytes: number } };
  expect('the server\'s round trips are measured', !!net.roundTrips && net.roundTrips.n === 9
    && net.roundTrips.min <= net.roundTrips.median && net.roundTrips.median <= net.roundTrips.max, true);
  // (The meshing again followed: a mesh and its measures for each of the 5 parts at least.)
  expect('and the last scene\'s telling', !!net.scene && net.scene.blobs >= 5 && net.scene.bytes > 10000
    && net.scene.ms > 0, true);
  // Save original...: the open source's file, from the server; one changed on its disk since is said and asked.
  const saveIt = (answer: string) => `(async () => {
    let written;
    window.showSaveFilePicker = async () => ({ createWritable: async () => ({
      write: async (d) => { written = new Uint8Array(await d.arrayBuffer()); }, close: async () => {} }) });
    const open = () => document.querySelector('dialog.cv-dialog[open]');
    const before = open() ? open().dataset.key : null;
    const save = ui.controls().find((c) => c.key === 'Save original...');
    const done = save.getValue().call(save.object);
    let title = null;
    const asked = () => document.querySelector('dialog.cv-dialog[open][data-key=sourceChanged]');
    for (let t = 0; t < ${answer === 'ok' ? 20 : 200} && !asked(); t++) {
      await new Promise((res) => setTimeout(res, 50));
    }
    if (asked()) {
      title = asked().dataset.key;
      asked().querySelector('button[value=${answer}]').click();
    } else if (${answer !== 'ok'}) return { before, open: open() ? open().dataset.key : null };
    await done;
    return { title, written: written ? written.length : null, how: ui.outcomes().at(-1).how };
  })()`;
  const file = path.join(dir, 'models', 'as1.stp'), size = fs.statSync(file).size;
  expect('Save original is offered', await a.evaluate(
    `ui.controls().find((c) => c.key === 'Save original...')._disabled`), false);
  expect('Save original saves the server\'s file', await a.evaluate(saveIt('ok')),
    { title: null, written: size, how: 'saved' });
  fs.appendFileSync(file, '\n');
  await front(a);
  expect('one changed on the server\'s disk is said: not saved', await a.evaluate(saveIt('cancel')),
    { title: 'sourceChanged', written: null, how: 'notSaved' });
  await front(b);
  expect('or saved as it is now', await b.evaluate(saveIt('save')),
    { title: 'sourceChanged', written: size + 1, how: 'saved' });
  // The server stalled a while (stopped, then let go on): both pages wait behind the box, then join again to the
  // same scene, the page's own overrides kept.
  const ownBefore = await b.evaluate(OVERRIDES), shownBefore = await b.evaluate(TRIANGLES);
  server.kill('SIGSTOP');
  await until(a, 'a server that says nothing: the connection is lost', 'ui.remote.state()', 'lost');
  await until(b, '(on both pages)', 'ui.remote.state()', 'lost');
  server.kill('SIGCONT');
  await until(b, 'heard again: joined again', 'ui.remote.state()', 'live');
  await b.waitFor(idle, 30000);
  expect('the box gone', await b.evaluate(`!!document.querySelector('dialog[data-key=connectionLost]')`), false);
  expect('the same scene', await b.evaluate(TRIANGLES), shownBefore);
  expect('the page\'s own overrides kept', await b.evaluate(OVERRIDES), ownBefore);
  await front(a);
  await until(a, 'the other page too', 'ui.remote.state()', 'live');
  await a.waitFor(idle, 30000);
  // A socket made again (the connection's own `again`, as after a missed event): joined again to the scene shown,
  // which stays as it is, its load still told what a detection run finds.
  await front(b);
  const joinsBefore = await b.evaluate('ui.remote.joins()') as number;
  await b.evaluate(`(viewer.graph.kept = 3, viewer.worker.postMessage({ type: 'again' }), 1)`);
  await until(b, 'a socket made again: joined again', 'ui.remote.joins()', joinsBefore + 1);
  await b.evaluate('cadViewer.idle()');
  expect('the scene shown stays: its objects, its meshes, the page\'s own overrides', [await b.evaluate(
    'viewer.graph.kept'), await b.evaluate(TRIANGLES), await b.evaluate(OVERRIDES)], [3, shownBefore, ownBefore]);
  expect('(no edges detected on it since it was meshed again)', await b.evaluate(FOUND), []);
  await front(a);
  await a.evaluate(`ui.detectEdges({ ...viewer.edgeDetection }, false, 'all').then(() => 1)`);
  await front(b);
  await until(b, 'a detection run\'s edges still reach it', FOUND, [0, 1, 2, 3, 4]);
  expect('with its objects kept', await b.evaluate('viewer.graph.kept'), 3);
  expect('no error in either page\'s console', consoles, []);
  // The server gone: both pages say so.
  server.kill();
  await until(a, 'the server stopped: the connection is lost', 'ui.remote.state()', 'lost');
  await until(b, 'on both pages', 'ui.remote.state()', 'lost');
  expect('behind a box', await b.evaluate(`!!document.querySelector('dialog[data-key=connectionLost]')`), true);
  // A server started again that asks for a login: the lost page goes to it.
  if (server.exitCode === null && server.signalCode === null) await new Promise((r) => server.once('exit', r));
  second = serve('--password', 'check');
  await until(b, 'a server back that wants a login: the page goes to its login', 'location.pathname', '/login');
} catch (e) {
  failed++;
  console.log(`FAIL ${(e as Error).stack ?? e}`);
  console.log(`the server said:\n${serverLog}`);
} finally {
  await chrome.close();
  server.kill();
  second?.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : 'all ok');
process.exit(failed ? 1 : 0);
