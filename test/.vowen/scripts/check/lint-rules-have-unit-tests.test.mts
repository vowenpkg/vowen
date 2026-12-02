import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface RulesMockState {
  debugs: Array<[string, string]>
  errors: string[]
  fails: string[]
  isMain: boolean
  ownsRelocatedTests: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
}

const MOCK_KEY = Symbol.for('vowen.test.lintRulesHaveUnitTests')
const globals = globalThis as Record<PropertyKey, unknown>

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-lint-rules-root-'),
)

const state: RulesMockState = {
  debugs: [],
  errors: [],
  fails: [],
  isMain: true,
  ownsRelocatedTests: true,
  repoRoot: tempRepoRoot,
  runMainCalls: [],
}
globals[MOCK_KEY] = state

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/lint-rules-have-unit-tests.mts',
  ),
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:rules-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:rules-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:rules-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:rules-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:rules-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:rules-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.lintRulesHaveUnitTests')]
          export const REPO_ROOT = s.repoRoot
          export const OWNS_RELOCATED_TESTS = s.ownsRelocatedTests
        `,
      }
    }
    if (url === 'mock:rules-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.lintRulesHaveUnitTests')]
          export function getScriptLogger() {
            return {
              fail: msg => s.fails.push(String(msg)),
              error: msg => s.errors.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:rules-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.lintRulesHaveUnitTests')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:rules-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.lintRulesHaveUnitTests')].isMain
          }
        `,
      }
    }
    if (url === 'mock:rules-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.lintRulesHaveUnitTests')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { main, scanRules } =
  await import('../../../../.vowen/scripts/check/lint-rules-have-unit-tests.mts')

after(() => {
  hook.deregister()
  rmSync(tempRepoRoot, { recursive: true, force: true })
  delete globals[MOCK_KEY]
})

beforeEach(() => {
  state.debugs = []
  state.errors = []
  state.fails = []
  rmSync(tempRepoRoot, { recursive: true, force: true })
  mkdirSync(tempRepoRoot, { recursive: true })
})

function writeRepoFile(root: string, rel: string, content: string): void {
  const abs = path.join(root, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

describe('scanRules', () => {
  it('returns empty when ownsRelocatedTests is false or plugin dir is missing', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-rules-empty-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.deepEqual(scanRules(dir, { ownsRelocatedTests: false }), [])
    assert.deepEqual(scanRules(dir, { ownsRelocatedTests: true }), [])
  })

  it('ignores non-rule entries and flags missing or token rule tests', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-rules-gaps-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    writeRepoFile(dir, '.config/oxlint-plugin/vowen/_shared/helper.mts', '')
    writeRepoFile(dir, '.config/oxlint-plugin/vowen/README.md', '')
    mkdirSync(path.join(dir, '.config/oxlint-plugin/vowen/no-index'), {
      recursive: true,
    })

    writeRepoFile(dir, '.config/oxlint-plugin/vowen/rule-missing/index.mts', '')
    writeRepoFile(dir, '.config/oxlint-plugin/vowen/rule-token/index.mts', '')
    writeRepoFile(
      dir,
      'test/vowen/unit/oxlint-plugin/vowen/rule-token.test.mts',
      'const suite = {\n  valid: [\n    "ok"\n  ],\n  invalid: [],\n}\n',
    )
    writeRepoFile(dir, '.config/oxlint-plugin/vowen/rule-good/index.mts', '')
    writeRepoFile(
      dir,
      'test/vowen/unit/oxlint-plugin/vowen/rule-good/index.test.mts',
      'const suite = {\n  valid: [\n    "ok"\n  ],\n  invalid: [\n    { code: "bad", errors: [{ messageId: "bad" }] }\n  ],\n}\n',
    )

    const gaps = scanRules(dir)
    const byName = new Map(gaps.map(g => [g.name, g]))
    assert.equal(byName.size, 2)
    assert.match(byName.get('rule-missing')!.reason, /no test under/)
    assert.match(byName.get('rule-token')!.reason, /token test/)
  })
})

describe('main', () => {
  it('registers runMain and logs debugNs unless --quiet is set when no gaps exist', t => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    const prevArgv = [...process.argv]
    const prevExit = process.exitCode
    t.after(() => {
      process.argv = prevArgv
      process.exitCode = prevExit
    })

    process.argv = ['node', 'script.mts']
    process.exitCode = undefined
    state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, undefined)
    assert.equal(state.debugs.length, 1)

    state.debugs = []
    process.argv = ['node', 'script.mts', '--quiet']
    main()
    assert.equal(state.debugs.length, 0)
  })

  it('logs gaps and sets exitCode = 1 when rule tests are missing', t => {
    const prevExit = process.exitCode
    t.after(() => {
      process.exitCode = prevExit
    })

    writeRepoFile(
      tempRepoRoot,
      '.config/oxlint-plugin/vowen/missing-rule/index.mts',
      '',
    )
    process.exitCode = undefined
    main()

    assert.equal(process.exitCode, 1)
    assert.equal(state.fails.length, 2)
    assert.match(state.fails[1]!, /missing-rule — no test under/)
    assert.equal(state.errors.length, 1)
  })
})
