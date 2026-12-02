import { POLICY_SURFACES } from './types.mts'

import type { SourceDisposition, WritingPolicy } from './types.mts'

const EXPECTED_FAMILY_COUNTS = Object.freeze({
  AC: 6,
  AG: 12,
  EV: 6,
  GV: 8,
  LG: 10,
  NM: 8,
  SC: 6,
  ST: 8,
  TC: 8,
})

const FAMILY_BY_PREFIX = Object.freeze({
  AC: 'Accessible communication',
  AG: 'Agent communication',
  EV: 'Evidence and truthful reporting',
  GV: 'Enforcement assurance',
  LG: 'Language and terminology',
  NM: 'Numbers and exact values',
  SC: 'Scope and sources',
  ST: 'Structure and formatting',
  TC: 'Technical communication',
})

const EXPECTED_SOURCE_IDS = Object.freeze([
  'F',
  'G-access',
  'G-code',
  'G-dates',
  'G-global',
  'G-headings',
  'G-links',
  'G-lists',
  'G-notices',
  'G-numbers',
  'G-procedures',
  'G-pronouns',
  'G-scope',
  'G-tables',
  'G-tense',
  'G-tone',
  'G-ui',
  'G-word',
  'STE',
])

export interface PolicyValidationFinding {
  readonly code: string
  readonly path: string
  readonly message: string
}

function findDuplicates(values: readonly string[]): string[] {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const value of values) {
    if (seen.has(value)) {
      duplicates.add(value)
    }
    seen.add(value)
  }
  return [...duplicates].toSorted()
}

function addMissingTextFinding(
  findings: PolicyValidationFinding[],
  path: string,
  value: string,
): void {
  if (!value.trim()) {
    findings.push({
      code: 'missing-text',
      path,
      message: `${path} must contain text`,
    })
  }
}

function validateSource(
  source: SourceDisposition,
  index: number,
  findings: PolicyValidationFinding[],
): void {
  const path = `sources[${index}]`
  addMissingTextFinding(findings, `${path}.id`, source.id)
  addMissingTextFinding(findings, `${path}.label`, source.label)
  addMissingTextFinding(findings, `${path}.reference`, source.reference)
  addMissingTextFinding(findings, `${path}.decision`, source.decision)
}

export function validateWritingPolicy(
  policy: WritingPolicy,
): readonly PolicyValidationFinding[] {
  const findings: PolicyValidationFinding[] = []
  validatePolicyIdentity(policy, findings)
  validateSourceInventory(policy, findings)
  validateRuleInventory(policy, findings)
  const knownSources = new Set(policy.sources.map(source => source.id))
  for (let index = 0, { length } = policy.rules; index < length; index += 1) {
    validateRule(policy.rules[index]!, index, knownSources, findings)
  }
  return Object.freeze(findings)
}

function validatePolicyIdentity(
  policy: WritingPolicy,
  findings: PolicyValidationFinding[],
): void {
  if (
    policy.id !== 'vowen-writing-policy' ||
    policy.name !== 'Vowen writing policy'
  ) {
    findings.push({
      code: 'invalid-identity',
      path: 'id',
      message: 'policy identity must remain Vowen writing policy',
    })
  }
  if (!/^\d+\.\d+\.\d+$/u.test(policy.version)) {
    findings.push({
      code: 'invalid-version',
      path: 'version',
      message: 'version must be a stable semantic version',
    })
  }
}

function validateSourceInventory(
  policy: WritingPolicy,
  findings: PolicyValidationFinding[],
): void {
  const sourceIds = policy.sources.map(source => source.id)
  for (let index = 0, { length } = policy.sources; index < length; index += 1) {
    validateSource(policy.sources[index]!, index, findings)
  }
  for (const duplicate of findDuplicates(sourceIds)) {
    findings.push({
      code: 'duplicate-source',
      path: `sources.${duplicate}`,
      message: `source ${duplicate} is registered more than once`,
    })
  }
  for (const expected of EXPECTED_SOURCE_IDS) {
    if (!sourceIds.includes(expected)) {
      findings.push({
        code: 'missing-source',
        path: `sources.${expected}`,
        message: `source ${expected} is not registered`,
      })
    }
  }
  const expectedSourceIds = new Set<string>(EXPECTED_SOURCE_IDS)
  for (let index = 0, { length } = sourceIds; index < length; index += 1) {
    const sourceId = sourceIds[index]!
    if (!expectedSourceIds.has(sourceId)) {
      findings.push({
        code: 'unknown-source',
        path: `sources.${sourceId}`,
        message: `source ${sourceId} is not part of the adopted inventory`,
      })
    }
  }
}

