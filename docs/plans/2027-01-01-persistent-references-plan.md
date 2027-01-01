# Plan: references that survive reruns, reimports and loads

Written 2027-01-01 on optree. The optree's operations, appearance overrides and selections name scene nodes (`a1.57`) and, below a part, faces and edges (`faces/face#12`). Those names must keep meaning the same things when an operation runs again with other inputs, when an import's source file is replaced by a revision, and when a file is loaded without its binary. This is the persistent naming problem of history-based CAD. This note surveys the literature and other systems (beyond the appendix of [`2026-12-10-persistent-ids-plan.md`](2026-12-10-persistent-ids-plan.md), which covers the open-source systems' face naming), then proposes one design for all three cases: keep ids where identity is known, remap automatically where the evidence is strong, and give the rest to the user to fix. It replaces that plan's scope caveat that a file imported again is not matched to its earlier import.

## Where we are

- **Names are given once and kept:** a node's name is its operation's id and a number within it; a number is never given twice. This part is sound and stays.
- **An import made again** carries its earlier numbers to matching nodes (`carryIds`, kerne-pipeline's `fragment.ts`): first by kind and the source's entity id (a STEP `#n`), then by path. Two defects:
  - **A wrong match, unsaid:** STEP's `#n` are renumbered on every export, so against a revised file an equal number can be an unrelated node. That tier is sound only for the same source bytes under other options.
  - **Duplicates by order:** where several nodes share a path, earlier numbers are dealt in file order, which a revision can change.
- **Faces and edges are not carried at all:** their ids are the source's (`#n`), so every reference below a part breaks, or lands elsewhere, on a revised file.
- **Nothing says how a reference was resolved,** and nothing can be repaired but by editing the text.
- **A load without the binary** numbers a once-revised import afresh (the decision this note grew from).

## Survey

Sources are given where a claim rests on one; "(unverified)" marks what rests on a single secondary source.

### The literature

- **Naming with history** (Kripac 1995/1997; Capoyleas, Chen and Hoffmann 1996; Chen and Hoffmann 1995; Wu et al. 2001; Mun and Han 2005; Agbodan, Marcheix, Pierra and Thabaud 2003; Marcheix 2006; Cheon et al. 2012): a name is the making feature and a role, edges and vertices named by their faces, a split's pieces told apart by neighbours, geometry the last resort. Their stated limits agree: names from topology are ambiguous exactly at splits, merges and repeats (a pattern, gear teeth); which piece "is" the old face depends on the designer's intent, and people disagree. Agbodan et al. propose a default matching the user may override, and matches of several old entities to one new.
- **Names from the operation's own rule** (Cardot, Marcheix, Skapin et al. 2017-2019; Gaide et al. 2023-2024, abstracts only): each entity's origin follows from the operation's formal rule; history is kept only for entities something refers to; adding, removing and moving operations in the history is handled as well as parameter edits.
- **Matching two versions with no history** (Jones, Noeckel, Kodnongbua, Baran and Schulz, "B-rep Matching for Collaborating Across CAD Systems", ACM TOG 2023, [arXiv 2306.03169](https://arxiv.org/abs/2306.03169)): the reimport problem itself. Exact geometric coincidence gives a small, safe seed (16 to 35% of entities); a learned matcher growing from it labels about 90% of faces rightly on real revisions with about 2% wrong. Their deterministic baselines: coincidence; overlap on the same underlying surface; adjacency propagated from matched neighbours, which cannot tell repeats apart. Their principles: a wrong match costs more than a missed one, since it is harder to find; correspondences are often ambiguous; one match given by the user should settle its ambiguous neighbours.
- **Tree differencing** (Chawathe et al. 1996; Cobena, Abiteboul and Marian 2002, XyDiff; Falleri et al. 2014, GumTree): match unchanged subtrees by a content hash, heaviest first; then containers by the share of their descendants already matched; candidates with several equal partners set aside and settled last by their parents, or left. Near linear, deterministic, moves supported, keys used where the data has them.
- **Repair interfaces:** no controlled study found. Camba, Contero and Company 2016 (CAD 74) found that rebuild errors guide people to what needs fixing, while a model that rebuilt without error and was wrong gave "a false sense of security".

### Commercial systems

- **A reference resolves to a status, not a bare pointer:** SolidWorks' persistent reference ids return a state (deleted, suppressed); Inventor's reference keys and Fusion's entity tokens return a list, best first, with several entries after a split and none when gone; Onshape stores queries on the making operation.
- **A lost reference is kept and marked, and the rest rebuilds:** dangling relations (SolidWorks), "sick" constraints (Inventor), yellow timeline marks on cached geometry (Fusion), red features (Onshape); Creo's default no longer halts at the first failure. None documents a silent choice of another entity.
- **Repair:**
  - **The old geometry shown beside the new:** Onshape's Repair panel (a copy of the model at a "healthy moment"), SolidWorks' Mated Entities inset, CATIA's Replace Viewer.
  - **Fix once, apply to all:** Onshape's "Propagate changes", SolidWorks' "replace all other missing".
  - **Suggestions the user invokes:** SolidWorks' Auto Repair, by geometric likeness.
  - **A worklist of what dependents use:** NX's Replacement Assistant ("Important Objects"), Creo's Reference Pairs (parents of later features first).
- **Where a repair is recorded:** as an edit of each consumer (SolidWorks, Fusion, Inventor, Onshape), or as a map of old to new kept at the producer, which fixes every consumer with one record (Creo's reference pairs on the import feature, NX's equivalency map, a CATIA publication pointed elsewhere).
- **A revised import:** Creo reloads an import feature, matches old and new entities (by ids carried from the source where the format has them), and gives the leftovers to the Reference Pairs dialog. SolidWorks' Imported feature has "Match faces and edges"; since 2026 it reads face and edge ids from native files, not from STEP. Onshape "will attempt to retain references" by geometry, with no mapping step, and advises referring to imports only through a few mate connectors. Fusion: nothing documented.
- **Replacing a component:** ids survive only where the replacement shares lineage with the original (Inventor, NX, Solid Edge); then names (SolidWorks, Inventor's iMates, CATIA's publications); then geometry; then the user.
- **Kernels** (Parasolid, ACIS; unverified) supply tracking of what an operation kept, split, merged and made; the persistent name is the application's.

### Identity a file carries

- **STEP:** `#n` never. An occurrence's `id` (NAUO) is unique under its parent in all 126 corpus assemblies with two or more occurrences, its name in only 49; neither is required to stay put across exports. Face names are empty or constant from most systems (SolidWorks, CATIA V5, NX, Creo, OCCT), unique per face from a few (CATIA V4, I-DEAS, Datakit's `no N`).
- **AP242 edition 4 UUIDs** (the MBx-IF practice on persistent ids, in `third_party/`): on products, versions, faces and edges (not vertices), to be kept "from model iteration to iteration", never reused, with `uuid_relationship` records (SUPERSEDES, MERGE, SPLIT, DERIVE_FROM) and one UUID for a set of faces. Written by translators and in test rounds, not yet by the systems' own exporters. step-import does not read them.
- **Others:** 3MF's production extension has UUIDs on builds, items, objects and components; glTF has names that need not be unique; STL and OBJ group names at most; our own extras carry our ids.

### Open systems beyond the earlier appendix

- **SolidCraft's linked STEP** carries face numbers across a revision by geometry: an unchanged plane, cylinder or cone whose edge points coincide; else the same surface with an interior point of each inside the other; a number never reused; unmatched references fail and are listed. (Its `link:<digest>` names hash the face's name in the source part, not its geometry.)
- **chili3d** stores an id with a geometric fingerprint, takes the fingerprint's match only when it is clearly the closest, else asks for a pick with the body rolled back. **Mitcad** warns "found as" on a recovered reference and fails an ambiguous one. **next.BREP.io** trusts a mate after a replace only with shared lineage, else keeps it disabled with a reason and a suggestion for the user to confirm.
- **FreeCAD** has no repair interface yet, and a failure class to avoid: an object id reused after a delete made a stored name resolve, silently, to another face.
- **Layered scene systems** key overrides as we do. USD's orphaned overrides are silently inert; its remedy is an explicit remap record (`relocates`). Unity keeps "unused overrides" on purpose, lists them, and applies them again if the target returns.

### What recurs

1. Ids are kept where lineage is known, and a number is never reused.
2. Evidence in tiers: ids the file means to be persistent, then keys and names, then exact geometry, then propagation from matched neighbours; each resolution's tier recorded.
3. Precision before recall: an ambiguous match is left for the user, with candidates; nothing is guessed in silence.
4. A lost reference is a state that is kept, listed and repairable, and the rest of the model still builds.
5. A map of old to new at the producer fixes every consumer at once.
6. Only what something refers to needs tracking.
7. Names the user gives (publications, mate connectors, tags) are the robust path for what matters most.

## Proposed design

One mechanism for a rerun, a revised import and a load without the binary.

### Every operation keeps a ledger

An operation that makes nodes keeps a **ledger**: for each number it has given, the **evidence** by which that entity is known among what the operation makes. Running the operation again matches what it makes now against the ledger; a match takes its number, the rest take fresh numbers, and the ledger's entries nothing matched stay in it as **lost**, their numbers retired.

- **Structural operations** (`instantiate`, `component`, `stretch`): the evidence is a role fixed by the operation (`a7.1` is the occurrence it makes), so the match is exact by construction.
- **An import:** the evidence is what the file says of the node (below).
- **B-rep operations to come** (booleans, blends): the evidence is what the kernel reports of each result (kept, modified, split from, merged from, made by these inputs) with its input names and role, as the earlier appendix recommends; a split's pieces and a merge are ledger entries that say so. The same ledger, other evidence.

The whole ledger lives in the binary, with the fragment. **The text holds an `anchor` record for each name something refers to** (an operation, an override, a user's handle), with that name's evidence, so the text alone can give the numbers back: a load without the binary runs its imports afresh and matches them against the anchors, exactly as a revised file is matched against the full ledger. What nothing refers to needs no anchor.

### An import's evidence and its matching

Matching runs in tiers, each earlier number taken once, a node matched in one tier closed to the later ones, and **a tie in any tier matches nothing** (its candidates are kept as suggestions):

1. **The same source bytes** (by hash): the same numbering, whatever the options; the only tier that may use `#n`.
2. **Ids the file means to be persistent:** AP242 edition 4 UUIDs (and their `uuid_relationship` records), 3MF production UUIDs, our extras' ids.
3. **Unchanged subtrees:** by content hash (parts' models are already keyed by content), heaviest first, unique hashes only; then upward, a container matched when most of its children are.
4. **Keys within a matched parent:** an occurrence's id in STEP, a unique name, each only where it is unique on both sides.
5. **Placement within a matched parent:** equal target and transform, for the repeats tier 4 cannot tell apart (twelve bolts named alike).

Faces and edges, within a matched part and only for those something refers to: the file's persistent ids; a face name unique in both; the same surface with coincident boundary (unchanged); the same surface with overlap; then neighbours of matched faces. A learned matcher is not proposed.

**A face or edge is named by its id in its part's model,** the file's own for an imported part, which is what the viewer shows; in the text that id is the file's for the source the import's line names by its hash. A part's model therefore depends only on its file. When the source changes, the references to matched faces and edges are rewritten to their new ids in the same edit that changes the import's source (undone with it); the unmatched and the tied are lost references. A load whose source has the hash named needs no matching below a part; anchors serve where it differs. Faces and edges an operation of ours makes take ids we give, carried directly as nodes' numbers are.

### A reference resolves to a status

Every reference, each run, resolves as one of: **exact**; **carried** (with its tier); **several** (a split: the operation says whether it takes all the pieces or fails); **lost** (with candidates, if any); **waiting** (its maker is suppressed or past the bar: not lost). The run reports each as a diagnostic with a code and data, and counts by class. An operation with a lost reference fails and says which; the rest of the tree runs. Overrides and handles with lost keys are kept, listed, and apply again if the name returns.

### Repair

- **A References list:** every lost or ambiguous reference, those with the most dependents first, each with what refers to it.
- **The old shown beside the new:** the earlier fragment drawn as a ghost (it is in the binary and the part store until dropped), the lost entity highlighted, candidates ranked.
- **A fix is an edit of every consumer:** pointing a lost name at its replacement rewrites the name in each line that holds it (operations, overrides, anchors, handles) as one edit, undone as one; the text always says directly what each line refers to. Accepting a suggestion is the same edit. Within the session, one fix runs the matcher again seeded with it, which can settle its neighbours; the pairing is not kept in the file.
- **Bulk:** accept every suggestion that is alone for its name; and, asked for by the user, take the best candidate of every name still tied (first in a fixed order), as one edit, undone as one.

### Names the user gives

Backlog, but the design leaves room: a `handle` record naming a node or face for people, which operations may refer to, and which is repaired in one place.

## Steps

1. **Stop the wrong matches:** `carryIds`' source tier only for the same source bytes; duplicates matched by placement, else unmatched; its counts by tier returned.
2. **The ledger and statuses:** kerne-optree's executor resolving references to a status; `anchor` records in the text, the edit that points every reference to one name at another; the run's report by class.
3. **The node matcher:** tiers 2 to 5, with planted-bug tests and a corpus check on pairs of revisions (the corpus has the same models exported by several systems, and `as1` in many).
4. **A load without the binary** through the matcher and the anchors.
5. **Faces and edges:** the part-level matcher, in the pool's workers; references below a part carried.
6. **The viewer:** the References list, the ghost, picking a replacement, bulk accept.
7. **step-import reads AP242 edition 4 UUIDs;** 3MF's production UUIDs.
8. **Handles.** Backlog.

Steps 1 to 4 belong with the optree plan's steps 5 and 6; step 6 with its viewer steps; steps 5 and 7 before the optree plan's last step.

## Step 2 in detail

What each package is to hold, as decided; step 3 fills in an import's evidence.

- **kerne-optree:**
  - **`refer(optree, from, to)`** (edit.ts): every word that is the name `from`, in any operation's values (lists included), written `to`; the rules of order checked as `change` checks them. The one edit a repair is.
  - **Why a name does not resolve:** `optree.unresolved`'s data gains `why`: `lost` (its maker ran and has given that number, and makes no such thing now), `waiting` (its maker is in the tree and did not run: suppressed, below the bar, failed or not ready), `never` (its maker ran and never gave that number), `removed` (made in this run and taken out by a later operation, named as `by`), `absent` (no such maker in the tree). Candidates are offered only for `lost`. Decided from the maker's outcome and its ledger, and whether the node is there.
  - **A run's result lists its references:** for each running operation, each name it holds with its status (resolved, or the three above), so a host shows the References list without running anything again.
  - **A runner reports its ledger's run:** beside what it made, how each number was carried (by tier), the numbers lost, and for each lost number its candidates, as data in its outcome.
  - **`anchor` records:** `anchor a1.57 <key=value ...>`, and below a part `anchor (a1.3 a1.57) at="faces/face#12" <key=value ...>`, the values the maker's type's to say (as an operation's are). Read on load and handed to the maker's runner with no earlier fragment at hand; written on save.
- **kerne-pipeline:** the ledger kept with each import's fragment (in the binary); on save, an anchor for each name the tree's operations, the appearance records and the selection's keys hold, from the ledger; on load, the anchors given to the imports that find no fragment. After a run that made an import again from other source bytes, the pairs of detail keys to rewrite (a part's name, the detail before, the detail after) said with `ran`.
- **kerne-session:**
  - **The edit `refer {from, to}`:** `refer` on the tree, and the same rewrite of every override's and selection's key that has `from` among its names. Where a key rewritten meets one already there, the one there stays and takes from the other only the slots it lacks. Built, with `detail {part, from, to}` for a detail below a part.
  - **A run's rewrites folded:** the pairs `ran` brings rewrite override and selection keys below their part, as part of the edit that started the run: its undo entry keeps them and undoes them with it. Built: `ran.rewrites`, triples of strings in the event itself (the session reads no blobs), only for the details some key holds, applied all at once; only a run an edit started counts, so the pipeline says them against the source of the last run that said `ran`.
  - **Keys that resolve to nothing are kept** (they go only with an operation deleted, as now), so an override applies again when its name returns; a host lists them from the run's references and the names table.
  - Anchors are not the session's: as overrides' records, they are made at a save and read at a load.

## Decisions for the user

1. **Decided (the user, 2027-01-01): the text carries anchors,** so a load without the binary goes through the matcher. Not taken: the ledger only in the binary, such a load failing the imports whose numbers were carried (simpler and never ambiguous, but the text no complete copy of the file).
2. **Decided (the user, 2027-01-01): a fix is an edit of each consumer,** every line naming the lost entity rewritten in one edit. Not taken: a record at the producer (`was a1.57 a1.203`) that every consumer resolves through (one line per fix and the pairing kept for later reimports, but references indirect and chains to collapse).
3. **Decided (the user, 2027-01-01): a tie matches nothing,** its candidates kept as suggestions, with an action the user invokes that takes the best candidate of every name still tied. Not taken: the best candidate always taken and flagged (the model keeps building, but a wrong guess acts until someone reads the list); unmatched with no such action.
4. **Decided (the user, 2027-01-01): the text names a face or edge by the file's id, rewritten when the source changes,** so the text and the viewer show one number. Not taken: numbers of our own in the text mapped to the file's ids by the ledger (no rewriting, but two numbers for one face); our numbers shown by the viewer too, the file's in Details (the ids on screen no longer the file's); the new model's rows renumbered to the earlier ids (a part's bytes then depend on what was imported before, and every face of every changed part needs matching).
5. **Decided (the user, 2027-01-01): steps 1 to 7 are all in the first pass,** faces and edges and the files' persistent ids included. Not taken: the repair tools for nodes first, faces and edges a later pass; the library only, repairs by editing the text.
