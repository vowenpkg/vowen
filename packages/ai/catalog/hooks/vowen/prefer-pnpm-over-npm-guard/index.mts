#!/usr/bin/env node
/**
 * @file Claude Code PreToolUse hook — prefer-pnpm-over-npm-guard. BLOCKS a Bash
 *   command that runs a mapped npm, Yarn, or Bun subcommand, and names the pnpm
 *   form to run instead. Why: a vowen repo declares `devEngines` and `engines`
 *   the ambient npm often fails, so `npm view` dies on `EBADDEVENGINES` before
 *   it reads anything — the agent then reaches past the package manager for a
 *   raw registry fetch and leaves the project's pnpm tooling. Only npm 12.1
 *   subcommands with an equivalent pnpm 12.6 command are redirected.
 *   Registry-account verbs (`login`, `whoami`, `publish`, `access`, `token`,
 *   `stage`) stay with npm, because they own the npm authentication and publish
 *   lanes. Direct-fetch commands remain with no-pm-exec-guard. Aube stays
 *   allowed; its commands are not in this redirect map.
 *   Detection tokenizes at command position via the shared `parseCommands`
 *   parser, so prose that merely mentions npm — a commit message, a grep
 *   pattern — stays ONE token and never false-matches; only a real invocation
 *   tokenizes `npm` as its own command word. Unmapped commands pass through.
 *   Fails open on parse/payload errors, since a guard bug must not block every
 *   Bash call.
 */

import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import { parseCommands } from '../_shared/shell/command.mts'
import { verdictLine } from '../_shared/verdict.mts'

// npm 12.1 verbs with equivalent pnpm 12.6 commands. Registry-account and
// staging verbs stay on their dedicated npm lanes.
export const NPM_TO_PNPM_COMMANDS: Readonly<Record<string, string>> = {
  add: 'add',
  audit: 'audit',
  ci: 'ci',
  dedupe: 'dedupe',
  exec: 'exec',
  i: 'install',
  info: 'view',
  install: 'install',
  link: 'link',
  list: 'list',
  ls: 'list',
  outdated: 'outdated',
  pack: 'pack',
  remove: 'remove',
  rm: 'remove',
  run: 'run',
  'run-script': 'run',
  show: 'view',
  test: 'test',
  un: 'remove',
  uninstall: 'remove',
  unlink: 'unlink',
  up: 'update',
  update: 'update',
  view: 'view',
  why: 'why',
}

const YARN_TO_PNPM_COMMANDS: Readonly<Record<string, string>> = {
  add: 'add',
  install: 'install',
  remove: 'remove',
  run: 'run',
  test: 'test',
}

const BUN_TO_PNPM_COMMANDS: Readonly<Record<string, string>> = {
  add: 'add',
  install: 'install',
  remove: 'remove',
  run: 'run',
}

type MappedPackageManager = 'bun' | 'npm' | 'yarn'

const PACKAGE_MANAGER_COMMANDS: Readonly<
  Record<MappedPackageManager, Readonly<Record<string, string>>>
> = {
  bun: BUN_TO_PNPM_COMMANDS,
  npm: NPM_TO_PNPM_COMMANDS,
  yarn: YARN_TO_PNPM_COMMANDS,
}

export interface RedirectablePackageManagerCommand {
  readonly manager: string
  readonly command: string
  readonly pnpmCommand: string
}

export function detectRedirectablePackageManager(
  command: string,
): RedirectablePackageManagerCommand | undefined {
  for (const cmd of parseCommands(command)) {
    const commands =
      PACKAGE_MANAGER_COMMANDS[cmd.binary as MappedPackageManager]
    if (!commands) {
      continue
    }
    const sub = cmd.args?.find(arg => !arg.startsWith('-'))
    if (sub && Object.hasOwn(commands, sub)) {
      return { manager: cmd.binary, command: sub, pnpmCommand: commands[sub]! }
    }
  }
  return undefined
}

/**
 * Return the offending npm subcommand when `command` runs one pnpm implements,
 * else undefined. Pure, exported for tests. Matches `npm` only as a command
 * BINARY, so `grep npm`, `echo npm`, or a commit message mentioning npm never
 * false-matches.
 */
export function detectRedirectableNpm(command: string): string | undefined {
  const detected = detectRedirectablePackageManager(command)
  return detected?.manager === 'npm' ? detected.command : undefined
}

export function formatBlock(sub: string, manager = 'npm'): string {
  const pnpmCommand =
    PACKAGE_MANAGER_COMMANDS[manager as MappedPackageManager]?.[sub]
  return [
    verdictLine(
      'block',
      'prefer-pnpm-over-npm-guard',
      `\`${manager} ${sub}\` bypasses this vowen project's pnpm tooling.`,
    ),
    `fix: run \`pnpm ${pnpmCommand}\` instead.`,
  ].join('\n')
}

export const hook = defineHook({
  check: bashGuard((command, _payload) => {
    const detected = detectRedirectablePackageManager(command)
    if (!detected) {
      return undefined
    }
    return block(formatBlock(detected.command, detected.manager))
  }),
  event: 'PreToolUse',
  matcher: ['Bash'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
