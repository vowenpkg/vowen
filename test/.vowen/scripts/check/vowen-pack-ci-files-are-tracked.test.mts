import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface SpawnResult {
  stdout: string | null | undefined
}

interface MockState {
  failMessages: string[]
  logMessages: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
  setRepoRoot?: ((next: string) => void) | undefined
  spawnImpl: (
    cmd: string,
    args: readonly string[],
    options: unknown,
  ) => Promise<SpawnResult>
}

const MOCK_KEY = Symbol.for('vowen.vowen-pack-ci-files-are-tracked.test.mocks')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/vowen-pack-ci-files-are-tracked.mts'),
).href

const initialRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-vpcfat-init-'))
const originalArgv = [...process.argv]
const originalExitCode = process.exitCode

const mockState: MockState = {
  failMessages: [],
  logMessages: [],
  repoRoot: initialRepo,
  runMainCalls: [],
  spawnImpl: async () => ({ stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:vpcfat-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.vowen-pack-ci-files-are-tracked.test.mocks')]
          export let REPO_ROOT = state.repoRoot
          state.setRepoRoot = next => { REPO_ROOT = next }
        `,
      }
    }
    if (url === 'mock:vpcfat-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.vowen-pack-ci-files-are-tracked.test.mocks')]
          export function spawn(cmd, args, options) {
            return state.spawnImpl(cmd, args, options)
          }
        `,
      }
    }
    if (url === 'mock:vpcfat-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.vowen-pack-ci-files-are-tracked.test.mocks')]
          export function getScriptLogger() {
            return {
              fail: msg => state.failMessages.push(msg),
              log: msg => state.logMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:vpcfat-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:vpcfat-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.vowen-pack-ci-files-are-tracked.test.mocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:vpcfat-paths' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:vpcfat-child-process' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:vpcfat-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:vpcfat-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:vpcfat-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { ciPathsInUntrackSet, main, trackedCiPaths } =
  await import('../../../../.vowen/scripts/check/vowen-pack-ci-files-are-tracked.mts')

function setupFetcherRepo(
  t: { after: (fn: () => void) => void },
  fetcherSource: string,
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-vpcfat-repo-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const fetcherAbs = path.join(dir, 'scripts/repo/bootstrap/vowen.mjs')
  mkdirSync(path.dirname(fetcherAbs), { recursive: true })
  writeFileSync(fetcherAbs, fetcherSource, 'utf8')
  mockState.setRepoRoot?.(dir)
  return dir
}

afterEach(() => {
  mockState.failMessages.length = 0
  mockState.logMessages.length = 0
  mockState.setRepoRoot?.(initialRepo)
  mockState.spawnImpl = async () => ({ stdout: '' })
  process.argv = [...originalArgv]
  process.exitCode = originalExitCode
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(initialRepo, { recursive: true, force: true })
})

describe('vowen-pack-ci-files-are-tracked', () => {
  it('registers the entrypoint with SCRIPT_META', async () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
  })

  it('collects normalized tracked CI paths and returns empty on spawn error', async () => {
    mockState.spawnImpl = async () => ({
      stdout:
        '.github\\workflows\\ci.yml\r\n\n.github/actions/vowen/setup/action.yml\n',
    })
    assert.deepEqual(await trackedCiPaths(initialRepo), [
      '.github/workflows/ci.yml',
      '.github/actions/vowen/setup/action.yml',
    ])

    mockState.spawnImpl = async () => ({ stdout: undefined })
    assert.deepEqual(await trackedCiPaths(initialRepo), [])

    mockState.spawnImpl = async () => {
      throw new Error('git unavailable')
    }
    assert.deepEqual(await trackedCiPaths(initialRepo), [])
  })

  it('filters untrack paths to always-tracked GitHub CI surfaces', () => {
    assert.deepEqual(
      ciPathsInUntrackSet([
        '.github/workflows/ci.yml',
        '.github\\actions\\vowen\\setup\\action.yml',
        '.vowen/scripts/check/vowen-pack-ci-files-are-tracked.mts',
        '.github/actions/vowen/non-bootstrap/action.yml',
      ]),
      [
        '.github/workflows/ci.yml',
        '.github\\actions\\vowen\\setup\\action.yml',
      ],
    )
  })

  it('passes vacuously when the built fetcher is absent and honors --quiet', async () => {
    process.argv = ['node', 'script.mts']
    await main()
    assert.equal(process.exitCode, 0)
    assert.equal(mockState.logMessages.length, 1)
    assert.match(mockState.logMessages[0]!, /vacuous pass/)

    mockState.logMessages.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    await main()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.logMessages, [])
  })

  it('passes when control path is returned and no CI paths leak, honoring --quiet', async t => {
    setupFetcherRepo(
      t,
      `
        export function vowenPackOwnedPaths(manifest) {
          return Object.keys(manifest.files).filter(
            p => !p.startsWith('.github/workflows/') && !p.startsWith('.github/actions/vowen/setup/')
          )
        }
      `,
    )
    mockState.spawnImpl = async () => ({
      stdout: '.github/workflows/extra-ci.yml\n',
    })

    process.argv = ['node', 'script.mts']
    await main()
    assert.equal(process.exitCode, 0)
    assert.equal(mockState.failMessages.length, 0)
    assert.equal(mockState.logMessages.length, 1)
    assert.match(mockState.logMessages[0]!, /3 CI path\(s\) stay tracked/)

    mockState.logMessages.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    await main()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.logMessages, [])
  })

  it('fails when the positive control path is missing from the untrack set', async t => {
    setupFetcherRepo(
      t,
      `
        export function vowenPackOwnedPaths() {
          return []
        }
      `,
    )

    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.failMessages.length, 2)
    assert.match(mockState.failMessages[0]!, /control path did not appear/)
  })

  it('fails when CI paths leak into the untrack set', async t => {
    setupFetcherRepo(
      t,
      `
        export function vowenPackOwnedPaths(manifest) {
          return Object.keys(manifest.files)
        }
      `,
    )

    await main()
    assert.equal(process.exitCode, 1)
    assert.ok(
      mockState.failMessages.some(msg =>
        msg.includes('2 CI path(s) are in the thin untrack set'),
      ),
    )
    assert.ok(
      mockState.failMessages.some(msg =>
        msg.includes('.github/workflows/ci-gates.yml'),
      ),
    )
    assert.ok(
      mockState.failMessages.some(msg =>
        msg.includes('.github/actions/vowen/setup/action.yml'),
      ),
    )
  })
})
