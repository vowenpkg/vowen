// MIT licensed. See LICENSE in the generated library.

/**
 * @file Types + `COMMON_FLAGS` table for argv flag parsing. Split out of
 *   `exe/argv/flags.ts` for size hygiene. Pure values + types only; no I/O or
 *   runtime side effects so this module stays cheap to import everywhere.
 */

/**
 * Flag values object from parsed arguments.
 */

/**
 * Accepted input types for flag checking functions. Can be parsed flag values,
 * process.argv array, or undefined (uses process.argv).
 */

/**
 * Common flag definitions for parseArgs configuration. Can be spread into
 * parseArgs options for consistency.
 */
export const COMMON_FLAGS = {
  all: {
    type: 'boolean',
    default: false,
    description: 'Target all files',
  },
  changed: {
    type: 'boolean',
    default: false,
    description: 'Target changed files',
  },
  cover: {
    type: 'boolean',
    default: false,
    description: 'Run with coverage (alias)',
  },
  coverage: {
    type: 'boolean',
    default: false,
    description: 'Run with coverage',
  },
  debug: {
    type: 'boolean',
    default: false,
    description: 'Enable debug output',
  },
  describe: {
    type: 'boolean',
    default: false,
    description:
      'Print what this tool does and exit; with --json, a machine-readable command manifest',
  },
  'dry-run': {
    type: 'boolean',
    default: false,
    description: 'Perform a dry run',
  },
  fix: {
    type: 'boolean',
    default: false,
    description: 'Automatically fix issues',
  },
  force: {
    type: 'boolean',
    default: false,
    description: 'Force the operation',
  },
  help: {
    type: 'boolean',
    default: false,
    short: 'h',
    description: 'Show help',
  },
  json: {
    type: 'boolean',
    default: false,
    description: 'Output as JSON',
  },
  quiet: {
    type: 'boolean',
    default: false,
    short: 'q',
    description: 'Suppress output',
  },
  silent: {
    type: 'boolean',
    default: false,
    description: 'Suppress all output',
  },
  staged: {
    type: 'boolean',
    default: false,
    description: 'Target staged files',
  },
  update: {
    type: 'boolean',
    default: false,
    short: 'u',
    description: 'Update snapshots/deps',
  },
  verbose: {
    type: 'boolean',
    default: false,
    short: 'v',
    description: 'Verbose output',
  },
  watch: {
    type: 'boolean',
    default: false,
    short: 'w',
    description: 'Watch mode',
  },
}
