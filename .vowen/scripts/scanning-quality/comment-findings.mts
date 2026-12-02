import type { CommentCandidate } from '../comment-review/types.mts'
import type { QualityFinding } from './findings.mts'

export function commentCandidateToFinding(
  candidate: CommentCandidate,
): QualityFinding | undefined {
  if (
    !candidate.verified ||
    candidate.accuracy !== 'contradicted' ||
    candidate.contradictionProbability < 0.9 ||
    candidate.sufficientContextProbability < 0.9
  ) {
    return undefined
  }
  return {
    file: candidate.unit.path,
    issue: 'A verified code contradiction makes this comment inaccurate.',
    line: candidate.unit.line,
    severity: 'low',
  }
}
