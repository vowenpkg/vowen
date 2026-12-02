import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface BaselineMockState {
  baseline: string[]
  expected: Record<string, string>
  fails: string[]
  isMain: boolean
  logs: string[]
  optional: Record<string, string>
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.baselineCatalogDepsMocks')
const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-baseline-check-'))

const mockState: BaselineMockState = {
  baseline: [],
  expected: {},
  fails: [],
  isMain: true,
  logs: [],
  optional: {},
  repoRoot: tempRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:baseline-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.baselineCatalogDepsMocks')]
          export function isMainModule() { return state.isMain }
        `,
      }
    }
    if (url === 'mock:baseline-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.baselineCatalogDepsMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:baseline-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.baselineCatalogDepsMocks')]
          export function getScriptLogger() {
            return {
              info: msg => state.logs.push(msg),
              log: msg => state.logs.push(msg),
              warn: msg => state.fails.push(msg),
              error: msg => state.fails.push(msg),
              fail: msg => state.fails.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:baseline-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.baselineCatalogDepsMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/baseline-catalog-deps-are-covered.mts',
      )
    ) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:baseline-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:baseline-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:baseline-script-output' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:baseline-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main, uncoveredBaselineDeps } =
  await import('../../../../.vowen/scripts/check/baseline-catalog-deps-are-covered.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

const CATALOG_PATH = path.join(
  tempRoot,
  'scripts/repo/commit-sync/manifest/catalog.mts',
)
const BASELINE_PATH = path.join(
  tempRoot,
  'scripts/repo/commit-sync/checks/package-baseline-is-current.mts',
)

function resetMocks(): void {
  mockState.baseline.length = 0
  for (const key of Object.keys(mockState.expected)) {
    delete mockState.expected[key]
  }
  for (const key of Object.keys(mockState.optional)) {
    delete mockState.optional[key]
  }
  mockState.fails = []
  mockState.logs = []
  rmSync(path.join(tempRoot, 'scripts'), { recursive: true, force: true })
}

function writeCatalogManifest(): void {
  mkdirSync(path.dirname(CATALOG_PATH), { recursive: true })
  writeFileSync(
    CATALOG_PATH,
    `
      const state = globalThis[Symbol.for('vowen.test.baselineCatalogDepsMocks')]
      export const EXPECTED_CATALOG_ENTRIES = state.expected
      export const OPTIONAL_CATALOG_ENTRIES = state.optional
    `,
    'utf8',
  )
}

function writeBaselineCheck(): void {
  mkdirSync(path.dirname(BASELINE_PATH), { recursive: true })
  writeFileSync(
    BASELINE_PATH,
    `
      const state = globalThis[Symbol.for('vowen.test.baselineCatalogDepsMocks')]
      export const CANONICAL_CATALOG_DEPS = state.baseline
    `,
    'utf8',
  )
}

test('entrypoint guard registers main with SCRIPT_META and executes callback', async () => {
  resetMocks()
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /baseline catalog: dep/)
  assert.match(entry.meta.help, /--quiet/)

  await entry.fn()
  assert.equal(mockState.logs.length, 0)
  assert.equal(mockState.fails.length, 0)
})

test('uncoveredBaselineDeps returns sorted uncovered dependencies', () => {
  assert.deepEqual(uncoveredBaselineDeps([], ['a'], ['b']), [])
  assert.deepEqual(uncoveredBaselineDeps(['a', 'b'], ['a'], ['b']), [])
  assert.deepEqual(
    uncoveredBaselineDeps(['z-pkg', 'a', 'a-pkg', 'b'], ['a'], ['b']),
    ['a-pkg', 'z-pkg'],
  )
})

test('main no-ops when either vowen-only manifest or baseline check is absent', async () => {
  resetMocks()
  await main()
  assert.equal(mockState.logs.length, 0)
  assert.equal(mockState.fails.length, 0)

  writeCatalogManifest()
  await main()
  assert.equal(mockState.logs.length, 0)
  assert.equal(mockState.fails.length, 0)
})

test('main reports clean when covered (respecting --quiet) and fails with sorted gaps when uncovered', async () => {
  const origArgv = process.argv
  const origExitCode = process.exitCode
  try {
    resetMocks()
    writeCatalogManifest()
    writeBaselineCheck()
    mockState.expected['oxlint'] = '^1.0.0'
    mockState.optional['semver'] = '^7.0.0'
    mockState.baseline.push('oxlint', 'semver')

    process.argv = ['node', 'baseline-catalog-deps-are-covered.mts']
    process.exitCode = undefined
    await main()
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.logs.length, 1)
    assert.match(mockState.logs[0]!, /all clean — 2 baseline/)
    assert.equal(mockState.fails.length, 0)

    mockState.logs = []
    process.argv = ['node', 'baseline-catalog-deps-are-covered.mts', '--quiet']
    await main()
    assert.equal(mockState.logs.length, 0)

    mockState.baseline.push('z-missing', 'a-missing')
    process.argv = ['node', 'baseline-catalog-deps-are-covered.mts']
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0]!, /- a-missing\n\s+- z-missing/)
  } finally {
    process.argv = origArgv
    process.exitCode = origExitCode
  }
})
