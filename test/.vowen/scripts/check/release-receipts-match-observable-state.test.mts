import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'
import type { RegistryReleaseState } from '../../../../.vowen/scripts/registry/npm/registry.mts'
import {
  newState,
  recordReceipt,
  saveState,
  statePath,
  withTargetVersion,
} from '../../../../.vowen/scripts/release/pipeline/state.mts'
import type { StageReceipt } from '../../../../.vowen/scripts/release/pipeline/state.mts'

interface MockState {
  debugCalls: Array<{ args: unknown[]; namespaces: string }>
  fetchRegistryReleaseState: (
    name: string,
  ) => Promise<RegistryReleaseState | undefined>
  loggerCalls: Array<{ level: string; message: string }>
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<void>; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
  spawn: (
    cmd: string,
    args: readonly string[],
    options?: Record<string, unknown>,
  ) => Promise<{ stdout?: string | undefined }>
}

const MOCK_KEY = Symbol.for(
  'vowen.test.releaseReceiptsMatchObservableState.mocks',
)
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/release-receipts-match-observable-state.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href

const initialRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-release-receipts-init-'),
)
const defaultSpawn = async (): Promise<{ stdout?: string | undefined }> => ({
  stdout: '',
})
const defaultFetchRegistry = async (): Promise<
  RegistryReleaseState | undefined
> => undefined

