#!/usr/bin/env node
// Claude Code PreToolUse hook — test-dir-name-guard.
//
// BLOCKS the creation of a test directory under any name but `test/`. The keel
// spells it one way, so a glob, a vitest project, a coverage lane and a tooling
// path can each be written once instead of once per spelling:
//   - `tests` — the plural drift, the common one
//   - `__tests__` — the jest layout
//   - `spec` / `specs` — the rspec layout
//
// Two surfaces, one rule. An Edit / Write / MultiEdit whose `file_path` carries
// a blocked segment creates the directory as a side effect, and a Bash `mkdir`
// names it outright. Both are caught before the directory exists, because the
// cost of a second spelling is paid later: a repo carrying both `test/` and
// `tests/` needs two vitest configs, and every keel script that walks tests has
// to learn the fork.
//
// A path inside `node_modules/` or `upstream/` is another project's layout and
// is left alone.
//
// Bypass slug: `test-dir-name`.

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import {
  bashGuard,
  block,
  defineHook,
  editGuard,
  runHook,
} from '../_shared/guard.mts'
import { parseCommands } from '../_shared/shell-command.mts'

import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'

export const triggers: readonly string[] = ['spec', 'tests']

/**
 * The directory names that mean "tests" and are not `test`.
 */
export const BLOCKED_TEST_DIR_NAMES: ReadonlySet<string> = new Set([
  '__tests__',
  'spec',
  'specs',
  'tests',
])

/**
 * Segments that hand the rest of a path to another project's conventions.
 */
const FOREIGN_ROOT_SEGMENTS: ReadonlySet<string> = new Set([
  'node_modules',
  'upstream',
])

/**
 * The first blocked test-directory segment in `filePath`, or undefined.
 *
 * Normalized first so a Windows-separated path reads the same way, and cut
 * short at a vendored root because the layout inside one is not ours to name.
 */
export function blockedTestDirSegment(filePath: string): string | undefined {
  const segments = normalizePath(filePath).split('/').filter(Boolean)
  for (let i = 0, { length } = segments; i < length; i += 1) {
    const segment = segments[i]!
    if (FOREIGN_ROOT_SEGMENTS.has(segment)) {
      return undefined
    }
    if (BLOCKED_TEST_DIR_NAMES.has(segment)) {
      return segment
    }
  }
  return undefined
}

/**
 * The first `mkdir` operand naming a blocked test directory, or undefined.
 *
 * Parsed with the shared tokenizer rather than a regex so a chain, a quoted
 * operand and a leading `NAME=value` assignment all read correctly, and so a
 * `tests` mentioned in a sibling command can never fire.
 */
export function detectBlockedMkdir(command: string): string | undefined {
  const commands = parseCommands(command)
  for (let i = 0, { length } = commands; i < length; i += 1) {
    const cmd = commands[i]!
    if (cmd.binary !== 'mkdir') {
      continue
    }
    const operands = cmd.args.filter(arg => !arg.startsWith('-'))
    for (let j = 0, { length: olen } = operands; j < olen; j += 1) {
      if (blockedTestDirSegment(operands[j]!)) {
        return operands[j]!
      }
    }
  }
  return undefined
}

/**
 * The block text for one offending target.
 */
export function message(target: string, segment: string): string {
  return [
    `test-dir-name-guard: a test directory named \`${segment}\` - the keel spells it \`test/\` everywhere, so one glob covers every repo.`,
    `where: ${target}`,
    'fix: put it under `test/` instead, nesting freely below (`test/unit/`, `test/e2e/`).',
  ].join('\n')
}

const editCheck = editGuard((filePath): GuardResult => {
  const segment = blockedTestDirSegment(filePath)
  return segment ? block(message(filePath, segment)) : undefined
})

const bashCheck = bashGuard((command): GuardResult => {
  const target = detectBlockedMkdir(command)
  if (!target) {
    return undefined
  }
  return block(message(target, blockedTestDirSegment(target)!))
})

export async function check(payload: ToolCallPayload): Promise<GuardResult> {
  return (await editCheck(payload)) ?? (await bashCheck(payload))
}

export const hook = defineHook({
  bypass: ['test-dir-name'],
  check,
  event: 'PreToolUse',
  matcher: ['Bash', 'Edit', 'MultiEdit', 'Write'],
  triggers,
  type: 'guard',
})

void runHook(hook, import.meta.url)
