import { scanSecretValues } from '../../../packages/ai/catalog/hooks/vowen/_shared/token-patterns.mts'

import { probabilityFor, validDistribution } from '../ai/review/jev/types.mts'
import { JudgmentError } from '../ai/typed-judgment/errors.mts'
import type {
  ChoiceAnswer,
  JudgmentQuestions,
  JudgmentSuccess,
} from '../ai/typed-judgment/types.mts'
import type { EvaluateJudgment } from '../ai/typed-judgment/service.mts'
import { commentReviewCacheKey } from './cache.mts'
import type { CommentReviewCache } from './cache.mts'
import { commentContext } from './context.mts'
import type { CommentEvidence } from './context.mts'
import { COMMENT_REVIEW_POLICY } from './policy.mts'
import {
  COMMENT_ACCURACY_CRITERIA,
  COMMENT_CONTEXT_CRITERIA,
  COMMENT_USEFULNESS_CRITERIA,
  commentEvidenceQuestionKey,
  commentEvidenceQuestions,
  commentQuestions,
} from './questions.mts'
import type {
  CommentAccuracy,
  CommentCandidate,
  CommentUnit,
  CommentUsefulness,
} from './types.mts'

// Match a macOS, Linux, or Windows user-home prefix.
const PRIVATE_PATH = /(?:\/Users\/[^/]+|\/home\/[^/]+|[A-Z]:\\Users\\[^\\]+)/u
// Match role-prefixed prompt text after an optional diff marker.
const PROMPT_LIKE = /(?:^|\n)[ +-]*(?:assistant|developer|system|tool)\s*:/iu

interface ClassifiedComment {
  readonly accuracy: CommentAccuracy
  readonly contradictionProbability: number
  readonly result: JudgmentSuccess<JudgmentQuestions>
  readonly sufficientContextProbability: number
  readonly usefulness: CommentUsefulness
  readonly usefulnessProbability: number
}

export type CommentReviewSkipReason =
  | 'cancelled'
  | 'ineligible-content'
  | 'malformed-response'
  | 'provider-unavailable'

export interface CommentReviewOutcome {
  readonly attempted: number
  readonly candidate?: CommentCandidate | undefined
  readonly evaluated: boolean
  readonly reason?: CommentReviewSkipReason | undefined
  readonly unknownBillableAttempts: number
  readonly usage: { readonly input: number; readonly output: number }
}

export interface CommentReviewBatch {
  readonly outcomes: readonly CommentReviewOutcome[]
}

export interface ReviewCommentOptions {
  readonly evaluateJudgment?: EvaluateJudgment | undefined
  readonly signal?: AbortSignal | undefined
}

export async function reviewComment(
  unit: CommentUnit,
  source: string,
  options: ReviewCommentOptions = {},
): Promise<CommentCandidate | undefined> {
  return (await reviewCommentOutcome(unit, source, options)).candidate
}

export async function reviewCommentOutcome(
  unit: CommentUnit,
  source: string,
  options: ReviewCommentOptions = {},
): Promise<CommentReviewOutcome> {
  const opts = { __proto__: null, ...options } as ReviewCommentOptions
  if (!commentInputAllowed(unit, source, opts)) {
    return emptyOutcome(
      opts.signal?.aborted === true ? 'cancelled' : 'ineligible-content',
    )
  }
  const evidence = commentContext(unit, source)
  const request = commentQuestions(unit, evidence)
  if (!commentRequestAllowed(request)) {
    return emptyOutcome('ineligible-content')
  }
  const first = await evaluateCommentRequest(request, opts)
  if (first.result === undefined || opts.signal?.aborted === true) {
    return requestFailureOutcome(first, opts.signal)
  }
  const classified = classifyCommentResult(first.result)
  if (classified === undefined) {
    return {
      attempted: 1,
      evaluated: false,
      reason: 'malformed-response',
      unknownBillableAttempts: first.unknownBillableAttempts,
      usage: first.usage,
    }
  }
  return completeClassifiedComment(unit, evidence, classified, first, opts)
}

