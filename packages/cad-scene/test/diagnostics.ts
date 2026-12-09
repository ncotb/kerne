// Tests' view of diagnostics: what logic reads (severity, code, data, source), the words left out, as no test but a
// builder's own may compare them.
import type { Diagnostic } from '../src/index.ts';

/** A diagnostic without its message. */
export const unworded = ({ message: _, ...rest }: Diagnostic): Omit<Diagnostic, 'message'> => rest;
