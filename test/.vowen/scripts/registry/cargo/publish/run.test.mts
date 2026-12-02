import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import type { CargoPackage } from '../../../../../../.vowen/scripts/registry/cargo/shared.mts'
import type { BumpResult } from '../../../../../../.vowen/scripts/registry/release-branch.mts'

interface RunMockState {
  alreadyPublished: boolean
  assertGhAuthCalls: Array<{
    appGrantVerified: boolean
    flow: string
    requiredScopes: string[]
  }>
  bumpResult: BumpResult
  currentHeadShaValue: string
  ensureTagCalls: Array<{
    options: { commit?: string | undefined }
    pkg: { version: string }
  }>
  ensureTagResult: boolean
  envValues: Record<string, string | undefined>
  failMessages: string[]
  finalizeCalls: Array<{ packageName?: string | undefined }>
  headShaCalls: number
  isMain: boolean
  packages: CargoPackage[]
  promoteCalls: Array<{ releaseBranch: unknown; sha: string }>
  runBumpCalls: Array<{
    nightlyVersion?: string | undefined
    packageName?: string | undefined
    releaseAs?: string | undefined
  }>
  runBumpShouldThrow: boolean
  runDirectCalls: Array<{
    deferFinalization: boolean
    dryRun: boolean
    packageName?: string | undefined
  }>
  runDirectShouldThrow: boolean
  runMainCalls: Array<{ fn: () => unknown; meta: unknown }>
  scriptArgs: string[]
  selectedPackage: CargoPackage
  stdoutWrites: string[]
  tagCommitSha: string | undefined
  warnMessages: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.cargoPublishRunMocks')

function defaultBumpResult(): BumpResult {
  return {
    releaseBranch: {
      branch: 'cargo-publish-v1.2.3',
      env: {
        mainBranch: 'main',
        releaseToken: 'rel-tok',
        repo: 'example-org/vowen',
        token: 'pr-tok',
      },
      version: '1.2.3',
    },
    sha: 'deadbeef'.repeat(5),
  }
}

const mockState: RunMockState = {
  alreadyPublished: false,
  assertGhAuthCalls: [],
  bumpResult: defaultBumpResult(),
  currentHeadShaValue: 'cafebabe'.repeat(5),
  ensureTagCalls: [],
  ensureTagResult: true,
  envValues: {},
  failMessages: [],
  finalizeCalls: [],
  headShaCalls: 0,
  isMain: true,
  packages: [
    {
      manifestPath: '/mock-repo/Cargo.toml',
      name: 'demo-crate',
      version: '1.2.3',
    },
  ],
  promoteCalls: [],
  runBumpCalls: [],
  runBumpShouldThrow: false,
  runDirectCalls: [],
  runDirectShouldThrow: false,
  runMainCalls: [],
  scriptArgs: [],
  selectedPackage: {
    manifestPath: '/mock-repo/Cargo.toml',
    name: 'demo-crate',
    version: '1.2.3',
  },
  stdoutWrites: [],
  tagCommitSha: undefined,
  warnMessages: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const MOCK_MODULES = new Map<string, string>([
  [
    'mock:cargo-run-script-output',
    `
      const s = globalThis[Symbol.for('vowen.test.cargoPublishRunMocks')]
      export function getScriptArgs() { return s.scriptArgs }
      export function writeScriptStdout(text) { s.stdoutWrites.push(text); return true }
    `,
  ],
  [
    'mock:cargo-run-finalize',
    `
      const s = globalThis[Symbol.for('vowen.test.cargoPublishRunMocks')]
      export async function runFinalize(opts) { s.finalizeCalls.push(opts) }
    `,
  ],
  [
    'mock:cargo-run-gh-auth',
    `
      const s = globalThis[Symbol.for('vowen.test.cargoPublishRunMocks')]
      export function assertGhAuth(opts) { s.assertGhAuthCalls.push(opts) }
    `,
  ],
  [
    'mock:cargo-run-bump',
    `
      const s = globalThis[Symbol.for('vowen.test.cargoPublishRunMocks')]
      export function replaceCargoVersion() { return 'replaced' }
      export async function runBump(opts) {
        s.runBumpCalls.push(opts)
        if (s.runBumpShouldThrow) throw new Error('bump failed')
        return s.bumpResult
      }
    `,
  ],
  [
    'mock:cargo-run-registry',
    `
      const s = globalThis[Symbol.for('vowen.test.cargoPublishRunMocks')]
      export async function crateNameStatus() { return 'available' }
      export async function fetchPublishedVersion() { return '1.0.0' }
      export async function isAlreadyPublished() { return s.alreadyPublished }
    `,
  ],
  [
    'mock:cargo-run-shared-cargo',
    `
      const s = globalThis[Symbol.for('vowen.test.cargoPublishRunMocks')]
      export function cratePath(name, version) { return '/mock-repo/target/package/' + name + '-' + version + '.crate' }
      export function crateSha256() { return '0'.repeat(64) }
      export async function readPublishableCargoPackages() { return s.packages }
      export async function readCargoPackage(name) {
        if (name) {
          const found = s.packages.find(p => p.name === name)
          if (found) return found
        }
        return s.selectedPackage
      }
    `,
  ],
  [
    'mock:cargo-run-crate',
    `
      const s = globalThis[Symbol.for('vowen.test.cargoPublishRunMocks')]
      export async function currentHeadSha() { s.headShaCalls += 1; return s.currentHeadShaValue }
      export async function packCrate() { return undefined }
      export async function packCrateAssets() { return [] }
      export async function runDirect(opts) {
        s.runDirectCalls.push(opts)
        if (s.runDirectShouldThrow) throw new Error('upload failed')
      }
    `,
  ],
  [
    'mock:cargo-run-release-branch',
    `
      const s = globalThis[Symbol.for('vowen.test.cargoPublishRunMocks')]
      export async function promoteReleaseBranch(releaseBranch, sha) {
        s.promoteCalls.push({ releaseBranch, sha })
      }
    `,
  ],
  [
    'mock:cargo-run-reconcile',
    `
      const s = globalThis[Symbol.for('vowen.test.cargoPublishRunMocks')]
      export async function ensureTag(pkg, options) {
        s.ensureTagCalls.push({ pkg, options })
        return s.ensureTagResult
      }
      export async function ensureTagAndRelease() { return true }
    `,
  ],
  [
    'mock:cargo-run-pin-readme',
    `
      const s = globalThis[Symbol.for('vowen.test.cargoPublishRunMocks')]
      export async function resolveTagCommitSha() { return s.tagCommitSha }
    `,
  ],
  [
    'mock:cargo-run-github-reconcile',
    `
      export function extractChangelogSection() { return '' }
    `,
  ],
  [
    'mock:cargo-run-shared',
    `
      const s = globalThis[Symbol.for('vowen.test.cargoPublishRunMocks')]
      export const rootPath = '/mock-repo'
      export const logger = {
        fail: msg => s.failMessages.push(msg),
        warn: msg => s.warnMessages.push(msg),
      }
    `,
  ],
  [
    'mock:cargo-run-is-main',
    `
      const s = globalThis[Symbol.for('vowen.test.cargoPublishRunMocks')]
      export function isMainModule() { return s.isMain }
    `,
  ],
  [
    'mock:cargo-run-main',
    `
      const s = globalThis[Symbol.for('vowen.test.cargoPublishRunMocks')]
      export function runMain(fn, meta) {
        s.runMainCalls.push({ fn, meta })
      }
    `,
  ],
  [
    'mock:cargo-run-env',
    `
      const s = globalThis[Symbol.for('vowen.test.cargoPublishRunMocks')]
      export function getEnvValue(name) { return s.envValues[name] }
    `,
  ],
])

const SPECIFIER_MAP = new Map<string, string>([
  ['../../../process/script-output.mts', 'mock:cargo-run-script-output'],
  ['../finalize.mts', 'mock:cargo-run-finalize'],
  ['../../gh-auth.mts', 'mock:cargo-run-gh-auth'],
  ['../bump.mts', 'mock:cargo-run-bump'],
  ['../registry.mts', 'mock:cargo-run-registry'],
  ['../shared.mts', 'mock:cargo-run-shared-cargo'],
  ['../crate.mts', 'mock:cargo-run-crate'],
  ['../../release-branch.mts', 'mock:cargo-run-release-branch'],
  ['../../../release/pipeline/reconcile/run.mts', 'mock:cargo-run-reconcile'],
  ['../../pin-readme.mts', 'mock:cargo-run-pin-readme'],
  ['../../../release/github/reconcile.mts', 'mock:cargo-run-github-reconcile'],
  ['../../shared.mts', 'mock:cargo-run-shared'],
  ['../../../process/is-main-module.mts', 'mock:cargo-run-is-main'],
  ['../../../process/main/run.mts', 'mock:cargo-run-main'],
  ['../../../env/rewire.mts', 'mock:cargo-run-env'],
])

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = MOCK_MODULES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.includes(
        '/.vowen/scripts/registry/cargo/publish/run.mts',
      )
    ) {
      const target = SPECIFIER_MAP.get(specifier)
      if (target) {
        return { shortCircuit: true, url: target }
      }
    }
    return nextResolve(specifier, context)
  },
})