async function completeClassifiedComment(
  unit: CommentUnit,
  evidence: readonly CommentEvidence[],
  classified: ClassifiedComment,
  first: EvaluatedCommentRequest,
  config: ReviewCommentOptions,
): Promise<CommentReviewOutcome> {
  const opts = { __proto__: null, ...config } as ReviewCommentOptions
  let selectedEvidence: readonly string[] = []
  let evidenceAttempt: EvaluatedCommentRequest | undefined
  if (classificationNeedsEvidence(classified)) {
    const selected = await selectCommentEvidence(evidence, opts)
    selectedEvidence = selected.evidence
    evidenceAttempt = selected.request
    if (opts.signal?.aborted === true || selectedEvidence.length === 0) {
      return failedEvidenceOutcome(first, evidenceAttempt, opts.signal)
    }
  }
  const usage = addUsage(first.usage, evidenceAttempt?.usage)
  return {
    attempted: 1 + (evidenceAttempt?.attempted ?? 0),
    candidate: {
      accuracy: classified.accuracy,
      contradictionProbability: classified.contradictionProbability,
      evidence: selectedEvidence,
      model: classified.result.receipt.model,
      sufficientContextProbability: classified.sufficientContextProbability,
      unit,
      usefulness: classified.usefulness,
      usefulnessProbability: classified.usefulnessProbability,
      usage,
      verified: false,
    },
    evaluated: true,
    unknownBillableAttempts:
      first.unknownBillableAttempts +
      (evidenceAttempt?.unknownBillableAttempts ?? 0),
    usage,
  }
}

function failedEvidenceOutcome(
  first: EvaluatedCommentRequest,
  evidence: EvaluatedCommentRequest | undefined,
  signal: AbortSignal | undefined,
): CommentReviewOutcome {
  return {
    attempted: 1 + (evidence?.attempted ?? 0),
    evaluated: false,
    reason:
      signal?.aborted === true
        ? 'cancelled'
        : evidence?.result === undefined
          ? 'provider-unavailable'
          : 'malformed-response',
    unknownBillableAttempts:
      first.unknownBillableAttempts + (evidence?.unknownBillableAttempts ?? 0),
    usage: addUsage(first.usage, evidence?.usage),
  }
}

export async function reviewComments(
  units: readonly CommentUnit[],
  sourceFor: (unit: CommentUnit) => string,
  options: {
    readonly cache?: CommentReviewCache | undefined
    readonly concurrency?: number | undefined
    readonly evaluateJudgment?: EvaluateJudgment | undefined
    readonly maxUnits?: number | undefined
    readonly modelId?: string | undefined
    readonly signal?: AbortSignal | undefined
  } = {},
): Promise<readonly CommentCandidate[]> {
  const batch = await reviewCommentsDetailed(units, sourceFor, options)
  return batch.outcomes.flatMap(outcome =>
    outcome.candidate === undefined ? [] : [outcome.candidate],
  )
}

export async function reviewCommentsDetailed(
  units: readonly CommentUnit[],
  sourceFor: (unit: CommentUnit) => string,
  options: {
    readonly cache?: CommentReviewCache | undefined
    readonly concurrency?: number | undefined
    readonly evaluateJudgment?: EvaluateJudgment | undefined
    readonly maxUnits?: number | undefined
    readonly modelId?: string | undefined
    readonly signal?: AbortSignal | undefined
  } = {},
): Promise<CommentReviewBatch> {
  const opts = { __proto__: null, ...options } as typeof options
  const limit = Math.min(units.length, opts.maxUnits ?? 40)
  const out: Array<CommentReviewOutcome | undefined> = Array.from({
    length: limit,
  })
  let next = 0
  async function worker(): Promise<void> {
    while (next < limit && opts.signal?.aborted !== true) {
      const index = next
      next += 1
      const unit = units[index]!
      const source = sourceFor(unit)
      const cacheKey =
        opts.cache === undefined || opts.modelId === undefined
          ? undefined
          : commentReviewCacheKey(unit, source, opts.modelId)
      const cached =
        cacheKey === undefined ? undefined : opts.cache?.get(cacheKey)
      if (cached !== undefined) {
        out[index] = {
          attempted: 0,
          candidate: cached,
          evaluated: true,
          unknownBillableAttempts: 0,
          usage: { input: 0, output: 0 },
        }
        continue
      }
      const outcome = await reviewCommentOutcome(unit, source, {
        evaluateJudgment: opts.evaluateJudgment,
        signal: opts.signal,
      })
      out[index] = outcome
      if (outcome.candidate !== undefined && cacheKey !== undefined) {
        opts.cache?.set(cacheKey, outcome.candidate)
      }
    }
  }
  const concurrency = Math.max(1, Math.min(limit, opts.concurrency ?? 2))
  await Promise.all(Array.from({ length: concurrency }, worker))
  return {
    outcomes: out.filter(
      (outcome): outcome is CommentReviewOutcome => outcome !== undefined,
    ),
  }
}

