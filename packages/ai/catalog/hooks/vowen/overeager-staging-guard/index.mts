#!/usr/bin/env node
import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import { commandsFor, gitSubcommand } from '../_shared/shell/command.mts'

export const triggers: readonly string[] = ['git']

export function detectGitMv(command: string): boolean {
  return commandsFor(command, 'git').some(
    invocation => gitSubcommand(invocation.args) === 'mv',
  )
}

export function checkCommand(command: string): GuardResult {
  if (!detectGitMv(command)) {
    return undefined
  }
  return block(
    [
      'overeager-staging-guard: git mv stages a rename before the commit.',
      'where: the Git command writes both the working tree and index.',
      'fix: use mv, then stage the rename when committing.',
    ].join('\n'),
  )
}

export const check = bashGuard(checkCommand)

export const hook = defineHook({
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  triggers,
  type: 'guard',
})

void runHook(hook, import.meta.url)
