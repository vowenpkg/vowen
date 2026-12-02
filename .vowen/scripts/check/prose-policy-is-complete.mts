#!/usr/bin/env node
import process from 'node:process'

import { getScriptLogger } from '../process/script-output.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { AGENT_REPLY_WORD_LIMITS } from '../prose/profiles.mts'
import { VOWEN_WRITING_POLICY } from '../prose/policy/util.mts'
import { POLICY_SURFACES } from '../prose/policy/types.mts'
import { validateWritingPolicy } from '../prose/policy/validate.mts'
import { PROSE_RESULT_STATUSES } from '../prose/receipt/contract.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import type { PolicySurface, WritingPolicy } from '../prose/policy/types.mts'

const logger = getScriptLogger()

const EXPECTED_EVALUATORS = Object.freeze([
  'assurance',
  'deterministic',
  'semantic',
])
const EXPECTED_IMPLEMENTATIONS = Object.freeze([
  'implemented',
  'partial',
  'planned',
])
const EXPECTED_METHODS = Object.freeze(['deterministic', 'heuristic', 'review'])
const EXPECTED_PROFILES = Object.freeze(['final', 'progress', 'status'])
const EXPECTED_STATUSES = Object.freeze([
  'error',
  'fail',
  'not-applicable',
  'not-checked',
  'pass',
  'review-required',
])
const EXPECTED_SUBJECTS = Object.freeze([
  'content',
  'integration',
  'policy',
  'repository',
])
const PROFILE_BY_SURFACE: Readonly<Partial<Record<PolicySurface, string>>> =
  Object.freeze({
    'agent-final': 'final',
    'agent-progress': 'progress',
    'agent-status': 'status',
    'detailed-answer': 'final',
  })

export interface ProsePolicyCompletenessFinding {
  readonly code: string
  readonly message: string
  readonly path: string
}

export interface ProsePolicyRuntimeContracts {
  readonly evaluators: readonly string[]
  readonly profiles: Readonly<Record<string, number>>
  readonly statuses: readonly string[]
}

export interface ProsePolicyCompletenessOptions {
  readonly contracts?: ProsePolicyRuntimeContracts | undefined
  readonly policy?: WritingPolicy | undefined
}

export const PROSE_POLICY_RUNTIME_CONTRACTS: ProsePolicyRuntimeContracts =
  Object.freeze({
    evaluators: EXPECTED_EVALUATORS,
    profiles: AGENT_REPLY_WORD_LIMITS,
    statuses: PROSE_RESULT_STATUSES,
  })

function addSetFinding(
  findings: ProsePolicyCompletenessFinding[],
  actual: readonly string[],
  expected: readonly string[],
  code: string,
  path: string,
): void {
  const actualSorted = [...new Set(actual)].toSorted()
  const expectedSorted = [...expected].toSorted()
  if (
    actualSorted.length !== actual.length ||
    actualSorted.length !== expectedSorted.length ||
    actualSorted.some((value, index) => value !== expectedSorted[index])
  ) {
    findings.push({
      code,
      message: `${path} must contain exactly ${expectedSorted.join(', ')}`,
      path,
    })
  }
}

function validateRuntimeContracts(
  contracts: ProsePolicyRuntimeContracts,
  findings: ProsePolicyCompletenessFinding[],
): void {
  addSetFinding(
    findings,
    contracts.evaluators,
    EXPECTED_EVALUATORS,
    'invalid-evaluator-contract',
    'runtime.evaluators',
  )
  addSetFinding(
    findings,
    Object.keys(contracts.profiles),
    EXPECTED_PROFILES,
    'invalid-profile-contract',
    'runtime.profiles',
  )
  for (const [profile, budget] of Object.entries(contracts.profiles)) {
    if (!Number.isInteger(budget) || budget <= 0) {
      findings.push({
        code: 'invalid-profile-budget',
        message: `${profile} must have a positive integer word budget`,
        path: `runtime.profiles.${profile}`,
      })
    }
  }
  addSetFinding(
    findings,
    contracts.statuses,
    EXPECTED_STATUSES,
    'invalid-status-contract',
    'runtime.statuses',
  )
}

