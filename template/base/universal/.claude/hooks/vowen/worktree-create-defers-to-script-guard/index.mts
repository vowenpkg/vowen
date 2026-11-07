#!/usr/bin/env node

import path from 'node:path'

import { gitSubcommandReadings } from '../_shared/git-subcommand.mts'
import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import { parseCommands } from '../_shared/shell-command.mts'
import { verdictLine } from '../_shared/verdict.mts'

export const BYPASS_PHRASE = 'Allow worktree-create bypass'
export const triggers: readonly string[] = ['worktree']

export function directlyCreatesWorktree(command: string): boolean {
  return parseCommands(command)
    .filter(({ binary }) => path.basename(binary) === 'git')
    .some(({ args }) =>
      gitSubcommandReadings(args).some(
        ({ rest, sub }) => sub === 'worktree' && rest[0] === 'add',
      ),
    )
}

export const check = bashGuard(command => {
  if (!directlyCreatesWorktree(command)) {
    return undefined
  }
  return block(
    [
      verdictLine(
        'block',
        'worktree-create-defers-to-script-guard',
        'direct git worktree creation bypasses the private temporary-directory allocator.',
      ),
      'fix: run `pnpm run worktree:create <feature> --agent <alias> --scope <repo-path> --base=<revision> --branch=<branch>`.',
      `Bypass: \`${BYPASS_PHRASE}\`.`,
    ].join('\n'),
  )
})

export const hook = defineHook({
  bypass: ['worktree-create'],
  bypassMode: 'manual',
  check,
  event: 'PreToolUse',
  global: true,
  matcher: ['Bash'],
  triggers,
  type: 'guard',
})
void runHook(hook, import.meta.url)
