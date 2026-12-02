// Shared types for the delegating-execution tier cycle. Effort + model vocab
// derive from vowen-lib's canonical AI ladder types — the concrete values a
// route carries come from AI_TIER (see route.mts), never a local literal copy.
import type { TierSpawn } from '../../ai/tier.mjs'
import type { AiEffort } from '../../ai/types.mjs'

export type TierEffort = AiEffort
export type TierModel = TierSpawn['model']
export type TierPhase = 'execute' | 'followup' | 'plan' | 'review'
export interface TierRoute {
  // undefined = adaptive-only (Fable): never pass an effort knob (fable-fallback).
  readonly effort: TierEffort | undefined
  readonly model: TierModel
}
export type TierSensitivity = 'benign' | 'security'
export type TaskPlacement = 'current-owner' | 'separate-agent'

export interface TaskPlacementConfig {
  readonly delegate?: boolean | undefined
  readonly independentReview?: boolean | undefined
  readonly independentWork?: boolean | undefined
}
