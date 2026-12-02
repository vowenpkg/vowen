#!/usr/bin/env node
// Claude Code Stop hook — observed-test-failure-stop-guard.
//
// Fires at turn-end. Blocks the stop while a test scope this checkout ran is
// still recorded red in `.cache/vowen/socket-failing-tests/`.
//

import { readFailingScopes } from '../_shared/failing-tests-ledger.mts'
import { block, defineHook, notify, runHook } from '../_shared/guard.mts'
import { resolveProjectPath } from '../_shared/paths.mts'
import { taskRepairsAreLimited } from '../_shared/task-scope.mts'
import { bypassPhrasePresent } from '../_shared/transcript.mts'
import { verdictLine } from '../_shared/verdict.mts'

import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'

const BYPASS_PHRASE = 'Allow failing-test bypass'

/**
 * The labels of every scope still recorded red.
 */
export function redScopes(projectDir: string): string[] {
  return readFailingScopes(projectDir).map(s => s.label)
}

/**
 * The verdict text for a non-empty `labels`.
 */
export function message(labels: readonly string[]): string {
  const list = labels.map(l => `\`${l}\``).join(', ')
  const plural = labels.length === 1 ? 'scope is' : 'scopes are'
  return `${labels.length} test ${plural} still red in this checkout: ${list}. Fix task-related regressions; report unrelated failures without expanding scope. A passing run of the SAME scope clears its record (bypass response "${BYPASS_PHRASE}").`
}

export const check = (payload: ToolCallPayload): GuardResult => {
  const labels = redScopes(resolveProjectPath())
  if (!labels.length) {
    return undefined
  }
  if (taskRepairsAreLimited(payload.transcript_path)) {
    return notify(message(labels))
  }
  const line = verdictLine(
    'block',
    'observed-test-failure-stop-guard',
    message(labels),
  )
  // Same shape as dirty-worktree-stop-guard: fire at most once per turn, and
  // let the bypass degrade the block to a notice rather than to silence.
  // `stop_hook_active` is a Stop-payload field absent from ToolCallPayload.
  const stopHookActive =
    (payload as { stop_hook_active?: unknown | undefined }).stop_hook_active ===
    true
  const bypassPresent = bypassPhrasePresent(
    payload.transcript_path,
    BYPASS_PHRASE,
    { optionalSuffix: true },
  )
  if (stopHookActive || bypassPresent) {
    return notify(line)
  }
  return block(line)
}

export const hook = defineHook({
  bypass: ['failing-test'],
  bypassMode: 'manual',
  bypassOptional: true,
  check,
  event: 'Stop',
  type: 'guard',
})

void runHook(hook, import.meta.url)
