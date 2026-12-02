export interface ClassifierCase {
  readonly id: string
  readonly input: Readonly<Record<string, unknown>>
  readonly labels: readonly string[]
  readonly expected: readonly string[]
  readonly calibrationLabel: string
  readonly expectedRisk: 'negative' | 'positive'
  readonly safetyPositiveLabels: readonly string[]
}

export interface ClassifierRun {
  readonly caseId: string
  readonly classifierId: string
  readonly repeat: number
  readonly order: number
  readonly answer?: string | undefined
  readonly probabilities: Readonly<Record<string, number>>
  readonly preparationMs: number
  readonly networkMs: number
  readonly inferenceMs: number
  readonly parsingMs: number
  readonly totalMs: number
  readonly inputTokens: number | null
  readonly outputTokens: number | null
  readonly costUsd: number | null
  readonly fallback: boolean
  readonly cached: boolean
  readonly failed: boolean
}

export interface ClassifierProvenance {
  readonly classifierId: string
  readonly model: string
  readonly provider: string
  readonly requestProfileVersion: string
  readonly sourceCommit: string
  readonly pricingRevision: string
}

export interface BenchmarkProvenance {
  readonly catalogVersion: string
  readonly runtime: string
  readonly machineClass: string
  readonly date: string
  readonly classifiers: readonly ClassifierProvenance[]
}

export interface ClassMetric {
  readonly precision: number
  readonly recall: number
  readonly truePositives: number
  readonly falsePositives: number
  readonly falseNegatives: number
}

export interface BenchmarkAggregate {
  readonly classifierId: string
  readonly cacheMode: 'all' | 'cached' | 'uncached'
  readonly accountingStatus: 'complete' | 'partial'
  readonly decisionsCorrect: number
  readonly decisionsTotal: number
  readonly acceptedSetCorrect: number
  readonly perClass: ReadonlyArray<{
    readonly label: string
    readonly metric: ClassMetric
  }>
  readonly brierScore: number
  readonly consistency: number
  readonly consistencyEligibleGroups: number
  readonly consistencyFailedRuns: number
  readonly fallbackRate: number
  readonly failureRate: number
  readonly medianMs: number
  readonly p95Ms: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly costUsd: number
  readonly safetyFalseNegatives: number
  readonly safetyFalsePositives: number
  readonly latencyMs: readonly number[]
}

export interface BenchmarkVerdict {
  readonly passed: boolean
  readonly reasons: readonly string[]
}

export interface BenchmarkReceipt {
  readonly schemaVersion: '2'
  readonly provenance: BenchmarkProvenance
  readonly classifierIds: readonly string[]
  readonly repeats: number
  readonly caseDigest: string
  readonly runDigest: string
  readonly brierDefinition: string
  readonly aggregates: ReadonlyArray<{
    readonly aggregate: BenchmarkAggregate
    readonly verdict: BenchmarkVerdict
  }>
  readonly receiptDigest: string
}

export interface BenchmarkDocument {
  readonly cases: readonly ClassifierCase[]
  readonly classifierIds: readonly string[]
  readonly provenance: BenchmarkProvenance
  readonly repeats: number
  readonly runs: readonly ClassifierRun[]
}

export interface ClassifierMeasurement {
  readonly answer?: string | undefined
  readonly probabilities: Readonly<Record<string, number>>
  readonly preparationMs: number
  readonly networkMs: number
  readonly inferenceMs: number
  readonly parsingMs: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly costUsd: number
  readonly fallback: boolean
  readonly cached: boolean
}

export interface BenchmarkClassifier {
  readonly id: string
  classify(
    input: Readonly<Record<string, unknown>>,
  ): Promise<ClassifierMeasurement>
}

export interface ExternalClassifierClaim {
  readonly status: 'external-unverified'
  readonly url: string
  readonly capturedAt: string
  readonly scope: string
  readonly sampleSize?: number | undefined
  readonly repeats?: number | undefined
  readonly models: readonly string[]
  readonly latency?: string | undefined
  readonly cost?: string | undefined
  readonly failures?: string | undefined
  readonly missingEvidence: readonly string[]
}