const runModule =
  await import('../../../../../../.vowen/scripts/registry/cargo/publish/run.mts')

const initialRunMainCalls = [...mockState.runMainCalls]

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  process.exitCode = undefined
  mockState.alreadyPublished = false
  mockState.assertGhAuthCalls.length = 0
  mockState.bumpResult = defaultBumpResult()
  mockState.currentHeadShaValue = 'cafebabe'.repeat(5)
  mockState.ensureTagCalls.length = 0
  mockState.ensureTagResult = true
  mockState.envValues = {}
  mockState.failMessages.length = 0
  mockState.finalizeCalls.length = 0
  mockState.headShaCalls = 0
  mockState.isMain = false
  mockState.packages = [
    {
      manifestPath: '/mock-repo/Cargo.toml',
      name: 'demo-crate',
      version: '1.2.3',
    },
  ]
  mockState.promoteCalls.length = 0
  mockState.runBumpCalls.length = 0
  mockState.runBumpShouldThrow = false
  mockState.runDirectCalls.length = 0
  mockState.runDirectShouldThrow = false
  mockState.runMainCalls.length = 0
  mockState.scriptArgs = []
  mockState.selectedPackage = {
    manifestPath: '/mock-repo/Cargo.toml',
    name: 'demo-crate',
    version: '1.2.3',
  }
  mockState.stdoutWrites.length = 0
  mockState.tagCommitSha = undefined
  mockState.warnMessages.length = 0
}

