# gltf-export: developer notes

For work on `gltf-export`. What it writes is in its [`README.md`](../README.md).

## glTF-Transform and the codecs

- glTF-Transform's writer drops a node's TRS components within 1e-5 of the default (`bug29715_slow.stp`), so our exporter writes TRS back itself; an empty buffer is invalid glTF: remove it.
- `quantize()` in `@gltf-transform/functions` pulls in sharp (28 MB native) and moves meshes to child nodes: not used; meshopt's quantization is ours, per part mesh, its dequantization in the node matrix.
- **Draco:** edgebreaker reorders triangles and vertices (sequential keeps order, and compresses about as meshopt unreordered); glTF-Transform hands Draco a primitive's whole vertex accessor, so the quantization range is the whole part mesh's; Draco quantizes float generic attributes (12 bits: face ids came back wrong), so `_FACE` is an integer attribute, which it keeps exact; its encoder skips non-triangle primitives, saying so through the document's logger. `draco3dgltf` is CommonJS with browser and Node branches; its encoder `.wasm` is `draco3d`'s.
- **meshopt:** its FILTER encodes normals octahedrally and leaves positions as they are (quantize them first); it gains most in vertex-cache order, hence triangles reordered within each face.
- **`EXT_mesh_gpu_instancing`:** three.js's `GLTFLoader` (0.186.1) instances only triangle primitives and draws a `LINES` or `POINTS` mesh on an instanced node once, hence edges, curves and points stay a node per placement; instance transforms come before the node's (`NodeWorld * Instance * vertex`), so meshopt's dequantization goes into each instance. Over the corpus, 2,157 of 5,027 placed parts went into 425 instanced nodes.
- **The Khronos validator** (2.0.0-dev.3.10) doesn't know `KHR_node_visibility`, Draco, meshopt or `EXT_mesh_gpu_instancing` (`UNSUPPORTED_EXTENSION`, `UNUSED_OBJECT`), and keeps one message per issue (many bad indices exhaust memory): the checks decode and compare instead.

## Our extras

- **Mesh records are their own opt-in** (`meshRecords`, with `extras`; 3mf-export and step-export the same, kerne-cli's `--mesh-records`): a mesh's records (its parameters and a row per face of triage, from cad-scene's `meshRecordsJson`) are JSON that Draco and meshopt don't compress, often larger than the compressed geometry (the corpus's Draco GLBs about a quarter larger with them), and only our importers read them, so that a file read back needn't be judged again. `extras` alone carries what's small and wanted for picking and lookup; without records the importers judge the file's meshes as anyone's. Rejected: records in `extras` (every export with extras pays for them); a compact binary form in a buffer view (smaller, but a second format to keep beside the JSON and STEP's text, for a gain only our own reader sees).

## Backlog

- Vertex merging with equal position and normal would shrink glTF and three.js meshes losslessly; unmeasured.
