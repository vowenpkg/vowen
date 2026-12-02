import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  PolicySurface,
  RuleSeverity,
  WritingPolicy,
  WritingPolicyRule,
} from '../../../../../.vowen/scripts/prose/policy/types.mts'
import { VOWEN_WRITING_POLICY } from '../../../../../.vowen/scripts/prose/policy/util.mts'
import { validateWritingPolicy } from '../../../../../.vowen/scripts/prose/policy/validate.mts'

function clonePolicy(overrides: Partial<WritingPolicy> = {}): WritingPolicy {
  return {
    ...VOWEN_WRITING_POLICY,
    rules: VOWEN_WRITING_POLICY.rules.map(rule => ({
      ...rule,
      sources: [...rule.sources],
      methods: [...rule.methods],
      surfaces: [...rule.surfaces],
      exclusions: [...rule.exclusions],
      subchecks: [...rule.subchecks],
      fixtures: {
        ...rule.fixtures,
        ids: [...rule.fixtures.ids] as readonly [string, string, string],
      },
    })),
    sources: VOWEN_WRITING_POLICY.sources.map(source => ({ ...source })),
    ...overrides,
  }
}

test('validateWritingPolicy returns a frozen empty list for VOWEN_WRITING_POLICY', () => {
  const findings = validateWritingPolicy(VOWEN_WRITING_POLICY)
  assert.equal(Object.isFrozen(findings), true)
  assert.deepEqual(findings, [])
})

test('validateWritingPolicy flags invalid policy identity and version', () => {
  const badId = clonePolicy({
    id: 'other-policy' as WritingPolicy['id'],
  })
  assert.deepEqual(validateWritingPolicy(badId), [
    {
      code: 'invalid-identity',
      path: 'id',
      message: 'policy identity must remain Vowen writing policy',
    },
  ])

  const badName = clonePolicy({
    name: 'Wrong name' as WritingPolicy['name'],
  })
  assert.deepEqual(validateWritingPolicy(badName), [
    {
      code: 'invalid-identity',
      path: 'id',
      message: 'policy identity must remain Vowen writing policy',
    },
  ])

  const badVersion = clonePolicy({
    version: '1.0.0-rc.1',
  })
  assert.deepEqual(validateWritingPolicy(badVersion), [
    {
      code: 'invalid-version',
      path: 'version',
      message: 'version must be a stable semantic version',
    },
  ])
})

test('validateWritingPolicy flags source missing text, duplicates, missing expected, and unknown sources', () => {
  const base = clonePolicy()
  const modifiedSources = [...base.sources]
  const first = modifiedSources[0]!
  modifiedSources[0] = {
    id: ' ',
    label: '',
    reference: '\t',
    decision: '',
  }
  modifiedSources.push({ ...modifiedSources[1]! })
  modifiedSources.push({
    id: 'X-extra',
    label: 'Extra source',
    reference: 'https://example.invalid',
    decision: 'Not adopted',
  })

  const findings = validateWritingPolicy({
    ...base,
    sources: modifiedSources,
  })
  const codes = findings.map(f => `${f.code}:${f.path}`)

  assert.ok(codes.includes('missing-text:sources[0].id'))
  assert.ok(codes.includes('missing-text:sources[0].label'))
  assert.ok(codes.includes('missing-text:sources[0].reference'))
  assert.ok(codes.includes('missing-text:sources[0].decision'))
  assert.ok(
    codes.includes(`duplicate-source:sources.${modifiedSources[1]!.id}`),
  )
  assert.ok(codes.includes(`missing-source:sources.${first.id}`))
  assert.ok(codes.includes('unknown-source:sources.X-extra'))
})

test('validateWritingPolicy flags duplicate, missing, and unknown rules', () => {
  const base = clonePolicy()
  const rules = [...base.rules]
  const removed = rules.pop()!
  rules.push({ ...rules[0]! })
  rules.push({
    ...removed,
    id: 'XX-99',
    family: 'Unknown family',
    fixtures: {
      ...removed.fixtures,
      ids: ['xx-99.violating', 'xx-99.valid', 'xx-99.exception'],
    },
  })

  const findings = validateWritingPolicy({
    ...base,
    rules,
  })
  const codes = findings.map(f => `${f.code}:${f.path}`)

  assert.ok(codes.includes(`duplicate-rule:rules.${rules[0]!.id}`))
  assert.ok(codes.includes(`missing-rule:rules.${removed.id}`))
  assert.ok(codes.includes('unknown-rule:rules.XX-99'))
})

