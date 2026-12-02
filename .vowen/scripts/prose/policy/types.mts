export const POLICY_SURFACES = [
  'agent-progress',
  'agent-status',
  'agent-final',
  'detailed-answer',
  'documentation',
  'external-message',
  'cli-text',
  'policy-audit',
  'integration-audit',
  'repository-audit',
] as const

export type PolicySurface = (typeof POLICY_SURFACES)[number]
export type PolicySubject = 'content' | 'policy' | 'integration' | 'repository'
export type EnforcementMethod = 'deterministic' | 'heuristic' | 'review'
export type RuleSeverity = 'error'
export type ImplementationState = 'planned' | 'partial' | 'implemented'

export interface SourceDisposition {
  readonly id: string
  readonly label: string
  readonly reference: string
  readonly decision: string
}

export interface RuleFixtureContract {
  readonly state: 'planned' | 'implemented'
  readonly testSuite: string
  readonly ids: readonly [string, string, string]
}

export interface WritingPolicyRule {
  readonly id: string
  readonly family: string
  readonly requirement: string
  readonly sources: readonly string[]
  readonly methods: readonly EnforcementMethod[]
  readonly acceptance: string
  readonly surfaces: readonly PolicySurface[]
  readonly exclusions: readonly string[]
  readonly severity: RuleSeverity
  readonly subject: PolicySubject
  readonly evaluator: string
  readonly owner: string
  readonly implementation: ImplementationState
  readonly subchecks: readonly string[]
  readonly fixtures: RuleFixtureContract
}

export interface WritingPolicy {
  readonly id: 'vowen-writing-policy'
  readonly name: 'Vowen writing policy'
  readonly version: string
  readonly rules: readonly WritingPolicyRule[]
  readonly sources: readonly SourceDisposition[]
}