test('run.mts re-exports expected cargo helpers', () => {
  for (const name of [
    'crateNameStatus',
    'cratePath',
    'crateSha256',
    'ensureTagAndRelease',
    'extractChangelogSection',
    'fetchPublishedVersion',
    'isAlreadyPublished',
    'packCrate',
    'packCrateAssets',
    'readCargoPackage',
    'readPublishableCargoPackages',
    'replaceCargoVersion',
  ] as const) {
    assert.equal(typeof runModule[name], 'function')
  }
})

test('--list-packages prints publishable packages as TSV and skips gh auth', async () => {
  resetMocks()
  mockState.scriptArgs = ['--list-packages']
  mockState.packages = [
    { manifestPath: '/a/Cargo.toml', name: 'crate-a', version: '0.1.0' },
    { manifestPath: '/b/Cargo.toml', name: 'crate-b', version: '0.2.0' },
  ]
  await runModule.main()
  assert.deepEqual(mockState.stdoutWrites, ['crate-a\t0.1.0\ncrate-b\t0.2.0\n'])
  assert.equal(mockState.assertGhAuthCalls.length, 0)
})

test('flag validation rejects conflicting mode and option combinations', async () => {
  resetMocks()
  mockState.scriptArgs = ['--direct', '--finalize']
  await runModule.main()
  assert.equal(process.exitCode, 1)
  assert.match(mockState.failMessages[0]!, /only one of --direct or --finalize/)

  for (const args of [
    ['--finalize', '--bump'],
    ['--finalize', '--dry-run'],
    ['--finalize', '--defer-finalization'],
    ['--defer-finalization', '--dry-run'],
  ]) {
    resetMocks()
    mockState.scriptArgs = args
    await runModule.main()
    assert.equal(process.exitCode, 1)
    assert.match(mockState.failMessages[0]!, /cannot be combined/)
    assert.equal(mockState.assertGhAuthCalls.length, 0)
  }
  process.exitCode = undefined
})