test('validateWritingPolicy validates individual rule fields and fixture contracts', () => {
  const base = clonePolicy()
  const rules = [...base.rules]
  const targetIndex = 0
  const original = rules[targetIndex]!
  const brokenRule: WritingPolicyRule = {
    ...original,
    family: 'Wrong family',
    requirement: '  ',
    acceptance: '',
    evaluator: ' ',
    owner: '',
    sources: [],
    surfaces: [],
    methods: [],
    severity: 'warning' as RuleSeverity,
    subchecks: [],
    implementation: 'implemented',
    fixtures: {
      state: 'planned',
      testSuite: ' ',
      ids: ['wrong.violating', 'wrong.valid', 'wrong.exception'],
    },
  }
  rules[targetIndex] = brokenRule

  const findingsEmptyArrays = validateWritingPolicy({
    ...base,
    rules,
  })
  const emptyCodes = findingsEmptyArrays.map(f => `${f.code}:${f.path}`)

  assert.ok(emptyCodes.includes('invalid-family:rules[0].family'))
  assert.ok(emptyCodes.includes('missing-text:rules[0].requirement'))
  assert.ok(emptyCodes.includes('missing-text:rules[0].acceptance'))
  assert.ok(emptyCodes.includes('missing-text:rules[0].evaluator'))
  assert.ok(emptyCodes.includes('missing-text:rules[0].owner'))
  assert.ok(emptyCodes.includes('missing-rule-source:rules[0].sources'))
  assert.ok(emptyCodes.includes('invalid-surfaces:rules[0].surfaces'))
  assert.ok(emptyCodes.includes('missing-method:rules[0].methods'))
  assert.ok(emptyCodes.includes('invalid-severity:rules[0].severity'))
  assert.ok(emptyCodes.includes('missing-subchecks:rules[0].subchecks'))
  assert.ok(emptyCodes.includes('invalid-fixtures:rules[0].fixtures.ids'))
  assert.ok(emptyCodes.includes('missing-text:rules[0].fixtures.testSuite'))
  assert.ok(
    emptyCodes.includes('invalid-test-suite:rules[0].fixtures.testSuite'),
  )
  assert.ok(
    emptyCodes.includes('unproved-implementation:rules[0].implementation'),
  )

  // Also cover non-empty arrays with invalid elements and testSuite suffix/prefix checks
  const secondBroken: WritingPolicyRule = {
    ...original,
    sources: ['NONEXISTENT-SOURCE'],
    surfaces: ['invalid-surface' as PolicySurface],
    subchecks: ['valid-subcheck', '   '],
    fixtures: {
      state: 'implemented',
      testSuite: 'test/repo/unit/prose/wrong.js',
      ids: [...original.fixtures.ids],
    },
  }
  rules[targetIndex] = secondBroken

  const findingsInvalidItems = validateWritingPolicy({
    ...base,
    rules,
  })
  const itemCodes = findingsInvalidItems.map(f => `${f.code}:${f.path}`)

  assert.ok(itemCodes.includes('unknown-rule-source:rules[0].sources'))
  assert.ok(itemCodes.includes('invalid-surfaces:rules[0].surfaces'))
  assert.ok(itemCodes.includes('missing-subchecks:rules[0].subchecks'))
  assert.ok(
    itemCodes.includes('invalid-test-suite:rules[0].fixtures.testSuite'),
  )

  // Test prefix check when suffix is .test.mts
  rules[targetIndex] = {
    ...original,
    fixtures: {
      ...original.fixtures,
      testSuite: 'other/path/sample.test.mts',
    },
  }
  const findingsBadPrefix = validateWritingPolicy({
    ...base,
    rules,
  })
  assert.deepEqual(findingsBadPrefix, [
    {
      code: 'invalid-test-suite',
      path: 'rules[0].fixtures.testSuite',
      message: `${original.id} must name its canonical prose test suite`,
    },
  ])
})
