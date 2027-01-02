import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeBlob } from '@ncotb/kerne-pipeline/blobs';
import type { EventBody, WorkEvent } from '@ncotb/kerne-session';
import { ModelWants, roundTrips, SceneStream, Silence, type FromConnection } from '../src/connection.ts';

/**
 * A stream over blobs the test makes, its posts kept as short words: `7:scene`, `7:edges[3]` (a part's edges and
 * their first number), `7:error(code)`, `reload`. `hold`: fetches wait until `release` lets them go, in the order
 * given.
 */
function stream(hold = false) {
  const blobs = new Map<string, Uint8Array>();
  let n = 0;
  const put = (value: unknown) => {
    const hash = `h${++n}`;
    blobs.set(hash, encodeBlob(value));
    return hash;
  };
  const waiting = new Map<string, () => void>();
  const posts: string[] = [], transfers: number[] = [], rans: unknown[] = [];
  const s = new SceneStream(async (hash) => {
    if (hold) await new Promise<void>((r) => waiting.set(hash, r));
    const b = blobs.get(hash);
    if (!b) throw new Error(`no blob ${hash}`);
    return b.slice();
  }, (m: FromConnection, transfer) => {
    transfers.push(transfer.length);
    // (As the page gets it: across threads.)
    if (m.type === 'ran') rans.push(structuredClone(m));
    if (m.type === 'reload') posts.push('reload');
    else if (m.type === 'error') posts.push(`${m.load}:error(${m.code ?? m.message})`);
    else if (m.type === 'edges') posts.push(`${m.load}:edges[${m.positions[0]}]`);
    else if ('load' in m) posts.push(`${m.load}:${m.type}`);
  });
  const event = (ev: EventBody) => s.message({ type: 'event', event: { ...ev, seq: 0 } });
  const said = (work: number, ev: WorkEvent) => event({ type: 'work', work, event: ev });
  const scene = (): WorkEvent => ({ type: 'scene', scene: put({ parts: [], diagnostics: [] }), edgeParts: 0 });
  const edges = (k: number): WorkEvent => ({ type: 'edges', part: 0, positions: put(new Float32Array([k, 0, 0])) });
  const done = (): WorkEvent => ({ type: 'done', diagnostics: put([]) });
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  };
  return { s, posts, transfers, rans, put, event, said, scene, edges, done, blobs, settle,
    release: async (hash: string) => { waiting.get(hash)!(); await settle(); },
    /** An open's whole load, as work 1: importing, the scene, a part's edges, the end. */
    opened: (between = () => {}) => {
      event({ type: 'opened', source: 'f' });
      between();
      event({ type: 'began', work: 1, kind: 'open' });
      said(1, { type: 'importing', progress: { phase: 'parse' } });
      said(1, scene());
      said(1, edges(3));
      said(1, done());
      event({ type: 'ended', work: 1, outcome: 'done' });
    } };
}

test('the connection: a load asked first is told the scene as it comes; asked after, the same from its start',
  async () => {
    const t = stream();
    // (A load asked before the open is the last scene's: told nothing of this one.)
    t.s.load(6);
    t.opened(() => t.s.load(7));
    await t.s.idle();
    const whole = (n: number) => [`${n}:importing`, `${n}:scene`, `${n}:edges[3]`, `${n}:done`];
    assert.deepEqual(t.posts, whole(7));
    // (Only the edges' event carries an array: its one buffer goes with it.)
    assert.deepEqual(t.transfers, [0, 0, 1, 0]);
    t.posts.length = 0;
    t.s.load(8);
    await t.s.idle();
    assert.deepEqual(t.posts, whole(8));
  });

