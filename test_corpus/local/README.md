# Local models

Models kept only as a local copy: they are not in the repository (this folder's `.gitignore` ignores everything but this README and itself) and are not hosted with the demo models (`../demos/pull.sh`), so a checkout has them only if they were copied here by hand. No test or corpus check may rely on them; they are for manual checks and on-demand use only.

A folder per file type:

| Folder | What |
|---|---|
| `step/` | the public Onshape documents below, and the AP203 and AP214 exports of the user's own models (arm, cnc-box, lightarm, ohmm, projector-lift, rpbp, shady-v3), whose AP242 exports are hosted (`6dof-arm-concept` the arm's) |
| `glb/` | GLB exports from Onshape or the viewer: the user's models (`sit-stand-export.glb` the viewer's), FireSpokeViralSphere, Iron, Kuka, LaPavoni, LMP1, VW and the bicycle (two of its assemblies; `-draco` Draco-compressed, `-uncompressed` not, the rest Draco unless named otherwise: `txt/onshape-README.txt`) |
| `3mf/`, `iges/`, `jt/` | Onshape's exports of the user's models in those formats |
| `jpg/`, `png/` | screenshots of the viewer |
| `txt/` | `onshape-LICENSE.txt` and `onshape-README.txt`, notes that were kept with the Onshape models; `AXIOM-Beta-LICENSE.txt`, the LICENSE tab of the AXIOM Beta document (hosted as `AXIOM-Beta.stpZ`) |

## The public Onshape documents in `step/`

Each is an Onshape Public Document, exported as STEP. Onshape's Terms of Use ("Intellectual Property", https://www.onshape.com/en/legal/terms-of-use) grant open terms for public documents without a LICENSE tab of their own; none of these has one (checked 2026-12-05T20:16Z).

| File | Title | Author | Source | Created | Notes |
|---|---|---|---|---|---|
| `Iron.step` (`glb/Iron.glb` a mesh of it) | Iron | Onshape | https://cad.onshape.com/documents/16e6db3562f6d010706c7332/w/205444fb7c0078092d352c1f/e/350591dc5ae824694ff67ab4 | 2017-12-08 | vendor parts OK |
| `trailer.step` | Trailer | Onshape | https://cad.onshape.com/documents/9a94878b88603ff198de5690/w/508f681b72db553ca1187b13/e/1bf775196d417afc34f8fc34 | | vendor parts OK |
| `jackhammer.step` | Jackhammer | Onshape | https://cad.onshape.com/documents/77f442af778f3ef0ccebfe75/w/fe19d1b6a762c3c876b5650c/e/5783909b01002a44b9e84b7e | | vendor parts OK |
| `pfm-gantry.step` | Part Feeding Machine Gantry | Onshape | https://cad.onshape.com/documents/fad57c47d72cb943621b86cd/w/cc1156130e4ac32da9229619/e/aedaa1e2eeddc2a40e0f332d | | vendor parts OK; the same document as `pfm-guarding.step` |
| `pfm-guarding.step` | Part Feeding Machine Guarding | Onshape | https://cad.onshape.com/documents/fad57c47d72cb943621b86cd/w/cc1156130e4ac32da9229619/e/aedaa1e2eeddc2a40e0f332d | | vendor parts OK; the same document as `pfm-gantry.step` |
| `Kuka.step` (`glb/Kuka.glb` a mesh of it) | Industrial Arm | Valentin Ramirez | https://cad.onshape.com/documents/ceced51c701354ae307ebb73/w/ab8d5cc01a457b0b61564f00/e/46b08e60104c5d1580600643 | March 2 (year not shown) | vendor parts OK; a replica of a KUKA robot (KUKA is a trademark): not checked whether it is the uploader's own modelling or the maker's CAD |
