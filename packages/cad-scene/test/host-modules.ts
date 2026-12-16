// Imported for its effect: what every host that meshes and judges loads at startup (kerne-workers' oracleHere does
// the same): cad-oracle as this thread's area oracle (cad-scene has none of its own; asking with none set throws
// AreaOracleError) and cad-geom's module (outlines, the bulge and healing ask it synchronously; GeometryError
// notReady before). A test that sets another oracle sets this one back after (AREA_ORACLE).
import { init as initGeom } from '@ncotb/cad-geom';
import { areaOracle, init } from '@ncotb/cad-oracle';
import { setAreaOracle } from '../src/index.ts';

export const AREA_ORACLE = areaOracle(await init());
setAreaOracle(AREA_ORACLE);
await initGeom();