test('the connection: events posted in the order said, whatever order their blobs come in; a newer load ends the '
  + 'last', async () => {
  const t = stream(true);
  t.event({ type: 'opened', source: 'f' });
  t.s.load(1);
  t.event({ type: 'began', work: 1, kind: 'open' });
  const scene = t.scene(), a = t.edges(1), b = t.edges(2);
  t.said(1, scene);
  t.said(1, a);
  t.said(1, b);
  await t.settle();
  await t.release(b.positions as string);
  await t.release(a.positions as string);
  assert.deepEqual(t.posts, []);
  await t.release(scene.scene as string);
  assert.deepEqual(t.posts, ['1:scene', '1:edges[1]', '1:edges[2]']);
  // Another load: the first is told nothing more, the second everything, from the scene.
  const c = t.edges(4);
  t.said(1, c);
  t.s.load(2);
  await t.settle();
  for (const h of [scene.scene, a.positions, b.positions, c.positions]) await t.release(h as string);
  assert.deepEqual(t.posts.slice(3), ['2:scene', '2:edges[1]', '2:edges[2]', '2:edges[4]']);
});

test('the connection: meshing again after a load\'s end asks the page to load again; that load is told the old '
  + 'meshes, then the new, and one end', async () => {
  const t = stream();
  t.opened(() => t.s.load(1));
  await t.s.idle();
  t.posts.length = 0;
  // Edges a detection run found, after the end: told the load that ended, and kept for the next.
  t.event({ type: 'began', work: 2, kind: 'detect' });
  t.said(2, t.edges(5));
  t.event({ type: 'ended', work: 2, outcome: 'done' });
  await t.s.idle();
  assert.deepEqual(t.posts, ['1:edges[5]']);
  t.posts.length = 0;
  t.event({ type: 'began', work: 3, kind: 'mesh' });
  t.said(3, { type: 'slots', slots: [] });
  await t.s.idle();
  assert.deepEqual(t.posts, ['reload']);
  t.posts.length = 0;
  t.s.load(2);
  await t.s.idle();
  // (The first end left out: more meshing began after it.)
  assert.deepEqual(t.posts, ['2:importing', '2:scene', '2:edges[3]', '2:edges[5]', '2:slots']);
  t.said(3, t.edges(6));
  t.said(3, t.done());
  // After its end, only a detection run's edges are its.
  t.event({ type: 'began', work: 4, kind: 'detect' });
  t.said(4, t.edges(9));
  await t.s.idle();
  assert.deepEqual(t.posts.slice(5), ['2:edges[6]', '2:done', '2:edges[9]']);
  // A load asked now: the edges found since, before the one end.
  t.posts.length = 0;
  t.s.load(3);
  await t.s.idle();
  assert.deepEqual(t.posts, ['3:importing', '3:scene', '3:edges[3]', '3:edges[5]', '3:slots', '3:edges[6]',
    '3:edges[9]', '3:done']);
});

test('the connection: meshing begun while a load is still going is told to it, with no load again', async () => {
  const t = stream();
  // (The open's own work, begun before any load is asked: there's no scene to load again.)
  t.event({ type: 'opened', source: 'f' });
  t.event({ type: 'began', work: 1, kind: 'open' });
  t.s.load(1);
  t.said(1, t.scene());
  t.event({ type: 'ended', work: 1, outcome: 'cancelled' });
  t.event({ type: 'began', work: 2, kind: 'mesh' });
  t.said(2, t.edges(1));
  t.said(2, t.done());
  await t.s.idle();
  assert.deepEqual(t.posts, ['1:scene', '1:edges[1]', '1:done']);
});

test('the connection: a failed open or a blob not fetched ends the load with an error, its code where it has one',
  async () => {
    const t = stream();
    t.event({ type: 'opened', source: 'f' });
    t.s.load(1);
    t.event({ type: 'began', work: 1, kind: 'open' });
    t.said(1, { type: 'importing', progress: { phase: 'parse' } });
    t.event({ type: 'ended', work: 1, outcome: 'failed', detail: { error: 'no', code: 'unknownFormat' } });
    t.said(1, t.edges(1));
    await t.s.idle();
    assert.deepEqual(t.posts, ['1:importing', '1:error(unknownFormat)']);
    // (Asked again, the same; a failure with no code says its message.)
    t.s.load(2);
    await t.s.idle();
    assert.deepEqual(t.posts.slice(2), ['2:importing', '2:edges[1]', '2:error(unknownFormat)']);
    t.posts.length = 0;
    // Another open forgets it. A failed export isn't the scene's.
    t.event({ type: 'opened', source: 'g' });
    t.s.load(3);
    t.event({ type: 'began', work: 2, kind: 'open' });
    t.said(2, t.scene());
    t.event({ type: 'began', work: 5, kind: 'export' });
    t.said(5, { type: 'export-progress', done: 1, total: 2 });
    t.event({ type: 'ended', work: 5, outcome: 'failed', detail: { error: 'x' } });
    const lost = t.edges(1);
    t.blobs.delete(lost.positions as string);
    t.said(2, lost);
    t.said(2, t.edges(2));
    await t.s.idle();
    assert.deepEqual(t.posts, ['3:scene', '3:error(fetch)']);
    t.event({ type: 'ended', work: 2, outcome: 'failed' });
    t.s.load(4);
    await t.s.idle();
    assert.equal(t.posts.at(-1), '4:error(fetch)');
  });

