import type { CommentCandidate } from './types.mts'

export interface CommentReviewReport {
  readonly cacheOutcome: 'disabled' | 'enabled'
  readonly calibrationStatus: 'observation'
  readonly candidates: readonly CommentCandidate[]
  readonly attempted: number
  readonly evaluated: number
  readonly exitReason:
    | 'budget'
    | 'cancelled'
    | 'complete'
    | 'dry-run'
    | 'not-opted-in'
    | 'partial'
    | 'provider-unavailable'
    | 'unavailable'
  readonly model?: string | undefined
  readonly schemaVersion: '1'
  readonly scope: string
  readonly skipped: number
  readonly skippedReasons: Readonly<Record<string, number>>
  readonly usage: {
    readonly input: number
    readonly output: number
    readonly unknownBillableAttempts: number
  }
}

export function formatCommentReviewReport(report: CommentReviewReport): string {
  return JSON.stringify(report, undefined, 2)
}
