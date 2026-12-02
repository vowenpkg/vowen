import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'

interface DeclaredCommand {
  runner: string
  scriptName: string
}

interface MockState {
  commands: DeclaredCommand[]
  collectionsByScript: Map<string, string[]>
  fails: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: unknown }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.coverageExclusionsAreDocumented')

const state: MockState = {
  collectionsByScript: new Map(),
  commands: [],
  fails: [],
  isMain: true,
  repoRoot: '',
  runMainCalls: [],
}

;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const hooks = registerHooks({
  load(url, ctx, nextLoad) {
    if (url === 'mock:cov-excl-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.coverageExclusionsAreDocumented')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:cov-excl-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.coverageExclusionsAreDocumented')]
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
    if (url === 'mock:cov-excl-collection') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.coverageExclusionsAreDocumented')]
          export function readDeclaredTestCommands() {
            return s.commands
          }
          export async function resolveCommandCollection(_repoRoot, command) {
            return {
              collected: s.collectionsByScript.get(command.scriptName) ?? [],
            }
          }
        `,
      }
    }
    if (url === 'mock:cov-excl-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.coverageExclusionsAreDocumented')].isMain
          }
        `,
      }
    }
    if (url === 'mock:cov-excl-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function runMain(fn, meta) {
            globalThis[Symbol.for('vowen.test.coverageExclusionsAreDocumented')].runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, ctx)
  },
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.includes(
        '/.vowen/scripts/check/coverage-exclusions-are-documented.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:cov-excl-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:cov-excl-logger' }
      }
      if (specifier === '../test-support/collection.mts') {
        return { shortCircuit: true, url: 'mock:cov-excl-collection' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:cov-excl-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:cov-excl-run-main' }
      }
    }
    return nextResolve(specifier, ctx)
  },
})

after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

const { main } =
  await import('../../../../.vowen/scripts/check/coverage-exclusions-are-documented.mts')

describe('coverage-exclusions-are-documented', () => {
  const originalExitCode = process.exitCode

  afterEach(() => {
    state.commands = []
    state.collectionsByScript = new Map()
    state.fails = []
    process.exitCode = originalExitCode
  })

  function createTempRepo(t: { after: (fn: () => void) => void }): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cov-exclusions-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))
    return dir
  }

  it('registers runMain on import and passes when all vitest exclusions are documented', async t => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(
      (state.runMainCalls[0]!.meta as { json?: string }).json,
      'result',
    )

    const repoRoot = createTempRepo(t)
    mkdirSync(path.join(repoRoot, 'test'), { recursive: true })
    writeFileSync(
      path.join(repoRoot, 'test/clean.test.mts'),
      "import { it } from 'vitest'\nit('ok', () => {})\n",
    )
    writeFileSync(
      path.join(repoRoot, 'test/documented.test.mts'),
      [
        "import { it } from 'vitest'",
        '// test-exclusion: skipped under coverage because instrumentation alters timing',
        "it.skipIf(process.env['COVERAGE'])('documented', () => {})",
        '',
      ].join('\n'),
    )
    writeFileSync(
      path.join(repoRoot, 'test/ignored-node.test.mts'),
      "import { it } from 'vitest'\nit.fails('should be ignored for node runner', () => {})\n",
    )

    state.setRepoRoot!(repoRoot)
    state.commands = [
      { runner: 'node', scriptName: 'test:node' },
      { runner: 'vitest', scriptName: 'test:unit' },
      { runner: 'vitest', scriptName: 'test:extra' },
    ]
    state.collectionsByScript = new Map([
      ['test:node', ['test/ignored-node.test.mts']],
      ['test:unit', ['test/clean.test.mts', 'test/documented.test.mts']],
      ['test:extra', ['test/documented.test.mts']],
    ])

    process.exitCode = undefined
    await state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(state.fails, [])
  })

  it('fails and deduplicates vitest files when an exclusion lacks a reason', async t => {
    const repoRoot = createTempRepo(t)
    mkdirSync(path.join(repoRoot, 'test'), { recursive: true })
    writeFileSync(
      path.join(repoRoot, 'test/bad.test.mts'),
      [
        "import { it } from 'vitest'",
        "it.skipIf(coverageEnabled)('undocumented', () => {})",
        '',
      ].join('\n'),
    )

    state.setRepoRoot!(repoRoot)
    state.commands = [
      { runner: 'vitest', scriptName: 'test:one' },
      { runner: 'vitest', scriptName: 'test:two' },
    ]
    state.collectionsByScript = new Map([
      ['test:one', ['test/bad.test.mts']],
      ['test:two', ['test/bad.test.mts']],
    ])

    process.exitCode = undefined
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(state.fails.length, 1)
    assert.match(state.fails[0]!, /^test\/bad\.test\.mts:2:/)
    assert.match(state.fails[0]!, /test-exclusion:/)
  })
})
