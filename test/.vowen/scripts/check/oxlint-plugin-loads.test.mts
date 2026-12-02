import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { PluginLoadResult } from '../../../../.vowen/scripts/lib/oxlint-plugin-loads.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  assertResult: PluginLoadResult
  debugs: Array<[string, string]>
  errors: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<unknown>; meta: ScriptMeta }>
}

const MOCK_KEY = Symbol.for('vowen.test.oxlintPluginLoads')
const state: MockState = {
  assertResult: { error: undefined, expected: 0, registered: 0, status: 'ok' },
  debugs: [],
  errors: [],
  isMain: true,
  repoRoot: '/virtual/repo-root',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/oxlint-plugin-loads.mts'),
).href
const LOGGER_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const DEBUG_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'check/debug.mts')).href
const LIB_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'lib/oxlint-plugin-loads.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const MOCK_QUERY = '?oxlint-plugin-loads-mock=1'

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === LOGGER_URL ||
        resolved.url === DEBUG_URL ||
        resolved.url === LIB_URL ||
        resolved.url === PATHS_URL ||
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
    if (url === `${LOGGER_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.oxlintPluginLoads')]
          const logger = {
            error(msg) { s.errors.push(String(msg)) },
          }
          export function getScriptLogger() { return logger }
        `,
      }
    }
    if (url === `${DEBUG_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.oxlintPluginLoads')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === `${LIB_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.oxlintPluginLoads')]
          export async function assertPluginLoads(root) {
            if (root !== s.repoRoot) {
              throw new Error('unexpected repoRoot: ' + root)
            }
            return s.assertResult
          }
        `,
      }
    }
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.oxlintPluginLoads')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.oxlintPluginLoads')].isMain
          }
        `,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.oxlintPluginLoads')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { main } =
  await import('../../../../.vowen/scripts/check/oxlint-plugin-loads.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('oxlint-plugin-loads', () => {
  const originalArgv = process.argv
  const originalExitCode = process.exitCode

  afterEach(() => {
    process.argv = originalArgv
    process.exitCode = originalExitCode
    state.debugs.length = 0
    state.errors.length = 0
  })

  it('logs debug on no-plugin and stays silent with --quiet', async () => {
    state.assertResult = {
      error: undefined,
      expected: 0,
      registered: 0,
      status: 'no-plugin',
    }
    process.argv = ['node', 'script.mts']
    await main()
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        'No oxlint-plugin rules to verify (scaffolding-only repo).',
      ],
    ])
    assert.deepEqual(state.errors, [])
    assert.equal(process.exitCode, originalExitCode)

    state.debugs.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    await main()
    assert.deepEqual(state.debugs, [])
  })

  it('logs error and sets exitCode 1 on load-threw', async () => {
    state.assertResult = {
      error: 'Cannot find module regjsparser',
      expected: 12,
      registered: 0,
      status: 'load-threw',
    }
    process.argv = ['node', 'script.mts']
    await main()
    assert.equal(state.errors.length, 2)
    assert.match(state.errors[0]!, /FAILED TO LOAD/)
    assert.equal(state.errors[1], '  Cannot find module regjsparser')
    assert.equal(process.exitCode, 1)
  })

  it('logs error and sets exitCode 1 on empty', async () => {
    state.assertResult = {
      error: undefined,
      expected: 5,
      registered: 0,
      status: 'empty',
    }
    process.argv = ['node', 'script.mts']
    await main()
    assert.equal(state.errors.length, 1)
    assert.match(state.errors[0]!, /registered 0 rules/)
    assert.equal(process.exitCode, 1)
  })

  it('logs error and sets exitCode 1 on count-mismatch', async () => {
    state.assertResult = {
      error: undefined,
      expected: 10,
      registered: 9,
      status: 'count-mismatch',
    }
    process.argv = ['node', 'script.mts']
    await main()
    assert.equal(state.errors.length, 1)
    assert.match(
      state.errors[0]!,
      /10 rule dir\(s\) under vowen\/, but 9 registered/,
    )
    assert.equal(process.exitCode, 1)
  })

  it('logs debug on ok and stays silent with --quiet', async () => {
    state.assertResult = {
      error: undefined,
      expected: 42,
      registered: 42,
      status: 'ok',
    }
    process.argv = ['node', 'script.mts']
    await main()
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        'socket oxlint plugin loads — 42 rules registered (matches vowen/).',
      ],
    ])
    assert.deepEqual(state.errors, [])

    state.debugs.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    await main()
    assert.deepEqual(state.debugs, [])
  })

  it('registers CLI entrypoint with runMain when executed as main module', async () => {
    assert.equal(state.runMainCalls.length, 1)
    const [{ fn, meta }] = state.runMainCalls
    assert.match(meta.describe, /oxlint plugin loads/)
    assert.match(meta.help, /--quiet/)
    assert.equal(meta.json, 'result')

    state.assertResult = {
      error: undefined,
      expected: 3,
      registered: 3,
      status: 'ok',
    }
    process.argv = ['node', 'script.mts', '--quiet']
    await fn()
    assert.deepEqual(state.errors, [])
  })
})
