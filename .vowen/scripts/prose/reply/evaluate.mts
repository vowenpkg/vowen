import { AGENT_REPLY_WORD_LIMITS } from '../profiles.mts'
import { countProseWords } from '../util.mts'

import type { AgentReplyProfile } from '../profiles.mts'

export const AGENT_REPLY_LIST_ITEM_LIMIT = 5
export const AGENT_REPLY_PROGRESS_SENTENCE_LIMIT = 3

export type AgentReplyFindingId = 'AG-02' | 'AG-04' | 'AG-05' | 'AG-11'

export type AgentReplyFindingStatus = 'fail' | 'review-required'
export type AgentReplyResultStatus = 'fail' | 'pass' | 'review-required'

export type AgentReplyRequiredKind =
  | 'exact-identifier'
  | 'material-fact'
  | 'qualification'

export type AgentReplyProgressKind =
  | 'blocker'
  | 'decision'
  | 'elapsed-wait'
  | 'result'

export interface AgentReplyBudgetException {
  readonly detail: string
  readonly reason: 'material-facts'
}

export interface AgentReplyFinding {
  readonly detail: string
  readonly id: AgentReplyFindingId
  readonly status: AgentReplyFindingStatus
}

export interface AgentReplyMetrics {
  readonly listItems: number
  readonly sentences: number
  readonly words: number
}

export interface AgentReplyProgressEvidence {
  readonly kind: AgentReplyProgressKind
  readonly text: string
}

export interface AgentReplyRequiredText {
  readonly kind: AgentReplyRequiredKind
  readonly value: string
}

export interface AgentReplyEvaluationOptions {
  readonly budgetException?: AgentReplyBudgetException | undefined
  readonly detailedAnswerRequested?: boolean | undefined
  readonly newStatusRequest?: boolean | undefined
  readonly previousReply?: string | undefined
  readonly progressEvidence?: AgentReplyProgressEvidence | undefined
  readonly requiredText?: readonly AgentReplyRequiredText[] | undefined
}

export interface AgentReplyEvaluation {
  readonly budget: number | undefined
  readonly budgetException: AgentReplyBudgetException | undefined
  readonly findings: readonly AgentReplyFinding[]
  readonly metrics: AgentReplyMetrics
  readonly profile: AgentReplyProfile
  readonly status: AgentReplyResultStatus
}

export function countAgentReplyListItems(text: string): number {
  // Match a bullet or numbered marker after at most three leading spaces.
  return [...text.matchAll(/^\s{0,3}(?:[-*+]|\d+[.)])\s+/gmu)].length
}

export function countAgentReplySentences(text: string): number {
  const prose = text.trim()
  if (!prose) {
    return 0
  }
  // Count terminal punctuation only when whitespace or the end follows it.
  const boundaries = prose.match(/[.!?]+(?:\s+|$)/gu)?.length ?? 0
  return Math.max(1, boundaries)
}

export function countAgentReplyWords(text: string): number {
  // Remove list markers so the whitespace counter sees only visible words.
  const withoutListMarkers = text.replace(/^\s{0,3}(?:[-*+]|\d+[.)])\s+/gmu, '')
  return countProseWords(withoutListMarkers)
}

function findingStatus(
  findings: readonly AgentReplyFinding[],
): AgentReplyResultStatus {
  if (findings.some(finding => finding.status === 'fail')) {
    return 'fail'
  }
  return findings.length > 0 ? 'review-required' : 'pass'
}

function normalizedReply(text: string): string {
  return text.trim().replace(/\s+/gu, ' ')
}

function collectBudgetFindings(
  metrics: AgentReplyMetrics,
  profile: AgentReplyProfile,
  budget: number | undefined,
  budgetException: AgentReplyBudgetException | undefined,
): AgentReplyFinding[] {
  const findings: AgentReplyFinding[] = []
  if (budget !== undefined && metrics.words > budget && !budgetException) {
    findings.push({
      detail: `The ${profile} reply has ${metrics.words} words; its limit is ${budget}.`,
      id: 'AG-02',
      status: 'fail',
    })
  }
  if (
    profile === 'progress' &&
    metrics.sentences > AGENT_REPLY_PROGRESS_SENTENCE_LIMIT
  ) {
    findings.push({
      detail: `The progress reply has ${metrics.sentences} sentences; its limit is ${AGENT_REPLY_PROGRESS_SENTENCE_LIMIT}.`,
      id: 'AG-02',
      status: 'fail',
    })
  }
  if (metrics.listItems > AGENT_REPLY_LIST_ITEM_LIMIT) {
    findings.push({
      detail: `The reply has ${metrics.listItems} list items; its limit is ${AGENT_REPLY_LIST_ITEM_LIMIT}.`,
      id: 'AG-02',
      status: 'fail',
    })
  }
  return findings
}

function collectRequiredTextFindings(
  text: string,
  requiredText: readonly AgentReplyRequiredText[],
): AgentReplyFinding[] {
  return requiredText
    .filter(required => !text.includes(required.value))
    .map(required => ({
      __proto__: null,
      detail: `The reply omits required ${required.kind}: ${required.value}`,
      id: 'AG-11' as const,
      status: 'fail' as const,
    }))
}

function collectProgressFindings(
  text: string,
  profile: AgentReplyProfile,
  evidence: AgentReplyProgressEvidence | undefined,
): AgentReplyFinding[] {
  if (profile !== 'progress') {
    return []
  }
  if (!evidence) {
    return [
      {
        detail:
          'Progress needs caller-supplied evidence for a result, decision, blocker, or elapsed wait.',
        id: 'AG-04',
        status: 'review-required',
      },
    ]
  }
  if (!evidence.text.trim() || !text.includes(evidence.text)) {
    return [
      {
        detail: `The progress reply does not contain its ${evidence.kind} evidence.`,
        id: 'AG-04',
        status: 'fail',
      },
    ]
  }
  return []
}

function collectDuplicateFindings(
  text: string,
  previousReply: string | undefined,
  requestContext: 'new-status-request' | 'unchanged-context',
): AgentReplyFinding[] {
  if (
    previousReply === undefined ||
    requestContext === 'new-status-request' ||
    normalizedReply(previousReply) !== normalizedReply(text)
  ) {
    return []
  }
  return [
    {
      detail:
        'The reply repeats the previous update without a new status request.',
      id: 'AG-05',
      status: 'fail',
    },
  ]
}

export function evaluateAgentReply(
  text: string,
  profile: AgentReplyProfile,
  options?: AgentReplyEvaluationOptions | undefined,
): AgentReplyEvaluation {
  const config = {
    __proto__: null,
    ...options,
  }
  const metrics: AgentReplyMetrics = {
    listItems: countAgentReplyListItems(text),
    sentences: countAgentReplySentences(text),
    words: countAgentReplyWords(text),
  }
  const budget = config.detailedAnswerRequested
    ? undefined
    : AGENT_REPLY_WORD_LIMITS[profile]
  const findings = [
    ...collectBudgetFindings(metrics, profile, budget, config.budgetException),
    ...collectRequiredTextFindings(text, config.requiredText ?? []),
    ...collectProgressFindings(text, profile, config.progressEvidence),
    ...collectDuplicateFindings(
      text,
      config.previousReply,
      config.newStatusRequest ? 'new-status-request' : 'unchanged-context',
    ),
  ]

  return Object.freeze({
    budget,
    budgetException: config.budgetException,
    findings: Object.freeze(findings),
    metrics: Object.freeze(metrics),
    profile,
    status: findingStatus(findings),
  })
}