interface EvaluatedCommentRequest {
  readonly attempted: 1
  readonly result?: JudgmentSuccess<JudgmentQuestions> | undefined
  readonly unknownBillableAttempts: number
  readonly usage: { readonly input: number; readonly output: number }
}

function classificationNeedsEvidence(classified: ClassifiedComment): boolean {
  return (
    classified.accuracy === 'contradicted' &&
    classified.contradictionProbability >=
      COMMENT_REVIEW_POLICY.contradiction &&
    classified.sufficientContextProbability >= COMMENT_REVIEW_POLICY.context
  )
}

function classifyCommentResult(
  result: JudgmentSuccess<JudgmentQuestions> | undefined,
): ClassifiedComment | undefined {
  const answers = judgmentAnswerRecord(result)
  const accuracy = choiceAnswer(answers['accuracy'])
  const usefulness = choiceAnswer(answers['usefulness'])
  const context = choiceAnswer(answers['context'])
  if (
    result === undefined ||
    !validDistribution(accuracy, Object.keys(COMMENT_ACCURACY_CRITERIA)) ||
    !validDistribution(usefulness, Object.keys(COMMENT_USEFULNESS_CRITERIA)) ||
    !validDistribution(context, Object.keys(COMMENT_CONTEXT_CRITERIA))
  ) {
    return undefined
  }
  const accuracyLabel = commentAccuracyLabel(
    maximumLabel(accuracy!.probabilities),
  )
  const usefulnessLabel = commentUsefulnessLabel(
    maximumLabel(usefulness!.probabilities),
  )
  if (accuracyLabel === undefined || usefulnessLabel === undefined) {
    return undefined
  }
  return {
    accuracy: accuracyLabel,
    contradictionProbability: probabilityFor(accuracy, 'contradicted') ?? 0,
    result,
    sufficientContextProbability: probabilityFor(context, 'sufficient') ?? 0,
    usefulness: usefulnessLabel,
    usefulnessProbability:
      probabilityFor(usefulness, commentUsefulnessWireLabel(usefulnessLabel)) ??
      0,
  }
}

function commentInputAllowed(
  unit: CommentUnit,
  source: string,
  config: ReviewCommentOptions,
): boolean {
  const transportText = `${unit.path}\n${source}`
  return (
    !unit.protected &&
    config.evaluateJudgment !== undefined &&
    config.signal?.aborted !== true &&
    scanSecretValues(transportText) === undefined &&
    !PRIVATE_PATH.test(transportText) &&
    !PROMPT_LIKE.test(source)
  )
}

async function evaluateCommentRequest(
  request: Parameters<EvaluateJudgment>[0],
  config: ReviewCommentOptions,
): Promise<EvaluatedCommentRequest> {
  try {
    const result = await config.evaluateJudgment?.(request, {
      signal: config.signal,
    })
    if (result === undefined || !result.ok) {
      return {
        attempted: 1,
        unknownBillableAttempts:
          result?.status === 'cooldown' ||
          result?.status === 'refused' ||
          result?.status === 'unavailable'
            ? 1
            : 0,
        usage: { input: 0, output: 0 },
      }
    }
    return {
      attempted: 1,
      result,
      unknownBillableAttempts: 0,
      usage: {
        input: result.receipt.usage.inputTokens,
        output: result.receipt.usage.outputTokens,
      },
    }
  } catch (error) {
    return {
      attempted: 1,
      result: undefined,
      unknownBillableAttempts:
        error instanceof JudgmentError &&
        (error.code === 'budget_exhausted' || error.code === 'invalid_request')
          ? 0
          : 1,
      usage: { input: 0, output: 0 },
    }
  }
}

