// kerne-cli pack and unpack: kerne's own file between its two forms, one packed file and the pair of a text file
// with its binary beside it. See the package's README.md.

import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { isFileProblem, pack as packBytes, unpack as unpackBytes } from '@ncotb/kerne-file';
import type { Io } from './step2json.ts';

const PACK_USAGE = `Usage: kerne-cli pack -o <packed file> <text file> <binary file>

Packs a kerne file's pair, the operation tree's text and the binary beside it, into one file. The binary's
entries are moved as they are stored, so packing and unpacking change no bytes of the text or of any blob.

Options:
  -o, --output <file>    the packed file to write (required)
  -h, --help             show this help
`;

const UNPACK_USAGE = `Usage: kerne-cli unpack -o <text file> -b <binary file> <packed file>

Unpacks a packed kerne file into its pair: the operation tree's text, for diffs and version control, and the
binary beside it, which holds everything else.

Options:
  -o, --output <file>    the text file to write (required)
  -b, --binary <file>    the binary file to write (required)
  -h, --help             show this help
`;

/** A file's bytes, or undefined with the reason said on standard error. */
function readFile(command: string, file: string, io: Io): Uint8Array | undefined {
  try {
    return fs.readFileSync(file);
  } catch (e) {
    io.stderr.write(`kerne-cli ${command}: can't read ${file}: ${(e as Error).message}\n`);
    return undefined;
  }
}

/** Pieces written to a file with backpressure; false, with the reason on standard error, where that fails. */
async function writeFile(command: string, file: string, pieces: Iterable<Uint8Array>, io: Io): Promise<boolean> {
  try {
    const out = fs.createWriteStream(file);
    const done = new Promise<void>((resolve, reject) => { out.once('error', reject); out.once('finish', resolve); });
    done.catch(() => {});
    for (const piece of pieces) {
      // A failed stream never drains: its error ends the wait.
      if (!out.write(piece)) await Promise.race([new Promise<void>((resolve) => out.once('drain', resolve)), done]);
    }
    out.end();
    await done;
    return true;
  } catch (e) {
    io.stderr.write(`kerne-cli ${command}: can't write ${file}: ${(e as Error).message}\n`);
    return false;
  }
}

/**
 * Run kerne-cli pack with these arguments (those after the subcommand); returns the exit code (0 success, 1 usage
 * error, 2 where a file can't be read or written or the binary is no container).
 */
export async function pack(argv: string[], io: Io): Promise<number> {
  let args;
  try {
    args = parseArgs({ args: argv, allowPositionals: true, options: {
      output: { type: 'string', short: 'o' },
      help: { type: 'boolean', short: 'h', default: false },
    } });
  } catch (e) {
    io.stderr.write(`kerne-cli pack: ${(e as Error).message}\n\n${PACK_USAGE}`);
    return 1;
  }
  if (args.values.help) { io.stdout.write(PACK_USAGE); return 0; }
  const usage = (msg: string) => { io.stderr.write(`kerne-cli pack: ${msg}\n\n${PACK_USAGE}`); return 1; };
  const [textFile, binaryFile] = args.positionals;
  if (textFile === undefined || binaryFile === undefined || args.positionals.length !== 2) {
    return usage('expected the text file and the binary file');
  }
  if (args.values.output === undefined) return usage('expected --output');
  const text = readFile('pack', textFile, io);
  const binary = text && readFile('pack', binaryFile, io);
  if (!text || !binary) return 2;
  const packed = packBytes(text, binary);
  if (isFileProblem(packed)) {
    io.stderr.write(`kerne-cli pack: ${binaryFile}: ${packed.message}\n`);
    return 2;
  }
  return await writeFile('pack', args.values.output, packed, io) ? 0 : 2;
}

/**
 * Run kerne-cli unpack with these arguments (those after the subcommand); returns the exit code (0 success, 1 usage
 * error, 2 where a file can't be read or written or the input is no packed file). Nothing is written unless the
 * input reads.
 */
export async function unpack(argv: string[], io: Io): Promise<number> {
  let args;
  try {
    args = parseArgs({ args: argv, allowPositionals: true, options: {
      output: { type: 'string', short: 'o' },
      binary: { type: 'string', short: 'b' },
      help: { type: 'boolean', short: 'h', default: false },
    } });
  } catch (e) {
    io.stderr.write(`kerne-cli unpack: ${(e as Error).message}\n\n${UNPACK_USAGE}`);
    return 1;
  }
  if (args.values.help) { io.stdout.write(UNPACK_USAGE); return 0; }
  const usage = (msg: string) => { io.stderr.write(`kerne-cli unpack: ${msg}\n\n${UNPACK_USAGE}`); return 1; };
  const [packedFile] = args.positionals;
  if (packedFile === undefined || args.positionals.length !== 1) return usage('expected one packed file');
  const { output, binary } = args.values;
  if (output === undefined) return usage('expected --output');
  if (binary === undefined) return usage('expected --binary');
  const packed = readFile('unpack', packedFile, io);
  if (!packed) return 2;
  const pair = unpackBytes(packed);
  if (isFileProblem(pair)) {
    io.stderr.write(`kerne-cli unpack: ${packedFile}: ${pair.message}\n`);
    return 2;
  }
  return await writeFile('unpack', output, [pair.text], io) && await writeFile('unpack', binary, pair.binary, io)
    ? 0 : 2;
}
