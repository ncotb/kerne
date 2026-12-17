// Imported for its effect: cad-geom's module on this thread, as every host that meshes loads it at startup
// (tessellateScene's records measured here take the part's size from it; outlines and the bulge ask it too;
// GeometryError notReady before). host-modules.ts loads it with the area oracle.
import { init } from '@ncotb/cad-geom';

await init();