function validateRuleRuntimeValues(
  policy: WritingPolicy,
  contracts: ProsePolicyRuntimeContracts,
  findings: ProsePolicyCompletenessFinding[],
): void {
  const implementations = new Set(EXPECTED_IMPLEMENTATIONS)
  const methods = new Set(EXPECTED_METHODS)
  const profiles = new Set(Object.keys(contracts.profiles))
  const subjects = new Set(EXPECTED_SUBJECTS)
  const surfaces = new Set<string>(POLICY_SURFACES)
  for (let index = 0; index < policy.rules.length; index += 1) {
    const rule = policy.rules[index]!
    const path = `rules[${index}]`
    if (!implementations.has(rule.implementation)) {
      findings.push({
        code: 'invalid-implementation',
        message: `${rule.id} must use a registered implementation state`,
        path: `${path}.implementation`,
      })
    }
    if (rule.methods.some(method => !methods.has(method))) {
      findings.push({
        code: 'invalid-method',
        message: `${rule.id} must use only registered enforcement methods`,
        path: `${path}.methods`,
      })
    }
    if (!subjects.has(rule.subject)) {
      findings.push({
        code: 'invalid-subject',
        message: `${rule.id} must use a registered policy subject`,
        path: `${path}.subject`,
      })
    }
    if (!/[A-Za-z0-9/-]+\.mts/u.test(rule.evaluator)) {
      findings.push({
        code: 'invalid-evaluator-reference',
        message: `${rule.id} must name at least one evaluator module`,
        path: `${path}.evaluator`,
      })
    }
    for (const surface of rule.surfaces) {
      if (!surfaces.has(surface)) {
        continue
      }
      const profile = PROFILE_BY_SURFACE[surface]
      if (profile !== undefined && !profiles.has(profile)) {
        findings.push({
          code: 'invalid-rule-profile',
          message: `${rule.id} maps ${surface} to unknown profile ${profile}`,
          path: `${path}.surfaces`,
        })
      }
    }
    if (!['implemented', 'planned'].includes(rule.fixtures.state)) {
      findings.push({
        code: 'invalid-fixture-state',
        message: `${rule.id} must use a registered fixture state`,
        path: `${path}.fixtures.state`,
      })
    }
    if (rule.fixtures.ids.length !== 3) {
      findings.push({
        code: 'invalid-fixture-count',
        message: `${rule.id} must declare violating, valid, and exception fixtures`,
        path: `${path}.fixtures.ids`,
      })
    }
  }
}

export function prosePolicyCompleteness(
  options: ProsePolicyCompletenessOptions = {},
): readonly ProsePolicyCompletenessFinding[] {
  const {
    contracts = PROSE_POLICY_RUNTIME_CONTRACTS,
    policy = VOWEN_WRITING_POLICY,
  } = options
  const findings: ProsePolicyCompletenessFinding[] = [
    ...validateWritingPolicy(policy),
  ]
  if (policy.rules.length !== 72) {
    findings.push({
      code: 'invalid-rule-count',
      message: `policy has ${policy.rules.length} rules; it must have 72`,
      path: 'rules',
    })
  }
  validateRuntimeContracts(contracts, findings)
  validateRuleRuntimeValues(policy, contracts, findings)
  return Object.freeze(findings)
}

export async function main(): Promise<number> {
  const quiet = process.argv.includes('--quiet')
  const findings = prosePolicyCompleteness()
  if (findings.length === 0) {
    if (!quiet) {
      logger.info('Vowen writing policy is complete: 72 rules and 19 sources.')
    }
    return 0
  }
  for (const finding of findings) {
    logger.error(`${finding.code} at ${finding.path}: ${finding.message}`)
  }
  return 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'validates the Vowen writing policy registry and its runtime contracts',
  help: `Usage: node .vowen/scripts/check/prose-policy-is-complete.mts [--quiet]

  --quiet  print only failures

Checks policy identity, all 72 matrix IDs, source dispositions, profiles,
evaluator and result values, routing metadata, and fixture declarations.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
