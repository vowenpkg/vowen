import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'
import type { ScriptResult } from '../../../../.vowen/scripts/process/script-result.mts'

interface CoverFixMockState {
  args: string[]
  isMain: boolean
  result: ScriptResult
  runCalls: Array<{ domain: string; args: readonly string[] }>
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  teardownCalls: number
}

const MOCK_KEY = Symbol.for('vowen.test.coverFix')
const state: CoverFixMockState = {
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
const TARGET_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'cover/fix.mts')).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(TARGET_URL)) {
      if (specifier === '../process/lifecycle.mts') {
        return { shortCircuit: true, url: 'mock:cover-fix-lifecycle' }
      }
      if (specifier === '../fix/run.mts') {
        return { shortCircuit: true, url: 'mock:cover-fix-run' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:cover-fix-script-output' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:cover-fix-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:cover-fix-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:cover-fix-lifecycle') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.coverFix')]
          export function installChildTeardown() {
            s.teardownCalls += 1
          }
        `,
      }
    }
    if (url === 'mock:cover-fix-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.coverFix')]
          export function runDomainFix(domain, args) {
            s.runCalls.push({ domain, args })
            return Promise.resolve(s.result)
          }
        `,
      }
    }
    if (url === 'mock:cover-fix-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.coverFix')]
          export function getScriptArgs() {
            return s.args
          }
        `,
      }
    }
    if (url === 'mock:cover-fix-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.coverFix')].isMain
          }
        `,
      }
    }
    if (url === 'mock:cover-fix-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.coverFix')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

const { main } = await import('../../../../.vowen/scripts/cover/fix.mts')

describe('cover/fix', () => {
  afterEach(() => {
    state.runCalls = []
  })

  it('installs child teardown and registers main with runMain on entrypoint load', async () => {
    assert.equal(state.teardownCalls, 1)
    assert.equal(state.runMainCalls.length, 1)
    const entry = state.runMainCalls[0]!
    assert.equal(entry.meta.heavyJob, 'coverage')
    assert.equal(entry.meta.json, 'result')
    assert.match(entry.meta.describe, /repairs supported cover findings/)
    assert.match(String(entry.meta.help), /cover:fix/)

    const result = await (entry.fn() as Promise<ScriptResult>)
    assert.equal(result, state.result)
    assert.deepEqual(state.runCalls, [
      { domain: 'cover', args: ['--staged', 'src/index.ts'] },
    ])
  })

  it('delegates main() to runDomainFix with cover domain and script args', async () => {
    state.args = ['--all']
    const result = await main()
    assert.equal(result, state.result)
    assert.deepEqual(state.runCalls, [{ domain: 'cover', args: ['--all'] }])
  })
})
