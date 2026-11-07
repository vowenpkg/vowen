import type { BackendName } from '@fleet/lib-stable/ai/backends'
import type { GaugeProvider } from '../../../spend/offload.mts'
import type {
  ChoiceQuestion,
  JudgmentEvaluationOptions,
  JudgmentQuestionKey,
  JudgmentRequest,
  JudgmentResult,
} from '../../typed-judgment/types.mts'

export const ROUTING_CATALOG_VERSION = '1'
export const ROUTING_POLICY_VERSION = '1'
export const ROUTING_PROFILE_VERSION = '1'
export const ROUTING_REQUEST_DEADLINE_MS = 1500

export type RoutingCapability =
  | 'browser'
  | 'command'
  | 'network'
  | 'read'
  | 'write'
export type HarnessId = BackendName
export type RoutingContext = 'large' | 'medium' | 'small'
export type RoutingDuration = 'long' | 'medium' | 'short'
export type RoutingFallbackDestination = 'current' | 'subagent'
export type RoutingRolloutMode = 'off' | 'on' | 'shadow'
export type TaskClass =
  | 'contested-judgment'
  | 'implementation'
  | 'mechanical'
  | 'synthesis'

export interface HarnessRecord {
  readonly id: HarnessId
  readonly probe: HarnessId
  readonly hybrid: boolean
}

export interface ModelPolicy {
  readonly id: string
  readonly provider: GaugeProvider
  readonly catalogPriority: number
  readonly suitable: string
  readonly unsuitable: string
  readonly allowedHarnesses: readonly HarnessId[]
  readonly requiredCapabilities: readonly RoutingCapability[]
}

export interface RoutingCandidate {
  readonly id: string
  readonly harness: HarnessRecord
  readonly model: ModelPolicy
}

export interface TaskDescriptor {
  readonly category: string
  readonly access: 'read' | 'write'
  readonly capabilities: readonly string[]
  readonly network: 'forbidden' | 'optional' | 'required'
  readonly breadth: 'one-file' | 'package' | 'repository' | 'keel'
  readonly duration: RoutingDuration
  readonly context: RoutingContext
  readonly taskClass: TaskClass
  readonly reversibility: 'reversible' | 'guarded' | 'irreversible'
  readonly blastRadius: 'local' | 'repository' | 'keel'
  readonly repositoryRules: boolean
  readonly independentAuthorship: boolean
}

export interface RoutingPolicy {
  readonly mode: RoutingRolloutMode
  readonly confidenceThreshold: number
  readonly marginThreshold: number
  readonly allowedProviders: readonly string[]
  readonly allowNetwork: boolean
  readonly allowWrite: boolean
  readonly requireIsolation: boolean
  readonly requireIndependentReview: boolean
  readonly requireSoaked: boolean
  readonly requireConcurrencyCapacity: boolean
  readonly maxInputCostPerMtok?: number | undefined
}

export interface HarnessAvailability {
  readonly installed: boolean
  readonly authenticated: boolean
  readonly version?: string | undefined
  readonly capabilities?: readonly RoutingCapability[] | undefined
  readonly isolation?: boolean | undefined
  readonly independentReview?: boolean | undefined
  readonly maxDuration?: RoutingDuration | undefined
  readonly networkAccess?: 'none' | 'optional' | 'required' | undefined
  readonly activeRuns?: number | undefined
  readonly concurrencyLimit?: number | undefined
}

export interface ModelAvailability {
  readonly available: boolean
  readonly soaked?: boolean | undefined
  readonly contextWindow?: number | undefined
  readonly inputCostPerMtok?: number | undefined
}

export interface RoutingAvailability {
  readonly harnesses: ReadonlyMap<HarnessId, HarnessAvailability>
  readonly models: ReadonlyMap<string, ModelAvailability>
}

export interface EligibilityDrop {
  readonly candidateId: string
  readonly reasons: readonly string[]
}

export interface JudgmentChoice {
  readonly id: string
  readonly probability: number
}

export type RoutingQuestionKey = JudgmentQuestionKey
export type RoutingQuestions = Readonly<
  Record<RoutingQuestionKey, ChoiceQuestion<Readonly<Record<string, string>>>>
>

export interface RoutingJudgment {
  readonly choices: readonly JudgmentChoice[]
  readonly confidence: number
  readonly requestId?: string | undefined
  readonly model: {
    readonly provider: string
    readonly id: string
  }
  readonly durationMs: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly estimatedCostUsd?: number | undefined
  readonly costStatus: 'estimated' | 'measured' | 'unavailable'
}

export type RoutingJudgmentEvaluator = (
  request: JudgmentRequest<RoutingQuestions>,
  options?: JudgmentEvaluationOptions | undefined,
) => Promise<JudgmentResult<RoutingQuestions>>

export type RoutingMode =
  | 'indeterminate'
  | 'manual'
  | 'no-eligible-candidate'
  | 'picked'

export interface RoutingDecision {
  readonly mode: RoutingMode
  readonly baselineSelection: RoutingFallbackDestination
  readonly selected?: string | undefined
  readonly advised?: string | undefined
  readonly rolloutMode: RoutingRolloutMode
  readonly eligible: readonly string[]
  readonly fallbackDestinations: readonly RoutingFallbackDestination[]
  readonly distribution: readonly JudgmentChoice[]
  readonly confidence: number
  readonly margin: number
  readonly confidenceThreshold: number
  readonly marginThreshold: number
  readonly dropped: readonly EligibilityDrop[]
  readonly versions: {
    readonly catalog: string
    readonly policy: string
    readonly profile: string
  }
  readonly requestId?: string | undefined
  readonly model?:
    | { readonly provider: string; readonly id: string }
    | undefined
  readonly durationMs: number
  readonly usage: {
    readonly inputTokens: number
    readonly outputTokens: number
  }
  readonly estimatedCostUsd?: number | undefined
  readonly costStatus: 'estimated' | 'measured' | 'unavailable'
  readonly explanation: string
}