test('the connection: a welcome\'s events are the scene so far; another welcome or open ends a load', async () => {
  const t = stream(true);
  const scene = t.scene(), a = t.edges(1), end = t.done();
  const joined: EventBody[] = [{ type: 'opened', source: 'f' }, { type: 'began', work: 0, kind: 'detect' },
    { type: 'work', work: 0, event: scene }, { type: 'work', work: 0, event: a },
    { type: 'ended', work: 0, outcome: 'done' }, { type: 'began', work: 4, kind: 'mesh' }];
  t.s.message({ type: 'welcome', client: 'c', user: 'u', seq: 9, events: joined });
  await t.settle();
  // (Meshing under way as it joined: no load again asked of a page that has yet to load.)
  assert.deepEqual(t.posts, []);
  t.s.load(1);
  await t.settle();
  await t.release(scene.scene as string);
  assert.deepEqual(t.posts, ['1:scene']);
  // Welcomed again while the edges' blob is still coming: the load is told nothing more.
  t.s.message({ type: 'welcome', client: 'c', user: 'u', seq: 12, events: [...joined.slice(0, 5),
    { type: 'work', work: 0, event: end }] });
  await t.release(a.positions as string);
  assert.deepEqual(t.posts, ['1:scene']);
  t.s.load(2);
  await t.settle();
  // An open while its blobs are coming: nothing of the last scene is told.
  t.event({ type: 'opened', source: 'g' });
  for (const h of [scene.scene, a.positions, end.diagnostics]) await t.release(h as string);
  assert.deepEqual(t.posts, ['1:scene']);
});

test('the connection: meshing again that fails ends its load; the next meshing asks for a load again; a welcome '
  + 'with nothing open forgets the scene', async () => {
  const t = stream();
  t.opened(() => t.s.load(1));
  await t.s.idle();
  t.posts.length = 0;
  t.event({ type: 'began', work: 2, kind: 'mesh' });
  t.s.load(2);
  t.event({ type: 'ended', work: 2, outcome: 'failed', detail: { error: 'no' } });
  t.event({ type: 'began', work: 3, kind: 'mesh' });
  await t.s.idle();
  assert.deepEqual(t.posts, ['reload', '2:importing', '2:scene', '2:edges[3]', '2:error(no)', 'reload']);
  t.posts.length = 0;
  t.s.message({ type: 'welcome', client: 'c', user: 'u', seq: 30, events: [] });
  t.s.load(3);
  await t.s.idle();
  assert.deepEqual(t.posts, []);
});

test('the connection: silent once past the limit, till something is heard', () => {
  const s = new Silence(100, 1000);
  assert.equal(s.tick(1100), false);
  assert.equal(s.tick(1101), true);
  // (Said once.)
  assert.equal(s.tick(1500), false);
  assert.equal(s.heard(1600), true);
  assert.equal(s.heard(1650), false);
  // The silence counted from the last thing heard.
  assert.equal(s.tick(1750), false);
  assert.equal(s.tick(1751), true);
});

