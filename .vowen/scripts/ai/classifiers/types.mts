import type { BenchmarkDocument, BenchmarkReceipt } from '../eval/types.mts'

export const CLASSIFIER_IDS = [
  'browser-advice',
  'comment-accuracy',
  'comment-usefulness',
  'compaction',
  'event-routing',
  'model-routing',
  'pr-review',
  'tone',
] as const

export type ClassifierId = (typeof CLASSIFIER_IDS)[number]

export type ClassifierRolloutMode = 'manual' | 'off' | 'report-only' | 'shadow'

export interface ClassifierQuestionDefinition {
  readonly answerSpace:
    | {
        readonly criteria: Readonly<Record<string, string>>
        readonly kind: 'choice'
      }
    | {
        readonly criteria?:
          | { readonly false: string; readonly true: string }
          | undefined
        readonly kind: 'noul'
      }
    | {
        readonly kind: 'score'
        readonly levels: ReadonlyArray<{
          readonly label: string
          readonly score: number
          readonly situation: string
        }>
      }
    | {
        readonly contractVersion: string
        readonly criteria: Readonly<Record<string, string>>
        readonly kind: 'generated'
        readonly primitive: 'choice'
      }
    | {
        readonly contractVersion: string
        readonly criteria?:
          | { readonly false: string; readonly true: string }
          | undefined
        readonly kind: 'generated'
        readonly primitive: 'noul'
      }
    | {
        readonly contractVersion: string
        readonly kind: 'generated'
        readonly levels: ReadonlyArray<{
          readonly label: string
          readonly score: number
          readonly situation: string
        }>
        readonly primitive: 'score'
      }
  readonly id: string
  readonly instructions: string
  readonly statePaths: readonly string[]
}

export interface ClassifierRegistryEntry {
  readonly answerSpaceVersion: string
  readonly approvedModels: readonly string[]
  readonly consumers: readonly string[]
  readonly fallback: string
  readonly id: ClassifierId
  readonly labeledCorpus: {
    readonly developmentFamily: string
    readonly holdoutFamily: string
    readonly receiptDigest?: string | undefined
  }
  readonly owner: string
  readonly promotion?:
    | {
        readonly evidence: ClassifierRevisionEvidence
        readonly status: 'promoted'
      }
    | undefined
  readonly questionRevision: string
  readonly questions: readonly ClassifierQuestionDefinition[]
  readonly requestProfileVersion: string
  readonly rolloutMode: ClassifierRolloutMode
  readonly thresholds: ReadonlyArray<{
    readonly name: string
    readonly value: number
  }>
}

export interface ClassifierRevisionSnapshot {
  readonly answerSpaceVersion: string
  readonly benchmarkClassifierId: string
  readonly classifierId: ClassifierId
  readonly evaluationSemantics: string
  readonly questionRevision: string
  readonly questions: readonly ClassifierQuestionDefinition[]
  readonly sourceRevision: string
}

export interface ClassifierCaseFamily {
  readonly caseId: string
  readonly familyId: string
  readonly partition: 'development' | 'holdout'
}

export interface ClassifierRevisionEvidence {
  readonly baseline: ClassifierRevisionSnapshot
  readonly candidate: ClassifierRevisionSnapshot
  readonly caseFamilies: readonly ClassifierCaseFamily[]
  readonly changedQuestionIds: readonly string[]
  readonly classifierId: ClassifierId
  readonly corpusDigest: string
  readonly failingCaseIds: readonly string[]
  readonly receipt: BenchmarkReceipt
  readonly recordedBenchmark: BenchmarkDocument
  readonly receiptDigest: string
  readonly schemaVersion: '1'
}

export interface ClassifierRevisionVerdict {
  readonly changedQuestionIds: readonly string[]
  readonly classifierId: ClassifierId
  readonly receiptDigest: string
  readonly rolloutMode: ClassifierRolloutMode
  readonly status: 'approved'
}
