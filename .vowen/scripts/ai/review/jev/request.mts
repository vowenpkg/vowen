import { JEV_REVIEW_CHECKS } from './catalog.mts'
import { sanitizeReviewText, truncateReviewText } from './extraction.mts'
import { scanSecretValues } from '../../../../../packages/ai/catalog/hooks/vowen/_shared/token-patterns.mts'
import { createChoiceQuestion } from '../../typed-judgment/questions.mts'
import type { ReviewSlice } from './extraction.mts'

const REVIEW_CRITERIA = {
  insufficient_context:
    'The bounded state does not support this classification.',
  no: 'The bounded change does not satisfy this check.',
  yes: 'The bounded change satisfies this check.',
}

export function reviewQuestionKey(checkKey: string): string {
  return checkKey.replaceAll('-', '_')
}

export function buildReviewRequest(input: {
  readonly description: string
  readonly slices: readonly ReviewSlice[]
}) {
  const description = sanitizeReviewText(input.description)
  if (!description.accepted) {
    return undefined
  }
  const request = {
    profile: 'explicit-v1' as const,
    provenance: 'explicit' as const,
    questions: Object.fromEntries(
      JEV_REVIEW_CHECKS.map(check => [
        reviewQuestionKey(check.key),
        createChoiceQuestion(
          `Classify check ${check.key} from the bounded description and change slices.`,
          {
            ...REVIEW_CRITERIA,
            no: check.negative,
            yes: check.positive,
          },
          { statePaths: ['description', 'slices'] },
        ),
      ]),
    ),
    revision: 'vowen_pr_review_v1',
    state: {
      description: truncateReviewText(description.text, 4096),
      slices: input.slices.map(slice => ({
        __proto__: null,
        digest: slice.digest,
        path: slice.path,
        text: slice.text,
        truncated: slice.truncated,
      })),
    },
  }
  return scanSecretValues(JSON.stringify(request)) === undefined
    ? request
    : undefined
}