test('ModelWants: a part\'s model is asked for once per load, by the blob its event named', () => {
  const w = new ModelWants();
  assert.equal(w.want(1, 0), undefined);
  w.named(1, 0, 'aa');
  w.named(1, 2, 'bb');
  w.named(2, 0, 'cc');
  assert.equal(w.want(1, 0), 'aa');
  assert.equal(w.want(1, 0), undefined);
  assert.equal(w.want(1, 2), 'bb');
  assert.equal(w.want(1, 1), undefined);
  assert.equal(w.want(2, 0), 'cc');
  assert.equal(w.want(3, 0), undefined);
  // (The same part and blob under another load: that load's own asking.)
  w.named(3, 0, 'aa');
  assert.equal(w.want(3, 0), 'aa');
  // (Its model made again, another blob: asked again.)
  w.named(1, 0, 'dd');
  assert.equal(w.want(1, 0), 'dd');
  assert.equal(w.want(1, 0), undefined);
  w.clear();
  assert.equal(w.want(1, 2), undefined);
  w.named(1, 2, 'bb');
  assert.equal(w.want(1, 2), 'bb');
});

test('the connection: a detection run\'s edges after a load\'s end are told under that load, no reload asked; a '
  + 'later load is told them before its end', async () => {
  const t = stream();
  t.opened(() => t.s.load(7));
  await t.s.idle();
  t.posts.length = 0;
  t.event({ type: 'began', work: 2, kind: 'detect' });
  t.said(2, t.edges(5));
  t.said(2, t.edges(6));
  t.event({ type: 'ended', work: 2, outcome: 'done' });
  await t.s.idle();
  assert.deepEqual(t.posts, ['7:edges[5]', '7:edges[6]']);
  // (Nothing else said after an end is told: an end said again isn't the load's.)
  t.said(2, t.done());
  await t.s.idle();
  assert.deepEqual(t.posts, ['7:edges[5]', '7:edges[6]']);
  t.posts.length = 0;
  t.s.load(8);
  await t.s.idle();
  assert.deepEqual(t.posts, ['8:importing', '8:scene', '8:edges[3]', '8:edges[5]', '8:edges[6]', '8:done']);
  // (A run that failed, its load ended by an error: told nothing more.)
  const u = stream();
  u.event({ type: 'opened', source: 'f' });
  u.s.load(1);
  u.event({ type: 'began', work: 1, kind: 'open' });
  u.event({ type: 'ended', work: 1, outcome: 'failed', detail: { error: 'no', code: 'x' } });
  await u.s.idle();
  u.event({ type: 'began', work: 2, kind: 'detect' });
  u.said(2, u.edges(9));
  await u.s.idle();
  assert.deepEqual(u.posts, ['1:error(x)']);
  // (Edges of meshing again aren't the ended load's: they're the next one's, which the page is asked for.)
  const w = stream();
  w.opened(() => w.s.load(1));
  await w.s.idle();
  w.posts.length = 0;
  w.event({ type: 'began', work: 2, kind: 'mesh' });
  w.said(2, w.edges(4));
  await w.s.idle();
  assert.deepEqual(w.posts, ['reload']);
});

test('the connection: meshing again followed in place is told that work alone, from its start to its end; with '
  + 'none to follow, an error', async () => {
  const t = stream();
  t.opened(() => t.s.load(1));
  await t.s.idle();
  // (No meshing again yet: the scene's last work is its open.)
  t.s.remesh(2);
  await t.s.idle();
  assert.deepEqual(t.posts.slice(4), ['2:error(noMeshing)']);
  t.posts.length = 0;
  t.event({ type: 'began', work: 2, kind: 'mesh' });
  t.said(2, { type: 'slots', slots: [] });
  await t.s.idle();
  t.posts.length = 0;
  t.s.remesh(3);
  t.said(2, t.edges(6));
  await t.s.idle();
  // (Nothing of the open: not its scene, its edges or its end.)
  assert.deepEqual(t.posts, ['3:slots', '3:edges[6]']);
  t.said(2, t.done());
  t.event({ type: 'ended', work: 2, outcome: 'done' });
  await t.s.idle();
  assert.deepEqual(t.posts, ['3:slots', '3:edges[6]', '3:done']);
  // (Asked once it has ended: the whole of it still.)
  t.posts.length = 0;
  t.s.remesh(4);
  await t.s.idle();
  assert.deepEqual(t.posts, ['4:slots', '4:edges[6]', '4:done']);
  // (A second meshing again: only the later one; a detection run between isn't meshing, its edges not told.)
  t.event({ type: 'began', work: 3, kind: 'detect' });
  t.said(3, t.edges(8));
  t.event({ type: 'began', work: 4, kind: 'mesh' });
  t.said(4, { type: 'slots', slots: [] });
  await t.s.idle();
  // (The page, shown the scene to the last one's end, is asked again.)
  assert.deepEqual(t.posts, ['4:slots', '4:edges[6]', '4:done', '4:edges[8]', 'reload']);
  t.posts.length = 0;
  t.s.remesh(5);
  await t.s.idle();
  assert.deepEqual(t.posts, ['5:slots']);
  // (One that fails ends the run with its error.)
  t.event({ type: 'ended', work: 4, outcome: 'failed', detail: { error: 'no', code: 'x' } });
  await t.s.idle();
  assert.deepEqual(t.posts, ['5:slots', '5:error(x)']);
});

