#!/usr/bin/env node
import { kerneCli } from '../src/cli.ts';

process.exitCode = await kerneCli(process.argv.slice(2),
  { stdout: process.stdout, stderr: process.stderr, stdin: process.stdin });
