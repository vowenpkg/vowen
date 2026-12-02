#!/usr/bin/env node
// Claude Code PreToolUse hook — no-pr-review-verdict-guard.
//
// Direct verdict commands use the protected pnpm gh wrapper instead.
// User authorization is required for each requested review action.

import { block, defineHook, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import { commandsFor } from '../_shared/shell/command.mts'

// Verdict flags on `gh pr review`. `--comment`/`-c` (comment-only) is allowed
// and deliberately absent here. Sorted ASCII.
const VERDICT_FLAGS: readonly string[] = [
  '--approve',
  '--request-changes',
  '-a',
  '-r',
]

// Pre-flight gate: the dispatcher only imports this guard when the raw payload
// contains `pr review`.
export const triggers: readonly string[] = ['pr review']

function isVerdictFlag(arg: string): boolean {
  return (
    VERDICT_FLAGS.includes(arg) ||
    arg.startsWith('--approve') ||
    arg.startsWith('--request-changes')
  )
}

// The approve/request-changes flag on a `gh pr review` invocation, or undefined
// when none. Tokenizes with the vowen parser (commandsFor) so the flag only
// counts when it rides `gh pr review`'s own args.
export function reviewVerdictFlagIn(command: string): string | undefined {
  for (const cmd of commandsFor(command, 'gh')) {
    if (cmd.args[0] !== 'pr' || cmd.args[1] !== 'review') {
      continue
    }
    const flag = cmd.args.find(isVerdictFlag)
    if (flag) {
      return flag
    }
  }
  return undefined
}

// Decide what, if anything, to block for a payload. Returns the offending flag,
// or undefined to pass. Pure — the test drives it directly.
export function reviewVerdictViolation(
  payload: ToolCallPayload,
): string | undefined {
  if (payload.tool_name !== 'Bash') {
    return undefined
  }
  const command = payload.tool_input?.command
  if (typeof command !== 'string') {
    return undefined
  }
  return reviewVerdictFlagIn(command)
}

export function check(payload: ToolCallPayload): GuardResult {
  const flag = reviewVerdictViolation(payload)
  if (!flag) {
    return undefined
  }
  return block(
    [
      `no-pr-review-verdict-guard: direct gh pr review was given ${flag}; formal verdicts must use the protected wrapper.`,
      'fix: when the user authorizes this verdict, use pnpm gh pr review with --approve or --request-changes and verify the resulting review state.',
    ].join('\n'),
  )
}

export const hook = defineHook({
  bypass: ['pr-review-verdict'],
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  triggers,
  type: 'guard',
})
void runHook(hook, import.meta.url)
