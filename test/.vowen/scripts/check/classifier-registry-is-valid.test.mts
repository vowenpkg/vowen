import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test, { after } from 'node:test'

interface MockState {
  debugCalls: Array<{ namespaces: string; args: unknown[] }>
  errors: string[]
  fails: string[]
  runMainCalls: Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>
}

const STATE_SYMBOL = Symbol.for('vowen.test.classifierRegistryIsValid.state')
const globals = globalThis as Record<PropertyKey, unknown>

const state: MockState = {
  debugCalls: [],
  errors: [],
  fails: [],
  runMainCalls: [],
}
globals[STATE_SYMBOL] = state

const validationMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.classifierRegistryIsValid.state')
export function classifierRegistryErrors() {
  return globalThis[sym].errors
}
`)}`

const debugMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.classifierRegistryIsValid.state')
export function debugNs(namespaces, ...args) {
  globalThis[sym].debugCalls.push({ namespaces, args })
}
`)}`

const scriptOutputMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.classifierRegistryIsValid.state')
export function getScriptLogger() {
  return {
    fail(m) { globalThis[sym].fails.push(String(m)) },
  }
}
`)}`

const isMainMockUrl = `data:text/javascript,${encodeURIComponent(`
export function isMainModule() { return true }
`)}`

const runMainMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.classifierRegistryIsValid.state')
export function runMain(fn, meta) {
  globalThis[sym].runMainCalls.push({ fn, meta })
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/classifier-registry-is-valid.mts',
      )
    ) {
      if (specifier === '../ai/classifiers/validation.mts') {
        return { shortCircuit: true, url: validationMockUrl }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: debugMockUrl }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: scriptOutputMockUrl }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: isMainMockUrl }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: runMainMockUrl }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { SCRIPT_META, main } =
  await import('../../../../.vowen/scripts/check/classifier-registry-is-valid.mts')

after(() => {
  hook.deregister()
  delete globals[STATE_SYMBOL]
})

test('main passes when registry has no errors, honors --quiet, and fails when errors exist', t => {
  const prevArgv = process.argv
  t.after(() => {
    process.argv = prevArgv
    state.errors = []
  })

  assert.equal(state.runMainCalls.length, 1)
  assert.equal(state.runMainCalls[0]?.meta, SCRIPT_META)
  assert.equal(SCRIPT_META.json, 'result')

  // Valid registry without --quiet (via captured runMain entrypoint)
  state.debugCalls = []
  state.fails = []
  state.errors = []
  process.argv = ['node', 'classifier-registry-is-valid.mts']
  assert.equal(state.runMainCalls[0]!.fn(), 0)
  assert.deepEqual(state.debugCalls, [
    {
      namespaces: 'vowen:check',
      args: ['[classifier-registry-is-valid] registry valid.'],
    },
  ])
  assert.deepEqual(state.fails, [])

  // Valid registry with --quiet
  state.debugCalls = []
  state.fails = []
  process.argv = ['node', 'classifier-registry-is-valid.mts', '--quiet']
  assert.equal(main(), 0)
  assert.deepEqual(state.debugCalls, [])
  assert.deepEqual(state.fails, [])

  // Registry validation errors -> returns 1 and calls logger.fail per error
  state.debugCalls = []
  state.fails = []
  state.errors = ['missing owner', 'invalid version']
  process.argv = ['node', 'classifier-registry-is-valid.mts']
  assert.equal(main(), 1)
  assert.deepEqual(state.debugCalls, [])
  assert.deepEqual(state.fails, [
    '[classifier-registry-is-valid] missing owner',
    '[classifier-registry-is-valid] invalid version',
  ])
})
