import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

type WrapperMode = 'missing-exports' | 'false-lock' | 'ok'

interface SkipLocksMockState {
  debugs: Array<[string, string]>
  errors: string[]
  groupDepth: number
  infos: string[]
  isMain: boolean
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  wrapperExists: boolean
  wrapperMode: WrapperMode
}

const MOCK_KEY = Symbol.for('vowen.test.localCiSkipLocksIsGuarded')
const globals = globalThis as Record<PropertyKey, unknown>

const state: SkipLocksMockState = {
  debugs: [],
  errors: [],
  groupDepth: 0,
  infos: [],
  isMain: true,
  runMainCalls: [],
  wrapperExists: true,
  wrapperMode: 'ok',
}
globals[MOCK_KEY] = state

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/local-ci-skip-locks-is-guarded.mts',
  ),
).href

const WRAPPER_PATH = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts/ci/local/run.mts',
)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: 'mock:skip-locks-fs' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:skip-locks-debug' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:skip-locks-logger' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:skip-locks-run-main' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:skip-locks-is-main' }
      }
      if (specifier === WRAPPER_PATH) {
        return {
          shortCircuit: true,
          url: `mock:skip-locks-wrapper/${state.wrapperMode}`,
        }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:skip-locks-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.localCiSkipLocksIsGuarded')]
          export function existsSync() { return s.wrapperExists }
        `,
      }
    }
    if (url === 'mock:skip-locks-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.localCiSkipLocksIsGuarded')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:skip-locks-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.localCiSkipLocksIsGuarded')]
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(String(msg)),
              info: msg => s.infos.push(String(msg)),
              group: () => { s.groupDepth += 1 },
              groupEnd: () => { s.groupDepth -= 1 },
            }
          }
        `,
      }
    }
    if (url === 'mock:skip-locks-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.localCiSkipLocksIsGuarded')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:skip-locks-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.localCiSkipLocksIsGuarded')].isMain
          }
        `,
      }
    }
    if (url === 'mock:skip-locks-wrapper/missing-exports') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function extractWorkflowTarget() {}
          export const isLockYmlTarget = 'not-a-function'
        `,
      }
    }
    if (url === 'mock:skip-locks-wrapper/false-lock') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function extractWorkflowTarget() {}
          export function isLockYmlTarget() { return false }
          export function listLockYmls() { return [] }
          export function main() { return 0 }
        `,
      }
    }
    if (url === 'mock:skip-locks-wrapper/ok') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function extractWorkflowTarget() {}
          export function isLockYmlTarget(v) {
            return typeof v === 'string' && v.endsWith('.lock.yml')
          }
          export function listLockYmls() { return [] }
          export function main() { return 0 }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { checkLocalCiSkipLocksIsGuarded } =
  await import('../../../../.vowen/scripts/check/local-ci-skip-locks-is-guarded.mts')

after(() => {
  hook.deregister()
  delete globals[MOCK_KEY]
})

beforeEach(() => {
  state.debugs = []
  state.errors = []
  state.groupDepth = 0
  state.infos = []
  state.wrapperExists = true
  state.wrapperMode = 'ok'
})

describe('checkLocalCiSkipLocksIsGuarded', () => {
  it('registers runMain at import time and returns 0 when the wrapper guard is intact', async () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.fn, checkLocalCiSkipLocksIsGuarded)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    assert.equal(await checkLocalCiSkipLocksIsGuarded(), 0)
    assert.equal(state.errors.length, 0)
    assert.equal(state.debugs.length, 1)
    assert.equal(state.debugs[0]![0], 'vowen:check')
  })

  it('returns 1 when the wrapper file is missing', async () => {
    state.wrapperExists = false

    assert.equal(await checkLocalCiSkipLocksIsGuarded(), 1)
    assert.equal(state.groupDepth, 0)
    assert.deepEqual(state.errors, ['Local-CI lock-skip wrapper is missing.'])
    assert.equal(state.infos.length, 3)
  })

  it('returns 1 when required exports are missing from the wrapper', async () => {
    state.wrapperMode = 'missing-exports'

    assert.equal(await checkLocalCiSkipLocksIsGuarded(), 1)
    assert.equal(state.groupDepth, 0)
    assert.deepEqual(state.errors, [
      'Local-CI lock-skip wrapper is missing required exports.',
    ])
    assert.match(state.infos[1]!, /absent isLockYmlTarget, listLockYmls, main/)
  })

  it('returns 1 when isLockYmlTarget fails to recognize a .lock.yml target', async () => {
    state.wrapperMode = 'false-lock'

    assert.equal(await checkLocalCiSkipLocksIsGuarded(), 1)
    assert.equal(state.groupDepth, 0)
    assert.deepEqual(state.errors, [
      'Local-CI lock-skip wrapper no longer recognizes a .lock.yml target.',
    ])
    assert.match(
      state.infos[1]!,
      /isLockYmlTarget\('weekly-update\.lock\.yml'\) === false/,
    )
  })
})
