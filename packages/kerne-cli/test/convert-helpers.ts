// What convert's tests (convert*.test.ts, split so node --test runs them as parallel processes) share: the corpus
// files, whether the backends are built, a scratch directory per process, and convert run in process.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { DiagnosticCode, DiagnosticData } from '@ncotb/cad-scene';
import { type RefusalCode, type RefusalData, type SaidDiagnostic, convert, type ConvertRefusal,
  type ConvertSummary } from '../src/index.ts';

export const root = path.resolve(import.meta.dirname, '../../..');
export const cube = path.join(root,
  'test_corpus/third_party/occt-import-js/test/testfiles/cube-10x10mm/Cube 10x10.stp');
export const assembly = path.join(root,
  'test_corpus/third_party/gkv311-opencascade-dataset/step/as1-oc-214-mat.stp');
export const wireframe = path.join(root,
  'test_corpus/third_party/gkv311-opencascade-dataset/step/trj4_k1_geo-pe-203.stp');
export const occtBuilt = fs.existsSync(path.join(root, 'packages/kerne-occt/dist/kerne_occt.wasm'));
export const smlibBuilt = fs.existsSync(path.join(root, 'packages/kerne-smlib/dist/kerne_smlib.wasm'));
export const kerneBuilt = fs.existsSync(path.join(root, 'packages/tess-kerne/dist/tess_kerne.wasm'));
export const skip = !occtBuilt ? 'kerne-occt not built' : !fs.existsSync(assembly) ? 'corpus not fetched' : false;

export const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'convert-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));

export function sink() {
  const chunks: Buffer[] = [];
  const stream = new Writable({ write(c, _e, cb) { chunks.push(Buffer.from(c)); cb(); } });
  return { stream, text: () => Buffer.concat(chunks).toString('utf8'),
    bytes: () => new Uint8Array(Buffer.concat(chunks)) };
}
/**
 * convert run in process: its exit code, its output, its summary as data (absent where it stopped before one) and
 * why it stopped before converting (absent where it didn't).
 */
export async function run(args: string[], stdin: Readable = Readable.from([])) {
  const out = sink(), err = sink();
  let summary: ConvertSummary | undefined, refused: ConvertRefusal | undefined;
  const code = await convert(args, { stdout: out.stream, stderr: err.stream, stdin },
    { onSummary: (s) => { summary = s; }, onRefused: (r) => { refused = r; } });
  return { code, stdout: out.text(), stdoutBytes: out.bytes(), stderr: err.text(), summary, refused };
}

/** The diagnostics a run said with `code`, narrowed (hasCode). */
export function saidWith<C extends DiagnosticCode>(r: { summary?: ConvertSummary }, code: C) {
  type Said = SaidDiagnostic & { code: C; data: DiagnosticData[C] };
  return (r.summary?.diagnostics.list ?? []).filter((d): d is Said => d.code === code);
}
/** Uncompressed glTF's options: what `load` reads (three.js's loader decodes Draco only with its decoder). */
export const NONE = ['--gltf-compression', 'none'];
/** A GLB, uncompressed (NONE), as three.js's GLTFLoader reads it: its scene. */
export const load = async (bytes: Uint8Array) => (await new GLTFLoader().parseAsync(
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, '')).scene;
/** The GLB at `file`, loaded. */
export const loadFile = (file: string) => load(fs.readFileSync(file));
export const triangles = (o: THREE.Object3D) => {
  let n = 0;
  o.traverse((x) => { if (x instanceof THREE.Mesh) n += x.geometry.index!.count / 3; });
  return n;
};

export const hidden = path.join(root,
  'test_corpus/third_party/nist-pmi-models/NIST-PMI-STEP-Files/NIST-PMI-STEP-Files/nist_ctc_02_asme1_ap242-e2.stp');

/** A run's refusal's data where it's `code`'s, narrowed. */
export const refusedWith = <C extends RefusalCode>(r: { refused?: ConvertRefusal }, code: C) =>
  (r.refused?.code === code ? r.refused.data as RefusalData[C] : undefined);

/** A refusal as [exit code, refusal code, data], for comparing whole. */
export const refusal = (r: { code: number; refused?: ConvertRefusal }) => [r.code, r.refused?.code, r.refused?.data];
