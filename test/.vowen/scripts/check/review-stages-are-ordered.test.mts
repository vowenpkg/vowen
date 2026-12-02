import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface ReviewStagesMockState {
  debugCalls: Array<{ namespace: string; args: unknown[] }>
  errorMessages: string[]
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  stages: string[]
}

const DEFAULT_STAGES = ['jev', 'finder', 'verifier', 'rebuttal']
const MOCK_KEY = Symbol.for('vowen.review-stages-are-ordered.test.mocks')
const SCRIPTS_DIR = pathToFileURL(
  new URL('../../../../.vowen/scripts/', import.meta.url).pathname,
).pathname
const TARGET_URL = pathToFileURL(
  `${SCRIPTS_DIR}check/review-stages-are-ordered.mts`,
).href
const originalArgv = [...process.argv]
const originalExitCode = process.exitCode

const mockState: ReviewStagesMockState = {
  debugCalls: [],
  errorMessages: [],
  runMainCalls: [],
  stages: [...DEFAULT_STAGES],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:review-stages-run-pipeline') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.review-stages-are-ordered.test.mocks')]
          export const REVIEW_PIPELINE_STAGES = state.stages
        `,
      }
    }
    if (url === 'mock:review-stages-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.review-stages-are-ordered.test.mocks')]
          export function debugNs(namespace, ...args) {
            state.debugCalls.push({ namespace, args })
          }
        `,
      }
    }
    if (url === 'mock:review-stages-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.review-stages-are-ordered.test.mocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.errorMessages.push(msg),
              fail: msg => state.errorMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:review-stages-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:review-stages-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.review-stages-are-ordered.test.mocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../ai/review/run.mts') {
        return { shortCircuit: true, url: 'mock:review-stages-run-pipeline' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:review-stages-debug' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:review-stages-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:review-stages-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:review-stages-run' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main, reviewStageViolations } =
  await import('../../../../.vowen/scripts/check/review-stages-are-ordered.mts')

afterEach(() => {
  mockState.debugCalls.length = 0
  mockState.errorMessages.length = 0
  mockState.stages.splice(0, mockState.stages.length, ...DEFAULT_STAGES)
  process.argv = [...originalArgv]
  process.exitCode = originalExitCode
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('review-stages-are-ordered', () => {
  it('registers the entrypoint with SCRIPT_META', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
  })

  it('detects ordered, missing, and out-of-order stages', () => {
    assert.deepEqual(reviewStageViolations(DEFAULT_STAGES), [])
    assert.deepEqual(
      reviewStageViolations([
        'jev',
        'finder',
        'verifier',
        'rebuttal',
        'summary',
      ]),
      [],
    )
    assert.deepEqual(
      reviewStageViolations(['finder', 'jev', 'verifier', 'rebuttal']),
      ['jev', 'finder'],
    )
    assert.deepEqual(reviewStageViolations(['jev', 'finder']), [
      'verifier',
      'rebuttal',
    ])
  })

  it('passes with exitCode 0 and logs debug output unless --quiet is set', () => {
    process.argv = ['node', 'script.mts']
    mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]?.namespace, 'vowen:check')
    assert.equal(mockState.errorMessages.length, 0)

    mockState.debugCalls.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    main()
    assert.equal(process.exitCode, 0)
    assert.equal(mockState.debugCalls.length, 0)
  })

  it('logs diagnostic error and sets exitCode 1 when stages are misordered', () => {
    mockState.stages.splice(
      0,
      mockState.stages.length,
      'jev',
      'verifier',
      'finder',
    )
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.errorMessages.length, 1)
    assert.match(
      mockState.errorMessages[0]!,
      /required stages are out of order or missing: finder, verifier, and rebuttal/,
    )
    assert.match(
      mockState.errorMessages[0]!,
      /stages seen: jev → verifier → finder/,
    )
  })
})
