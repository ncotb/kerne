// kerne-cli pack and unpack: kerne's own file between its two forms, one packed file and the pair of a text file
// with its binary beside it. See the package's README.md.

import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { BINARY_EXTENSION, isFileProblem, pack as packBytes, PACKED_EXTENSION, TEXT_EXTENSION,
  unpack as unpackBytes } from '@ncotb/kerne-file';
import type { Io } from './step2json.ts';

const PACK_USAGE = `Usage: kerne-cli pack [options] <file${TEXT_EXTENSION}> [<binary file>]

Packs a kerne file's pair, the operation tree's text (${TEXT_EXTENSION}) and the binary beside it (${BINARY_EXTENSION}), into one
packed file (${PACKED_EXTENSION}). The binary's entries are moved as they are stored, so packing and unpacking change no
bytes of the text or of any blob.

Options:
  -o, --output <file>    the packed file to write (default: the text file's name, as ${PACKED_EXTENSION})
  -f, --force            overwrite a file that is there under a default name
  -h, --help             show this help

Without a binary file, the binary is the text file's name as ${BINARY_EXTENSION}. The defaults need a text file named
${TEXT_EXTENSION}. A file named with -o is overwritten without asking.
`;

const UNPACK_USAGE = `Usage: kerne-cli unpack [options] <file${PACKED_EXTENSION}>

Unpacks a packed kerne file (${PACKED_EXTENSION}) into its pair: the operation tree's text (${TEXT_EXTENSION}), for diffs and version
control, and the binary beside it (${BINARY_EXTENSION}), which holds everything else.

Options:
  -o, --output <file>    the text file to write (default: the packed file's name, as ${TEXT_EXTENSION})
  -b, --binary <file>    the binary file to write (default: the packed file's name, as ${BINARY_EXTENSION})
  -f, --force            overwrite a file that is there under a default name
  -h, --help             show this help

The defaults need a packed file named ${PACKED_EXTENSION}. A file named with -o or -b is overwritten without asking.
`;

/** A file's name with one extension swapped for another, or undefined where it doesn't end in the first. */
function renamed(file: string, from: string, to: string): string | undefined {
  return file.toLowerCase().endsWith(from) ? file.slice(0, -from.length) + to : undefined;
}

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

/** Says that a file under a default name is there already; the exit code for it. */
function refused(command: string, file: string, io: Io): number {
  io.stderr.write(`kerne-cli ${command}: ${file} is there already: --force overwrites it\n`);
  return 2;
}

/**
 * Run kerne-cli pack with these arguments (those after the subcommand); returns the exit code (0 success, 1 usage
 * error, 2 where a file can't be read or written, the binary is no container, or a file is there already under a
 * default name without --force).
 */
export async function pack(argv: string[], io: Io): Promise<number> {
  let args;
  try {
    args = parseArgs({ args: argv, allowPositionals: true, options: {
      output: { type: 'string', short: 'o' },
      force: { type: 'boolean', short: 'f', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    } });
  } catch (e) {
    io.stderr.write(`kerne-cli pack: ${(e as Error).message}\n\n${PACK_USAGE}`);
    return 1;
  }
  if (args.values.help) { io.stdout.write(PACK_USAGE); return 0; }
  const usage = (msg: string) => { io.stderr.write(`kerne-cli pack: ${msg}\n\n${PACK_USAGE}`); return 1; };
  const textFile = args.positionals[0];
  if (textFile === undefined || args.positionals.length > 2) {
    return usage('expected the text file, and at most the binary file after it');
  }
  const binaryFile = args.positionals[1] ?? renamed(textFile, TEXT_EXTENSION, BINARY_EXTENSION);
  if (binaryFile === undefined) {
    return usage(`expected the binary file, the text file not being named ${TEXT_EXTENSION}`);
  }
  const output = args.values.output ?? renamed(textFile, TEXT_EXTENSION, PACKED_EXTENSION);
  if (output === undefined) return usage(`expected --output, the text file not being named ${TEXT_EXTENSION}`);
  if (args.values.output === undefined && !args.values.force && fs.existsSync(output)) {
    return refused('pack', output, io);
  }
  const text = readFile('pack', textFile, io);
  const binary = text && readFile('pack', binaryFile, io);
  if (!text || !binary) return 2;
  const packed = packBytes(text, binary);
  if (isFileProblem(packed)) {
    io.stderr.write(`kerne-cli pack: ${binaryFile}: ${packed.message}\n`);
    return 2;
  }
  return await writeFile('pack', output, packed, io) ? 0 : 2;
}

/**
 * Run kerne-cli unpack with these arguments (those after the subcommand); returns the exit code (0 success, 1 usage
 * error, 2 where a file can't be read or written, the input is no packed file, or a file is there already under a
 * default name without --force). Nothing is written unless the input reads.
 */
export async function unpack(argv: string[], io: Io): Promise<number> {
  let args;
  try {
    args = parseArgs({ args: argv, allowPositionals: true, options: {
      output: { type: 'string', short: 'o' },
      binary: { type: 'string', short: 'b' },
      force: { type: 'boolean', short: 'f', default: false },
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
  const output = args.values.output ?? renamed(packedFile, PACKED_EXTENSION, TEXT_EXTENSION);
  if (output === undefined) return usage(`expected --output, the packed file not being named ${PACKED_EXTENSION}`);
  const binary = args.values.binary ?? renamed(packedFile, PACKED_EXTENSION, BINARY_EXTENSION);
  if (binary === undefined) return usage(`expected --binary, the packed file not being named ${PACKED_EXTENSION}`);
  if (!args.values.force) {
    if (args.values.output === undefined && fs.existsSync(output)) return refused('unpack', output, io);
    if (args.values.binary === undefined && fs.existsSync(binary)) return refused('unpack', binary, io);
  }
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
