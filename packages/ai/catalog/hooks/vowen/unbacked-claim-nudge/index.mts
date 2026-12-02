#!/usr/bin/env node
// Claude Code Stop hook — unbacked-claim-nudge.

import { defineHook, notify, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import { readLastAssistantText } from '../_shared/transcript.mts'
// Shared matcher in _shared/unbacked-claims.mts.
import {
  findUnbackedClaims,
  sessionShellCommandInvocations,
} from '../_shared/unbacked-claims.mts'

export const check = (payload: ToolCallPayload): GuardResult => {
  const transcriptPath = payload?.transcript_path
  const text = readLastAssistantText(transcriptPath)
  if (!text) {
    return undefined
  }
  const unbacked = findUnbackedClaims(
    text,
    sessionShellCommandInvocations(transcriptPath),
  )
  if (!unbacked.length) {
    return undefined
  }
  return notify('unbacked-claim-nudge: cite the check result.')
}

export const hook = defineHook({
  check,
  event: 'Stop',
  type: 'nudge',
})
void runHook(hook, import.meta.url)
