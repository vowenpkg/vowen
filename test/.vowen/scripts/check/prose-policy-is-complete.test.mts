import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { VOWEN_WRITING_POLICY } from '../../../../.vowen/scripts/prose/policy/util.mts'
import { validateWritingPolicy as realValidateWritingPolicy } from '../../../../.vowen/scripts/prose/policy/validate.mts'

import type { PolicyValidationFinding } from '../../../../.vowen/scripts/prose/policy/validate.mts'
import type {
  WritingPolicy,
  WritingPolicyRule,
} from '../../../../.vowen/scripts/prose/policy/types.mts'

interface PolicyCompletenessMockState {
  extraValidationFindings: PolicyValidationFinding[] | null
  realValidateWritingPolicy: typeof realValidateWritingPolicy
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.prosePolicyIsCompleteMocks')
const mockState: PolicyCompletenessMockState = {
  extraValidationFindings: null,
  realValidateWritingPolicy,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/prose-policy-is-complete.mts'),
).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const VALIDATE_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'prose/policy/validate.mts'),
).href
const MOCK_QUERY = '?prose-policy-is-complete-mock=1'

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === IS_MAIN_URL ||
        resolved.url === RUN_MAIN_URL ||
        resolved.url === VALIDATE_URL
      ) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.prosePolicyIsCompleteMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === `${VALIDATE_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.prosePolicyIsCompleteMocks')]
          export function validateWritingPolicy(policy) {
            if (state.extraValidationFindings !== null) {
              return [
                ...state.realValidateWritingPolicy(policy),
                ...state.extraValidationFindings,
              ]
            }
            return state.realValidateWritingPolicy(policy)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { PROSE_POLICY_RUNTIME_CONTRACTS, main, prosePolicyCompleteness } =
  await import('../../../../.vowen/scripts/check/prose-policy-is-complete.mts')

function makePolicyWithPatchedRule(
  index: number,
  patch: Record<string, unknown>,
): WritingPolicy {
  const rules = VOWEN_WRITING_POLICY.rules.map((rule, ruleIndex) =>
    ruleIndex === index
      ? ({ ...rule, ...patch } as unknown as WritingPolicyRule)
      : rule,
  )
  return {
    ...VOWEN_WRITING_POLICY,
    rules,
  }
}

describe('prose-policy-is-complete', () => {
  after(() => {
    hooks.deregister()
    delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  })

  afterEach(() => {
    mockState.extraValidationFindings = null
  })

  it('passes with default Vowen policy and runtime contracts', () => {
    const findings = prosePolicyCompleteness()
    assert.equal(Object.isFrozen(findings), true)
    assert.deepEqual(findings, [])
  })

  it('reports invalid evaluator, profile, budget, and status contracts', () => {
    const findings = prosePolicyCompleteness({
      contracts: {
        evaluators: ['assurance', 'assurance', 'deterministic'],
        profiles: {
          final: 0,
          progress: 1.5,
          extra: 10,
        },
        statuses: [
          'pass',
          'fail',
          'error',
          'not-applicable',
          'not-checked',
          'bogus',
        ],
      },
    })

    const codes = findings.map(finding => `${finding.code}:${finding.path}`)
    assert.ok(codes.includes('invalid-evaluator-contract:runtime.evaluators'))
    assert.ok(codes.includes('invalid-profile-contract:runtime.profiles'))
    assert.ok(codes.includes('invalid-profile-budget:runtime.profiles.final'))
    assert.ok(
      codes.includes('invalid-profile-budget:runtime.profiles.progress'),
    )
    assert.ok(codes.includes('invalid-status-contract:runtime.statuses'))
  })

  it('reports invalid rule count and invalid rule runtime values', () => {
    const truncatedPolicy: WritingPolicy = {
      ...VOWEN_WRITING_POLICY,
      rules: VOWEN_WRITING_POLICY.rules.slice(0, 71),
    }
    const truncatedFindings = prosePolicyCompleteness({
      policy: truncatedPolicy,
    })
    assert.ok(
      truncatedFindings.some(
        finding =>
          finding.code === 'invalid-rule-count' && finding.path === 'rules',
      ),
    )

    const patchedPolicy = makePolicyWithPatchedRule(0, {
      evaluator: 'invalid-ref',
      fixtures: {
        ids: ['only-one'],
        state: 'broken',
        testSuite: VOWEN_WRITING_POLICY.rules[0]!.fixtures.testSuite,
      },
      implementation: 'deprecated',
      methods: ['unknown-method'],
      subject: 'unknown-subject',
      surfaces: ['unknown-surface', 'documentation', 'agent-final'],
    })

    const ruleFindings = prosePolicyCompleteness({
      contracts: {
        ...PROSE_POLICY_RUNTIME_CONTRACTS,
        profiles: {
          progress: 60,
          status: 120,
        },
      },
      policy: patchedPolicy,
    })

    const codes = new Set(ruleFindings.map(finding => finding.code))
    assert.ok(codes.has('invalid-implementation'))
    assert.ok(codes.has('invalid-method'))
    assert.ok(codes.has('invalid-subject'))
    assert.ok(codes.has('invalid-evaluator-reference'))
    assert.ok(codes.has('invalid-rule-profile'))
    assert.ok(codes.has('invalid-fixture-state'))
    assert.ok(codes.has('invalid-fixture-count'))
  })

  it('wires main(), --quiet, failure logging, and isMainModule entrypoint guard', async t => {
    const originalArgv = process.argv
    const stdoutChunks: string[] = []
    const stderrChunks: string[] = []
    const stdoutMock = t.mock.method(
      process.stdout,
      'write',
      (chunk: string | Uint8Array) => {
        stdoutChunks.push(String(chunk))
        return true
      },
    )
    const stderrMock = t.mock.method(
      process.stderr,
      'write',
      (chunk: string | Uint8Array) => {
        stderrChunks.push(String(chunk))
        return true
      },
    )

    try {
      assert.equal(mockState.runMainCalls.length, 1)
      assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
      assert.match(mockState.runMainCalls[0]?.meta.help ?? '', /--quiet/)

      process.argv = ['node', 'prose-policy-is-complete.mts']
      assert.equal(await mockState.runMainCalls[0]!.fn(), 0)
      assert.match(
        stdoutChunks.join(''),
        /Vowen writing policy is complete: 72 rules and 19 sources\./,
      )

      stdoutChunks.length = 0
      process.argv = ['node', 'prose-policy-is-complete.mts', '--quiet']
      assert.equal(await main(), 0)
      assert.equal(stdoutChunks.join(''), '')

      mockState.extraValidationFindings = [
        {
          code: 'synthetic-failure',
          message: 'synthetic finding detail',
          path: 'rules[0]',
        },
      ]
      process.argv = ['node', 'prose-policy-is-complete.mts']
      assert.equal(await main(), 1)
      assert.match(
        stderrChunks.join(''),
        /synthetic-failure at rules\[0\]: synthetic finding detail/,
      )
    } finally {
      process.argv = originalArgv
      stdoutMock.mock.restore()
      stderrMock.mock.restore()
    }
  })
})