test('resolveCargoNightlyVersion rejects missing --bump or present --release-as', async () => {
  resetMocks()
  mockState.scriptArgs = ['--nightly-version', '1.2.4-nightly.20261129.1']
  await assert.rejects(
    () => runModule.main(),
    /Cargo nightly requires --bump and no --release-as/,
  )

  resetMocks()
  mockState.scriptArgs = [
    '--bump',
    '--release-as',
    'minor',
    '--nightly-version',
    '1.2.4-nightly.20261129.1',
  ]
  await assert.rejects(
    () => runModule.main(),
    /Cargo nightly requires --bump and no --release-as/,
  )
})

test('--finalize dispatches to runFinalize with optional --package', async () => {
  resetMocks()
  mockState.envValues = { GH_APP_GRANT_VERIFIED: 'true' }
  mockState.scriptArgs = ['--finalize', '--package', 'demo-crate']
  await runModule.main()
  assert.deepEqual(mockState.assertGhAuthCalls, [
    {
      appGrantVerified: true,
      flow: 'publish:cargo',
      requiredScopes: [],
    },
  ])
  assert.deepEqual(mockState.finalizeCalls, [{ packageName: 'demo-crate' }])
  assert.equal(mockState.runDirectCalls.length, 0)
})

test('direct dry-run skips bump, tag creation, and forwards dryRun to runDirect', async () => {
  resetMocks()
  mockState.scriptArgs = ['--direct', '--dry-run', '--bump']
  await runModule.main()
  assert.deepEqual(mockState.assertGhAuthCalls, [
    {
      appGrantVerified: false,
      flow: 'publish:cargo',
      requiredScopes: [],
    },
  ])
  assert.equal(mockState.runBumpCalls.length, 0)
  assert.equal(mockState.promoteCalls.length, 0)
  assert.equal(mockState.headShaCalls, 0)
  assert.equal(mockState.ensureTagCalls.length, 0)
  assert.deepEqual(mockState.runDirectCalls, [
    { deferFinalization: false, dryRun: true, packageName: undefined },
  ])
})

test('burned tag check throws if tagged locally/remotely and absent from crates.io', async () => {
  resetMocks()
  mockState.tagCommitSha = '1'.repeat(40)
  mockState.alreadyPublished = false
  await assert.rejects(
    () => runModule.main(),
    /already tagged but absent from crates\.io/,
  )
  assert.equal(mockState.runDirectCalls.length, 0)
  assert.equal(mockState.warnMessages.length, 0)

  // When already published, existing tag is allowed to proceed
  resetMocks()
  mockState.tagCommitSha = '1'.repeat(40)
  mockState.alreadyPublished = true
  await runModule.main()
  assert.equal(mockState.runDirectCalls.length, 1)
})

