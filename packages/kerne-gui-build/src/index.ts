// Where this package's build of the viewer is: dist/ beside src/ (and beside lib/, as published). The repository
// holds none here (scripts/npm-stage.ts builds the viewer into the staged package); a checkout's is kerne-gui's own
// dist/.

import { fileURLToPath } from 'node:url';

/**
 * The directory of the viewer's build this package holds (its `index.html` and all it loads), to serve as static
 * files. In the repository's checkout the directory doesn't exist: the build is made as the package is staged for
 * npm.
 */
export const buildDir: string = fileURLToPath(new URL('../dist', import.meta.url));
