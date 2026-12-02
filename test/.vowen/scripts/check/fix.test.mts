import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'
import type { ScriptResult } from '../../../../.vowen/scripts/process/script-result.mts'

interface FixMockState {
  args: string[]
  isMain: boolean
  result: ScriptResult
  runCalls: Array<{ domain: string; args: readonly string[] }>
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  teardownCalls: number
}

const MOCK_KEY = Symbol.for('vowen.test.checkFix')
const state: FixMockState = {
  args: ['--staged', 'src/index.ts'],
  isMain: true,
  result: { ok: true, summary: 'fixed' } as unknown as ScriptResult,
  runCalls: [],
  runMainCalls: [],
  teardownCalls: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'check/fix.mts')).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/lifecycle.mts') {
        return { shortCircuit: true, url: 'mock:check-fix-lifecycle' }
      }
      if (specifier === '../fix/run.mts') {
        return { shortCircuit: true, url: 'mock:check-fix-run' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:check-fix-script-output' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:check-fix-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:check-fix-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:check-fix-lifecycle') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.checkFix')]
          export function installChildTeardown() {
            s.teardownCalls += 1
          }
        `,
      }
    }
    if (url === 'mock:check-fix-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.checkFix')]
          export function runDomainFix(domain, args) {
            s.runCalls.push({ domain, args })
            return Promise.resolve(s.result)
          }
        `,
      }
    }
    if (url === 'mock:check-fix-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.checkFix')]
          export function getScriptArgs() {
            return s.args
          }
        `,
      }
    }
    if (url === 'mock:check-fix-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.checkFix')].isMain
          }
        `,
      }
    }
    if (url === 'mock:check-fix-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.checkFix')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { main } = await import('../../../../.vowen/scripts/check/fix.mts')

describe('check/fix', () => {
  afterEach(() => {
    state.runCalls = []
  })

  it('installs child teardown and registers main with runMain on entrypoint load', async () => {
    assert.equal(state.teardownCalls, 1)
    assert.equal(state.runMainCalls.length, 1)
    const entry = state.runMainCalls[0]!
    assert.equal(entry.meta.heavyJob, 'build')
    assert.equal(entry.meta.json, 'result')
    assert.match(entry.meta.describe, /repairs supported check findings/)
    assert.match(String(entry.meta.help), /check:fix/)

    const result = await (entry.fn() as Promise<ScriptResult>)
    assert.equal(result, state.result)
    assert.deepEqual(state.runCalls, [
      { domain: 'check', args: ['--staged', 'src/index.ts'] },
    ])
  })

  it('delegates main() to runDomainFix with check domain and script args', async () => {
    state.args = ['--all']
    const result = await main()
    assert.equal(result, state.result)
    assert.deepEqual(state.runCalls, [{ domain: 'check', args: ['--all'] }])
  })
})
