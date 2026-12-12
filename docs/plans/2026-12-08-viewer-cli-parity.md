# Viewer vs CLI: differences in the open, tessellate, override, export workflow

The workflow: open a file, tessellate it, apply zero or more appearance overrides, export it to another file. This compares `stepconv` (`packages/kerne-cli/src/stepconv.ts`) with the viewer's settings, loading and export code (`tessellation.ts`, `ui.ts`, `model-load.ts`, `model-worker.ts`, `export-*.ts`, `appearance-dialog.ts`) as of viewer-refinement 53996bb1, 2026-12-08.

Both use the same importers, the same `tessellateScene` and the same exporters. So the gaps are all in what each one exposes and what it does around those calls. This is from reading the code; none of it was run.

## 1. Opening a file

| | Viewer | CLI |
|---|---|---|
| Input formats | STEP, glTF/GLB, three.js JSON, 3MF | STEP only. Mesh files can't be converted (GLB to 3MF, 3MF to STEP, ...) |
| .gltf with a separate .bin | yes, the .bin is read as a resource | n/a |
| How the format is chosen | by extension: `.stp`, `.step`, `.stpz` (and the mesh formats) | any input is read as STEP. The `.p21` extension is recognised in the CLI but the viewer can't open `.p21` |
| Input sources | file picker, drag and drop, URL or link, demo models | a file path or standard input |

Neither exposes the importers' own options, so both always use the defaults:

- `dropDegenerate`, which drops degenerate triangles from the file's meshes (all importers);
- `repairNestedEdges` (STEP);
- the crease angle that decides sharp shading (3MF).

## 2. Healing

Both expose the same healing controls with the same defaults: healing on or off, each fix by name, and the fit tolerance. Only the forms differ:

- CLI: `--heal-on` and `--heal-off` also accept group names such as `pcurveMissing`, and it rejects contradictory flags.
- Viewer: one checkbox per fix.

## 3. Tessellation

| Setting | Viewer | CLI |
|---|---|---|
| Backend and fallback | same choices | same, but the CLI's default fallback is tess-kerne when the backend is SMLib |
| Profile and the three deflections | yes, as sliders: deflection 0.001 to 10 mm, both angles 1 to 90 degrees | yes, any positive deflection, angles up to 180 degrees |
| Target | rendering, manufacturing, analysis. No "none" (only implied by the debugging switch) | the same three plus `none` |
| Default target | always rendering, whatever the export format | chosen by the output format: 3MF manufacturing, glTF and three.js rendering, STEP none |
| Timeout default under a target | always 120 s. The analysis target's longer limit isn't used | the target's own limit (`targetTimeoutMs`) unless `--timeout` is given |
| Smallest triangle angle (tess-kerne) | yes | yes (`--min-angle`) |
| Keeping faces that would fail (debugging) | yes, and the target is turned off with it | yes, but the target stays on. It's refused together with `--cache` |
| Most triangles per face (tess-kerne) | set from the device: 2M on phones and tablets, tess-kerne's default elsewhere. Not a user setting | not settable: always tess-kerne's default, 10M |
| Workers | automatic, not a setting: cores minus 1, at most 8 on desktops and 3 on handhelds | `-j`, any number, defaulting to cores minus 1 with no cap. `-j 0` runs on the main thread with no timeout |
| Mesh cache | browser storage, on by default, its size from the browser's quota, with a button to clear it | a directory, off by default (`--cache`), size set with `--cache-size` |
| Changing settings and meshing again | yes (Mesh again), before exporting | one run per invocation |

## 4. Appearance overrides (viewer only)

The viewer has per-node overrides for visibility, opacity, triangle edges and reveal. The export option "Apply the viewer's hiding and opacity" writes some of them out:

- Written: hidden parts and assemblies, opacity, and reveal's dimming of everything not revealed.
- Not written: a face hidden inside a part that is still shown, because no format can hide a single face of a placed part. It's warned of and written as shown.
- Not written: triangle edges, also warned of.
- Never written: section planes and the view (camera, styles).
- Colours: there are no colour overrides in the viewer either, so neither side can change colours.
- Choosing parts: the CLI has no way to choose parts, so it can't export a subset. The viewer's only way to export a subset is to hide parts and apply its hiding.

## 5. Exporting

The same in both: the five formats and every format option match one to one:

- edges, curves, double-sided, unlit lines, keep hidden, keep empty, extras;
- glTF compression, Draco bits, instancing, embedding the buffer;
- the 3MF options (colorgroup, assembly as components, open meshes as surfaces);
- STEP's schema and meshes;
- the length unit.

Different:

| | Viewer | CLI |
|---|---|---|
| .gltf buffer default | embedded | a `.bin` beside the file. The viewer asks for a second save for the `.bin` |
| STEP output | from any input: a mesh file's parts are written tessellated | only from STEP input |
| Format chosen by | the dialog | the output's extension, or `--format` |
| Where it writes | a save dialog | a path, or standard output |
| Parts failing the target | exported anyway: their failed faces are left out, the rest of the part written | by default nothing is written and it exits with 4. `--exclude-failing` leaves those parts out. `--strict` exits with 3 if any part failed |
| Mesh not a closed manifold under manufacturing or analysis | not checked at export | fails the part, as in the row above |
| Exporting while meshing | refused until meshing ends | n/a |
| Choices remembered | for the page's session only, not across reloads | none |

## 6. Reporting

- CLI:
  - a text summary (`-v` for everything, `-q` for none);
  - `--summary-json`, and `onSummary` for library callers;
  - exit codes 0 to 4;
  - `--describe-target`, which prints a target's limits.
- Viewer:
  - the status line, the problems dialog, Details and About;
  - the target's warnings listed separately;
  - each failed face's cause;
  - export warnings in the status line.
  - The viewer can't describe a target's limits.

## The gaps that matter most

1. The CLI reads only STEP. The viewer reads all five formats.
2. The default target is chosen differently. The CLI uses the output format's; the viewer always uses rendering. So a 3MF exported from the viewer isn't held to the manufacturing target as stepconv's is.
3. Parts that fail the target are handled differently. The viewer exports what it has. The CLI refuses to write, or leaves those parts out.
4. The viewer has no "none" target and doesn't use the analysis target's longer timeout.
5. The CLI has no appearance overrides and no way to choose parts. The viewer's own overrides are only partly writable.
6. Some settings exist on one side only:
   - workers and the cache size: CLI only;
   - the most triangles per face: set only by the viewer, from the device.
7. The debugging switch differs: the viewer turns the target off with it; the CLI keeps it on.
8. The `.p21` extension: the viewer can't open it.
