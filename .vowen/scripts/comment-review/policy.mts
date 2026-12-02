import type { CommentCandidate } from './types.mts'

export const COMMENT_REVIEW_POLICY = Object.freeze({
  context: 0.9,
  contradiction: 0.9,
  redundancy: 0.95,
})

export function actionableCommentCandidate(
  candidate: CommentCandidate,
): boolean {
  return (
    !candidate.unit.protected &&
    candidate.accuracy === 'contradicted' &&
    candidate.contradictionProbability >= COMMENT_REVIEW_POLICY.contradiction &&
    candidate.sufficientContextProbability >= COMMENT_REVIEW_POLICY.context
  )
}

export function lowPriorityRedundancy(candidate: CommentCandidate): boolean {
  return (
    !candidate.unit.protected &&
    candidate.usefulness === 'restates-code' &&
    candidate.usefulnessProbability >= COMMENT_REVIEW_POLICY.redundancy
  )
}
