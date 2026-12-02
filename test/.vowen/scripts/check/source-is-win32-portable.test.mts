import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { PortabilityHit } from '../../../../.vowen/scripts/check/source-is-win32-portable/scan.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  debugCalls: Array<{ ns: string; args: unknown[] }>
  hits: PortabilityHit[]
  isMain: boolean
  logs: {
    error: string[]
    groupCalls: number
    groupEndCalls: number
    log: string[]
    substep: string[]
  }
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<void>; meta: ScriptMeta }>
  scanRepoRoots: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.sourceIsWin32Portable')

const state: MockState = {
  debugCalls: [],
  hits: [],
  isMain: true,
  logs: {
    error: [],
    groupCalls: 0,
    groupEndCalls: 0,
    log: [],
    substep: [],
  },
  repoRoot: '/virtual/repo-root',
  runMainCalls: [],
  scanRepoRoots: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/source-is-win32-portable.mts'),
).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const DEBUG_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'check/debug.mts')).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const SCAN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/source-is-win32-portable/scan.mts'),
).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href

const MOCK_QUERY = '?win32-portable-mock=1'
const MOCKED_URLS = new Set([
  SCRIPT_OUTPUT_URL,
  DEBUG_URL,
  PATHS_URL,
  SCAN_URL,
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
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.sourceIsWin32Portable')]
          const logger = {
            log: msg => s.logs.log.push(String(msg)),
            error: msg => s.logs.error.push(String(msg)),
            substep: msg => s.logs.substep.push(String(msg)),
            group: () => { s.logs.groupCalls += 1 },
            groupEnd: () => { s.logs.groupEndCalls += 1 },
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
          const s = globalThis[Symbol.for('vowen.test.sourceIsWin32Portable')]
          export function debugNs(ns, ...args) { s.debugCalls.push({ ns, args }) }
        `,
      }
    }
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.sourceIsWin32Portable')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === `${SCAN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.sourceIsWin32Portable')]
          export function scanRepo(root) {
            s.scanRepoRoots.push(root)
            return [...s.hits]
          }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.sourceIsWin32Portable')]
          export function isMainModule() { return s.isMain }
        `,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.sourceIsWin32Portable')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { main, SCRIPT_META, TECH_DEBT_VIOLATION_LIMIT, techDebtDisposition } =
  await import('../../../../.vowen/scripts/check/source-is-win32-portable.mts')

function resetState(): void {
  state.debugCalls = []
  state.hits = []
  state.logs.error = []
  state.logs.groupCalls = 0
  state.logs.groupEndCalls = 0
  state.logs.log = []
  state.logs.substep = []
  state.scanRepoRoots = []
  process.exitCode = undefined
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('source-is-win32-portable', () => {
  afterEach(() => {
    resetState()
  })

  it('re-exports tech-debt helpers and script metadata', () => {
    assert.equal(typeof TECH_DEBT_VIOLATION_LIMIT, 'number')
    assert.equal(techDebtDisposition(0), 'clear')
    assert.equal(SCRIPT_META.json, 'result')
    assert.match(SCRIPT_META.describe, /Win32 portability hazards/)
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta, SCRIPT_META)
  })

  it('main handles clean runs with and without --quiet', async () => {
    const savedArgv = process.argv
    try {
      process.argv = ['node', 'script.mts']
      await state.runMainCalls[0]!.fn()
      assert.deepEqual(state.scanRepoRoots, ['/virtual/repo-root'])
      assert.equal(state.debugCalls.length, 1)
      assert.equal(state.debugCalls[0]!.ns, 'vowen:check')
      assert.equal(process.exitCode, undefined)

      resetState()
      process.argv = ['node', 'script.mts', '--quiet']
      await main()
      assert.equal(state.debugCalls.length, 0)
      assert.equal(state.logs.log.length, 0)
      assert.equal(state.logs.error.length, 0)
    } finally {
      process.argv = savedArgv
    }
  })

  it('main warns below tech-debt limit for platform-literal findings only', async () => {
    state.hits = [
      {
        file: 'scripts/repo/a.mts',
        line: 12,
        rule: 'platform-literal',
        snippet: "process.platform compared to 'win32'",
      },
    ]

    await main()

    assert.equal(process.exitCode, undefined)
    assert.equal(state.logs.error.length, 0)
    assert.match(state.logs.log[0]!, /1 platform-literal style finding\(s\)/)
    assert.equal(state.logs.groupCalls, 1)
    assert.equal(state.logs.groupEndCalls, 1)
    assert.ok(
      state.logs.substep.some(line =>
        line.includes('scripts/repo/a.mts:12 [platform-literal]'),
      ),
    )
    assert.ok(
      state.logs.log.some(line =>
        line.includes('Catalog: docs/vowen/agents.md/windows-gotchas.md'),
      ),
    )
  })

  it('main blocks on hard findings and when platform-literal tech-debt reaches the limit', async () => {
    const debtHits: PortabilityHit[] = Array.from(
      { length: TECH_DEBT_VIOLATION_LIMIT },
      (_, index) => ({
        file: `scripts/repo/file-${index}.mts`,
        line: index + 1,
        rule: 'platform-literal' as const,
        snippet: "process.platform compared to 'win32'",
      }),
    )
    state.hits = [
      {
        file: 'scripts/repo/hard.mts',
        line: 3,
        rule: 'cmd-shim',
        snippet: 'pnpm/npm/npx/yarn spawn without a `shell:` option',
      },
      ...debtHits,
    ]

    await main()

    assert.equal(process.exitCode, 1)
    assert.equal(state.logs.error.length, 2)
    assert.match(state.logs.error[0]!, /1 correctness finding\(s\) block/)
    assert.match(
      state.logs.error[1]!,
      new RegExp(
        `${TECH_DEBT_VIOLATION_LIMIT} platform-literal style finding\\(s\\)`,
      ),
    )
    assert.equal(state.logs.groupCalls, 1)
    assert.equal(state.logs.groupEndCalls, 1)
    assert.ok(
      state.logs.substep.some(line =>
        line.includes('scripts/repo/hard.mts:3 [cmd-shim]'),
      ),
    )
    assert.ok(
      state.logs.substep.some(line =>
        line.includes('scripts/repo/file-0.mts:1 [platform-literal]'),
      ),
    )
  })
})