const mockState: MockState = {
  debugCalls: [],
  fetchRegistryReleaseState: defaultFetchRegistry,
  loggerCalls: [],
  repoRoot: initialRoot,
  runMainCalls: [],
  spawn: defaultSpawn,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:rrmos-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { loadVowenConfig } from ${JSON.stringify(PATHS_URL)}
          const state = globalThis[Symbol.for('vowen.test.releaseReceiptsMatchObservableState.mocks')]
          export { loadVowenConfig }
          export let REPO_ROOT = state.repoRoot
          state.setRepoRoot = value => {
            state.repoRoot = value
            REPO_ROOT = value
          }
        `,
      }
    }
    if (url === 'mock:rrmos-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseReceiptsMatchObservableState.mocks')]
          export function getScriptLogger() {
            return {
              info(message) { state.loggerCalls.push({ level: 'info', message }) },
              log(message) { state.loggerCalls.push({ level: 'log', message }) },
              warn(message) { state.loggerCalls.push({ level: 'warn', message }) },
              error(message) { state.loggerCalls.push({ level: 'error', message }) },
              fail(message) { state.loggerCalls.push({ level: 'fail', message }) },
            }
          }
        `,
      }
    }
    if (url === 'mock:rrmos-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseReceiptsMatchObservableState.mocks')]
          export function debugNs(namespaces, ...args) {
            state.debugCalls.push({ namespaces, args })
          }
        `,
      }
    }
    if (url === 'mock:rrmos-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseReceiptsMatchObservableState.mocks')]
          export function spawn(cmd, args, options) {
            return state.spawn(cmd, args, options)
          }
        `,
      }
    }
    if (url === 'mock:rrmos-registry') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseReceiptsMatchObservableState.mocks')]
          export function fetchRegistryReleaseState(name) {
            return state.fetchRegistryReleaseState(name)
          }
        `,
      }
    }
    if (url === 'mock:rrmos-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:rrmos-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseReceiptsMatchObservableState.mocks')]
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
        return { shortCircuit: true, url: 'mock:rrmos-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:rrmos-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:rrmos-debug' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:rrmos-child-process' }
      }
      if (specifier === '../registry/npm/registry.mts') {
        return { shortCircuit: true, url: 'mock:rrmos-registry' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:rrmos-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:rrmos-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main, receiptClaimsRelease, runCapture } =
  await import('../../../../.vowen/scripts/check/release-receipts-match-observable-state.mts')

const savedArgv = [...process.argv]
const savedExitCode = process.exitCode

function writeStateFixture(
  repoRoot: string,
  options: {
    githubRelease?: boolean | undefined
    receipt?: StageReceipt | undefined
    targetVersion?: string | undefined
  } = {},
): void {
  let state = newState('@scope/pkg', '2026-01-01T00:00:00.000Z')
  if (options.targetVersion !== undefined) {
    state = withTargetVersion(state, options.targetVersion)
  }
  if (options.receipt) {
    state = recordReceipt(state, 'release', options.receipt)
  }
  saveState(statePath(repoRoot), state)
  if (options.githubRelease !== undefined) {
    const configDir = path.join(repoRoot, '.config', 'repo')
    mkdirSync(configDir, { recursive: true })
    writeFileSync(
      path.join(configDir, 'vowen.json'),
      JSON.stringify({ release: { github: options.githubRelease } }),
      'utf8',
    )
  }
}

afterEach(() => {
  mockState.debugCalls.length = 0
  mockState.loggerCalls.length = 0
  mockState.fetchRegistryReleaseState = defaultFetchRegistry
  mockState.spawn = defaultSpawn
  mockState.setRepoRoot?.(initialRoot)
  process.argv = [...savedArgv]
  process.exitCode = savedExitCode
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(initialRoot, { recursive: true, force: true })
})

describe('receiptClaimsRelease', () => {
  it('returns false for undefined, dryRun, blocked, or failed receipts and true for passed/deferred', () => {
    assert.equal(receiptClaimsRelease(undefined), false)
    assert.equal(
      receiptClaimsRelease({
        at: '2026-01-01T00:00:00.000Z',
        detail: 'dry',
        dryRun: true,
        key: '1.0.0',
        status: 'passed',
      }),
      false,
    )
    assert.equal(
      receiptClaimsRelease({
        at: '2026-01-01T00:00:00.000Z',
        detail: 'blocked',
        dryRun: false,
        key: '1.0.0',
        status: 'blocked',
      }),
      false,
    )
    assert.equal(
      receiptClaimsRelease({
        at: '2026-01-01T00:00:00.000Z',
        detail: 'failed',
        dryRun: false,
        key: '1.0.0',
        status: 'failed',
      }),
      false,
    )
    assert.equal(
      receiptClaimsRelease({
        at: '2026-01-01T00:00:00.000Z',
        detail: 'ok',
        dryRun: false,
        key: '1.0.0',
        status: 'passed',
      }),
      true,
    )
  })
})

describe('runCapture', () => {
  it('returns stdout on success, empty string when stdout is missing, and code 1 on throw', async () => {
    mockState.spawn = async () => ({ stdout: 'ref-output' })
    assert.deepEqual(await runCapture('git', ['status'], initialRoot), {
      code: 0,
      stdout: 'ref-output',
    })

    mockState.spawn = async () => ({ stdout: undefined })
    assert.deepEqual(await runCapture('git', ['status'], initialRoot), {
      code: 0,
      stdout: '',
    })

    mockState.spawn = async () => {
      throw new Error('spawn failed')
    }
    assert.deepEqual(await runCapture('git', ['status'], initialRoot), {
      code: 1,
      stdout: '',
    })
  })
})

describe('main', () => {
  it('passes vacuously when no state or claiming receipt exists, respecting --quiet', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-rrmos-empty-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    mockState.setRepoRoot?.(dir)
    process.argv = ['node', 'script.mts']
    await main()
    assert.equal(process.exitCode, savedExitCode)
    assert.deepEqual(mockState.loggerCalls, [
      {
        level: 'log',
        message:
          'release-receipts-match-observable-state: no release receipt claiming done — nothing to assert.',
      },
    ])

    mockState.loggerCalls.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    await main()
    assert.equal(mockState.loggerCalls.length, 0)
  })

  it('passes vacuously when receipt key is stale compared to targetVersion, respecting --quiet', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-rrmos-stale-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    writeStateFixture(dir, {
      receipt: {
        at: '2026-01-01T00:00:00.000Z',
        detail: 'old',
        dryRun: false,
        key: '0.9.0',
        status: 'passed',
      },
      targetVersion: '1.0.0',
    })

    mockState.setRepoRoot?.(dir)
    process.argv = ['node', 'script.mts']
    await main()
    assert.equal(process.exitCode, savedExitCode)
    assert.match(
      mockState.loggerCalls[0]?.message ?? '',
      /keyed at 0\.9\.0, not the target 1\.0\.0/,
    )

    mockState.loggerCalls.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    await main()
    assert.equal(mockState.loggerCalls.length, 0)
  })

  it('verifies npm receipt when GitHub releases are disabled in vowen.json', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-rrmos-npm-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    writeStateFixture(dir, {
      githubRelease: false,
      receipt: {
        at: '2026-01-01T00:00:00.000Z',
        detail: 'released',
        dryRun: false,
        key: '1.2.3',
        status: 'passed',
      },
      targetVersion: '1.2.3',
    })
    mockState.setRepoRoot?.(dir)

    mockState.fetchRegistryReleaseState = async () => undefined
    process.argv = ['node', 'script.mts']
    await main()
    assert.equal(process.exitCode, savedExitCode)
    assert.deepEqual(mockState.loggerCalls, [
      {
        level: 'warn',
        message:
          'release-receipts-match-observable-state: npm registry unreadable; receipt NOT VERIFIED.',
      },
    ])

    mockState.loggerCalls.length = 0
    mockState.fetchRegistryReleaseState = async () => ({
      latest: '1.2.2',
      timeMap: {},
      versions: ['1.2.2'],
    })
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.loggerCalls[0]?.level, 'error')
    assert.match(
      mockState.loggerCalls[0]?.message ?? '',
      /@scope\/pkg@1\.2\.3 is absent from npm/,
    )

    process.exitCode = savedExitCode
    mockState.loggerCalls.length = 0
    mockState.fetchRegistryReleaseState = async () => ({
      latest: '1.2.3',
      timeMap: {},
      versions: ['1.2.3'],
    })
    await main()
    assert.equal(process.exitCode, savedExitCode)
    assert.equal(mockState.debugCalls.length, 1)
    assert.match(
      String(mockState.debugCalls[0]?.args[0] ?? ''),
      /@scope\/pkg@1\.2\.3 is published on npm/,
    )

    mockState.debugCalls.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    await main()
    assert.equal(mockState.debugCalls.length, 0)
  })

  it('skips when gh auth status fails', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-rrmos-no-gh-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    writeStateFixture(dir, {
      receipt: {
        at: '2026-01-01T00:00:00.000Z',
        detail: 'released',
        dryRun: false,
        key: '2.0.0',
        status: 'passed',
      },
      targetVersion: '2.0.0',
    })
    mockState.setRepoRoot?.(dir)
    mockState.spawn = async () => {
      throw new Error('gh not authenticated')
    }

    process.argv = ['node', 'script.mts']
    await main()
    assert.equal(process.exitCode, savedExitCode)
    assert.deepEqual(mockState.loggerCalls, [
      {
        level: 'log',
        message:
          'release-receipts-match-observable-state: skipped — gh unreadable (missing / unauthenticated).',
      },
    ])
  })

  it('passes when origin tag and published GitHub release match, respecting --quiet', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-rrmos-gh-ok-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    writeStateFixture(dir, {
      receipt: {
        at: '2026-01-01T00:00:00.000Z',
        detail: 'released',
        dryRun: false,
        key: '2.1.0',
        status: 'passed',
      },
      targetVersion: '2.1.0',
    })
    mockState.setRepoRoot?.(dir)
    mockState.spawn = async (cmd, args) => {
      if (cmd === 'gh' && args[0] === 'auth') {
        return { stdout: 'Logged in' }
      }
      if (cmd === 'git' && args[0] === 'ls-remote') {
        return { stdout: 'abc123\trefs/tags/v2.1.0\n' }
      }
      if (cmd === 'gh' && args[0] === 'release') {
        return {
          stdout: JSON.stringify({ isDraft: false, tagName: 'v2.1.0' }),
        }
      }
      throw new Error(`Unexpected command: ${cmd} ${args.join(' ')}`)
    }

    process.argv = ['node', 'script.mts']
    await main()
    assert.equal(process.exitCode, savedExitCode)
    assert.equal(mockState.debugCalls.length, 1)
    assert.match(
      String(mockState.debugCalls[0]?.args[0] ?? ''),
      /the 2\.1\.0 release receipt matches observable state/,
    )

    mockState.debugCalls.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    await main()
    assert.equal(mockState.debugCalls.length, 0)
  })

  it('logs formatted gap failure and sets process.exitCode = 1 when release markers are missing', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-rrmos-gh-fail-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    writeStateFixture(dir, {
      receipt: {
        at: '2026-01-01T00:00:00.000Z',
        detail: 'released',
        dryRun: false,
        key: '3.0.0',
        status: 'passed',
      },
      targetVersion: '3.0.0',
    })
    mockState.setRepoRoot?.(dir)
    mockState.spawn = async (cmd, args) => {
      if (cmd === 'gh' && args[0] === 'auth') {
        return { stdout: 'Logged in' }
      }
      if (cmd === 'git' && args[0] === 'ls-remote') {
        return { stdout: '' }
      }
      if (cmd === 'gh' && args[0] === 'release') {
        return {
          stdout: JSON.stringify({ isDraft: true, tagName: 'v3.0.0' }),
        }
      }
      throw new Error(`Unexpected command: ${cmd} ${args.join(' ')}`)
    }

    process.argv = ['node', 'script.mts']
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.loggerCalls.length, 2)
    assert.equal(mockState.loggerCalls[0]?.level, 'error')
    assert.match(
      mockState.loggerCalls[0]?.message ?? '',
      /release receipt for 3\.0\.0 claims done, but the release does not exist/,
    )
    assert.equal(mockState.loggerCalls[1]?.level, 'error')
    assert.match(
      mockState.loggerCalls[1]?.message ?? '',
      /@scope\/pkg@3\.0\.0 is PUBLIC on npm, but its v3\.0\.0 tag \+ GitHub release are missing/,
    )
  })

  it('registers entrypoint with runMain when isMainModule is true', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-rrmos-entrypoint-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    mockState.setRepoRoot?.(dir)
    process.argv = ['node', 'script.mts', '--quiet']

    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    await mockState.runMainCalls[0]?.fn()
    assert.equal(process.exitCode, savedExitCode)
  })
})
