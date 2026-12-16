# Plan: sheets of several closed shells made solids

Written 2026-12-16 on t2-plans (from own-tessellator 73bc6224), for the lead to take to the user before anything is built. It covers cad-heal's backlog entry "sheets of several closed shells made solids" (`packages/cad-heal/docs/dev-notes.md`).

## What it would fix

cad-brep's rule 11 makes a sheet body of one closed shell a solid (`packages/cad-brep/README.md`). A sheet of several shells stays a sheet even when every shell is closed. Consumers then see no solid: no volume or inside and outside for it, `orientShells` doesn't turn its shells (it orients solids' shells), and a STEP export writes it as a `SHELL_BASED_SURFACE_MODEL` rather than solids.

## How many bodies (measured)

`workdir/fg1.ts` (in workdir/ec), run 2026-12-16 over `test_corpus/third_party.txt` and `test_corpus/demos.txt` (546 files, 6666 B-rep parts, none failing), unhealed. It counts every sheet body of more than one shell and its closed shells (rule 8's `closed`); for two or more closed shells, their vertex boxes nested, disjoint or overlapping.

| | bodies |
|---|---|
| sheet bodies | 2553 |
| of more than one shell | 8 |
| with two or more closed shells | 1: `trj7_k1-ac-203.stp` #2710 |
| with one closed shell among open ones | 3: `bug30014.stp` #54898 and #8925 (2 shells each), `Checking_Fixture_Clamping.STEP` #5594 (8 shells) |
| with no closed shell | 4 |

The one body, `trj7_k1-ac-203` #2710 (body #2711), healed or not:

- Two closed shells: #457 (6 faces) and #2709 (70 faces). The small shell's vertex box lies inside the big one's, but the oracle's `nesting` (point classification) says neither holds the other. The small one sits in a pocket outside the material, so these are two separate solids, not a solid and its void.
- Signed volumes (the oracle's face fluxes / 3): -2895.833 and -33784.721 mm^3, both the same sign, both facing into their material as the source orients them.
- No third opinion: the other systems' exports of the same k1 model disagree among themselves. `-ct-214`, `-ct-203`, `-ec-214`, `-pe-214` and `-pe-203` give one closed shell of 45 to 58 faces (rule 11 already makes each a solid), with signed volumes 30998.2 (ct-214), 2.35 (ec-214) and -6073.7 (pe-214); `-sd-214`, `-ug-214`, `-al-214` and `-id-214` give open sheets. None has a second closed shell.

## Choices for the user

1. **Not built; recorded as measured.** One body in the corpus and demos. Its two shells stay a sheet. Consumers get no volume or inside and outside for it, and the export stays a surface model. Costs nothing.
2. **Built in cad-brep's canonical model (rule 11 widened)**, by a rule cad-brep can apply without the oracle: all shells closed and pairwise disjoint boxes make separate solids; any nesting or overlap leaves a sheet. It's cheap and deterministic, and every model gets it, healed or not. But it fixes nothing measured: #2710's boxes nest, so it stays a sheet. A rule that tells a pocket from a void needs point classification, and cad-brep has none (that's cad-oracle's, above it).
3. **Built as a healing fix** (cad-heal, on by default, with a diagnostic and an opt-out like the others). The body is split by the oracle's `nesting`: each shell held by none becomes a solid, a shell held by another becomes that solid's void, and "can't be told" leaves the body as it is. `orientShells` then turns each solid's shells the right way out. It fixes #2710 (two solids). Healed models only. It costs a fix, a HEAL_VERSION bump, its tests and the viewer's control-keys line. cad-heal already uses the oracle (`orientShells` reads its nesting), so it adds no dependency.

A sub-choice under 2 or 3: **a closed shell among open ones** (the 3 bodies above) taken out as a solid of its own, the open shells left a sheet. Whether such a shell is meant as a solid isn't known from the file. The source put it in one surface model with open shells.

## If built (3)

Steps: the fix in `src/fix/` beside `shells.ts`, before `orientShells`; a diagnostic code with the body, its shells and the nesting found; the option in `HEAL_FIXES` with its line in `packages/kerne-gui/test/control-keys.txt`; HEAL_VERSION bumped; the heal logs regenerated.

Tests: a body of two disjoint closed shells, of a shell and its void, of a shell in a pocket of another (boxes nested, not held), and of an open shell beside a closed one; each with the solids, voids and orientation expected by hand; planted bugs (nesting ignored, void taken as a solid, orientation skipped).