test('--bump runs bump, promotes release branch, tags HEAD, and runs direct publish', async () => {
  resetMocks()
  mockState.scriptArgs = [
    '--bump',
    '--nightly-version',
    '1.2.4-nightly.20261129.1',
    '--package',
    'demo-crate',
    '--defer-finalization',
  ]
  await runModule.main()
  assert.deepEqual(mockState.runBumpCalls, [
    {
      nightlyVersion: '1.2.4-nightly.20261129.1',
      packageName: 'demo-crate',
      releaseAs: undefined,
    },
  ])
  assert.deepEqual(mockState.promoteCalls, [
    {
      releaseBranch: mockState.bumpResult.releaseBranch,
      sha: mockState.bumpResult.sha,
    },
  ])
  assert.deepEqual(mockState.ensureTagCalls, [
    {
      options: { commit: mockState.currentHeadShaValue },
      pkg: { version: '1.2.3' },
    },
  ])
  assert.deepEqual(mockState.runDirectCalls, [
    {
      deferFinalization: true,
      dryRun: false,
      packageName: 'demo-crate',
    },
  ])
})

test('ensureTag failure throws and --bump failure logs reserved-version warning before rethrowing', async () => {
  resetMocks()
  mockState.ensureTagResult = false
  await assert.rejects(
    () => runModule.main(),
    /Could not create or verify Cargo release tag/,
  )
  assert.equal(mockState.warnMessages.length, 0)

  resetMocks()
  mockState.scriptArgs = ['--bump', '--release-as', 'patch']
  mockState.runDirectShouldThrow = true
  await assert.rejects(() => runModule.main(), /upload failed/)
  assert.deepEqual(mockState.runBumpCalls, [
    {
      nightlyVersion: undefined,
      packageName: undefined,
      releaseAs: 'patch',
    },
  ])
  assert.equal(mockState.warnMessages.length, 1)
  assert.match(
    mockState.warnMessages[0]!,
    /the tagged version remains reserved/,
  )
})

test('main guard invokes runMain when isMainModule returns true', async () => {
  resetMocks()
  mockState.scriptArgs = ['--list-packages']
  assert.equal(initialRunMainCalls.length, 1)
  const { fn, meta } = initialRunMainCalls[0]!
  assert.equal((meta as { json?: string }).json, 'result')
  await fn()
  assert.deepEqual(mockState.stdoutWrites, ['demo-crate\t1.2.3\n'])
})

test('CLI entrypoint responds to --describe in isolated child process via --import hook', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cargo-run-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `
      import { registerHooks } from 'node:module'
      registerHooks({
        load(url, context, nextLoad) {
          if (url === 'mock:cli-child-shared') {
            return {
              format: 'module',
              shortCircuit: true,
              source: \`
                export function cratePath() { return '' }
                export function crateSha256() { return '' }
                export async function readCargoPackage() {
                  return { manifestPath: '/tmp/Cargo.toml', name: 'cli-crate', version: '0.1.0' }
                }
                export async function readPublishableCargoPackages() {
                  return [{ manifestPath: '/tmp/Cargo.toml', name: 'cli-crate', version: '0.1.0' }]
                }
              \`,
            }
          }
          return nextLoad(url, context)
        },
        resolve(specifier, context, nextResolve) {
          if (
            context.parentURL?.endsWith('/.vowen/scripts/registry/cargo/publish/run.mts') &&
            specifier === '../shared.mts'
          ) {
            return { shortCircuit: true, url: 'mock:cli-child-shared' }
          }
          return nextResolve(specifier, context)
        },
      })
    `,
  )

  const scriptPath = path.resolve(
    process.cwd(),
    '.vowen/scripts/registry/cargo/publish/run.mts',
  )
  const result = spawnSync(
    process.execPath,
    ['--import', preloadPath, scriptPath, '--list-packages'],
    { encoding: 'utf8' },
  )
  assert.equal(result.status, 0)
  assert.equal(result.stdout, 'cli-crate\t0.1.0\n')
})
