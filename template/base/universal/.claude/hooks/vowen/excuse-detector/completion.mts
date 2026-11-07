import {
  readHumanUserText,
  stripAllCodeSpans,
  stripCodeFences,
  stripQuotedSpans,
} from '../_shared/transcript.mts'

import type { ReminderHit } from '../_shared/stop-nudge.mts'

const REQUESTED_WORK_RE =
  // An imperative at a sentence boundary or after a conjunction.
  /(?:^|[.!;\n]|\band\b)\s*(?:please\s+)?(?:commit|complete|finish|fix|implement|push)\b/i
const WITHHELD_WORK_RE =
  // Stop instructions and diagnosis-only requests take precedence.
  /\b(?:(?:diagnose|report|review) only|(?:do not|don['’]t) (?:change|commit|complete|finish|fix|implement|push)|only (?:diagnose|report|review)|pause|stop|wait)\b/i
const COMPLETION_QUESTION_RE =
  // A repair question tied to finishing a commit or push, not a general offer.
  /\b(?:(?:do you )?want me to|should (?:i|we)|would you like me to) (?:address|complete|finish|fix|resolve) [^.?!\n]{0,100}\b(?:checks?|cleanup|lint(?: errors?)?|test failures?|type errors?)\b[^.?!\n]{0,60}\bto (?:complete|finish|unblock) (?:our |the |this )?(?:commit|push)\s*\?/i
const AUTHORITY_DECISION_RE =
  // Risk, scope, and access decisions can still require the user's approval.
  /\b(?:API contract|another repositor\w*|approv\w*|bypass\w*|credential\w*|delet\w*|disabl\w*|force\w*|permission\w*|production|publish\w*|rewrit\w*)\b/i

const OWNED_NEXT_ACTION_RE =
  /(?:^|[.!?;\n])\s*(?:[-*]\s*)?(?:(?:the\s+)?next (?:action|step)\s*(?::|is)\s*i(?: will|['’]ll)\s+|my next (?:action|step)(?:\s*:\s*(?:to\s+)?|\s+is\s+to\s+))(?:add|address|build|check|commit|complete|execute|finish|fix|implement|land|merge|push|repair|resolve|run|test|update|verify)\b[^.!?\n]*/i

export function nextActionHits(reply: string): readonly ReminderHit[] {
  const text = stripQuotedSpans(stripAllCodeSpans(reply))
    .split(/\r?\n/)
    .filter(line => !/^\s*>/.test(line))
    .join('\n')
  const match = OWNED_NEXT_ACTION_RE.exec(text)
  if (!match) {
    return []
  }
  return [
    {
      label: 'assistant-owned next action left unexecuted',
      snippet: match[0].trim().slice(0, 80),
      why: 'Execute the available action now. If a dependency blocks it, verify that dependency and complete available prerequisite work. A live background child resumes the session on completion.',
    },
  ]
}

export function readCompletionRequest(
  transcriptPath: string | undefined,
): string {
  const latest = readHumanUserText(transcriptPath, 1)
  // Only a bare affirmative can carry the immediately preceding human request.
  if (/^(?:ok(?:ay)?|yes)[.!]?$/i.test(latest.trim())) {
    return readHumanUserText(transcriptPath, 2)
  }
  return latest
}

export function completionReauthorizationHits(
  reply: string,
  request: string,
): readonly ReminderHit[] {
  const humanText = stripQuotedSpans(stripCodeFences(request))
  if (!REQUESTED_WORK_RE.test(humanText) || WITHHELD_WORK_RE.test(humanText)) {
    return []
  }
  const text = stripQuotedSpans(stripCodeFences(reply))
  const match = COMPLETION_QUESTION_RE.exec(text)
  if (!match || AUTHORITY_DECISION_RE.test(match[0])) {
    return []
  }
  return [
    {
      label: 'asking again to finish requested work',
      snippet: match[0].slice(0, 80),
      why: 'Finish the requested work: fix the checks, verify, commit, and push within the existing authorization. Ask only when scope, safety, or missing authority needs a user decision.',
    },
  ]
}
