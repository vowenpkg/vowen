import { decideReview } from './policy.mts'
import { extractReviewSlices, sanitizeReviewText } from './extraction.mts'
import { buildReviewRequest } from './request.mts'
import { JudgmentError } from '../../typed-judgment/errors.mts'

import type { Corroboration } from './evidence.mts'
import type { ReviewReport } from './reporting.mts'
import type { EvaluateJudgment } from '../../typed-judgment/service.mts'

export interface ReviewWorkflowInput {
  readonly corroboration: Corroboration
  readonly description: string
  readonly files: ReadonlyArray<{
    readonly patch: string
    readonly path: string
  }>
  readonly signal?: AbortSignal | undefined
}

export async function evaluateReviewGate(
  input: ReviewWorkflowInput,
  options?: { evaluateJudgment?: EvaluateJudgment | undefined } | undefined,
): Promise<ReviewReport> {
  const configuration = { __proto__: null, ...options }
  const { evaluateJudgment } = configuration
  if (reviewSignalAborted(input.signal)) {
    return unavailableReviewReport('aborted', [])
  }
  const extracted = extractReviewSlices(input.files)
  const description = sanitizeReviewText(input.description)
  if (!description.accepted) {
    return {
      available: false,
      catalogVersion: '1',
      reason: 'privacy-rejected',
      rejected: [...extracted.rejected, 'description'],
      schemaVersion: '1',
    }
  }
  if (extracted.slices.length === 0) {
    return {
      available: false,
      catalogVersion: '1',
      reason:
        extracted.rejected.length > 0
          ? 'privacy-rejected'
          : 'no-eligible-slices',
      rejected: extracted.rejected,
      schemaVersion: '1',
    }
  }
  if (evaluateJudgment === undefined) {
    return {
      available: false,
      catalogVersion: '1',
      reason: 'provider-unavailable',
      rejected: extracted.rejected,
      schemaVersion: '1',
    }
  }
  const request = buildReviewRequest({
    description: description.text,
    slices: extracted.slices,
  })
  if (request === undefined) {
    return {
      available: false,
      catalogVersion: '1',
      reason: 'privacy-rejected',
      rejected: [...extracted.rejected, 'request'],
      schemaVersion: '1',
    }
  }
  try {
    const result = await evaluateJudgment(request, { signal: input.signal })
    if (reviewSignalAborted(input.signal)) {
      return unavailableReviewReport('aborted', extracted.rejected)
    }
    if (!result.ok) {
      return {
        available: false,
        catalogVersion: '1',
        reason: result.code,
        rejected: extracted.rejected,
        schemaVersion: '1',
      }
    }
    return {
      available: true,
      catalogVersion: '1',
      decision: decideReview(result.answers, input.corroboration),
      model: result.receipt.model,
      rejected: extracted.rejected,
      schemaVersion: '1',
      usage: {
        input: result.receipt.usage.inputTokens,
        output: result.receipt.usage.outputTokens,
      },
    }
  } catch (error) {
    return {
      available: false,
      catalogVersion: '1',
      reason:
        error instanceof JudgmentError ? error.code : 'provider-unavailable',
      rejected: extracted.rejected,
      schemaVersion: '1',
    }
  }
}

function reviewSignalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

function unavailableReviewReport(
  reason: string,
  rejected: readonly string[],
): ReviewReport {
  return {
    available: false,
    catalogVersion: '1',
    reason,
    rejected,
    schemaVersion: '1',
  }
}
