# @ncotb/kerne-session

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

A shared CAD session without I/O: the state every client holds, the commands that change it, the events all clients apply in one order, undo and redo, and what a joining client is sent.

**API reference:** [@ncotb/kerne-session](https://ncotb.github.io/kerne/api/modules/_ncotb_kerne-session.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

<!--typst-begin-exclude-->
Contents:

* [Install](#install)
* [Dependencies](#dependencies)
* [What it is](#what-it-is)
* [Usage](#usage)
* [Rules](#rules)
* [License](#license)
<!--typst-end-exclude-->

## Install

```sh
npm install @ncotb/kerne-session
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

None.

## What it is

A session is one scene shared by any number of clients: a source that is open, meshing and healing settings, appearance overrides by tree path, a selection, mesh edge detection's values, the work under way and what it has made so far, and who is connected. One side holds a `Session` (a server, or a page working alone); each client holds a `Replica`.

- A client sends a **command**: what its user asked for. The session checks it and either refuses it (a code and data) or applies it.
- What it changed comes back as **events**, each with the next number. The host sends them to every client, the sender included, and each applies them in order with `applyEvent`, the same function the session itself applies them with. So every client goes through the same states.
- Beside the events, a command gives **effects**: work for the host to start (open a source, mesh, detect edges, export) or stop. The session does none of it. What the work says is reported back (`report`, `end`) and becomes events in the same order.
- Everything is JSON. Large data (a mesh, a model) is named in a work event by its hash and fetched some other way.

## Usage

```ts
import { isRefusal, Replica, Session } from '@ncotb/kerne-session';

const session = new Session();

// A client connects: the others are told, and it is sent the events that make the state as it is.
const joined = session.join({ client: 'tab-1', user: 'ann' });
if (isRefusal(joined)) throw new Error(joined.message);
const replica = new Replica();
replica.join(joined.joiner);

// Its command: events for every client, effects for the host.
const result = session.command('tab-1', { type: 'open', source: { path: 'bracket.step' } });
if (isRefusal(result)) {
  console.log(result.code, result.data);
} else {
  for (const event of result.events) replica.apply(event);
  for (const effect of result.effects) {
    if ('start' in effect) {
      // ... the host's pipeline runs, and says what it makes:
      for (const event of session.report(effect.start, { type: 'mesh', part: 0, hash: 'ab12' })) replica.apply(event);
      for (const event of session.end(effect.start, 'done')) replica.apply(event);
    }
  }
}
```

`Replica.apply` answers `gap` for an event that isn't the next and `diverged` where the event carries a digest that the replica's state doesn't have: after either, the client joins again.

## Rules

- **Commands that change nothing give no event:** an override set to what it is, a path selected that is selected.
- **Nothing open:** overrides, selections, meshing, detection runs and exports are refused (`session.nothingOpen`): paths are a scene's. Settings and detection's values can be set.
- **What a host must keep:** `sources()` gives every source the session can still open, the one open and each an undo or a redo would open again; a host that holds a source's files itself (an upload) may drop those none of them names.
- **A host's own refusals:** `checkOpen` in the options lets the host refuse a source (a path outside its roots) with a code of its own; `isRefused` tells any refusal from a command's events.
- **Work:** one at a time. Opening a source, or meshing again, takes the place of an open, a meshing or a detection under way (which ends `cancelled`). Nothing takes the place of an export: commands that would are refused (`session.busy`) until it ends or is cancelled. A detection run and an export are refused while other work is under way.
- **What stopped work says afterwards counts for nothing:** `report` and `end` for work that isn't the one under way give no event.
- **Undo and redo** are commands, and what they do goes out as ordinary events (marked `undone`), so clients have no undo logic. The state says what the next undo and redo would do (`stacks`: each one's kind of change, and the number of the event that last made or undid it, which a client with changes of its own compares with theirs to find the newest). One stack for the session: an undo takes back the last undoable change, whoever made it. Undoable: opening a source, settings, overrides, detection's values. Not undoable: the selection, except that a command that changed overrides and replaced the selection with them (Hide selected) has both taken back together. A host that can't open the last source again turns that off (`undoOpen: false`): an open then empties both stacks. A host with no empty state to go back to keeps the first open from being undone (`undoFirstOpen: false`): it empties both stacks, and later opens are undone. Undoing an open opens the source that was open before, with the overrides and selection it had; the scene's own first overrides (a file's hidden parts) then don't replace them.
- **Joining:** `Session.join` gives the events that build the current state, not the history: their count grows with the scene (a few per part), not with the session's age. The work's events kept for it are the scene, each part's latest `mesh` or `held`, `files` and `edges`, the parts still `healing`, and `done`; any other type passes through to the clients connected and is not kept.
- **The digest** (16 hex digits) goes on every 64th event by default. It tells two states apart; it is not for security. `sceneDigest` is the same over the scene alone (the source and what the work said of it), undefined while work is under way: a client joining again uses it to tell whether the scene it shows is still the session's.

## License

AGPL-3.0-only. See [LICENSE](https://github.com/ncotb/kerne/blob/main/LICENSE).
