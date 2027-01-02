# @ncotb/kerne-optree

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

The operation tree (optree): the ordered, grouped operations a scene is made by, its line-oriented text, the rules of what may go where, and its edits. The tree, its text and its edits know no operation type and no scene; the executor runs a tree into a scene, with the structural operation types built in and the others (import) given by its caller. `@ncotb/kerne-optree/text` is the tree, its text and its edits alone (everything but the executor: `Executor`, `graftRunner`, `structuralRunner` and their types; `Names` is here), importing no package, so a client that only edits and prints trees (kerne-session, the viewer's connection worker) bundles no cad-scene; the package's main entry has all of it too.

**API reference:** [@ncotb/kerne-optree](https://ncotb.github.io/kerne/api/modules/_ncotb_kerne-optree.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

<!--typst-begin-exclude-->
Contents:

* [Install](#install)
* [Dependencies](#dependencies)
* [What it is](#what-it-is)
* [The text](#the-text)
* [Names and order](#names-and-order)
* [Edits](#edits)
* [The structural operations](#the-structural-operations)
* [Running a tree](#running-a-tree)
* [License](#license)
<!--typst-end-exclude-->

## Install

```sh
npm install @ncotb/kerne-optree
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

[`@ncotb/cad-scene`](https://www.npmjs.com/package/@ncotb/cad-scene), whose scenes the executor makes and whose editor it edits them with. The tree, its text, its rules of order and its edits use nothing of it.

## What it is

An optree is a tree whose leaves are **operations** and whose inner nodes are **groups**, which only gather them under a name. The operations run in the tree's order: depth first, children in their order. One **rollback bar** may stand anywhere among the nodes; the operations after it, in that order, are not run. A node may be **suppressed**: kept, and not run, a group with everything in it.

Every node has an **id**, a lower-case letter followed by lower-case letters and digits, unique in the tree. Ids made here are `a<n>` for operations and `g<n>` for groups, from one counter the tree holds (`nextId`), so a tree never gives an id twice.

An operation is its type's name, values and `key=value` pairs. This package reads, keeps and writes them without knowing what any type means, so a tree with an operation type a build lacks is still read, edited and written whole.

Beside the tree, the text holds **records**: lines that are not operations and have no id (`appearance`, the appearance overrides; `anchor`, below), kept after the tree as they were read.

## The text

Plain ASCII, one node a line, for reading, for editing by hand and for differences between versions:

```
kerne 1 next=8
import a1 "bracket.step" size=182734 edges=(30 0.001)
group g2 "Left arm"
  instantiate a3 a1.12 t=(0 0 50) name="arm"  # bracket/arm
  -move a4 a3.1 t=(0 10 50) r=(0 0 1 90)
end
rollback
remove a5 a1.60
appearance a1.57 hidden
```

- **The first line** is `kerne`, the format's version (`OPTREE_VERSION`) and `next=`, the number the next id made takes. A version this build doesn't read is a problem and nothing after it is read. Whatever `next` says, the tree read has its `nextId` above every number an id in it ends in.
- **An operation's line** is its type, its id, then its values and pairs. A leading `-` suppresses it.
- **A group** is a `group` line with its id and its name (a string) and an `end` line, the group's nodes between them. Groups nest to `GROUP_DEPTH`.
- **`rollback`** is the bar, at most once.
- **A record** is a line of one of `RECORD_TYPES`, outside every group.
- **A value** is a word, a string or a list. A word is made of letters, digits and `_ . : / + -`: an id, a name of something made (`a1.57`), a number, a keyword. A string is in double quotes, with `\"`, `\\`, `\n`, `\t` and `\uXXXX` (a UTF-16 unit) escaped; anything outside printable ASCII is written escaped. A list is values in brackets, separated by spaces, nesting to 16.
- **A pair** is a key (a letter, then letters, digits and hyphens), `=` and a value, with no space around the `=`. A key is given once a line.
- **A comment** is `#` where a value could start, to the line's end. Blank lines, indentation and comments mean nothing and are not kept.

`parseOptree(text)` gives the tree and the text's problems, each a code and data (`ProblemData`); the tree is the text's only where there are none. `printOptree(optree, options)` writes the one canonical text: two spaces a level, numbers as the shortest digits that read back the same (`num`), each operation's pairs in the order `options.order` gives for its type with the others after as they stand, and, where `options.comment` gives one, a comment ending an operation's line (the tree paths of what it names, for readers). Reading a canonical text and printing it gives the same bytes.

## Names and order

What an operation makes is named `<id>.<number>`, the operation's id and a number from 1 (`refOf`, `printRef`). A word of that form anywhere in an operation's values names something of that operation's making; a string never does. So what an operation **needs** (`needs`) is read from its line alone, whatever its type.

- `leaves(nodes)` lists the operations in the order they run, each with whether it runs (above the bar, and neither it nor a group around it suppressed).
- `unmet(optree)` lists the operations that run and name something of an operation that is missing, not run, or after them. Such an operation fails when run; the tree is still a tree.
- `orderProblem(optree, placed)` judges operations just put somewhere: each must stand after every operation that makes what it names and before every one that names what it makes.

**Anchors.** An `anchor` record keeps, for a name something refers to, the evidence its maker knew it by, so a tree whose makers have no earlier result at hand (a text loaded without its binary) can give the names back: `anchor a1.57 key=value ...` for a node, `anchor (a1.3 a1.57) at="faces/face#12" key=value ...` for something below a part (`at`, within the part the path of names reaches). The pairs other than `at` are the maker's type's to say. A malformed one is `optree.badAnchor` (`fault`: `name`, its value not a name or a list of names; `at`, `at` not a string, missing after a list, or given after one name). `anchorsOf(optree)` reads them (`Anchor`), `anchorOf` and `anchorRecord` one each way, `anchorMaker` the operation one is handed to (the maker of its last name), and `withAnchors(optree, anchors)` puts the given ones in place of the tree's, after the other records, once each and sorted by their text, so a save writes the same text for the same anchors.

## Edits

Each edit makes another tree, sharing what it doesn't change, or gives a problem saying why not; the tree given is never changed. A place (`Place`) is a group's id, or none for the top level, and an index among its children.

| Edit | What |
|---|---|
| `insert(optree, nodes, at)` | nodes put at a place; refused (`optree.needs`, `optree.neededBy`) where an operation among them would stand on the wrong side of one it needs or that needs it |
| `move(optree, id, at)` | a node moved, a group with what it holds, the place counted with the node taken out; refused as `insert` is, and where a group would go into itself |
| `remove(optree, id)` | a node taken out, with the records naming what its operations made; never refused for what needs it (those operations fail when run) |
| `change(optree, operation)` | an operation replaced by another of its id |
| `refer(optree, from, to)` | every word in an operation's values (lists included) that is the name `from` written `to`, the one edit a repair is; whole names only, never strings or records (a host rewrites its own keys); refused where either isn't a name (`optree.notName`) or an operation rewritten would stand before the one making `to` (`optree.needs`); the tree itself where nothing names `from` or `from` is `to` |
| `suppress(optree, id, suppressed)`, `renameGroup(optree, id, name)` | |
| `moveBar(optree, at?)` | the bar moved, or taken away (everything runs) |
| `group(optree, ids, name)`, `ungroup(optree, id)` | neighbours under one parent gathered into a new group; a group replaced by what it held (suppressed where it was) |
| `fresh(optree, kind)` | an id the tree hasn't had |
| `copies(optree, nodes)` | copies under fresh ids for a paste: a name of something another copy makes follows the copy, a name of anything else is kept |

The bar is never carried by a move, a removal or a copy: where it stood inside a group that leaves, it stays at the place the group left.

## The structural operations

The operation types that change a scene's structure, as typed parameters (`OperationParams`): `decode(operation)` reads an operation's values as its type's parameters, or gives `optree.badOperation` with the value that is wrong and how; `encode(id, type, params)` writes them back, defaults left out; `keyOrder` is their key order for `printOptree`. A type that is not one of these (`import`, or one a build lacks) decodes as `undefined`. What each does to a scene is the executor's.

| Line | What |
|---|---|
| `component a1 "name"` | an empty component placed nowhere, `a1.1` |
| `instantiate a2 <definition> [under=<component>] [t=(x y z)] [r=(ax ay az degrees)] [name="..."]` | a component or part placed: the occurrence or part reference is `a2.1` |
| `rename a3 <node> "name"` | |
| `remove a4 <node>` | a placement alone; a definition with every placement of it |
| `reparent a5 <placement> [under=<component>] [t=...] [r=...]` | a placement moved under another component, with its placement there |
| `move a6 <placement> [t=...] [r=...]` | a placement's whole transform, not a difference |
| `stretch a7 <part> mirror=x\|y\|z \| scale=<s> \| scale=(sx sy sz) \| m=(9 numbers) [to=(<part reference> ...)]` | a copy of a part with the stretch baked in, `a7.1`; the part references named place the copy from then on |
| `retarget a8 <placement> <definition>` | a placement pointed at another definition |

`under` left out is the scene's root. A placement (`Placement`) is a translation `t` in millimetres and a rotation `r` about an axis through the origin, by the right hand, in degrees; either left out is none. `matrixOf` gives its 4 by 4 matrix (column-major; exact at multiples of 90 degrees) and `placementOf` a rigid matrix's placement, the angle from 0 to 180 and the numbers rounded to 12 digits where that writes the same matrix. `stretchMatrix` gives a stretch's 3 by 3.

## Running a tree

An `Executor` runs a tree into a scene: `run(optree)` gives the scene, the names of what was made, and every operation's outcome. Operations replay over the scene's structure through cad-scene's editor, in the tree's order, those that run only (above the bar, not suppressed); geometry is shared, never copied.

**Names.** Each scene node an operation made has a stable name, `<operation id>.<number>`: the one node a `component`, `instantiate` or `stretch` makes is number 1, and a grafted fragment's nodes have the ids they had in the fragment. `Names` is the table between names and the scene's node ids (`sceneId(ref)`, `refOf(sceneId)`), a range per operation.

**Outcomes.** An `Outcome` says whether an operation `ran`, `failed`, or was left out (`suppressed`, `rolledBack`), with its problem where it failed and what it said while running. A failed operation changes nothing, and the operations after it run on; one of them that names what the failed one would have made fails in its turn. Its `references` list each name its values hold, once, in order, as it stood before the operation ran: `resolved` (with the `tier` its maker's run matched it by, where the maker reports one), or why it is nothing (`Unresolved`, below), so a host lists them without running anything again; none for an operation left out. A runner that numbers what it makes against an earlier run's numbers reports how (`ledger`, a `LedgerReport`, in typed arrays since it grows with an assembly and goes into a blob each run: the numbers carried by tier, and the earlier numbers nothing took, each one's candidates (the numbers made now it tied with) by index into one array); the report is kept in its outcome, and a lost name's reference takes those `candidates`. An import made again from other bytes also says what became of the details below its parts that keys hold (`details`, a `DetailReport` per part with one lost: the details lost, each one's candidates by index into one array, the faces its overlap tier couldn't try, whether its budget ended it, `failed` where its matching failed).

| Problem | When |
|---|---|
| `optree.badOperation` | its values are not its type's |
| `optree.unknownType` | no runner for its type |
| `optree.unresolved` | it names something that is nothing now; `why`: `lost` (its maker ran and gave that number, and nothing has it now), `removed` (an operation since removed it, or the definition or component it went with: `by`), `waiting` (its maker is in the tree and didn't run: suppressed, below the bar, failed), `never` (its maker ran and never gave that number, or runs only later), `absent` (no operation of the tree has its maker's id: the repair is putting it back) |
| `optree.notPartRef` | a stretch is to switch something that is not a part's placement |
| `optree.notReady` | a runner's own: the work it needs done before a run is not done (`why`: `notImported`, `noSource`, `failed`) |
| `optree.refused` | the scene's editor refused the edit: `edit` holds the editor's problem (its code and data) |

**Runners.** The structural types run as the table above says. Other types run by the runners the executor is given (`runners`, by type): a `Runner` takes the operation and a `RunContext` (the editor, `sceneId` and `under` to resolve names, `made` and `graft` to record what it makes, `remove` to remove a node so later names of what went with it resolve as `removed`, `anchors` the text's anchors for what it makes) and returns a problem or nothing. A runner may keep a costly result for its operation's later runs (`keep`, `kept`), with what it was made from to check: a stretch keeps its copy, and uses it again while the part's geometry and the stretch are the same. `graftRunner(of)` is the runner of an import whose result is at hand: `of(operation)` gives the fragment (a scene of its own, left as it is), the component it goes under, its placement and its ledger report, if any.

**Checkpoints.** The executor keeps copies of the scene's structure (cad-scene's `copyStructure`) as it runs: after each operation of a costly type (`heavy`: `import` and `stretch` unless given), after every `checkpointEvery` operations (32), and at the end; at most `maxCheckpoints` (16), the one closest to its neighbours dropped beyond that. The next run starts from the last checkpoint whose operations, by id and line, are still the first ones that run: so moving the bar, or changing or suppressing a late operation, replays only what follows that checkpoint (`replayed` counts it). `drop(operation)` forgets the checkpoints at and after an operation, for when what its runner gives has changed behind the same line.

The scene a run returns is the executor's until its next run: read it, and copy it before changing it.

## License


AGPL-3.0-only. See [LICENSE](https://github.com/ncotb/kerne/blob/main/LICENSE).
