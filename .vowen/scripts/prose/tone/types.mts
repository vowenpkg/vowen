import type { EvaluateJudgment } from '../../ai/typed-judgment/service.mts'

export type ToneMode = 'off' | 'manual' | 'shadow' | 'advisory'
export type ToneSurface =
  | 'agent-reply'
  | 'documentation'
  | 'github-issue-body'
  | 'github-pr-body'

export interface ToneCalibrationObservation {
  readonly actualPositive: boolean
  readonly family: string
  readonly predicted: 'abstain' | 'negative' | 'positive'
  readonly positiveProbability: number
}

export interface ToneCalibrationReceipt {
  readonly abstention: number
  readonly brierScore: number
  readonly calibrationError: number
  readonly catalogVersion: string
  readonly classifierRevision: string
  readonly corpusDigest: string
  readonly developmentFamilies: number
  readonly developmentFamilyDigest: string
  readonly developmentSamples: number
  readonly holdoutFamilies: number
  readonly holdoutFamilyDigest: string
  readonly holdoutSamples: number
  readonly lowerConfidenceBound: number
  readonly model: string
  readonly precision: number
  readonly recall: number
  readonly surface: ToneSurface
}

export interface ToneCalibrationEvidence {
  readonly development: readonly ToneCalibrationObservation[]
  readonly holdout: readonly ToneCalibrationObservation[]
  readonly receipt: ToneCalibrationReceipt
}

export interface ToneConfig {
  readonly calibrationEvidence?: readonly ToneCalibrationEvidence[] | undefined
  readonly externalTransmissionAccepted: boolean
  readonly externalTransmissionScope?: 'user' | undefined
  readonly settingsVersion?: string | undefined
  readonly surfaces: Partial<Readonly<Record<ToneSurface, ToneMode>>>
}

export interface ToneEvaluationOptions {
  readonly evaluateJudgment?: EvaluateJudgment | undefined
  readonly signal?: AbortSignal | undefined
}

export interface ToneDistribution {
  readonly [label: string]: number
}

export interface ToneDistributions {
  readonly [dimension: string]: ToneDistribution
}

export interface ToneLabels {
  readonly [dimension: string]: string
}

export interface ToneReceipt {
  readonly cacheOutcome: 'miss'
  readonly catalogVersion: string
  readonly confidence?: number | undefined
  readonly digest: string
  readonly distributions?: ToneDistributions | undefined
  readonly durationMs?: number | undefined
  readonly labels: ToneLabels
  readonly model?: string | undefined
  readonly reason: string
  readonly requestCount: 0 | 1
  readonly settingsVersion: string
  readonly status: 'advisory' | 'skipped' | 'unavailable'
  readonly surface: ToneSurface
  readonly usage?:
    | { readonly input: number; readonly output: number }
    | undefined
}