function validateRuleInventory(
  policy: WritingPolicy,
  findings: PolicyValidationFinding[],
): void {
  const ruleIds = policy.rules.map(rule => rule.id)
  for (const duplicate of findDuplicates(ruleIds)) {
    findings.push({
      code: 'duplicate-rule',
      path: `rules.${duplicate}`,
      message: `rule ${duplicate} is registered more than once`,
    })
  }

  const expectedRuleIds = new Set<string>()
  for (const [prefix, count] of Object.entries(EXPECTED_FAMILY_COUNTS)) {
    for (let number = 1; number <= count; number += 1) {
      const id = `${prefix}-${String(number).padStart(2, '0')}`
      expectedRuleIds.add(id)
      if (!ruleIds.includes(id)) {
        findings.push({
          code: 'missing-rule',
          path: `rules.${id}`,
          message: `rule ${id} is not registered`,
        })
      }
    }
  }
  for (let index = 0, { length } = ruleIds; index < length; index += 1) {
    const ruleId = ruleIds[index]!
    if (!expectedRuleIds.has(ruleId)) {
      findings.push({
        code: 'unknown-rule',
        path: `rules.${ruleId}`,
        message: `rule ${ruleId} is not part of the adopted matrix`,
      })
    }
  }
}

function validateRule(
  rule: WritingPolicy['rules'][number],
  index: number,
  knownSources: ReadonlySet<string>,
  findings: PolicyValidationFinding[],
): void {
  const knownSurfaces = new Set<string>(POLICY_SURFACES)
  const path = `rules[${index}]`
  const prefix = rule.id.slice(0, 2) as keyof typeof FAMILY_BY_PREFIX
  if (rule.family !== FAMILY_BY_PREFIX[prefix]) {
    findings.push({
      code: 'invalid-family',
      path: `${path}.family`,
      message: `${rule.id} must use its registered family`,
    })
  }
  addMissingTextFinding(findings, `${path}.requirement`, rule.requirement)
  addMissingTextFinding(findings, `${path}.acceptance`, rule.acceptance)
  addMissingTextFinding(findings, `${path}.evaluator`, rule.evaluator)
  addMissingTextFinding(findings, `${path}.owner`, rule.owner)
  if (rule.sources.length === 0) {
    findings.push({
      code: 'missing-rule-source',
      path: `${path}.sources`,
      message: `${rule.id} must name a source`,
    })
  }
  for (
    let sourceIndex = 0, { length } = rule.sources;
    sourceIndex < length;
    sourceIndex += 1
  ) {
    const source = rule.sources[sourceIndex]!
    if (!knownSources.has(source)) {
      findings.push({
        code: 'unknown-rule-source',
        path: `${path}.sources`,
        message: `${rule.id} references unknown source ${source}`,
      })
    }
  }
  if (
    rule.surfaces.length === 0 ||
    rule.surfaces.some(surface => !knownSurfaces.has(surface))
  ) {
    findings.push({
      code: 'invalid-surfaces',
      path: `${path}.surfaces`,
      message: `${rule.id} must name only registered surfaces`,
    })
  }
  if (rule.methods.length === 0) {
    findings.push({
      code: 'missing-method',
      path: `${path}.methods`,
      message: `${rule.id} must name an enforcement method`,
    })
  }
  if (rule.severity !== 'error') {
    findings.push({
      code: 'invalid-severity',
      path: `${path}.severity`,
      message: `${rule.id} must fail a completed audit after confirmation`,
    })
  }
  if (
    rule.subchecks.length === 0 ||
    rule.subchecks.some(subcheck => !subcheck.trim())
  ) {
    findings.push({
      code: 'missing-subchecks',
      path: `${path}.subchecks`,
      message: `${rule.id} must enumerate its subchecks`,
    })
  }
  validateFixtureContract(rule, path, findings)
}

function validateFixtureContract(
  rule: WritingPolicy['rules'][number],
  path: string,
  findings: PolicyValidationFinding[],
): void {
  const expectedFixtureIds = ['violating', 'valid', 'exception'].map(
    kind => `${rule.id.toLowerCase()}.${kind}`,
  )
  if (
    rule.fixtures.ids.some(
      (id, fixtureIndex) => id !== expectedFixtureIds[fixtureIndex],
    )
  ) {
    findings.push({
      code: 'invalid-fixtures',
      path: `${path}.fixtures.ids`,
      message: `${rule.id} must name violating, valid, and exception fixtures`,
    })
  }
  addMissingTextFinding(
    findings,
    `${path}.fixtures.testSuite`,
    rule.fixtures.testSuite,
  )
  if (
    !rule.fixtures.testSuite.startsWith('test/repo/unit/prose/') ||
    !rule.fixtures.testSuite.endsWith('.test.mts')
  ) {
    findings.push({
      code: 'invalid-test-suite',
      path: `${path}.fixtures.testSuite`,
      message: `${rule.id} must name its canonical prose test suite`,
    })
  }
  if (
    rule.implementation === 'implemented' &&
    rule.fixtures.state !== 'implemented'
  ) {
    findings.push({
      code: 'unproved-implementation',
      path: `${path}.implementation`,
      message: `${rule.id} cannot be implemented while its fixtures are planned`,
    })
  }
}
