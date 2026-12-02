import type { GuardCheck } from '../guard.mts'
import type { ToolCallPayload } from '../payload.mts'

import { gitInvocationExplicitCwd } from '../git/cwd.mts'
import { gitSubcommand } from '../git/subcommand.mts'
import { readCommand } from '../payload.mts'
import { resolveProjectPath } from '../paths.mts'
import { repoProfileForDir, repoProfileForPayload } from '../repo/mode.mts'
import {
  normalizeShellDir,
  parseCommands,
  shellCommandHasNestedCwdChange,
} from '../shell/command.mts'

export function commitTargetIsVowen(payload: ToolCallPayload): boolean {
  const command = readCommand(payload)
  if (!command) {
    return repoProfileForPayload(payload).mode !== 'non-vowen'
  }
  const implicitTargetIsUnknown = shellCommandHasNestedCwdChange(command)
  let cwd = resolveProjectPath(payload.cwd)
  let sawCommit = false
  for (const segment of parseCommands(command)) {
    if (segment.binary === 'cd') {
      const target = segment.args.find(arg => !arg.startsWith('-'))
      if (target) {
        cwd = normalizeShellDir(target, cwd)
      }
      continue
    }
    if (segment.binary !== 'git' || gitSubcommand(segment.args) !== 'commit') {
      continue
    }
    sawCommit = true
    const explicitTarget = gitInvocationExplicitCwd(segment.args, cwd)
    if (!explicitTarget && implicitTargetIsUnknown) {
      return true
    }
    const target = explicitTarget ?? cwd
    if (repoProfileForDir(target).mode !== 'non-vowen') {
      return true
    }
  }
  return !sawCommit
}

export function vowenCommitCheck(check: GuardCheck): GuardCheck {
  return payload => (commitTargetIsVowen(payload) ? check(payload) : undefined)
}
