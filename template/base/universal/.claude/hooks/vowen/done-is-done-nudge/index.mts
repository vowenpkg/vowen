import { defineHook, notify, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import {
  readLastAssistantText,
  readUserText,
  stripCodeFences,
  stripQuotedSpans,
} from '../_shared/transcript.mts'

// These terms identify a clear claim that the work is complete.
const COMPLETION = /\b(?:complete(?:d)?|done|finished|wrapped up)\b/i
// Match explicit monitoring verbs near an agent/session, or an agent/session
// whose completion or response is still pending.
const DEFERRED_COORDINATION =
  /\b(?:check back|coordinate with|follow up|monitor|track|wait for|watch)\b[^.!?\n]{0,100}\b(?:agents?|other sessions?|peers?|subagents?|their work|them)\b|\b(?:agents?|other sessions?|peers?|subagents?)\b[^.!?\n]{0,100}\b(?:complete|finish|report back|respond)\b/i
const DEFERRED_CI =
  // Match a monitoring phrase before or after a CI object within one sentence.
  /\b(?:wait|waiting|monitor|track|watch|check back|follow up|report back)\b[^.!?\n]{0,100}\b(?:CI|GitHub Actions|checks?|gates?|remote runs?|workflows?)\b|\b(?:CI|GitHub Actions|checks?|gates?|remote runs?|workflows?)\b[^.!?\n]{0,100}\b(?:wait|waiting|monitor|track|watch|check back|follow up|report back)\b/i
const FOLLOW_ON_WORK =
  // Exempt a reply that names concrete follow-on work while a run continues.
  /\b(?:next (?:I|we)(?: will|'ll)|then (?:I|we)(?: will|'ll)|while (?:it|the CI|the checks?|the gates?|the remote run|the workflow) (?:is running|runs?))\b[^.!?\n]{0,120}\b(?:check|continue|fix|implement|inspect|investigate|review|test|validate|work)\b/i
// Exempt explicit user requests to monitor or coordinate with agents.
const USER_REQUESTS_MONITORING =
  /\b(?:please\s+)?(?:check back|coordinate with|monitor|track|wait for|watch)\b[^.!?\n]{0,100}\b(?:agents?|other sessions?|peers?|subagents?)\b/i

export function prematureCompletion(text: string, userText: string): boolean {
  const assistant = stripQuotedSpans(stripCodeFences(text))
  const user = stripQuotedSpans(stripCodeFences(userText))
  return (
    COMPLETION.test(assistant) &&
    (DEFERRED_COORDINATION.test(assistant) || DEFERRED_CI.test(assistant)) &&
    !FOLLOW_ON_WORK.test(assistant) &&
    !USER_REQUESTS_MONITORING.test(user)
  )
}

export function check(payload: ToolCallPayload): GuardResult {
  const assistantText = readLastAssistantText(payload.transcript_path)
  const userText = readUserText(payload.transcript_path, 1)
  if (!prematureCompletion(assistantText, userText)) {
    return undefined
  }
  return notify(
    'done-is-done-nudge: your reply says the work is complete but leaves CI or an agent pending; continue with remaining work before you report completion.',
  )
}

export const hook = defineHook({
  check,
  event: 'Stop',
  type: 'nudge',
})
void runHook(hook, import.meta.url)
