#!/usr/bin/env node
/**
 * `prediction-markets-mcp` executable entry point.
 */

import { runCli } from '../src/cli.js';

const exitCode = await runCli(process.argv.slice(2));
if (exitCode !== 0) {
  process.exitCode = exitCode;
}
