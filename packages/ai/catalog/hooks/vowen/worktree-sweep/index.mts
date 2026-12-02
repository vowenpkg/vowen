#!/usr/bin/env node
// @dispatch-snapshot-exclude

import { getEnvValue } from '../_shared/runtime-util.mts'

import { queueWorktreeSweep } from '../../../../../../.vowen/scripts/worktree/sweep/worker.mts'
import { extractGitCwd } from '../_shared/git/cwd.mts'
import { gitSubcommand } from '../_shared/git/subcommand.mts'
import { defineHook, runHook } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import { commandsFor } from '../_shared/shell/command.mts'

export function isWorktreeLandingCommand(command: string): boolean {
  return commandsFor(command, 'git').some(entry => {
    const subcommand = gitSubcommand(entry.args)
    return subcommand === 'cherry-pick' || subcommand === 'merge'
  })
}

export async function checkWorktreeSweep(
  payload: ToolCallPayload,
): Promise<undefined> {
  const repoRoot = payload.cwd ?? getEnvValue('CLAUDE_PROJECT_DIR')
  if (!repoRoot) {
    return undefined
  }
  try {
    if (payload.hook_event_name === 'PostToolUse') {
      const command = payload.tool_input?.command
      if (typeof command === 'string' && isWorktreeLandingCommand(command)) {
        await queueWorktreeSweep({
          reason: 'land',
          repoRoot: extractGitCwd(command, {
            cwd: repoRoot,
            subcommand: ['merge', 'cherry-pick'],
          }),
        })
      }
    } else {
      await queueWorktreeSweep({ repoRoot, reason: 'visit' })
    }
  } catch {
    return undefined
  }
  return undefined
}

export const hook = defineHook({
  check: checkWorktreeSweep,
  event: ['SessionStart', 'Stop', 'PostToolUse'],
  scope: 'convention',
  type: 'nudge',
})

void runHook(hook, import.meta.url)