test('ModelWants: a model named by another blob than it was asked by is stale', () => {
  const w = new ModelWants();
  // (Never asked: nothing held, nothing stale.)
  assert.equal(w.named(1, 0, 'aa'), false);
  assert.equal(w.named(1, 0, 'bb'), false);
  assert.equal(w.want(1, 0), 'bb');
  assert.equal(w.named(2, 0, 'bb'), false);
  assert.equal(w.named(2, 1, 'cc'), false);
  assert.equal(w.named(2, 0, 'dd'), true);
  assert.equal(w.want(2, 0), 'dd');
  assert.equal(w.named(3, 0, 'dd'), false);
  w.clear();
  assert.equal(w.named(4, 0, 'ee'), false);
});

test('roundTrips: the least, the middle and the most of the times, in any order', () => {
  assert.equal(roundTrips([]), undefined);
  assert.deepEqual(roundTrips([7]), { n: 1, min: 7, median: 7, max: 7 });
  assert.deepEqual(roundTrips([30, 2, 11]), { n: 3, min: 2, median: 11, max: 30 });
  assert.deepEqual(roundTrips([30, 2, 11, 100]), { n: 4, min: 2, median: 11, max: 100 });
  // (Numbers, not text: 100 is more than 30.)
  assert.deepEqual(roundTrips([100, 30, 9, 4, 5]), { n: 5, min: 4, median: 9, max: 100 });
});

test('the connection: a load told to its end is kept through a welcome where the page says so: a detection run\'s '
  + 'edges, those found before the page said too, are told under it; else it\'s over', async () => {
  const t = stream();
  const scene = t.scene(), a = t.edges(3), end = t.done();
  const joined: EventBody[] = [{ type: 'opened', source: 'f' }, { type: 'began', work: 0, kind: 'detect' },
    { type: 'work', work: 0, event: scene }, { type: 'work', work: 0, event: a },
    { type: 'work', work: 0, event: end }, { type: 'ended', work: 0, outcome: 'done' }];
  const welcome = (events = joined) => t.s.message({ type: 'welcome', client: 'c', user: 'u', seq: 9, events });
  t.opened(() => t.s.load(7));
  await t.s.idle();
  t.posts.length = 0;
  // Welcomed again; edges found before the page has said it keeps its scene, and after: all told under its load.
  welcome();
  t.event({ type: 'began', work: 2, kind: 'detect' });
  t.said(2, t.edges(5));
  // (An end said again meanwhile isn't the kept load's, as it isn't a load's that was never away.)
  t.said(2, t.done());
  await t.s.idle();
  assert.deepEqual(t.posts, []);
  assert.equal(t.s.keep(), true);
  t.said(2, t.edges(6));
  await t.s.idle();
  assert.deepEqual(t.posts, ['7:edges[5]', '7:edges[6]']);
  // (Kept once: there's nothing more to keep until another welcome.)
  assert.equal(t.s.keep(), false);
  // Welcomed twice before the page says: still kept.
  welcome();
  welcome();
  assert.equal(t.s.keep(), true);
  t.posts.length = 0;
  // A page that loads instead: the kept load is over, and what was found meanwhile is the new load's alone.
  welcome();
  t.event({ type: 'began', work: 3, kind: 'detect' });
  t.said(3, t.edges(8));
  t.s.load(9);
  assert.equal(t.s.keep(), false);
  await t.s.idle();
  assert.deepEqual(t.posts, ['9:scene', '9:edges[3]', '9:edges[8]', '9:done']);
  // Another scene opened after the welcome: nothing to keep.
  welcome();
  t.event({ type: 'opened', source: 'g' });
  assert.equal(t.s.keep(), false);
  // A welcome with no scene (nothing open): nothing to keep.
  const u = stream();
  u.opened(() => u.s.load(1));
  await u.s.idle();
  u.s.message({ type: 'welcome', client: 'c', user: 'u', seq: 2, events: [] });
  assert.equal(u.s.keep(), false);
  // A load not yet told its end when the welcome came: not kept, and told nothing more.
  const w = stream();
  w.event({ type: 'opened', source: 'f' });
  w.s.load(1);
  w.event({ type: 'began', work: 1, kind: 'open' });
  w.said(1, w.scene());
  await w.s.idle();
  assert.deepEqual(w.posts, ['1:scene']);
  w.s.message({ type: 'welcome', client: 'c', user: 'u', seq: 3, events: joined });
  assert.equal(w.s.keep(), false);
  w.posts.length = 0;
  w.event({ type: 'began', work: 2, kind: 'detect' });
  w.said(2, w.edges(4));
  await w.s.idle();
  assert.deepEqual(w.posts, []);
  // A load that failed: not kept.
  const x = stream();
  x.event({ type: 'opened', source: 'f' });
  x.s.load(1);
  x.event({ type: 'began', work: 1, kind: 'open' });
  x.event({ type: 'ended', work: 1, outcome: 'failed', detail: { error: 'no', code: 'x' } });
  await x.s.idle();
  x.s.message({ type: 'welcome', client: 'c', user: 'u', seq: 3, events: joined });
  assert.equal(x.s.keep(), false);
});

