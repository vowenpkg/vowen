import type {
  EnforcementMethod,
  ImplementationState,
  PolicySubject,
  PolicySurface,
  WritingPolicyRule,
} from './types.mts'

export interface RuleFamilyContract {
  readonly family: string
  readonly surfaces: readonly PolicySurface[]
  readonly exclusions: readonly string[]
  readonly subject: PolicySubject
  readonly evaluator: string
  readonly owner: string
  readonly testSuite: string
}

export interface RuleImplementationOverride {
  readonly evaluator: string
  readonly fixtures: {
    readonly state: 'implemented'
    readonly testSuite: string
  }
  readonly implementation: Exclude<ImplementationState, 'planned'>
}

export const DETERMINISTIC_PROSE_PARTIAL_IMPLEMENTATION: RuleImplementationOverride =
  Object.freeze({
    evaluator: 'evaluators/deterministic.mts',
    fixtures: Object.freeze({
      state: 'implemented',
      testSuite: 'test/repo/unit/prose/evaluators/deterministic.test.mts',
    }),
    implementation: 'partial',
  })

export type RuleRow = readonly [
  id: string,
  requirement: string,
  sources: readonly string[],
  methods: readonly EnforcementMethod[],
  acceptance: string,
  subchecks: readonly string[],
  implementation?: RuleImplementationOverride,
]

export function definePolicyRules(
  contract: RuleFamilyContract,
  rows: readonly RuleRow[],
): readonly WritingPolicyRule[] {
  return Object.freeze(
    rows.map(row => {
      const {
        0: id,
        1: requirement,
        2: sources,
        3: methods,
        4: acceptance,
        5: subchecks,
        6: implementation,
      } = row
      const fixturePrefix = id.toLowerCase()
      return Object.freeze({
        id,
        family: contract.family,
        requirement,
        sources: Object.freeze([...sources]),
        methods: Object.freeze([...methods]),
        acceptance,
        surfaces: Object.freeze([...contract.surfaces]),
        exclusions: Object.freeze([...contract.exclusions]),
        severity: 'error' as const,
        subject: contract.subject,
        evaluator: implementation?.evaluator ?? contract.evaluator,
        owner: contract.owner,
        implementation: implementation?.implementation ?? ('planned' as const),
        subchecks: Object.freeze([...subchecks]),
        fixtures: Object.freeze({
          state: implementation?.fixtures.state ?? ('planned' as const),
          testSuite: implementation?.fixtures.testSuite ?? contract.testSuite,
          ids: Object.freeze([
            `${fixturePrefix}.violating`,
            `${fixturePrefix}.valid`,
            `${fixturePrefix}.exception`,
          ]) as readonly [string, string, string],
        }),
      })
    }),
  )
}
