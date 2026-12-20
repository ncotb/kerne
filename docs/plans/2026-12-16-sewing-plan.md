# Plan: sewing faces that don't share their edges

Written 2026-12-16 on t2-plans (from own-tessellator 73bc6224), for the lead to take to the user before anything is built. It covers cad-heal's backlog entry "sewing and small things" (`packages/cad-heal/docs/dev-notes.md`): sewing coincident edges of faces that don't share them, and merging nearby vertices across them.

## What it would fix

A surface model whose faces each have their own edges, where neighbouring faces' edges lie on one another, is a set of open sheets to every consumer. Its meshes meet only as their samplings happen to agree, and the exact join (cad-scene) joins only along shared model edges. It has no closed shell, so rule 11 makes no solid of it: no volume or inside and outside, and a STEP export writes a surface model. Neither backend sews: OCCT doesn't on its STEP path, and SMLib merges coincident vertices but never edges (`packages/cad-heal/docs/reference-healers.md`). So sewing would make kerne read such files differently from both.

## How many parts (measured)

`workdir/fg1.ts` (in workdir/ec), run 2026-12-16 over `test_corpus/third_party.txt` and `test_corpus/demos.txt` (546 files, 6666 B-rep parts, none failing), unhealed (healing doesn't sew). Per part:

- **free edges:** edges used once in the part;
- **sewable:** a free edge whose two vertices lie within the larger of their tolerances and the part's of another free edge's two vertices (either way round), and whose midpoint lies within the larger of the two edges' tolerances and the part's of the other's midpoint (by cad-geom);
- **ends only:** pairs whose ends match but whose midpoints don't (two halves of a circle, say);
- **near vertices:** vertex rows within tolerance of another row.

| | parts | edges or vertices |
|---|---|---|
| parts with free edges | 1953 | 26649 free edges |
| with sewable edges | 61 (32 files) | 16916 sewable |
| whose free edges would all sew | 43 | |
| pairs with ends only | | 3557 |
| with near vertices | 121 | 18763 vertices |

Where they are:

- **`wgehaeuse_surface.stp`**: 30 parts, 12966 sewable edges, a surface model whose faces share no edges; 26 of its parts would sew shut (108 free edges left in all).
- **The k1 model's exports by other systems**: 17 parts would sew shut, namely `trj4_k1_geo-*` (tc, pe-203, pe-214, tu), `trj4_k1_top-*` (tc, tu, ec, id), `trj5_k1-*` (tc, ec, id), `trj6_k1-*` (ug, id-203), `trj7_k1-*` (ug, al, id) and `trj8_k1-ug`, 2 to 300 sewable edges each. Other systems' exports of the same models (ct, pe, ec for k1 in trj7) already come as one closed shell, which rule 11 makes a solid. Sewing would make these read the same way: this is the standard's and the evidence's case for it.
- **Partly**: 18 parts (`trj8_k1-hc-214` 232 of 480, `trj4_k1_geo-ac-214` 222 of 284, `trj6_k1-td-214` 222 of 300, `nist_ftc_10` 124 of 148, `t4mec`, `Checking_Fixture_Clamping`, `trj1_t4m-*`, `bm2_pe_t4-A` and a few with under 20).
- **Near vertices without sewable edges**: 65 parts, 1755 vertices (the ender3 demo's #170571 330, `bug27453` 136, `bug24383` 112, the so100 and so101 arms): vertex rows at one point within solids, not sewing.

Not measured yet: whether each sewn part's shells come out closed by rule 8 (every edge used twice, which needs each sewn pair used once each way), and how many free edges have more than one candidate.

## Choices for the user

1. **Not built; recorded as measured.** Surface models stay open sheets, as both backends read them. The k1 exports keep disagreeing by system.
2. **Sewing as a healing fix, off by default** (an opt-in, like `shortEdgeCollapse`). Free edges paired as measured (ends and midpoint within tolerance, a grid over the free edges' vertices, one partner each). Each pair becomes one edge: one curve kept, the tolerance grown to cover the other, both faces' p-curves kept, the vertices merged. The canonical model then re-forms the shells (rule 8), and a shell that closes becomes a solid (rule 11). `orientShells` turns a face whose sewn edge is used twice the same way. Who gains: those who ask, at a cost of nothing for the rest.
3. **The same, on by default**, with a diagnostic per part and the option to turn it off. 43 parts become closed solids and 18 partly sewn. Meshes of those parts can be joined watertight, the oracle gives their volumes, and their STEP exports write solids. It's a topology change by up to the tolerance in parts the source declared as surface models, unlike both backends' reading.

Sub-choices under 2 or 3:

- **The sewing tolerance:** the edges' and vertices' own (with the part's as a floor), as measured; or a larger one asked for (CAD sewing tools take a user's), which pairs more and moves more.
- **Partial sewing:** sew every pair found; or only where the part's shells then close, so no part is half-sewn.
- **Vertex merging alone** (SMLib's): the 18763 near vertices merged without sewing edges. That changes no shell's closure and meshes no differently, so it's no substitute. Worth it only where a consumer needs shared vertices.

## If built (2 or 3)

Steps: the fix in `src/fix/sew.ts`, run after the edge fixes and before `orientShells` and the shell fixes; its pairing by a grid of free edges' vertices (sub-quadratic, one partner each, ambiguous pairs left and counted); the merge as above; a diagnostic code with the part's sewn pairs, the shells closed and the edges left; the option in `HEAL_FIXES` with its line in `packages/kerne-gui/test/control-keys.txt`; HEAL_VERSION bumped; the heal logs and `manifold_corpus` regenerated. A probe first: the shells closed per part, and the ambiguous pairs, on the 61 parts.

Tests: two faces with coincident unshared edges sewn into one shell; a box of six separate faces sewn into a closed shell and a solid; ends matching but midpoints not (a circle's halves), not sewn; a free edge with two candidates, left; a pair used the same way, turned by `orientShells`; a gap just over the tolerance, not sewn; each expected by hand, with planted bugs (midpoint test dropped, ambiguity ignored, tolerance taken from one side only).
