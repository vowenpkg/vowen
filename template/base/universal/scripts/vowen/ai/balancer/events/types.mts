import type { EvaluateJudgment } from '../../typed-judgment/service.mts'

export type EventAction =
  | 'append-task'
  | 'discard-duplicate'
  | 'human-attention'
  | 'queue'
  | 'route-subagent'
  | 'wake-orchestrator'
export type EventType = 'email' | 'subagent' | 'tool' | 'user'
export type EventMode = 'active' | 'off' | 'shadow'

export interface OrchestrationEvent {
  readonly id: string
  readonly taskId?: string | undefined
  readonly type: EventType
  readonly source: 'external' | 'human' | 'system'
  readonly parentId?: string | undefined
  readonly urgency: 'low' | 'normal' | 'high'
  readonly deadlineMs?: number | undefined
  readonly repository: string
  readonly ownerId?: string | undefined
  readonly explicitRecipient?: string | undefined
  readonly ownerActive: boolean
  readonly outcome?: 'failure' | 'success' | 'unknown' | undefined
  readonly duplicateDigest?: string | undefined
  readonly duplicateVerified?: boolean | undefined
  readonly summary: string
  readonly intent?:
    | 'approval'
    | 'cancel'
    | 'credential'
    | 'objective'
    | 'ordinary'
    | 'status'
    | undefined
  readonly securityAlert?: boolean | undefined
  readonly publishResult?: boolean | undefined
  readonly requiredGate?: boolean | undefined
}

export interface EventPolicy {
  readonly mode: EventMode
  readonly confidenceThreshold: number
  readonly marginThreshold: number
  readonly maxQueueAgeMs: number
  readonly maxSummaryCharacters: number
}

export interface EventChoice {
  readonly id: string
  readonly probability: number
}

export interface EventJudgment {
  readonly choices: readonly EventChoice[]
  readonly requestId?: string | undefined
}

export interface EventDecision {
  readonly action: EventAction
  readonly reason: string
  readonly distribution: readonly EventChoice[]
  readonly confidence: number
  readonly margin: number
  readonly requestId?: string | undefined
  readonly queueUntilMs?: number | undefined
}

export interface EventRoutingResult {
  readonly advice?: EventDecision | undefined
  readonly disposition: EventDecision
  readonly mode: EventMode
}

export interface EventOwner {
  readonly id: string
  readonly active: boolean
  readonly repository: string
  readonly taskId: string
  readonly typedInbox: boolean
}

export interface QueuedEventReference {
  readonly eventId: string
  readonly ownerId?: string | undefined
  readonly repository: string
  readonly source: OrchestrationEvent['source']
  readonly taskId?: string | undefined
  readonly type: EventType
  readonly wakeAtMs: number
}

export interface EventExecutionResult extends EventRoutingResult {
  readonly acknowledged: boolean
  readonly queued: boolean
}

export type EventJudgmentEvaluator = EvaluateJudgment
