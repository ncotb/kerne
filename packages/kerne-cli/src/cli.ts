// kerne-cli: the command, its first argument the subcommand, the rest that subcommand's (each with its own --help).
// See the package's README.md.

import { convert, type ConvertOptions } from './convert.ts';
import { pack, unpack } from './pack.ts';
import { serve, type ServeRunOptions } from './serve.ts';
import { type Io, step2json } from './step2json.ts';

/** A subcommand's run: its arguments (those after its name) to its exit code. */
type Run = (argv: string[], io: Io, opts: ConvertOptions, serveOpts: ServeRunOptions) => Promise<number>;

/** The subcommands, each with its run and the line the usage gives it. */
const SUBCOMMANDS: Record<'convert' | 'pack' | 'serve' | 'step2json' | 'unpack', { run: Run; description: string }> = {
  convert: { run: convert,
    description: 'a model file (STEP, glTF, 3MF, STL, OBJ) to a tessellated format (glTF, 3MF, STL, OBJ) or STEP' },
  pack: { run: (argv, io) => pack(argv, io),
    description: 'a kerne file\'s pair, its text and the binary beside it, into one packed file' },
  serve: { run: (argv, io, _opts, serveOpts) => serve(argv, io, serveOpts),
    description: 'one CAD session served to kerne viewers as its clients, until interrupted' },
  step2json: { run: (argv, io) => step2json(argv, io),
    description: 'STEP to JSON: every instance losslessly, or the product structure' },
  unpack: { run: (argv, io) => unpack(argv, io),
    description: 'a packed kerne file into its pair, the text and the binary beside it' },
};

/** A subcommand's name. */
export type Subcommand = keyof typeof SUBCOMMANDS;

const USAGE = `Usage: kerne-cli <subcommand> [options] ...

Subcommands:
${Object.entries(SUBCOMMANDS).map(([k, s]) => `  ${k.padEnd(11)}${s.description}`).join('\n')}

'kerne-cli <subcommand> --help' shows a subcommand's options.
`;

/**
 * Run kerne-cli with these arguments; returns the exit code: the subcommand's, or 0 for --help and 1 (the usage on
 * standard error) without a subcommand or with one it doesn't know. opts reach convert, serveOpts serve.
 */
export async function kerneCli(argv: string[], io: Io, opts: ConvertOptions = {}, serveOpts: ServeRunOptions = {}):
  Promise<number> {
  const [name, ...rest] = argv;
  if (name === '-h' || name === '--help') { io.stdout.write(USAGE); return 0; }
  if (name === undefined) { io.stderr.write(USAGE); return 1; }
  if (!Object.hasOwn(SUBCOMMANDS, name)) {
    io.stderr.write(`kerne-cli: unknown subcommand '${name}'\n\n${USAGE}`);
    return 1;
  }
  return SUBCOMMANDS[name as Subcommand].run(rest, io, opts, serveOpts);
}
