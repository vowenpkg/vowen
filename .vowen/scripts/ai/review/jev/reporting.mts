import type { ReviewDecision } from './policy.mts'

export interface ReviewReport {
  readonly available: boolean
  readonly catalogVersion: string
  readonly decision?: ReviewDecision | undefined
  readonly model?: string | undefined
  readonly reason?: string | undefined
  readonly rejected: readonly string[]
  readonly schemaVersion: '1'
  readonly usage?:
    | { readonly input: number; readonly output: number }
    | undefined
}

export function formatReviewReport(report: ReviewReport): string {
  return JSON.stringify(report, undefined, 2)
}
