import assert from 'node:assert/strict'
import test from 'node:test'

import { POLICY_SURFACES } from '../../../../../.vowen/scripts/prose/policy/types.mts'

import type {
  EnforcementMethod,
  ImplementationState,
  PolicySubject,
  PolicySurface,
  RuleFixtureContract,
  RuleSeverity,
  SourceDisposition,
  WritingPolicy,
  WritingPolicyRule,
} from '../../../../../.vowen/scripts/prose/policy/types.mts'

test('POLICY_SURFACES enumerates all registered policy surfaces in order', () => {
  assert.deepEqual(POLICY_SURFACES, [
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
  ])

  const surface: PolicySurface = POLICY_SURFACES[0]
  const subject: PolicySubject = 'content'
  const method: EnforcementMethod = 'deterministic'
  const severity: RuleSeverity = 'error'
  const implementation: ImplementationState = 'planned'
  const source: SourceDisposition = {
    id: 'F',
    label: 'Vowen requirements',
    reference: 'docs/vowen/agents.md/prose-style-and-doctrine.md',
    decision: 'Use exact values.',
  }
  const fixtures: RuleFixtureContract = {
    state: 'planned',
    testSuite: 'test/repo/unit/prose/rules/example.test.mts',
    ids: ['ex-01.violating', 'ex-01.valid', 'ex-01.exception'],
  }
  const rule: WritingPolicyRule = {
    id: 'EX-01',
    family: 'Example',
    requirement: 'Requirement',
    sources: [source.id],
    methods: [method],
    acceptance: 'Acceptance',
    surfaces: [surface],
    exclusions: [],
    severity,
    subject,
    evaluator: 'example.mts',
    owner: 'example',
    implementation,
    subchecks: ['check'],
    fixtures,
  }
  const policy: WritingPolicy = {
    id: 'vowen-writing-policy',
    name: 'Vowen writing policy',
    version: '1.0.0',
    rules: [rule],
    sources: [source],
  }
  assert.equal(policy.rules[0]!.id, 'EX-01')
})
