/**
 * @file Shared parsing of `gh pr create` / `gh pr new` Bash commands. The
 *   no-pr-from-default-branch-guard (vets the PR HEAD) and
 *   no-pr-from-default-checkout-guard (vets the checkout the command runs
 *   from) are twins gating the same invocation shape; they share this ONE
 *   detector so the two can never drift. Detection rides the
 *   shell-quote-backed AST parser, never a raw regex over the command string,
 *   so `&&` chains, quoting, and `$(…)` substitution are handled and a
 *   literal "gh pr create" inside a grep string can't false-fire.
 */

import { commandsFor } from '../shell/command.mts'

import type { Command } from '../shell/command.mts'

const GH_VALUE_TAKING_GLOBAL_FLAGS: ReadonlySet<string> = new Set([
  '--config-file',
  '--hostname',
  '--repo',
  '-R',
])

const PR_CREATE_VALUE_FLAGS: ReadonlyArray<readonly [string, string]> = [
  ['--assignee', '-a'],
  ['--base', '-B'],
  ['--body', '-b'],
  ['--body-file', '-F'],
  ['--head', '-H'],
  ['--label', '-l'],
  ['--milestone', '-m'],
  ['--project', '-p'],
  ['--recover', ''],
  ['--reviewer', '-r'],
  ['--template', '-T'],
  ['--title', '-t'],
]

export interface GhPrCreateInvocation {
  readonly head: string | undefined
  readonly headPresent: boolean
}

/**
 * The first `gh pr create` / `gh pr new` command segment, or undefined.
 */
export function ghPrCreateCommand(command: string): Command | undefined {
  return ghPrCreateCommands(command)[0]
}

/**
 * Every `gh pr create` / `gh pr new` command segment of `command`.
 */
export function ghPrCreateCommands(command: string): Command[] {
  return commandsFor(command, 'gh').filter(c => isGhPrCreateCmd(c))
}

/**
 * True when the command opens a PR (`gh pr create` / `gh pr new`).
 */
export function isGhPrCreate(command: string): boolean {
  return ghPrCreateCommand(command) !== undefined
}

/**
 * True when a parsed `gh` segment is a `pr create` / `pr new`. The verb is
 * the first two non-flag args after the binary, so `gh repo create` (a
 * different subcommand) does not match.
 */
export function isGhPrCreateCmd(c: Command): boolean {
  return ghPrCreateOptions(c) !== undefined
}

/**
 * Parsed options for one PR creation command, or undefined for another binary,
 * another subcommand, or a help-only invocation.
 */
export function ghPrCreateOptions(
  c: Command,
): GhPrCreateInvocation | undefined {
  if (c.binary !== 'gh') {
    return undefined
  }
  const createArgs = ghPrCreateArgs(c.args)
  if (!createArgs) {
    return undefined
  }
  let head: string | undefined
  let headPresent = false
  for (let i = 0, { length } = createArgs; i < length; i += 1) {
    const arg = createArgs[i]!
    if (arg === '--') {
      break
    }
    if (arg === '--help' || arg === '-h') {
      return undefined
    }
    const valueFlag = PR_CREATE_VALUE_FLAGS.find(
      ([long, short]) => arg === long || (short !== '' && arg === short),
    )
    if (valueFlag) {
      const { 0: long } = valueFlag
      const next = createArgs[i + 1]
      if (long === '--head') {
        headPresent = true
        head = next && !next.startsWith('-') ? next : undefined
      }
      i += 1
      continue
    }
    const joinedValueFlag = PR_CREATE_VALUE_FLAGS.find(
      ([long, short]) =>
        arg.startsWith(`${long}=`) ||
        (short !== '' && arg.startsWith(short) && arg.length > short.length),
    )
    if (joinedValueFlag) {
      const { 0: long, 1: short } = joinedValueFlag
      if (long === '--head') {
        headPresent = true
        const prefix = arg.startsWith(`${long}=`) ? `${long}=` : short
        head = arg.slice(prefix.length).replace(/^=/u, '') || undefined
      }
      continue
    }
  }
  return { head, headPresent }
}

function ghPrCreateArgs(
  args: readonly string[],
): readonly string[] | undefined {
  const words: string[] = []
  for (let i = 0, { length } = args; i < length; i += 1) {
    const arg = args[i]!
    if (GH_VALUE_TAKING_GLOBAL_FLAGS.has(arg)) {
      i += 1
      continue
    }
    if (isJoinedGhGlobalOption(arg)) {
      continue
    }
    if (arg === '--help' || arg === '-h') {
      return undefined
    }
    if (arg.startsWith('-') && words.length === 0) {
      continue
    }
    words.push(arg)
    if (words.length === 1 && words[0] !== 'pr') {
      return undefined
    }
    if (words.length === 2) {
      return words[1] === 'create' || words[1] === 'new'
        ? args.slice(i + 1)
        : undefined
    }
  }
  return undefined
}

function isJoinedGhGlobalOption(arg: string): boolean {
  return (
    arg.startsWith('--config-file=') ||
    arg.startsWith('--hostname=') ||
    arg.startsWith('--repo=') ||
    (arg.startsWith('-R') && arg.length > 2)
  )
}