test('the connection: a run\'s scene takes the last one\'s place with no load again asked; a load is told it alone',
  async () => {
    const t = stream();
    // The first run: nothing to tell until the page loads, then the scene from its start.
    t.event({ type: 'began', work: 1, kind: 'run' });
    t.said(1, t.scene());
    t.said(1, t.edges(3));
    t.s.load(7);
    t.said(1, t.done());
    t.event({ type: 'ended', work: 1, outcome: 'done' });
    await t.settle();
    assert.deepEqual(t.posts.splice(0), ['7:scene', '7:edges[3]', '7:done']);
    // Another run: no load again asked, the load before told nothing of it; a new load is told the new scene alone.
    t.event({ type: 'began', work: 2, kind: 'run' });
    t.said(2, t.scene());
    t.said(2, t.edges(5));
    await t.settle();
    assert.deepEqual(t.posts.splice(0), []);
    t.s.load(8);
    t.said(2, t.done());
    t.event({ type: 'ended', work: 2, outcome: 'done' });
    await t.settle();
    assert.deepEqual(t.posts.splice(0), ['8:scene', '8:edges[5]', '8:done']);
    // A load of a file is the same.
    t.event({ type: 'began', work: 3, kind: 'load' });
    t.s.load(9);
    t.said(3, t.scene());
    t.said(3, t.done());
    t.event({ type: 'ended', work: 3, outcome: 'done' });
    await t.settle();
    assert.deepEqual(t.posts.splice(0), ['9:scene', '9:done']);
  });

