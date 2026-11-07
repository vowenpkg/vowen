import type { CommentReviewReport } from './report.mts'

export function renderCommentReview(report: CommentReviewReport): string {
  const coverage =
    report.exitReason === 'complete'
      ? 'Coverage: complete'
      : `Incomplete coverage: ${report.exitReason}`
  return [
    coverage,
    `Evaluated: ${report.evaluated}`,
    `Skipped: ${report.skipped}`,
    `Candidates: ${report.candidates.length}`,
  ].join('\n')
}
