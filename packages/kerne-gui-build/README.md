# @ncotb/kerne-gui-build

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

kerne's viewer, built: the static files of [`@ncotb/kerne-gui`](https://www.npmjs.com/package/@ncotb/kerne-gui)'s build, for [`kerne-cli serve`](https://github.com/ncotb/kerne/blob/main/packages/kerne-cli/README.md#kerne-cli-serve-one-session-for-kerne-viewers) to serve to its clients.

**API reference:** [@ncotb/kerne-gui-build](https://ncotb.github.io/kerne/api/modules/_ncotb_kerne-gui-build.html), every exported name with its signature and description, generated from the sources.

## Install

```sh
npm install @ncotb/kerne-cli @ncotb/kerne-gui-build
```

Beside `@ncotb/kerne-cli`, at the same version: `kerne-cli serve` then serves this viewer with no option (`--client <dir>` names another build). `kerne-cli` works without it, `convert` and `step2json` never needing it and `serve` saying that it serves no viewer. ES modules only; Node 24.6 or later.

## Dependencies

None: the build holds everything the viewer loads.

## What it is

`dist/` is the viewer as `npm run build -w @ncotb/kerne-gui` writes it at this version: the page, its scripts and workers, and the WebAssembly modules of the backends, about 18 MB. It is any static server's to serve, at any path (its URLs are relative); what a server needs and what the viewer does are in [kerne-gui's README](https://github.com/ncotb/kerne/blob/main/packages/kerne-gui/README.md). The package exports where it is:

```ts
import { buildDir } from '@ncotb/kerne-gui-build';   // the directory holding index.html
```

In kerne's repository this package holds no build: the viewer's is `packages/kerne-gui/dist`, which `kerne-cli serve` run from a checkout serves, and the published package's is built as it's staged for npm (`scripts/npm-stage.ts`).

## License

AGPL-3.0-only (`LICENSE.txt`) for kerne's own code. The build bundles other works under their own licenses, among them OCCT (LGPL-2.1 with the Open CASCADE exception), SMLib (Apache-2.0), Eigen (MPL-2.0) and three.js (MIT): `dist/licenses.md` says what is under which license, with the license texts. Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/kerne-gui.
