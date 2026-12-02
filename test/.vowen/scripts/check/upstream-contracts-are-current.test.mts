import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface SpawnResult {
  code: number
  stdout?: string | undefined
}

interface UpstreamMocksState {
  fails: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>
  spawnHandler: (cmd: string, args: readonly string[]) => Promise<SpawnResult>
}

const MOCK_KEY = Symbol.for('vowen.upstream-contracts-are-current.test.mocks')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/upstream-contracts-are-current.mts'),
).href

const tmpMainRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-upstream-main-'))
const defaultSpawnHandler = async (): Promise<SpawnResult> => ({
  code: 0,
  stdout: '',
})
const mockState: UpstreamMocksState = {
  fails: [],
  repoRoot: tmpMainRepo,
  runMainCalls: [],
  spawnHandler: defaultSpawnHandler,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:uc-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.upstream-contracts-are-current.test.mocks')].repoRoot`,
      }
    }
    if (url === 'mock:uc-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.upstream-contracts-are-current.test.mocks')]
          export function getScriptLogger() {
            return { fail: msg => state.fails.push(msg) }
          }
        `,
      }
    }
    if (url === 'mock:uc-spawn') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.upstream-contracts-are-current.test.mocks')]
          export function spawn(cmd, args) {
            return state.spawnHandler(cmd, args)
          }
        `,
      }
    }
    if (url === 'mock:uc-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:uc-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.upstream-contracts-are-current.test.mocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:uc-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:uc-logger' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:uc-spawn' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:uc-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:uc-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { collectContractErrors, runCheck } =
  await import('../../../../.vowen/scripts/check/upstream-contracts-are-current.mts')

afterEach(() => {
  mockState.fails.length = 0
  mockState.spawnHandler = defaultSpawnHandler
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpMainRepo, { force: true, recursive: true })
})

describe('upstream-contracts-are-current', () => {
  it('registers the entrypoint with runMain when loaded as main module', async () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    assert.equal(await mockState.runMainCalls[0]!.fn(), 0)
  })

  it('collectContractErrors validates materialized trees and fails open on absent trees', () => {
    const root = '/repo'
    const existing = new Set<string>([
      '/repo/upstream/good',
      '/repo/upstream/good/crates/core',
      '/repo/upstream/good/crates/addon',
      '/repo/fixtures/good.json',
      '/repo/upstream/bad',
    ])
    const errors = collectContractErrors(
      [
        { name: 'unmaterialized', revision: 'aaa' },
        {
          addonCrate: 'crates/addon',
          crate: 'crates/core',
          fixture: 'fixtures/good.json',
          name: 'good',
          revision: 'rev1',
        },
        {
          addonCrate: 'crates/missing-addon',
          crate: 'crates/missing-core',
          fixture: 'fixtures/missing.json',
          name: 'bad',
          revision: 'rev2',
        },
      ],
      root,
      {
        exists: p => existing.has(p),
        heads: {
          bad: 'rev-other',
          good: 'rev1',
        },
      },
    )

    assert.deepEqual(errors, [
      'bad: submodule HEAD rev-other != pinned rev2',
      'bad: missing required path crates/missing-core',
      'bad: missing required path crates/missing-addon',
      'bad: missing fixture fixtures/missing.json',
    ])
  })

  it('runCheck no-ops when contracts file is absent and fails when malformed or unreadable', async t => {
    const emptyRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-uc-empty-'))
    t.after(() => rmSync(emptyRoot, { force: true, recursive: true }))
    assert.equal(await runCheck(emptyRoot), 0)

    const nonArrayRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-uc-noarr-'))
    t.after(() => rmSync(nonArrayRoot, { force: true, recursive: true }))
    mkdirSync(path.join(nonArrayRoot, 'scripts', 'repo'), { recursive: true })
    writeFileSync(
      path.join(nonArrayRoot, 'scripts', 'repo', 'upstream-contracts.mts'),
      'export const UPSTREAM_CONTRACTS = "not-an-array"\n',
      'utf8',
    )
    assert.equal(await runCheck(nonArrayRoot), 1)
    assert.match(mockState.fails[0]!, /exports no UPSTREAM_CONTRACTS array/)

    mockState.fails.length = 0
    const brokenRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-uc-broken-'))
    t.after(() => rmSync(brokenRoot, { force: true, recursive: true }))
    mkdirSync(path.join(brokenRoot, 'scripts', 'repo'), { recursive: true })
    writeFileSync(
      path.join(brokenRoot, 'scripts', 'repo', 'upstream-contracts.mts'),
      'export const UPSTREAM_CONTRACTS = [\n',
      'utf8',
    )
    assert.equal(await runCheck(brokenRoot), 1)
    assert.match(mockState.fails[0]!, /cannot load/)
  })

  it('runCheck resolves git HEAD for materialized checkouts and reports drift', async t => {
    const okRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-uc-ok-'))
    t.after(() => rmSync(okRoot, { force: true, recursive: true }))
    mkdirSync(path.join(okRoot, 'scripts', 'repo'), { recursive: true })
    mkdirSync(path.join(okRoot, 'upstream', 'dep-a', 'crate'), {
      recursive: true,
    })
    writeFileSync(
      path.join(okRoot, 'scripts', 'repo', 'upstream-contracts.mts'),
      `export const UPSTREAM_CONTRACTS = [
        { name: 'dep-a', revision: 'abc123', crate: 'crate' },
        { name: 'dep-absent', revision: 'def456' },
      ]\n`,
      'utf8',
    )
    mockState.spawnHandler = async () => ({ code: 0, stdout: 'abc123\n' })
    assert.equal(await runCheck(okRoot), 0)

    // Non-zero git exit, undefined stdout, and thrown spawn all fail-open on HEAD.
    mockState.spawnHandler = async () => ({ code: 1, stdout: '' })
    assert.equal(await runCheck(okRoot), 0)

    mockState.spawnHandler = async () => ({ code: 0, stdout: undefined })
    assert.equal(await runCheck(okRoot), 0)

    mockState.spawnHandler = async () => {
      throw new Error('git unavailable')
    }
    assert.equal(await runCheck(okRoot), 0)

    // Mismatched HEAD reports drift.
    mockState.spawnHandler = async () => ({ code: 0, stdout: 'wrong-sha\n' })
    assert.equal(await runCheck(okRoot), 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(
      mockState.fails[0]!,
      /dep-a: submodule HEAD wrong-sha != pinned abc123/,
    )
  })
})
