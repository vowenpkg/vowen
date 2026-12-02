#!/usr/bin/env node
/*
 * @file Claude Code PreToolUse hook - shell-substitution-in-message-guard.
 *
 * A backtick or `$(...)` inside a DOUBLE-quoted string is command
 * substitution. The shell runs it before the program ever sees the argument:
 *
 *   `git commit` -m "so every `pnpm run update` re-fetches the pack"
 *
 * does not write that sentence. It EXECUTES `pnpm run update`, splices the
 * output into the message, and commits the result. The prose is destroyed and
 * an unrelated command has mutated the repo.
 *
 * Measured, not theorised. That exact line ran in this repo: it executed a
 * dependency update, rewrote four manifest files, removed two
 * `patchedDependencies` keys - leaving the next `pnpm install` to die on
 * ERR_PNPM_UNUSED_PATCH - and committed a message with a dependency table
 * spliced into the middle of a sentence.
 *
 * BLOCKS rather than nudges, because the damage is done by the time anyone
 * reads the output: the substitution has already run. There is no "notice it
 * and undo" - the commit exists and the side effects landed.
 *
 * The fix is always the same shape and costs nothing: pass the message on
 * stdin, where no shell expansion happens at all.
 *
 *   `git commit` -F - <<'MSG'
 *   subject
 *
 *   body with `backticks` that stay literal
 *   MSG
 *
 * The quoted heredoc delimiter is what disables expansion, so it is spelled
 * literally in the fix line.
 *
 * SINGLE quotes are silent: `git commit -m 'uses `backticks` safely'` performs
 * no substitution and is the other correct spelling.
 *
 * Fails open on parse errors - a guard bug must not block every commit.
 */

import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import { verdictLine } from '../_shared/verdict.mts'

export const triggers: readonly string[] = ['git']

/**
 * Longest command echoed back in the Where line.
 */
const WHERE_MAX_LENGTH = 160

/**
 * Flags that take a message inline, where a double-quoted value is expanded.
 */
const MESSAGE_FLAGS = ['-m', '--message']

export interface SubstitutionHit {
  /**
   * The substitution as written, e.g. "`pnpm run update`" or "$(date)".
   */
  readonly expression: string
  /**
   * The flag whose value carries it.
   */
  readonly flag: string
}

/**
 * The double-quoted value following `flag`, or undefined when the flag is
 * absent or its value is not double-quoted.
 *
 * Deliberately naive about escaping: it reads to the next unescaped double
 * quote. A message containing an escaped quote still yields a prefix, and a
 * prefix is enough to spot a substitution.
 */
export function doubleQuotedValue(
  command: string,
  flag: string,
): string | undefined {
  const at = command.indexOf(`${flag} "`)
  if (at === -1) {
    return undefined
  }
  const start = at + flag.length + 2
  let i = start
  while (i < command.length) {
    if (
      command.charCodeAt(i) === 34 /* '"' */ &&
      command.charCodeAt(i - 1) !== 92 /* '\\' */
    ) {
      return command.slice(start, i)
    }
    i += 1
  }
  // Unterminated: the rest of the command is inside the quotes.
  return command.slice(start)
}

/**
 * The first command substitution inside a double-quoted message value, or
 * undefined when every message is literal.
 *
 * A backtick pair and `$(` are the two spellings the shell expands. An escaped
 * `\`` or `\$` is literal and is skipped.
 */
export function detectsSubstitution(
  command: string,
): SubstitutionHit | undefined {
  if (!/\bgit\b/.test(command)) {
    return undefined
  }
  for (let i = 0, { length } = MESSAGE_FLAGS; i < length; i += 1) {
    const flag = MESSAGE_FLAGS[i]!
    const value = doubleQuotedValue(command, flag)
    if (value === undefined) {
      continue
    }
    const backtick = /(?<!\\)`(?:[^`]*)`/.exec(value)
    if (backtick) {
      return { expression: backtick[0], flag }
    }
    const dollar = /(?<!\\)\$\((?:[^)]*)\)/.exec(value)
    if (dollar) {
      return { expression: dollar[0], flag }
    }
  }
  return undefined
}

/**
 * The single-line command echo for the Where section.
 */
export function summarizeCommand(command: string): string {
  const oneLine = command.replace(/\s+/gu, ' ').trim()
  return oneLine.length > WHERE_MAX_LENGTH
    ? `${oneLine.slice(0, WHERE_MAX_LENGTH - 1)}…`
    : oneLine
}

/**
 * The pithy block message: what the shell will actually do, where, and the one
 * fix.
 */
export function formatSubstitutionBlock(
  hit: SubstitutionHit,
  command: string,
): string {
  const inner = hit.expression.replace(/^[`$(]+|[`)]+$/g, '').trim()
  return [
    verdictLine(
      'block',
      'shell-substitution-in-message-guard',
      `${hit.expression} in a double-quoted ${hit.flag} RUNS \`${inner}\` and splices its output into the message.`,
    ),
    `where: ${summarizeCommand(command)}`,
    "fix: pass the message on stdin, where nothing expands - `git commit -F - <<'MSG'` … `MSG` - or single-quote it.",
    '',
  ].join('\n')
}

export const hook = defineHook({
  bypass: ['message-substitution'],
  check: bashGuard(command => {
    const hit = detectsSubstitution(command)
    if (hit === undefined) {
      return undefined
    }
    return block(formatSubstitutionBlock(hit, command))
  }),
  event: 'PreToolUse',
  matcher: ['Bash'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