function maximumLabel(probabilities: Readonly<Record<string, number>>): string {
  return Object.entries(probabilities).toSorted((a, b) => b[1] - a[1])[0]![0]
}

function commentRequestAllowed(request: {
  readonly questions: Readonly<Record<string, unknown>>
  readonly state: unknown
}): boolean {
  const assembled = JSON.stringify(request)
  return (
    scanSecretValues(assembled) === undefined &&
    !PRIVATE_PATH.test(assembled) &&
    !PROMPT_LIKE.test(JSON.stringify(request.state))
  )
}

async function selectCommentEvidence(
  evidence: readonly CommentEvidence[],
  config: ReviewCommentOptions,
): Promise<{
  readonly evidence: readonly string[]
  readonly request?: EvaluatedCommentRequest | undefined
}> {
  const request = commentEvidenceQuestions(evidence)
  if (!commentRequestAllowed(request) || config.signal?.aborted === true) {
    return { evidence: [] }
  }
  const evaluated = await evaluateCommentRequest(request, config)
  if (evaluated.result === undefined) {
    return { evidence: [], request: evaluated }
  }
  const selected: string[] = []
  for (let index = 0, { length } = evidence; index < length; index += 1) {
    const id = evidence[index]!.id
    const answer = choiceAnswer(
      judgmentAnswerRecord(evaluated.result)[commentEvidenceQuestionKey(index)],
    )
    if (
      validDistribution(answer, ['yes', 'no', 'insufficient_context']) &&
      (probabilityFor(answer, 'yes') ?? 0) >=
        COMMENT_REVIEW_POLICY.contradiction
    ) {
      selected.push(id)
    }
  }
  return { evidence: selected, request: evaluated }
}

function choiceAnswer(value: unknown): ChoiceAnswer | undefined {
  return value !== null &&
    typeof value === 'object' &&
    (value as { readonly type?: unknown | undefined }).type === 'choice'
    ? (value as ChoiceAnswer)
    : undefined
}

function judgmentAnswerRecord(
  result: JudgmentSuccess<JudgmentQuestions> | undefined,
): Readonly<Record<string, unknown>> {
  return result === undefined
    ? {}
    : (result.answers as unknown as Readonly<Record<string, unknown>>)
}

function commentAccuracyLabel(value: string): CommentAccuracy | undefined {
  if (value === 'insufficient_context') {
    return 'insufficient-context'
  }
  if (value === 'not_checkable') {
    return 'not-checkable'
  }
  return value === 'contradicted' || value === 'supported' ? value : undefined
}

function commentUsefulnessLabel(value: string): CommentUsefulness | undefined {
  if (value === 'adds_context') {
    return 'adds-context'
  }
  if (value === 'required_metadata') {
    return 'required-metadata'
  }
  if (value === 'restates_code') {
    return 'restates-code'
  }
  return value === 'uncertain' ? value : undefined
}

function commentUsefulnessWireLabel(value: CommentUsefulness): string {
  return value.replaceAll('-', '_')
}

function addUsage(
  first: { readonly input: number; readonly output: number },
  second: { readonly input: number; readonly output: number } | undefined,
): { readonly input: number; readonly output: number } {
  return {
    input: first.input + (second?.input ?? 0),
    output: first.output + (second?.output ?? 0),
  }
}

function emptyOutcome(reason: CommentReviewSkipReason): CommentReviewOutcome {
  return {
    attempted: 0,
    evaluated: false,
    reason,
    unknownBillableAttempts: 0,
    usage: { input: 0, output: 0 },
  }
}

function requestFailureOutcome(
  evaluated: EvaluatedCommentRequest,
  signal: AbortSignal | undefined,
): CommentReviewOutcome {
  return {
    attempted: evaluated.attempted,
    evaluated: false,
    reason: signal?.aborted === true ? 'cancelled' : 'provider-unavailable',
    unknownBillableAttempts: evaluated.unknownBillableAttempts,
    usage: evaluated.usage,
  }
}