test('the connection: a run that ends with no scene said leaves the scene before it, told to the next load',
  async () => {
    const t = stream();
    t.event({ type: 'began', work: 1, kind: 'run' });
    t.said(1, t.scene());
    t.said(1, t.edges(3));
    t.said(1, t.done());
    t.event({ type: 'ended', work: 1, outcome: 'done' });
    // Failed before its scene: the load asked for it is told the failure; the next is told the scene before.
    t.event({ type: 'began', work: 2, kind: 'run' });
    t.s.load(7);
    t.said(2, { type: 'importing', progress: { phase: 'parse' } });
    t.event({ type: 'ended', work: 2, outcome: 'failed', detail: { error: 'no source', code: 'sourceMissing' } });
    await t.settle();
    assert.deepEqual(t.posts.splice(0), ['7:importing', '7:error(sourceMissing)']);
    t.s.load(8);
    await t.settle();
    assert.deepEqual(t.posts.splice(0), ['8:scene', '8:edges[3]', '8:done']);
    // Stopped by the run that takes its place, which is stopped too, its end said after the next began: the scene
    // is still the first's, until a run says one.
    t.event({ type: 'began', work: 3, kind: 'run' });
    t.event({ type: 'began', work: 4, kind: 'run' });
    t.event({ type: 'ended', work: 3, outcome: 'cancelled' });
    t.s.load(9);
    await t.settle();
    assert.deepEqual(t.posts.splice(0), []);
    t.event({ type: 'ended', work: 4, outcome: 'cancelled' });
    t.s.load(10);
    await t.settle();
    assert.deepEqual(t.posts.splice(0), ['10:scene', '10:edges[3]', '10:done']);
    // A run that said its scene and then failed: the new scene is the scene.
    t.event({ type: 'began', work: 5, kind: 'run' });
    t.said(5, t.scene());
    t.said(5, t.edges(6));
    t.event({ type: 'ended', work: 5, outcome: 'failed', detail: { error: 'a part failed' } });
    t.s.load(11);
    await t.settle();
    assert.deepEqual(t.posts.splice(0), ['11:scene', '11:edges[6]', '11:error(a part failed)']);
  });

test('the connection: meshing again is a run where the scene is a run\'s (it said `ran`), a load again where it is '
  + 'an open\'s', async () => {
  const t = stream();
  t.event({ type: 'began', work: 1, kind: 'run' });
  t.said(1, { type: 'ran', outcomes: 'x', names: 'y', notes: 'z' } as unknown as WorkEvent);
  t.said(1, t.scene());
  t.said(1, t.done());
  t.event({ type: 'ended', work: 1, outcome: 'done' });
  t.s.load(7);
  await t.settle();
  t.posts.splice(0);
  t.event({ type: 'began', work: 2, kind: 'mesh' });
  await t.settle();
  assert.deepEqual(t.posts.splice(0), []);
  // An open's scene after it: meshing again asks the page to load again, as it did.
  t.opened();
  t.s.load(8);
  await t.settle();
  t.posts.splice(0);
  t.event({ type: 'began', work: 3, kind: 'mesh' });
  await t.settle();
  assert.deepEqual(t.posts.splice(0), ['reload']);
});

test('the connection: a load still going when a run begins is told nothing of the run; an open ends a run\'s claim '
  + 'on the scene before it', async () => {
  const t = stream();
  t.event({ type: 'began', work: 1, kind: 'run' });
  t.s.load(7);
  t.said(1, t.scene());
  await t.settle();
  t.event({ type: 'began', work: 2, kind: 'run' });
  t.said(2, t.scene());
  t.said(2, t.edges(4));
  await t.settle();
  assert.deepEqual(t.posts.splice(0), ['7:scene']);
  // A run under way, no scene said; then a source opened; then the run's end: the scene is the open's.
  t.event({ type: 'began', work: 3, kind: 'run' });
  t.opened();
  t.event({ type: 'ended', work: 3, outcome: 'cancelled' });
  t.s.load(8);
  await t.settle();
  assert.deepEqual(t.posts.splice(0), ['8:importing', '8:scene', '8:edges[3]', '8:done']);
});

test('the connection: a run\'s names reach the page as their rows, before its scene', async () => {
  const t = stream();
  t.event({ type: 'began', work: 1, kind: 'run' });
  t.said(1, { type: 'ran', outcomes: t.put([]), names: t.put([['a1', 0, 4], ['b2', 3, 9]]), notes: t.put([]) });
  t.said(1, t.scene());
  t.said(1, t.done());
  t.event({ type: 'ended', work: 1, outcome: 'done' });
  t.s.load(3);
  await t.settle();
  assert.deepEqual(t.posts, ['3:ran', '3:scene', '3:done']);
  assert.deepEqual(t.rans, [{ type: 'ran', load: 3, outcomes: [], notes: [],
    names: [['a1', { offset: 0, limit: 4 }], ['b2', { offset: 3, limit: 9 }]] }]);
});
