#!/usr/bin/env node
// @hook-doc docs/vowen/agents.md/vocabulary.md
// Claude Code UserPromptSubmit hook — yubikey-otp-silence-nudge.

import { defineHook, notify, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'

const YUBIKEY_OTP_PATTERN = /(?<![A-Za-z])[cbdefghijklnrtuv]{44}(?![A-Za-z])/u
// Match explicit questions that name the credential type and end in a question mark.
const EXPLICIT_YUBIKEY_QUESTION =
  /\b(?:what|why|how|is|are|does|do|can|could|should|explain|describe|tell me about)\b[^?\n]{0,100}\b(?:one[- ]time (?:code|password)|otp|yubi\s?key)\b[^?\n]*\?/iu

export function hasYubikeyOtpCandidate(prompt: string): boolean {
  return YUBIKEY_OTP_PATTERN.test(prompt)
}

export function check(payload: ToolCallPayload): GuardResult {
  const prompt = payload?.prompt
  if (
    typeof prompt !== 'string' ||
    !hasYubikeyOtpCandidate(prompt) ||
    EXPLICIT_YUBIKEY_QUESTION.test(prompt)
  ) {
    return undefined
  }
  return notify(
    'yubikey-otp-silence-nudge: Ignore OTP-like text silently - it is accidental credential data.\nFix: continue without repeating or using it.',
  )
}

export const hook = defineHook({
  check,
  event: 'UserPromptSubmit',
  type: 'nudge',
})

void runHook(hook, import.meta.url)
