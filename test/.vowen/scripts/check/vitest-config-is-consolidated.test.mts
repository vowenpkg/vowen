import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  debugCalls: Array<{ args: unknown[]; namespace: string }>
  failMessages: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => void; meta: ScriptMeta }>
}

const MOCK_KEY = Symbol.for('vowen.test.vitestConfigIsConsolidated')
const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-vitest-consolidated-'),
)

const state: MockState = {
  debugCalls: [],
  failMessages: [],
  repoRoot: tempRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/vitest-config-is-consolidated.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const DEBUG_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'check/debug.mts')).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href

const MOCK_QUERY = '?vitest-config-consolidated-mock=1'
const MOCKED_URLS = new Set([
  PATHS_URL,
  SCRIPT_OUTPUT_URL,
  DEBUG_URL,
  IS_MAIN_URL,
  RUN_MAIN_URL,
])

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (MOCKED_URLS.has(resolved.url)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.vitestConfigIsConsolidated')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.vitestConfigIsConsolidated')]
          const logger = {
            fail: msg => s.failMessages.push(String(msg)),
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === `${DEBUG_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.vitestConfigIsConsolidated')]
          export function debugNs(namespace, ...args) {
            s.debugCalls.push({ namespace, args })
          }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.vitestConfigIsConsolidated')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  ORPHAN_VITEST_CONFIG,
  SETTINGS_FILE,
  describeOrphanedVitestConfig,
  findOrphanedVitestConfig,
} =
  await import('../../../../.vowen/scripts/check/vitest-config-is-consolidated.mts')

const originalArgv = [...process.argv]
const originalExitCode = process.exitCode

function resetState(): void {
  rmSync(path.join(tempRoot, '.config'), { recursive: true, force: true })
  state.debugCalls.length = 0
  state.failMessages.length = 0
  process.argv = [...originalArgv]
  process.exitCode = originalExitCode
}

afterEach(() => {
  resetState()
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

describe('vitest-config-is-consolidated', () => {
  it('exports the expected config constants', () => {
    assert.equal(ORPHAN_VITEST_CONFIG, '.config/repo/vitest.json')
    assert.equal(SETTINGS_FILE, '.config/repo/vowen.json')
  })

  it('findOrphanedVitestConfig returns undefined when absent and the path when present', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-vitest-find-'))
    try {
      assert.equal(findOrphanedVitestConfig(dir), undefined)
      const orphanPath = path.join(dir, ORPHAN_VITEST_CONFIG)
      mkdirSync(path.dirname(orphanPath), { recursive: true })
      writeFileSync(orphanPath, '{}\n', 'utf8')
      assert.equal(findOrphanedVitestConfig(dir), ORPHAN_VITEST_CONFIG)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('describeOrphanedVitestConfig formats the four-part failure message', () => {
    const message = describeOrphanedVitestConfig(
      '/tmp/example-repo',
      ORPHAN_VITEST_CONFIG,
    )
    assert.match(message, /not consolidated into the one settings file/)
    assert.match(
      message,
      /Where: \/tmp\/example-repo\/\.config\/repo\/vitest\.json/,
    )
    assert.match(message, /Saw:\s+a standalone \.config\/repo\/vitest\.json/)
    assert.match(
      message,
      /Fix:.*`vitest` section of \.config\/repo\/vowen\.json/,
    )
  })

  it('registers SCRIPT_META with runMain on main module entry', () => {
    assert.equal(state.runMainCalls.length, 1)
    const call = state.runMainCalls[0]!
    assert.equal(call.meta.json, 'result')
    assert.match(call.meta.describe, /vitest tuning/)
    assert.match(call.meta.help, /--quiet/)
  })

  it('main logs debug output when consolidated and not quiet', () => {
    process.argv = ['node', 'vitest-config-is-consolidated.mts']
    state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, originalExitCode)
    assert.equal(state.failMessages.length, 0)
    assert.equal(state.debugCalls.length, 1)
    assert.equal(state.debugCalls[0]!.namespace, 'vowen:check')
    assert.match(
      String(state.debugCalls[0]!.args[0]),
      /\[vitest-config-is-consolidated\] vitest config is consolidated/,
    )
  })

  it('main stays silent when consolidated and --quiet is passed', () => {
    process.argv = ['node', 'vitest-config-is-consolidated.mts', '--quiet']
    state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, originalExitCode)
    assert.equal(state.failMessages.length, 0)
    assert.equal(state.debugCalls.length, 0)
  })

  it('main fails and sets exitCode 1 when an orphaned vitest.json exists', () => {
    const orphanPath = path.join(tempRoot, ORPHAN_VITEST_CONFIG)
    mkdirSync(path.dirname(orphanPath), { recursive: true })
    writeFileSync(orphanPath, '{"pool":"forks"}\n', 'utf8')
    process.argv = ['node', 'vitest-config-is-consolidated.mts']

    state.runMainCalls[0]!.fn()

    assert.equal(process.exitCode, 1)
    assert.equal(state.debugCalls.length, 0)
    assert.equal(state.failMessages.length, 1)
    assert.match(
      state.failMessages[0]!,
      /^\[vitest-config-is-consolidated\] The vitest config is not consolidated/,
    )
  })
})
