# @ncotb/vite

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

The Vite setup for apps built on kerne's packages: browser stubs, module workers, no pre-bundling of kerne, precaching of its WebAssembly modules, a licenses.md.

**API reference:** [@ncotb/vite](https://ncotb.github.io/kerne/api/modules/_ncotb_vite.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

<!--typst-begin-exclude-->
Contents:

* [Install](#install)
* [Dependencies](#dependencies)
* [Use](#use)
* [Documentation](#documentation)
* [License](#license)
<!--typst-end-exclude-->

## Install

```sh
npm install @ncotb/vite
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

- [`vite`](https://www.npmjs.com/package/vite): a peer dependency: the preset is Vite configuration and plugins, for the app's own Vite.

## Use

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { kerne, kerneWorkbox, licenses, VITE_LICENSES } from '@ncotb/vite';

export default defineConfig({
  plugins: [...kerne(), licenses({ app: 'my-app' }), VitePWA({ workbox: { ...kerneWorkbox } })],
  build: { license: { fileName: VITE_LICENSES } },
});
```

`kerne()` stubs `node:fs` and `node:path` for the browser, makes workers modules, keeps kerne's packages out of the dev server's pre-bundling (which breaks how they find their workers and WebAssembly modules) handles their JSON imports and leaves their Node-API bindings, which only Node loads, out of a build; `kerneWorkbox` precaches the WebAssembly modules for offline use; `licenses()` writes a build's `licenses.md`.

### The API

**[The API reference](https://ncotb.github.io/kerne/api/modules/_ncotb_vite.html)** has every exported name with its signature and description, generated from the sources.

**Where to start:** [`kerne`](https://ncotb.github.io/kerne/api/functions/_ncotb_vite.kerne.html) returns the Vite plugins an app on kerne's packages needs; [`licenses`](https://ncotb.github.io/kerne/api/functions/_ncotb_vite.licenses.html) writes a build's `licenses.md` ([`LicensesOptions`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_vite.LicensesOptions.html)), from Vite's own list at [`VITE_LICENSES`](https://ncotb.github.io/kerne/api/variables/_ncotb_vite.VITE_LICENSES.html); [`kerneWorkbox`](https://ncotb.github.io/kerne/api/variables/_ncotb_vite.kerneWorkbox.html) is the Workbox options that precache the WebAssembly modules. The rest are one of `kerne()`'s plugins ([`jsonImports`](https://ncotb.github.io/kerne/api/functions/_ncotb_vite.jsonImports.html)) and the packages it keeps out of pre-bundling ([`KERNE_PACKAGES`](https://ncotb.github.io/kerne/api/variables/_ncotb_vite.KERNE_PACKAGES.html)).

## Documentation

The [kerne README](https://github.com/ncotb/kerne#readme) documents the packages (its "Packages" section), the tools and the architecture.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/vite.
