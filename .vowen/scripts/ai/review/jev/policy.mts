import { JEV_REVIEW_CHECKS } from './catalog.mts'
import type { ReviewCheck } from './catalog.mts'
import { hasCorroboration } from './evidence.mts'
import type { Corroboration } from './evidence.mts'
import { probabilityFor, validDistribution } from './types.mts'
import { reviewQuestionKey } from './request.mts'
import type { ChoiceAnswer } from '../../typed-judgment/types.mts'

export type ReviewVerdict =
  | 'block'
  | 'security-review'
  | 'needs-review'
  | 'nits'
  | 'merge'

export interface ReviewDecision {
  readonly notes: readonly string[]
  readonly verdict: ReviewVerdict
}

const SECURITY_KEYS = new Set([
  'authentication-change',
  'hardcoded-credential',
  'injection-risk',
])

export const JEV_REVIEW_POLICY = Object.freeze({
  critical: 0.9,
  lead: 0.8,
  uncertaintyLower: 0.35,
  uncertaintyUpper: 0.65,
})

export function decideReview(
  answers: Readonly<Record<string, unknown>>,
  corroboration: Corroboration,
): ReviewDecision {
  let verdict: ReviewVerdict = 'merge'
  const notes: string[] = []
  for (const check of JEV_REVIEW_CHECKS) {
    const classified = classifyCheck(
      check,
      choiceAnswer(answers[reviewQuestionKey(check.key)]),
      corroboration,
    )
    if (classified !== undefined) {
      verdict = promote(verdict, classified.verdict)
      notes.push(...classified.notes)
    }
  }
  return { notes, verdict }
}

function choiceAnswer(value: unknown): ChoiceAnswer | undefined {
  return value !== null &&
    typeof value === 'object' &&
    (value as { readonly type?: unknown | undefined }).type === 'choice'
    ? (value as ChoiceAnswer)
    : undefined
}

function classifyCheck(
  check: ReviewCheck,
  answer: ChoiceAnswer | undefined,
  corroboration: Corroboration,
): ReviewDecision | undefined {
  if (!validDistribution(answer, ['yes', 'no', 'insufficient_context'])) {
    return invalidResultDecision(check)
  }
  if (check.key === 'merge-ready') {
    return undefined
  }
  const positive = probabilityFor(answer, 'yes') ?? 0
  const uncertain = probabilityFor(answer, 'insufficient_context') ?? 0
  if (
    positive >= JEV_REVIEW_POLICY.critical &&
    check.criticality === 'critical'
  ) {
    return criticalResultDecision(check, corroboration)
  }
  if (
    (positive >= JEV_REVIEW_POLICY.uncertaintyLower &&
      positive <= JEV_REVIEW_POLICY.uncertaintyUpper) ||
    uncertain >= JEV_REVIEW_POLICY.uncertaintyLower
  ) {
    return {
      notes: [`${check.key}: uncertain`],
      verdict: SECURITY_KEYS.has(check.key)
        ? 'security-review'
        : 'needs-review',
    }
  }
  if (positive >= JEV_REVIEW_POLICY.lead) {
    return {
      notes: [`${check.key}: review lead`],
      verdict: check.criticality === 'high' ? 'needs-review' : 'nits',
    }
  }
  return undefined
}

function criticalResultDecision(
  check: ReviewCheck,
  corroboration: Corroboration,
): ReviewDecision {
  const corroborated = hasCorroboration(check.corroboration, corroboration)
  return {
    notes: [
      `${check.key}: high probability${corroborated ? ' with evidence' : ''}`,
    ],
    verdict: corroborated ? 'block' : 'security-review',
  }
}

function invalidResultDecision(check: ReviewCheck): ReviewDecision {
  return {
    notes: [`${check.key}: malformed or missing result`],
    verdict:
      check.criticality === 'critical' ? 'security-review' : 'needs-review',
  }
}

function promote(current: ReviewVerdict, next: ReviewVerdict): ReviewVerdict {
  const order: readonly ReviewVerdict[] = [
    'merge',
    'nits',
    'needs-review',
    'security-review',
    'block',
  ]
  return order.indexOf(next) > order.indexOf(current) ? next : current
}
