#!/usr/bin/env node
// Claude Code PreToolUse hook — ci-poll-throttle-nudge.
// Nudges after 3+ consecutive `gh api .../runs/` or `gh run view`/`watch` polls.

import { bashGuard, defineHook, notify, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import { commandsFor } from '../_shared/shell/command.mts'
import { sessionShellCommandInvocations } from '../_shared/unbacked-claims.mts'

// A streak this long, immediately before the current poll, triggers the nudge.
export const POLL_STREAK_THRESHOLD = 3

/**
 * True when `command` is a CI-run status poll: `gh api .../actions/runs/...`,
 * or `gh run view`/`gh run watch`. Pure.
 */
export function isCiPollCommand(command: string): boolean {
  for (const c of commandsFor(command, 'gh')) {
    const { 0: verb, 1: sub } = c.args
    if (verb === 'api' && c.args.some(a => a.includes('/actions/runs/'))) {
      return true
    }
    if (verb === 'run' && (sub === 'view' || sub === 'watch')) {
      return true
    }
  }
  return false
}

// Streak breaks on any non-poll command in the tail of priorCommands. Pure.
export function ciPollThrottleNudge(
  current: string,
  priorCommands: readonly string[],
): string | undefined {
  if (!isCiPollCommand(current)) {
    return undefined
  }
  let streak = 0
  for (let i = priorCommands.length - 1; i >= 0; i -= 1) {
    if (!isCiPollCommand(priorCommands[i]!)) {
      break
    }
    streak += 1
  }
  if (streak < POLL_STREAK_THRESHOLD) {
    return undefined
  }
  return (
    'ci-poll-throttle-nudge: this is CI-status poll #' +
    (streak + 1) +
    ' in a row. Before polling again, do independent work or a focused local check. ' +
    'Diagnose and fix failures, then confirm this exact SHA. ' +
    'Drop unrelated runs unless the operator asked you to watch them.'
  )
}

export const check = bashGuard((command, payload): GuardResult => {
  const prior = sessionShellCommandInvocations(payload.transcript_path)
  const message = ciPollThrottleNudge(command, prior)
  return message ? notify(message) : undefined
})

export const hook = defineHook({
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  type: 'nudge',
})
void runHook(hook, import.meta.url)
