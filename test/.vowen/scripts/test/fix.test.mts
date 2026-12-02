import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'
import type { ScriptResult } from '../../../../.vowen/scripts/process/script-result.mts'

interface MockState {
  fixCalls: Array<{ domain: string; args: string[] }>
  fixResult: ScriptResult
  isMain: boolean
  runMainCalls: Array<{
    meta: ScriptMeta | undefined
    promise: Promise<ScriptResult>
  }>
  teardownCalls: number
}

const MOCK_KEY = Symbol.for('vowen.test.fixMocks')
const mockState: MockState = {
  fixCalls: [],
  fixResult: { exitCode: 0, summary: 'repaired' },
  isMain: true,
  runMainCalls: [],
  teardownCalls: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const FIX_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/test/fix.mts'),
).href
const MOCK_LIFECYCLE_URL = 'mock:fix-lifecycle?test=1'
const MOCK_FIX_RUN_URL = 'mock:fix-run?test=1'
const MOCK_IS_MAIN_URL = 'mock:fix-is-main?test=1'
const MOCK_RUN_MAIN_URL = 'mock:fix-run-main?test=1'

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === MOCK_LIFECYCLE_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.fixMocks')]
          export function installChildTeardown() {
            state.teardownCalls += 1
          }
        `,
      }
    }
    if (url === MOCK_FIX_RUN_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.fixMocks')]
          export async function runDomainFix(domain, args) {
            state.fixCalls.push({ domain, args: [...args] })
            return state.fixResult
          }
        `,
      }
    }
    if (url === MOCK_IS_MAIN_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.fixMocks')]
          export function isMainModule() {
            return state.isMain
          }
        `,
      }
    }
    if (url === MOCK_RUN_MAIN_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.fixMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ meta, promise: fn() })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(FIX_URL)) {
      if (specifier === '../process/lifecycle.mts') {
        return { shortCircuit: true, url: MOCK_LIFECYCLE_URL }
      }
      if (specifier === '../fix/run.mts') {
        return { shortCircuit: true, url: MOCK_FIX_RUN_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: MOCK_IS_MAIN_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: MOCK_RUN_MAIN_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main } = await import('../../../../.vowen/scripts/test/fix.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('fix entrypoint installs teardown and runs main when invoked as main module', async () => {
  assert.equal(mockState.teardownCalls, 1)
  assert.equal(mockState.runMainCalls.length, 1)
  assert.deepEqual(mockState.runMainCalls[0]!.meta, {
    describe: 'repairs supported test findings and verifies the selected scope',
    heavyJob: 'test',
    help: 'Usage: pnpm run test:fix [--all | --staged | FILE...] [--dry-run]',
    json: 'result',
  })
  assert.deepEqual(
    await mockState.runMainCalls[0]!.promise,
    mockState.fixResult,
  )
})

test('fix main passes test domain and script args without --json', async t => {
  const originalArgv = process.argv
  t.after(() => {
    process.argv = originalArgv
  })

  mockState.fixCalls.length = 0
  mockState.fixResult = { exitCode: 2, error: 'failed' }
  process.argv = [
    process.execPath,
    'fix.mts',
    '--staged',
    '--json',
    '--dry-run',
  ]

  const result = await main()
  assert.deepEqual(result, { exitCode: 2, error: 'failed' })
  assert.deepEqual(mockState.fixCalls, [
    { domain: 'test', args: ['--staged', '--dry-run'] },
  ])
})
