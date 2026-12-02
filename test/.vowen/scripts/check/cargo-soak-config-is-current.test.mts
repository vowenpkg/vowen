import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { SOAK_DAYS } from '../../../../.vowen/scripts/constants/soak.mts'

const TARGET_SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/cargo-soak-config-is-current.mts',
    import.meta.url,
  ),
)
const TARGET_SCRIPT_URL = pathToFileURL(TARGET_SCRIPT_PATH).href

interface GitSyncReturn {
  status: number | null
  stdout: string | null
}

interface MockState {
  debugs: Array<{ namespace: string; args: unknown[] }>
  fails: string[]
  gitSyncHandler: (
    args: readonly string[],
    options?: { cwd?: string },
  ) => GitSyncReturn
  ownCargoManifests: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  syncRepoRoot?: (next: string) => void
}

const MOCK_KEY = Symbol.for('vowen.test.cargoSoakConfigMocks')
const mockState: MockState = {
  debugs: [],
  fails: [],
  gitSyncHandler: () => ({ status: 0, stdout: '' }),
  ownCargoManifests: [],
  repoRoot: os.tmpdir(),
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cargo-soak-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.cargoSoakConfigMocks')
          export let REPO_ROOT = globalThis[key].repoRoot
          globalThis[key].syncRepoRoot = next => {
            REPO_ROOT = next
          }
        `,
      }
    }
    if (url === 'mock:cargo-soak-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.cargoSoakConfigMocks')
          export function gitSync(args, options) {
            return globalThis[key].gitSyncHandler(args, options)
          }
        `,
      }
    }
    if (url === 'mock:cargo-soak-update') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.cargoSoakConfigMocks')
          export function findOwnCargoManifests() {
            return globalThis[key].ownCargoManifests
          }
        `,
      }
    }
    if (url === 'mock:cargo-soak-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.cargoSoakConfigMocks')
          export function getScriptLogger() {
            return {
              fail: message => globalThis[key].fails.push(message),
            }
          }
        `,
      }
    }
    if (url === 'mock:cargo-soak-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.cargoSoakConfigMocks')
          export function debugNs(namespace, ...args) {
            globalThis[key].debugs.push({ namespace, args })
          }
        `,
      }
    }
    if (url === 'mock:cargo-soak-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:cargo-soak-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.cargoSoakConfigMocks')
          export function runMain(fn, meta) {
            globalThis[key].runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_SCRIPT_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:cargo-soak-paths' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:cargo-soak-git' }
      }
      if (specifier === '../update/cargo.mts') {
        return { shortCircuit: true, url: 'mock:cargo-soak-update' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:cargo-soak-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:cargo-soak-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:cargo-soak-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:cargo-soak-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  extractGlobalMinPublishAge,
  extractIncompatiblePublishAgeDeny,
  findCargoSoakConfigIssues,
  hasTrackedCargoLock,
  main,
} =
  await import('../../../../.vowen/scripts/check/cargo-soak-config-is-current.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function setupIsolatedRepo(
  t: { after: (fn: () => void) => void },
  options: {
    argv?: string[]
    configToml?: string
    gitSyncHandler?: MockState['gitSyncHandler']
    ownCargoManifests?: string[]
  } = {},
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cargo-soak-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  if (options.configToml !== undefined) {
    const cargoDir = path.join(dir, '.cargo')
    mkdirSync(cargoDir, { recursive: true })
    writeFileSync(
      path.join(cargoDir, 'config.toml'),
      options.configToml,
      'utf8',
    )
  }

  const prevRoot = mockState.repoRoot
  const prevGit = mockState.gitSyncHandler
  const prevManifests = mockState.ownCargoManifests
  const prevArgv = process.argv
  const prevExitCode = process.exitCode

  mockState.repoRoot = dir
  mockState.syncRepoRoot?.(dir)
  mockState.gitSyncHandler =
    options.gitSyncHandler ?? (() => ({ status: 0, stdout: '' }))
  mockState.ownCargoManifests = options.ownCargoManifests ?? []
  mockState.debugs.length = 0
  mockState.fails.length = 0
  process.argv = ['node', TARGET_SCRIPT_PATH, ...(options.argv ?? [])]
  process.exitCode = undefined

  t.after(() => {
    mockState.repoRoot = prevRoot
    mockState.syncRepoRoot?.(prevRoot)
    mockState.gitSyncHandler = prevGit
    mockState.ownCargoManifests = prevManifests
    process.argv = prevArgv
    process.exitCode = prevExitCode
  })

  return dir
}

describe('cargo-soak-config-is-current', () => {
  it('registers entrypoint with runMain when invoked as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]!.meta.json, 'result')
  })

  it('extracts global-min-publish-age and incompatible-publish-age from TOML', () => {
    assert.equal(
      extractGlobalMinPublishAge(
        '[registry]\nglobal-min-publish-age = "7 days"\n',
      ),
      7,
    )
    assert.equal(
      extractGlobalMinPublishAge(
        '[registry]\nglobal-min-publish-age = "14days"\n',
      ),
      14,
    )
    assert.equal(extractGlobalMinPublishAge('[registry]\n'), undefined)

    assert.equal(
      extractIncompatiblePublishAgeDeny(
        '[resolver]\nincompatible-publish-age = "deny"\n',
      ),
      true,
    )
    assert.equal(
      extractIncompatiblePublishAgeDeny(
        '[resolver]\nincompatible-publish-age = "warn"\n',
      ),
      false,
    )
    assert.equal(extractIncompatiblePublishAgeDeny('[resolver]\n'), undefined)
  })

  it('evaluates cargo soak config issues across present, missing, and drifted states', () => {
    assert.deepEqual(
      findCargoSoakConfigIssues({
        configPresent: false,
        globalMinPublishAgeDays: undefined,
        hasOwnCargoToml: false,
        hasTrackedLock: false,
        incompatiblePublishAgeDeny: undefined,
        soakDays: 7,
      }),
      [],
    )

    const missingConfig = findCargoSoakConfigIssues({
      configPresent: false,
      globalMinPublishAgeDays: undefined,
      hasOwnCargoToml: true,
      hasTrackedLock: false,
      incompatiblePublishAgeDeny: undefined,
      soakDays: 7,
    })
    assert.equal(missingConfig.length, 1)
    assert.match(missingConfig[0]!, /\.cargo\/config\.toml is missing/)

    const missingFields = findCargoSoakConfigIssues({
      configPresent: true,
      globalMinPublishAgeDays: undefined,
      hasOwnCargoToml: true,
      hasTrackedLock: false,
      incompatiblePublishAgeDeny: undefined,
      soakDays: 7,
    })
    assert.equal(missingFields.length, 3)
    assert.match(missingFields[0]!, /\(missing\), wanted 7/)
    assert.match(missingFields[1]!, /\(missing\), wanted "deny"/)
    assert.match(missingFields[2]!, /no Cargo\.lock is tracked by git/)

    const driftedFields = findCargoSoakConfigIssues({
      configPresent: true,
      globalMinPublishAgeDays: 3,
      hasOwnCargoToml: false,
      hasTrackedLock: false,
      incompatiblePublishAgeDeny: false,
      soakDays: 7,
    })
    assert.equal(driftedFields.length, 2)
    assert.match(driftedFields[0]!, /is 3, wanted 7/)
    assert.match(driftedFields[1]!, /is false, wanted "deny"/)

    assert.deepEqual(
      findCargoSoakConfigIssues({
        configPresent: true,
        globalMinPublishAgeDays: 7,
        hasOwnCargoToml: true,
        hasTrackedLock: true,
        incompatiblePublishAgeDeny: true,
        soakDays: 7,
      }),
      [],
    )
  })

  it('checks tracked Cargo.lock via git ls-files', t => {
    setupIsolatedRepo(t, {
      gitSyncHandler: () => ({ status: 1, stdout: 'Cargo.lock\n' }),
    })
    assert.equal(hasTrackedCargoLock(mockState.repoRoot), false)

    setupIsolatedRepo(t, {
      gitSyncHandler: () => ({ status: 0, stdout: null }),
    })
    assert.equal(hasTrackedCargoLock(mockState.repoRoot), false)

    setupIsolatedRepo(t, {
      gitSyncHandler: () => ({ status: 0, stdout: '   \n' }),
    })
    assert.equal(hasTrackedCargoLock(mockState.repoRoot), false)

    setupIsolatedRepo(t, {
      gitSyncHandler: (args, options) => {
        assert.deepEqual(args, ['ls-files', '--', '*Cargo.lock'])
        assert.equal(options?.cwd, mockState.repoRoot)
        return { status: 0, stdout: 'Cargo.lock\n' }
      },
    })
    assert.equal(hasTrackedCargoLock(mockState.repoRoot), true)
  })

  it('main passes when config and lock are current for an own Cargo.toml repo', t => {
    setupIsolatedRepo(t, {
      configToml: [
        '[registry]',
        `global-min-publish-age = "${SOAK_DAYS} days"`,
        '[resolver]',
        'incompatible-publish-age = "deny"',
      ].join('\n'),
      gitSyncHandler: () => ({ status: 0, stdout: 'Cargo.lock\n' }),
      ownCargoManifests: ['Cargo.toml'],
    })

    mockState.runMainCalls[0]!.fn()

    assert.equal(mockState.fails.length, 0)
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.debugs.length, 1)
    assert.match(
      String(mockState.debugs[0]!.args[0]),
      /cargo soak config \+ lock are current/,
    )
  })

  it('main passes without lock when no own Cargo.toml exists and respects --quiet', t => {
    setupIsolatedRepo(t, {
      configToml: '',
      ownCargoManifests: [],
    })
    main()
    assert.equal(mockState.fails.length, 1)

    setupIsolatedRepo(t, {
      ownCargoManifests: [],
    })
    main()
    assert.equal(mockState.fails.length, 0)
    assert.equal(mockState.debugs.length, 1)
    assert.match(
      String(mockState.debugs[0]!.args[0]),
      /no own Cargo\.toml, so no lock is required/,
    )

    setupIsolatedRepo(t, {
      argv: ['--quiet'],
      ownCargoManifests: [],
    })
    main()
    assert.equal(mockState.fails.length, 0)
    assert.equal(mockState.debugs.length, 0)
  })

  it('main fails with exit code 1 when cargo soak posture drifts', t => {
    setupIsolatedRepo(t, {
      ownCargoManifests: ['Cargo.toml'],
    })

    main()

    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0]!, /the cargo soak posture drifted/)
    assert.equal(mockState.debugs.length, 0)
  })
})
