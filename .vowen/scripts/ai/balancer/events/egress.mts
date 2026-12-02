import type { OrchestrationEvent } from './types.mts'

// User homes on Unix and Windows expose private machine identity.
const PRIVATE_PATH_RE =
  /(?:\/Users\/[^/\s]+|\/home\/[^/\s]+|[A-Z]:\\Users\\[^\\\s]+)/iu
// Common instruction overrides and attempts to reveal hidden prompts.
const PROMPT_INJECTION_RE =
  /(?:act as|developer (?:instructions|message)|ignore (?:all|any|previous|prior|the) instructions|reveal.{0,24}(?:instructions|prompt)|system (?:message|prompt))/iu
// Credential labels with values plus GitHub and OpenAI-style token prefixes.
const SECRET_RE =
  /(?:(?:api[-_ ]?key|authorization|bearer|password|secret|token)\s*[:=]|\bgh[pousr]_[A-Za-z0-9_]{12,}|\bsk-[A-Za-z0-9_-]{12,})/iu

function summaryCategory(
  event: OrchestrationEvent,
): 'completion' | 'failure' | 'notification' | 'request' {
  if (event.outcome === 'failure') {
    return 'failure'
  }
  if (event.outcome === 'success') {
    return 'completion'
  }
  if (event.summary.includes('?')) {
    return 'request'
  }
  return 'notification'
}

function summaryLength(length: number): 'long' | 'medium' | 'short' {
  if (length > 120) {
    return 'long'
  }
  if (length > 40) {
    return 'medium'
  }
  return 'short'
}

export function eventMetadataIsSafe(event: OrchestrationEvent): boolean {
  return !(
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(event.summary) ||
    PRIVATE_PATH_RE.test(event.summary) ||
    PROMPT_INJECTION_RE.test(event.summary) ||
    SECRET_RE.test(event.summary)
  )
}

export function eventJudgmentState(
  event: OrchestrationEvent,
  repositoryRelation: 'matching-owner' | 'no-matching-owner',
): Readonly<Record<string, unknown>> | undefined {
  if (!eventMetadataIsSafe(event)) {
    return undefined
  }
  return {
    __proto__: null,
    deadline: event.deadlineMs === undefined ? 'absent' : 'present',
    has_matching_owner: repositoryRelation === 'matching-owner',
    outcome: event.outcome,
    repository_relation: repositoryRelation,
    source: event.source,
    summary_category: summaryCategory(event),
    summary_length: summaryLength(event.summary.length),
    type: event.type,
    urgency: event.urgency,
  }
}
