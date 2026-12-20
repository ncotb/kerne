// The viewer's tessellation worker: kerne-workers' Web Worker side with the backends imported here, statically, so
// that Vite bundles them (and their WebAssembly) into the build; the pool names them by these keys. cad-heal too, for
// its healJob (model-load.ts heals parts in these workers), and cad-scene for its tidyJob (the fallback's tidying of a
// part, tessellation.ts's poolTidier), and kerne-workers' triage job (each part's mesh triaged under its target here,
// tessellation.ts's TRIAGE_MODULE).

import './dispose-symbols.ts';
import * as occt from '@ncotb/kerne-occt';
import * as smlib from '@ncotb/kerne-smlib';
import * as kerne from '@ncotb/tess-kerne';
import * as heal from '@ncotb/cad-heal';
import * as scene from '@ncotb/cad-scene';
import * as triage from '@ncotb/kerne-workers/triage-job';
import { serveWebWorker } from '@ncotb/kerne-workers/web-worker';

serveWebWorker({ '@ncotb/kerne-occt': occt, '@ncotb/kerne-smlib': smlib, '@ncotb/tess-kerne': kerne,
  '@ncotb/cad-heal': heal, '@ncotb/cad-scene': scene, '@ncotb/kerne-workers/triage-job': triage });
