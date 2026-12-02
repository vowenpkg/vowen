import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'

interface MockState {
  debugCalls: Array<{ args: unknown[]; namespaces: string }>
  fails: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: unknown }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.coverageConfigIsConsolidated')

const state: MockState = {
  debugCalls: [],
  fails: [],
  isMain: true,
  repoRoot: '',
  runMainCalls: [],
}

;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const hooks = registerHooks({
  load(url, ctx, nextLoad) {
    if (url === 'mock:cov-config-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.coverageConfigIsConsolidated')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:cov-config-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.coverageConfigIsConsolidated')]
          export function getScriptLogger() {
            return {
              error: msg => s.fails.push(msg),
              fail: msg => s.fails.push(msg),
              info: () => {},
              log: () => {},
              warn: () => {},
            }
          }
        `,
      }
    }
    if (url === 'mock:cov-config-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.coverageConfigIsConsolidated')]
          export function debugNs(namespaces, ...args) {
            s.debugCalls.push({ args, namespaces })
          }
        `,
      }
    }
    if (url === 'mock:cov-config-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.coverageConfigIsConsolidated')].isMain
          }
        `,
      }
    }
    if (url === 'mock:cov-config-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function runMain(fn, meta) {
            globalThis[Symbol.for('vowen.test.coverageConfigIsConsolidated')].runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, ctx)
  },
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.includes(
        '/.vowen/scripts/check/coverage-config-is-consolidated.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:cov-config-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:cov-config-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:cov-config-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:cov-config-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:cov-config-run-main' }
      }
    }
    return nextResolve(specifier, ctx)
  },
})

const {
  ORPHAN_COVERAGE_CONFIG,
  SETTINGS_FILE,
  describeOrphanedCoverageConfig,
  findOrphanedCoverageConfig,
  main,
} =
  await import('../../../../.vowen/scripts/check/coverage-config-is-consolidated.mts')

describe('coverage-config-is-consolidated', () => {
  const originalArgv = [...process.argv]
  const originalExitCode = process.exitCode

  afterEach(() => {
    state.debugCalls = []
    state.fails = []
    process.argv = [...originalArgv]
    process.exitCode = originalExitCode
  })

  function createTempRepo(t: { after: (fn: () => void) => void }): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cov-consolidated-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))
    return dir
  }

  it('detects orphaned coverage.json and formats the remediation message', t => {
    const repoRoot = createTempRepo(t)
    assert.equal(findOrphanedCoverageConfig(repoRoot), undefined)

    const orphanPath = path.join(repoRoot, ORPHAN_COVERAGE_CONFIG)
    mkdirSync(path.dirname(orphanPath), { recursive: true })
    writeFileSync(orphanPath, '{}\n')

    const found = findOrphanedCoverageConfig(repoRoot)
    assert.equal(found, ORPHAN_COVERAGE_CONFIG)

    const message = describeOrphanedCoverageConfig(repoRoot, found)
    assert.match(message, /coverage overlay is not consolidated/)
    assert.ok(message.includes(SETTINGS_FILE))
    assert.ok(message.includes(ORPHAN_COVERAGE_CONFIG))
  })

  it('wires runMain on import and handles pass, --quiet, and orphan failure in main()', t => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(
      (state.runMainCalls[0]!.meta as { json?: string }).json,
      'result',
    )

    const cleanRoot = createTempRepo(t)
    state.setRepoRoot!(cleanRoot)
    process.argv = ['node', 'coverage-config-is-consolidated.mts']
    process.exitCode = undefined
    state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(state.fails, [])
    assert.equal(state.debugCalls.length, 1)
    assert.equal(state.debugCalls[0]!.namespaces, 'vowen:check')
    assert.match(
      String(state.debugCalls[0]!.args[0]),
      /coverage overlay is consolidated/,
    )

    state.debugCalls = []
    process.argv = ['node', 'coverage-config-is-consolidated.mts', '--quiet']
    main()
    assert.equal(state.debugCalls.length, 0)
    assert.deepEqual(state.fails, [])

    const dirtyRoot = createTempRepo(t)
    const orphanPath = path.join(dirtyRoot, ORPHAN_COVERAGE_CONFIG)
    mkdirSync(path.dirname(orphanPath), { recursive: true })
    writeFileSync(orphanPath, '{"exclude":["foo"]}\n')
    state.setRepoRoot!(dirtyRoot)
    process.argv = ['node', 'coverage-config-is-consolidated.mts']
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(state.fails.length, 1)
    assert.match(state.fails[0]!, /\[coverage-config-is-consolidated\]/)
    assert.match(state.fails[0]!, /coverage\.json/)
  })
})

after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})
