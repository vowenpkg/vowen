#!/usr/bin/env node
// Claude Code PreToolUse hook — no-unsafe-delete-guard.
//
// Blocks a Bash `rm` that deletes RECURSIVELY or FORCES past protections.
//
// THE GAP THIS CLOSES, MEASURED. `code-style.md` has said for a long time that
// every delete routes through `safeDelete()` / `safeDeleteSync()` and that
// `rm -rf` is never used directly. Nothing enforced it: there was no Bash
// guard, no oxlint rule, and no check. An agent regenerating a mirror ran
// `rm -rf .agents` and every gate passed, because the only hooks naming
// `rm -rf` were the prompt-injection scanner and an unrelated nudge, and the
// revert guard's `git rm -rf` is a different command.
//
// A doctrine with a document and no code is a suggestion. This is the Bash half.
//
// WHY RECURSIVE AND FORCED, NOT ALL DELETES. `rm one-file.txt` is reversible
// attention: it names what it removes and stops there. `-r` deletes a tree the
// operator never enumerated, and `-f` suppresses the prompts and the errors
// that would otherwise reveal a wrong path. Those are the two flags that turn a
// typo into data loss, so those are what this refuses.
//
// `git rm` is NOT matched. It stages a tracked deletion that a revert undoes,
// and `no-revert-guard` already owns that ground; blocking it here would fire
// two guards for one action.
//
// Bypass: `Allow unsafe-delete bypass` typed verbatim in a recent user turn —
// for a deliberate tree removal the vowen scripts do not cover.

import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import { commandsFor } from '../_shared/shell/command.mts'
import { sortedStrings } from '../_shared/sorted-by.mts'

/**
 * Short flags that make an `rm` unsafe, as single letters.
 *
 * Read per-character so a cluster (`-rf`, `-fr`) is caught: matching whole
 * tokens would let the most common spelling of the dangerous form through.
 */
export const UNSAFE_RM_LETTERS: ReadonlySet<string> = new Set(['f', 'r', 'R'])

/**
 * Long flags with the same effect as the short ones above.
 */
export const UNSAFE_RM_LONG_FLAGS: ReadonlySet<string> = new Set([
  '--force',
  '--recursive',
])

/**
 * The unsafe flags an `rm` argument list carries, if any.
 *
 * `--` ends flag parsing, so anything after it is a path even when it looks
 * like a flag. Pure + exported for the unit test.
 */
export function unsafeDeleteFlags(args: readonly string[]): string[] {
  const found: string[] = []
  for (let i = 0, { length } = args; i < length; i += 1) {
    const arg = args[i]!
    if (arg === '--') {
      break
    }
    if (UNSAFE_RM_LONG_FLAGS.has(arg)) {
      found.push(arg)
      continue
    }
    // A short cluster: one leading dash, then letters. `--force` is handled
    // above, and a bare `-` is a path, not a flag.
    if (!arg.startsWith('-') || arg.startsWith('--') || arg.length < 2) {
      continue
    }
    const letters = arg.slice(1).split('')
    for (let j = 0, count = letters.length; j < count; j += 1) {
      const letter = letters[j]!
      if (UNSAFE_RM_LETTERS.has(letter)) {
        found.push(`-${letter}`)
      }
    }
  }
  return found
}

/**
 * The unsafe `rm` this command line would run, if any.
 */
export function unsafeDeleteReason(command: string): string | undefined {
  for (const cmd of commandsFor(command, 'rm')) {
    const flags = unsafeDeleteFlags(cmd.args)
    if (flags.length > 0) {
      return `\`rm ${sortedStrings([...new Set(flags)]).join(' ')}\``
    }
  }
  return undefined
}

export const check = bashGuard(command => {
  const reason = unsafeDeleteReason(command)
  if (!reason) {
    return undefined
  }
  return block(
    `no-unsafe-delete-guard: ${reason} deletes a tree the command never enumerates.\n` +
      'Route deletes through safeDelete()/safeDeleteSync(), or a vowen script that wraps them.\n' +
      'fix: use the repo script for this cleanup, or name each path without -r/-f.',
  )
})

export const hook = defineHook({
  bypass: ['unsafe-delete'],
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
