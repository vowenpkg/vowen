import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { validateBrowseAllowedOrigins as realValidateBrowseAllowedOrigins } from '../../../../.vowen/scripts/browser/browse/task.mts'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface NpmContextBoundaryMockState {
  isMain: boolean
  runMainCalls: Array<{ fn: () => Promise<unknown>; meta: ScriptMeta }>
  validateOverride?: ((origins: readonly string[]) => string[]) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.npmContextBoundariesAreEnforced')
const state: NpmContextBoundaryMockState = {
  isMain: true,
  runMainCalls: [],
}
const globals = globalThis as Record<PropertyKey, unknown>
globals[MOCK_KEY] = state
globals[Symbol.for('vowen.test.npmContextRealValidate')] =
  realValidateBrowseAllowedOrigins

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/npm-context-boundaries-are-enforced.mts'),
).href
const TASK_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'browser/browse/task.mts'),
).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const MOCK_QUERY = '?npm-ctx-mock=1'

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === TASK_URL ||
        resolved.url === IS_MAIN_URL ||
        resolved.url === RUN_MAIN_URL
      ) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${TASK_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.npmContextBoundariesAreEnforced')]
          const real = globalThis[Symbol.for('vowen.test.npmContextRealValidate')]
          export function validateBrowseAllowedOrigins(origins) {
            if (s.validateOverride) {
              return s.validateOverride(origins)
            }
            return real(origins)
          }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.npmContextBoundariesAreEnforced')].isMain
          }
        `,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.npmContextBoundariesAreEnforced')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { checkNpmContextContract, npmBrowseBoundaryViolations } =
  await import('../../../../.vowen/scripts/check/npm-context-boundaries-are-enforced.mts')

after(() => {
  delete globals[MOCK_KEY]
  delete globals[Symbol.for('vowen.test.npmContextRealValidate')]
  hooks.deregister()
})

describe('npm-context-boundaries-are-enforced', () => {
  afterEach(() => {
    state.validateOverride = undefined
  })

  it('detects the live Browse origin validator behavior and passes when unsafe origins are rejected', async () => {
    const liveViolations = npmBrowseBoundaryViolations()
    assert.deepEqual(liveViolations, [
      'unsafe-origin-accepted:https://www.npmjs.com.evil.example',
    ])

    state.validateOverride = origins => {
      if (origins.length === 1 && origins[0] === 'https://www.npmjs.com') {
        return ['https://www.npmjs.com']
      }
      throw new TypeError('rejected')
    }
    assert.deepEqual(npmBrowseBoundaryViolations(), [])
    const result = await checkNpmContextContract()
    assert.equal(Object.getPrototypeOf(result), null)
    assert.equal(result.valid, true)
  })

  it('reports every boundary violation branch and rejects in checkNpmContextContract', async () => {
    state.validateOverride = origins => {
      if (origins[0] === 'https://www.npmjs.com') {
        return ['https://other.example']
      }
      if (origins.length === 0) {
        return []
      }
      return [...origins]
    }
    assert.deepEqual(npmBrowseBoundaryViolations(), [
      'npm-origin-not-exact',
      'unsafe-origin-accepted:https://www.npmjs.com/',
      'unsafe-origin-accepted:https://www.npmjs.com.evil.example',
      'unsafe-origin-accepted:http://www.npmjs.com',
      'empty-origin-list-accepted',
    ])
    await assert.rejects(
      () => checkNpmContextContract(),
      /npm Browse boundary failed\. Where: npm-origin-not-exact/,
    )

    state.validateOverride = () => {
      throw new Error('rejected')
    }
    assert.deepEqual(npmBrowseBoundaryViolations(), ['npm-origin-rejected'])
  })

  it('registers CLI entrypoint with runMain and resolves contract data', async () => {
    assert.equal(state.runMainCalls.length, 1)
    const [{ fn, meta }] = state.runMainCalls
    assert.match(meta.describe, /npm Browse tasks/)
    assert.equal(meta.json, 'result')
    state.validateOverride = origins => {
      if (origins.length === 1 && origins[0] === 'https://www.npmjs.com') {
        return ['https://www.npmjs.com']
      }
      throw new TypeError('rejected')
    }
    const out = (await fn()) as { data: { valid: boolean }; exitCode: number }
    assert.equal(Object.getPrototypeOf(out), null)
    assert.equal(out.exitCode, 0)
    assert.equal(out.data.valid, true)
  })
})
