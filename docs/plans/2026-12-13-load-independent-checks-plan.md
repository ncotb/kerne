# Checks that don't depend on the machine's load

Plan, 2026-12-13. Some of kerne-gui's browser checks and one corpus check pass or fail depending on how busy the machine is. This plan makes each one deterministic: it waits for a condition rather than a time, measures against the viewer's own clock rather than a page's polling, or, where real time is the point, judges timings relative to what the host managed. It also adds a way to run the checks under a known load, so a fix can be shown to hold and new load-sensitive checks are caught.

<!--typst-begin-exclude-->
Contents:

* [What exists](#what-exists)
* [Decisions for the user](#decisions-for-the-user)
* [Steps](#steps)
* [Who and when](#who-and-when)
* [Checks](#checks)
<!--typst-end-exclude-->

## What exists

The checks that pass or fail with the load are listed in kerne-gui's dev notes (Backlog) and in `docs/backlog.md` (Tests and checks):

| Check | What fails | Seen | Likely cause |
|---|---|---|---|
| "zoom while loading" | "zoomed more than once a second": two of the camera's refits less than 900 ms apart | full runs under load; passes alone | the page samples the camera's height every 20 ms with `setInterval`, so a late tick can bring two refits' sample times closer than the refits were |
| "step ids" | "select by id" | full runs under load; passes alone | fixed waits (`setTimeout` of 100 and 200 ms) for a dialog to open and for its outcome, rather than waiting for them |
| "replay in real time" | "the pause cut": the replay's steps late against the recording's times | alone under load; not yet run on an idle machine | the check asks for wall-clock gaps within 150 ms; a loaded host draws the drag's frames late, and every later time moves with them |
| "shot" | "shot's page fits in the whole width": the fit's aspect against the view's | 1 run in 5 alone at a load of 7 | not looked into; perhaps the page measured before its last resize |
| "tap marks and cube faces" | its first tap | about 1 run in 4 in a build | not looked into; perhaps the first tap lands before the touch handlers or the cube are ready |
| `roundtrip_corpus` | `bug24024_slow_import.stp`: "nothing to export" in some runs | under load | the part's meshing hits the worker's time limit under load and not otherwise, so the counts differ run to run (the mesh slots plan notes the same of the fallback) |

The viewer already has the hooks fixes need: `cadViewer.idle()`, `viewer.frames.whenIdle()`, `ui.outcomes()`, `onStatus`, `onMeshes` and the replay's report.

## Decisions for the user

1. **A loaded run.** A script that runs the browser check (or chosen checks, several times each) while busy loops hold a set number of cores, to reproduce the failures and prove the fixes:
   - (a) a tool only, run by hand when a check is suspected;
   - (b) also part of the pre-deploy gate: one loaded run of the whole check, at a load of about the core count, beside the idle run. This catches new load-sensitive checks before a deploy, at the cost of a second run of the check (about as long as the first).
2. **The corpus check's timeout.** `bug24024_slow_import.stp`'s part meshes near the worker's time limit:
   - (a) the corpus checks give the workers a limit counted in work rather than time (where the backends can report work: tess-kerne can, SMLib and OCCT cannot without changes), so the outcome is the same on any host;
   - (b) the corpus checks run that file with a time limit well above its idle time, and its row records the limit, so a timeout means a real regression;
   - (c) the file's row is left out of the count comparison, with its time kept in the log.

## Steps

1. **The load harness** (`packages/kerne-gui/test/loaded.ts`): starts `n` busy workers (Node worker threads spinning), runs the browser check with an `ONLY=` list `k` times, stops the workers, and prints each check's passes and failures. It records the host line (`scripts/host.ts`) and the load it held. It kills any headless Chrome it started.
2. **Reproduce** each row of the table with the harness, before changing any check: the load and the rate at which each fails, recorded in the dev notes' backlog entry. A check that doesn't fail under load in 20 runs is noted and left.
3. **"step ids":** each fixed wait becomes a wait for its condition (the dialog open, the outcome recorded, the clipboard written), with a timeout that fails the check with what it waited for.
4. **"zoom while loading":** the viewer reports each refit with its own `performance.now()` (a hook for checks, the way `onStatus` is), and the check reads those times rather than sampling the camera. The viewer's throttle is unchanged; only the measurement moves.
5. **"replay in real time":** the replay's report gains each step's scheduled and actual time (as data). The check then asks that the gaps between scheduled times are kept and that the pause is cut to 1 s from the frame the drag ended in, both measured from actual times, and it judges lateness against the frames' own lateness rather than against 150 ms of wall time.
6. **"shot"** and **"tap marks and cube faces":** find the cause with the harness (instrumenting the page: resize events and the fit's inputs for shot; the touch handlers' and cube's readiness for the first tap), then fix whichever side is wrong. If the viewer is wrong (a fit computed before the last resize, a first tap dropped), the fix is the viewer's and its check stays as it is.
7. **The corpus check** by decision 2, in the lanes' code (cad-scene's tessellation and the corpus checks).
8. **The dev notes and `docs/backlog.md`:** the entries removed as each is fixed; the harness described in kerne-gui's dev notes (the browser check), and in the pre-deploy gate if decision 1 is (b).

## Who and when

- Steps 1 to 6 and 8 are the viewer's (the viewer agent), and need nothing from other lanes. They can go in wave 1 beside the viewer's other work, or before it.
- Step 7 is the Lead's lanes' (the corpus checks and the worker limits), after decision 2.

## Checks

- Each fixed check passes 20 runs in a row at a load of about the core count, and 20 alone on an idle host.
- Each fix proven with a planted bug: the condition it waits for never coming must fail the check (not hang it), and a refit or a replay step really early or late must still be caught.
- The browser check in dev and with `BUILD=1`; typecheck; kerne-gui's tests.
