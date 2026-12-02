import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { ScriptResult } from '../../../../.vowen/scripts/process/script-result.mts'

interface FixMockState {
  args: string[]
  installChildTeardownCalls: number
  runDomainFixCalls: Array<{ args: readonly string[]; domain: string }>
  runDomainFixResult: ScriptResult
  runMainCalls: Array<{
    fn: () => Promise<ScriptResult>
    meta: { describe: string; heavyJob?: string; help: string; json: string }
  }>
}

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/lint/fix.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_KEY = Symbol.for('vowen.test.lintFixMocks')

const mockState: FixMockState = {
  args: ['--staged', 'src/a.mts'],
  installChildTeardownCalls: 0,
  runDomainFixCalls: [],
  runDomainFixResult: { data: { exitCode: 0 }, exitCode: 0 },
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const LIFECYCLE_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintFixMocks')]
export function installChildTeardown() {
  state.installChildTeardownCalls += 1
}
`)

const FIX_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintFixMocks')]
export async function runDomainFix(domain, args) {
  state.runDomainFixCalls.push({ domain, args: [...args] })
  return state.runDomainFixResult
}
`)

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintFixMocks')]
export function getScriptArgs() {
  return [...state.args]
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
export function isMainModule() {
  return true
}
`)

const RUN_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintFixMocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../process/lifecycle.mts') {
        return { shortCircuit: true, url: LIFECYCLE_MOCK_URL }
      }
      if (specifier === '../fix/run.mts') {
        return { shortCircuit: true, url: FIX_RUN_MOCK_URL }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: RUN_MAIN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main } = await import('../../../../.vowen/scripts/lint/fix.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('lint fix installs teardown, registers SCRIPT_META, and delegates main to runDomainFix', async () => {
  assert.equal(mockState.installChildTeardownCalls, 1)
  assert.equal(mockState.runMainCalls.length, 1)
  assert.equal(mockState.runMainCalls[0]!.meta.heavyJob, 'build')
  assert.equal(mockState.runMainCalls[0]!.meta.json, 'result')

  const resultFromEntry = await mockState.runMainCalls[0]!.fn()
  assert.deepEqual(resultFromEntry, mockState.runDomainFixResult)

  mockState.args = ['--all']
  mockState.runDomainFixResult = { data: { exitCode: 1 }, exitCode: 1 }
  const resultFromMain = await main()
  assert.deepEqual(resultFromMain, { data: { exitCode: 1 }, exitCode: 1 })
  assert.deepEqual(mockState.runDomainFixCalls, [
    { args: ['--staged', 'src/a.mts'], domain: 'lint' },
    { args: ['--all'], domain: 'lint' },
  ])
})
