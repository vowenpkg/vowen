import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { NpmPublishRetryError } from '../../../../../.vowen/scripts/npm/publish/retry.mts'
import type { NpmPublishContext } from '../../../../../.vowen/scripts/registry/npm/publish-context.mts'
import type { VersionTrustInfo } from '../../../../../.vowen/scripts/registry/npm/registry.mts'
import type { StageListEntry } from '../../../../../.vowen/scripts/registry/npm/shared.mts'
import type { NpmStageCommand } from '../../../../../.vowen/scripts/registry/npm/stage-command.mts'
import type {
  NpmWorkspaceLayout,
  WorkspacePackage,
} from '../../../../../.vowen/scripts/registry/npm/workspace.mts'
import { logger } from '../../../../../.vowen/scripts/registry/shared.mts'
import type { ReleaseIdentity } from '../../../../../.vowen/scripts/release/record/model.mts'

interface DefaultMockState {
  authorizeCalls: Array<{
    identity: ReleaseIdentity
    integrity: string
    stageId: string
  }>
  authorizeImpl: (
    identity: ReleaseIdentity,
    stageId: string,
    integrity: string,
  ) => Promise<void>
  checkboxImpl: (options: {
    choices: Array<{ checked?: boolean; name: string; value: string }>
    message: string
  }) => Promise<string[] | undefined>
  downloadCalls: string[]
  downloadImpl: (entry: StageListEntry) => Promise<Buffer>
  ensureIdentityImpl: (
    pkgName: string,
    options?: { publishContext?: NpmPublishContext | undefined },
  ) => Promise<boolean>
  fetchVersionTrustImpl: (
    pkgName: string,
  ) => Promise<Record<string, VersionTrustInfo>>
  isPublishedImpl: (pkgName: string, version: string) => Promise<boolean>
  layoutImpl: (root: string) => NpmWorkspaceLayout
  listStagedImpl: () => Promise<StageListEntry[]>
  nativeCalls: Array<{
    args: readonly string[]
    commandPath: string
    cwd: string
    publishContext?: NpmPublishContext | undefined
  }>
  nativeImpl: (
    commandPath: string,
    args: readonly string[],
    cwd: string,
    options?: { publishContext?: NpmPublishContext | undefined },
  ) => Promise<{ code: number; output: string }>
  readPkgImpl: () => { name: string; version: string }
  resolveStageCommandImpl: () => NpmStageCommand
  scratchCwd: string
  sourceShaImpl: (version: string) => Promise<string>
  verifyEntryImpl: (
    entry: StageListEntry,
    options?: { downloadStagedTarball?: unknown },
  ) => Promise<boolean>
  verifyPlatformEntryImpl: (
    entry: StageListEntry,
    member: WorkspacePackage,
    options?: { downloadStagedTarball?: unknown },
  ) => Promise<boolean>
}

const MOCK_KEY = Symbol.for('vowen.test.registryNpmApproveMocks')

function makeSingleLayout(
  rootDir: string,
  name = '@vowen/example',
  version = '1.2.3',
): NpmWorkspaceLayout {
  const manifestPath = path.join(rootDir, 'package.json')
  return {
    kind: 'single',
    main: undefined,
    packages: [],
    repository: undefined,
    rootPath: rootDir,
    subject: {
      dir: rootDir,
      manifestPath,
      name,
      version,
    },
    versionSource: {
      name,
      relManifestPath: 'package.json',
      version,
    },
  }
}

function makeWorkspacePackage(
  rootDir: string,
  name: string,
  options: {
    manifest?: WorkspacePackage['manifest']
    platform?: boolean
    platformOwner?: string
    relDir?: string
    version?: string
  } = {},
): WorkspacePackage {
  const relDir = options.relDir ?? `packages/${name.replace(/^@[^/]+\//u, '')}`
  const dir = path.join(rootDir, relDir)
  const version = options.version ?? '1.2.3'
  return {
    dir,
    generatorPath: undefined,
    manifest: options.manifest ?? { name, version },
    manifestPath: path.join(dir, 'package.json'),
    name,
    platform: options.platform ?? false,
    platformOwner: options.platformOwner,
    relDir,
    relManifestPath: `${relDir}/package.json`,
    version,
  }
}

function makeMultiLayout(
  rootDir: string,
  packages: WorkspacePackage[],
  main = packages[0]!,
): NpmWorkspaceLayout {
  return {
    kind: 'multi',
    main,
    packages,
    repository: undefined,
    rootPath: rootDir,
    subject: undefined,
    versionSource: {
      name: main.name,
      relManifestPath: main.relManifestPath,
      version: main.version,
    },
  }
}

const mockState: DefaultMockState = {
  authorizeCalls: [],
  authorizeImpl: async () => {},
  checkboxImpl: async ({ choices }) => choices.map(c => c.value),
  downloadCalls: [],
  downloadImpl: async () => Buffer.from('tarball'),
  ensureIdentityImpl: async () => true,
  fetchVersionTrustImpl: async () => ({}),
  isPublishedImpl: async () => false,
  layoutImpl: rootDir => makeSingleLayout(rootDir),
  listStagedImpl: async () => [],
  nativeCalls: [],
  nativeImpl: async () => ({ code: 0, output: '' }),
  readPkgImpl: () => ({ name: '@vowen/example', version: '1.2.3' }),
  resolveStageCommandImpl: () => ({
    argsPrefix: [],
    command: 'npm',
    env: {},
  }),
  scratchCwd: os.tmpdir(),
  sourceShaImpl: async () => 'a'.repeat(40),
  verifyEntryImpl: async () => true,
  verifyPlatformEntryImpl: async () => true,
}

;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const resolveUrl = (relativePath: string) =>
  pathToFileURL(fileURLToPath(new URL(relativePath, import.meta.url))).href

const APPROVE_URL = resolveUrl(
  '../../../../../.vowen/scripts/registry/npm/approve.mts',
)
const VOWEN_HELPERS_URL = resolveUrl(
  '../../../../../.vowen/scripts/registry/npm/vowen-helpers.mts',
)
const REGISTRY_URL = resolveUrl(
  '../../../../../.vowen/scripts/registry/npm/registry.mts',
)
const NPM_SHARED_URL = resolveUrl(
  '../../../../../.vowen/scripts/registry/npm/shared.mts',
)
const AUTH_IDENTITY_URL = resolveUrl(
  '../../../../../.vowen/scripts/registry/npm/auth-identity.mts',
)
const TRUST_URL = resolveUrl(
  '../../../../../.vowen/scripts/registry/npm/settings/trust.mts',
)
const STAGE_COMMAND_URL = resolveUrl(
  '../../../../../.vowen/scripts/registry/npm/stage-command.mts',
)
const STAGED_URL = resolveUrl(
  '../../../../../.vowen/scripts/registry/npm/staged.mts',
)
const STAGED_WORKSPACE_URL = resolveUrl(
  '../../../../../.vowen/scripts/registry/npm/staged-workspace.mts',
)
const WORKSPACE_URL = resolveUrl(
  '../../../../../.vowen/scripts/registry/npm/workspace.mts',
)
const RELEASE_RECORD_NPM_URL = resolveUrl(
  '../../../../../.vowen/scripts/release/record/npm.mts',
)

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:approve-vowen-helpers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryNpmApproveMocks')]
          export async function checkbox(options) {
            return state.checkboxImpl(options)
          }
        `,
      }
    }
    if (url === 'mock:approve-registry') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryNpmApproveMocks')]
          export async function fetchVersionTrustInfo(pkgName) {
            return state.fetchVersionTrustImpl(pkgName)
          }
          export async function isAlreadyPublished(pkgName, version) {
            return state.isPublishedImpl(pkgName, version)
          }
        `,
      }
    }
    if (url === 'mock:approve-npm-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryNpmApproveMocks')]
          export async function listStagedPackages() {
            return state.listStagedImpl()
          }
          export function npmScratchCwd() {
            return state.scratchCwd
          }
          export function readPackageJson() {
            return state.readPkgImpl()
          }
        `,
      }
    }
    if (url === 'mock:approve-auth-identity') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryNpmApproveMocks')]
          export async function ensureNpmIdentity(pkgName, options) {
            return state.ensureIdentityImpl(pkgName, options)
          }
        `,
      }
    }
    if (url === 'mock:approve-trust') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryNpmApproveMocks')]
          export async function runNativeNpmOperation(commandPath, args, cwd, options) {
            state.nativeCalls.push({
              commandPath,
              args,
              cwd,
              publishContext: options?.publishContext,
            })
            return state.nativeImpl(commandPath, args, cwd, options)
          }
        `,
      }
    }
    if (url === 'mock:approve-stage-command') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryNpmApproveMocks')]
          export function resolveNpmStageCommand() {
            return state.resolveStageCommandImpl()
          }
        `,
      }
    }
    if (url === 'mock:approve-staged') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryNpmApproveMocks')]
          export async function defaultDownloadStagedTarball(entry) {
            state.downloadCalls.push(entry.stageId ?? '')
            return state.downloadImpl(entry)
          }
          export async function verifyStagedEntry(entry, options) {
            return state.verifyEntryImpl(entry, options)
          }
        `,
      }
    }
    if (url === 'mock:approve-staged-workspace') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryNpmApproveMocks')]
          export async function verifyStagedPlatformEntry(entry, member, options) {
            return state.verifyPlatformEntryImpl(entry, member, options)
          }
        `,
      }
    }
    if (url === 'mock:approve-workspace') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { findWorkspacePackageByName } from ${JSON.stringify(`${WORKSPACE_URL}?real=1`)}
          const state = globalThis[Symbol.for('vowen.test.registryNpmApproveMocks')]
          export function resolveNpmWorkspaceLayout(rootDir) {
            return state.layoutImpl(rootDir)
          }
        `,
      }
    }
    if (url === 'mock:approve-release-record-npm') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryNpmApproveMocks')]
          export async function authorizeNpmReleaseApproval(identity, stageId, integrity) {
            state.authorizeCalls.push({ identity, stageId, integrity })
            return state.authorizeImpl(identity, stageId, integrity)
          }
          export async function npmReleaseSourceSha(version) {
            return state.sourceShaImpl(version)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === APPROVE_URL) {
      const resolved = nextResolve(specifier, context)
      const mockMap: Record<string, string> = {
        [VOWEN_HELPERS_URL]: 'mock:approve-vowen-helpers',
        [REGISTRY_URL]: 'mock:approve-registry',
        [NPM_SHARED_URL]: 'mock:approve-npm-shared',
        [AUTH_IDENTITY_URL]: 'mock:approve-auth-identity',
        [TRUST_URL]: 'mock:approve-trust',
        [STAGE_COMMAND_URL]: 'mock:approve-stage-command',
        [STAGED_URL]: 'mock:approve-staged',
        [STAGED_WORKSPACE_URL]: 'mock:approve-staged-workspace',
        [WORKSPACE_URL]: 'mock:approve-workspace',
        [RELEASE_RECORD_NPM_URL]: 'mock:approve-release-record-npm',
      }
      const mapped = mockMap[resolved.url]
      if (mapped) {
        return { shortCircuit: true, url: mapped }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const { buildApproveChoices, runApprove, runNpmApprove } =
  await import('../../../../../.vowen/scripts/registry/npm/approve.mts')

function resetMocks(): void {
  mockState.authorizeCalls = []
  mockState.authorizeImpl = async () => {}
  mockState.checkboxImpl = async ({ choices }) => choices.map(c => c.value)
  mockState.downloadCalls = []
  mockState.downloadImpl = async () => Buffer.from('tarball')
  mockState.ensureIdentityImpl = async () => true
  mockState.fetchVersionTrustImpl = async () => ({})
  mockState.isPublishedImpl = async () => false
  mockState.layoutImpl = rootDir => makeSingleLayout(rootDir)
  mockState.listStagedImpl = async () => []
  mockState.nativeCalls = []
  mockState.nativeImpl = async () => ({ code: 0, output: '' })
  mockState.readPkgImpl = () => ({ name: '@vowen/example', version: '1.2.3' })
  mockState.resolveStageCommandImpl = () => ({
    argsPrefix: [],
    command: 'npm',
    env: {},
  })
  mockState.scratchCwd = os.tmpdir()
  mockState.sourceShaImpl = async () => 'a'.repeat(40)
  mockState.verifyEntryImpl = async () => true
  mockState.verifyPlatformEntryImpl = async () => true
}

function captureLogger(t: test.TestContext): {
  fails: string[]
  logs: string[]
  successes: string[]
} {
  const logs: string[] = []
  const fails: string[] = []
  const successes: string[] = []
  t.mock.method(logger, 'log', (msg: unknown) => {
    logs.push(String(msg))
  })
  t.mock.method(logger, 'fail', (msg: unknown) => {
    fails.push(String(msg))
  })
  t.mock.method(logger, 'success', (msg: unknown) => {
    successes.push(String(msg))
  })
  return { fails, logs, successes }
}

function preserveExitCode(t: test.TestContext): void {
  const previous = process.exitCode
  process.exitCode = 0
  t.after(() => {
    process.exitCode = previous
  })
}

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('buildApproveChoices creates null-prototype checked choices', () => {
  const choices = buildApproveChoices([
    { name: '@vowen/a', stageId: 'stage-a', version: '1.0.0' },
    { name: '@vowen/b', stageId: 'stage-b', version: '2.0.0' },
  ])
  assert.equal(choices.length, 2)
  assert.equal(Object.getPrototypeOf(choices[0]), null)
  assert.deepEqual(
    choices.map(choice => ({
      checked: choice.checked,
      name: choice.name,
      value: choice.value,
    })),
    [
      { checked: true, name: '@vowen/a@1.0.0', value: 'stage-a' },
      { checked: true, name: '@vowen/b@2.0.0', value: 'stage-b' },
    ],
  )
})

test('runApprove sets exitCode=1 when ensureIdentity refuses', async t => {
  resetMocks()
  preserveExitCode(t)
  captureLogger(t)
  let listed = false
  await runApprove({
    dryRun: false,
    ensureIdentity: async () => false,
    listStaged: async () => {
      listed = true
      return []
    },
    resolveLayout: rootDir => makeSingleLayout(rootDir),
    yes: true,
  })
  assert.equal(process.exitCode, 1)
  assert.equal(listed, false)
})

test('runApprove exits cleanly when nothing is staged', async t => {
  resetMocks()
  preserveExitCode(t)
  const out = captureLogger(t)
  await runApprove({
    dryRun: false,
    ensureIdentity: async () => true,
    listStaged: async () => [],
    resolveLayout: rootDir => makeSingleLayout(rootDir),
    yes: true,
  })
  assert.equal(process.exitCode, 0)
  assert.deepEqual(out.logs, ['No packages currently staged.'])
})

test('runApprove validates expectedStage count, name, version, and shasum', async t => {
  resetMocks()
  preserveExitCode(t)
  const out = captureLogger(t)
  const baseStage = {
    name: '@vowen/example',
    shasum: '1234',
    stageId: 'id-1',
    version: '1.2.3',
  }

  for (const [label, staged, expectedShasum] of [
    ['missing', [], '1234'],
    ['duplicate', [baseStage, { ...baseStage }], '1234'],
    ['wrong-name', [{ ...baseStage, name: '@vowen/other' }], '1234'],
    ['wrong-version', [{ ...baseStage, version: '9.9.9' }], '1234'],
    ['wrong-shasum', [{ ...baseStage, shasum: 'deadbeef' }], '1234'],
  ] as const) {
    process.exitCode = 0
    out.fails.length = 0
    await runApprove({
      dryRun: false,
      ensureIdentity: async () => true,
      expectedStage: {
        name: '@vowen/example',
        shasum: expectedShasum,
        stageId: 'id-1',
        version: '1.2.3',
      },
      listStaged: async () => [...staged],
      resolveLayout: rootDir => makeSingleLayout(rootDir),
      yes: true,
    })
    assert.equal(process.exitCode, 1, `expected failure for ${label}`)
    assert.match(out.fails[0] ?? '', /Expected npm stage id-1/)
  }

  // Omitting shasum on expectedStage allows approval to proceed in dry-run.
  process.exitCode = 0
  out.logs.length = 0
  await runApprove({
    dryRun: true,
    ensureIdentity: async () => true,
    expectedStage: {
      name: '@vowen/example',
      stageId: 'id-1',
      version: '1.2.3',
    },
    isPublished: async () => false,
    listStaged: async () => [baseStage],
    readPkg: () => ({ name: '@vowen/example', version: '1.2.3' }),
    resolveLayout: rootDir => makeSingleLayout(rootDir),
    verifyEntry: async () => true,
    yes: true,
  })
  assert.equal(process.exitCode, 0)
  assert.ok(out.logs.includes('[dry-run] would approve:'))
})

test('runApprove filters cross-repo and already-published staged entries', async t => {
  resetMocks()
  preserveExitCode(t)
  const out = captureLogger(t)

  // All entries belong to another repo (single layout uses readPkg).
  await runApprove({
    dryRun: false,
    ensureIdentity: async () => true,
    listStaged: async () => [
      { name: '@other/pkg', stageId: 'id-other', version: '1.0.0' },
      { stageId: 'id-nameless', version: '1.0.0' },
    ],
    readPkg: () => ({ name: '@vowen/example', version: '1.2.3' }),
    resolveLayout: rootDir => makeSingleLayout(rootDir),
    yes: true,
  })
  assert.equal(process.exitCode, 0)
  assert.ok(out.logs.some(line => line.includes('Skipping @other/pkg@1.0.0')))
  assert.ok(
    out.logs.includes(
      'No staged entries for @vowen/example; nothing to approve here.',
    ),
  )

  // Local entries exist, but all are already published or missing version.
  out.logs.length = 0
  await runApprove({
    dryRun: false,
    ensureIdentity: async () => true,
    isPublished: async () => true,
    listStaged: async () => [
      { name: '@vowen/example', stageId: 'id-1', version: '1.2.3' },
      { name: '@vowen/example', stageId: 'id-2' },
    ],
    readPkg: () => ({ name: '@vowen/example', version: '1.2.3' }),
    resolveLayout: rootDir => makeSingleLayout(rootDir),
    yes: true,
  })
  assert.equal(process.exitCode, 0)
  assert.ok(
    out.logs.includes(
      'All staged entries are already published; nothing to approve.',
    ),
  )
})

test('runApprove routes multi-package platform/wasm and single-package verify gates and fails on partial/zero pass', async t => {
  resetMocks()
  preserveExitCode(t)
  const out = captureLogger(t)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-approve-verify-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      files: ['dist/addon.node'],
      name: '@vowen/native-single',
      version: '1.2.3',
    }),
  )

  // Single layout whose manifest declares a .node payload -> routes to verifyPlatformEntry.
  const singlePlatformCalls: string[] = []
  await runApprove({
    dryRun: true,
    ensureIdentity: async () => true,
    isPublished: async () => false,
    listStaged: async () => [
      {
        name: '@vowen/native-single',
        shasum: 'abc',
        stageId: 'single-1',
        version: '1.2.3',
      },
    ],
    readPkg: () => ({ name: '@vowen/native-single', version: '1.2.3' }),
    resolveLayout: () => makeSingleLayout(dir, '@vowen/native-single', '1.2.3'),
    verifyEntry: async () => {
      throw new Error('unexpected verifyEntry for machine-built single package')
    },
    verifyPlatformEntry: async (entry, member) => {
      singlePlatformCalls.push(`${entry.name}:${member.name}`)
      return false
    },
    yes: true,
  })
  assert.deepEqual(singlePlatformCalls, [
    '@vowen/native-single:@vowen/native-single',
  ])
  assert.equal(process.exitCode, 1)
  assert.ok(
    out.fails.includes(
      'No staged package passed pre-approve verification; nothing offered for approve.',
    ),
  )

  // Multi layout: platform pkg, wasm pkg, regular pkg, and partial verify failure.
  process.exitCode = 0
  out.fails.length = 0
  const pkgLoader = makeWorkspacePackage(dir, '@vowen/loader')
  const pkgPlatform = makeWorkspacePackage(dir, '@vowen/loader-darwin', {
    platform: true,
    platformOwner: '@vowen/loader',
  })
  const pkgWasm = makeWorkspacePackage(dir, '@vowen/wasm', {
    manifest: {
      files: ['bin/mod.wasm'],
      name: '@vowen/wasm',
      version: '1.2.3',
    },
  })
  const multiLayout = makeMultiLayout(
    dir,
    [pkgLoader, pkgPlatform, pkgWasm],
    pkgLoader,
  )
  const standardVerified: string[] = []
  const platformVerified: string[] = []
  await runApprove({
    dryRun: false,
    ensureIdentity: async () => true,
    isPublished: async () => false,
    listStaged: async () => [
      {
        name: '@vowen/loader',
        shasum: 's1',
        stageId: 'st-1',
        version: '1.2.3',
      },
      {
        name: '@vowen/loader-darwin',
        shasum: 's2',
        stageId: 'st-2',
        version: '1.2.3',
      },
      { name: '@vowen/wasm', shasum: 's3', stageId: 'st-3', version: '1.2.3' },
    ],
    resolveLayout: () => multiLayout,
    verifyEntry: async entry => {
      standardVerified.push(entry.name ?? '')
      return true
    },
    verifyPlatformEntry: async entry => {
      platformVerified.push(entry.name ?? '')
      return entry.name !== '@vowen/wasm'
    },
    yes: true,
  })
  assert.deepEqual(standardVerified, ['@vowen/loader'])
  assert.deepEqual(platformVerified, ['@vowen/loader-darwin', '@vowen/wasm'])
  assert.equal(process.exitCode, 1)
  assert.match(
    out.fails[0] ?? '',
    /1\/3 failed pre-approve verify; refusing the whole batch/,
  )
})

test('runApprove handles single-package multiple stage conflict and interactive empty selection', async t => {
  resetMocks()
  preserveExitCode(t)
  const out = captureLogger(t)

  // Single layout with 2 verified staged entries -> fail loud.
  await runApprove({
    dryRun: false,
    ensureIdentity: async () => true,
    isPublished: async () => false,
    listStaged: async () => [
      {
        name: '@vowen/example',
        shasum: 's1',
        stageId: 'st-1',
        version: '1.2.3',
      },
      {
        name: '@vowen/example',
        shasum: 's2',
        stageId: 'st-2',
        version: '1.2.4',
      },
    ],
    readPkg: () => ({ name: '@vowen/example', version: '1.2.3' }),
    resolveLayout: rootDir => makeSingleLayout(rootDir),
    verifyEntry: async () => true,
    yes: true,
  })
  assert.equal(process.exitCode, 1)
  assert.match(out.fails[0] ?? '', /Cannot select one approval/)

  // Interactive mode returning undefined / empty -> exits cleanly without approving.
  for (const picked of [undefined, []] as const) {
    process.exitCode = 0
    out.logs.length = 0
    let authorized = false
    await runApprove({
      authorizeRelease: async () => {
        authorized = true
      },
      checkbox: (async () =>
        picked) as unknown as typeof mockState.checkboxImpl,
      dryRun: false,
      ensureIdentity: async () => true,
      isPublished: async () => false,
      listStaged: async () => [
        {
          name: '@vowen/example',
          shasum: 's1',
          stageId: 'st-1',
          version: '1.2.3',
        },
      ],
      readPkg: () => ({ name: '@vowen/example', version: '1.2.3' }),
      resolveLayout: rootDir => makeSingleLayout(rootDir),
      verifyEntry: async () => true,
      yes: false,
    })
    assert.equal(process.exitCode, 0)
    assert.equal(authorized, false)
    assert.ok(out.logs.includes('Nothing selected; exiting.'))
  }
})

test('runApprove approves interactive/assume-yes selections, handles OTP, browser verification, and failures', async t => {
  resetMocks()
  preserveExitCode(t)
  const out = captureLogger(t)
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-approve-gate-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const pkgA = makeWorkspacePackage(dir, '@vowen/a')
  const pkgB = makeWorkspacePackage(dir, '@vowen/b')
  const multiLayout = makeMultiLayout(dir, [pkgA, pkgB], pkgA)

  // 1. Multi-package approval with OTP, interactive checkbox, and sourceBinding.
  let listCalls = 0
  const ttyCalls: Array<{ args: string[]; cmd: string; cwd: string }> = []
  const authCalls: Array<{
    stageId: string
    integrity: string
    sourceSha: string
  }> = []
  await runApprove({
    authorizeRelease: async (identity, stageId, integrity) => {
      authCalls.push({
        integrity,
        sourceSha: identity.sourceSha,
        stageId,
      })
    },
    checkbox: async ({ choices }) => choices.map(c => c.value),
    dryRun: false,
    ensureIdentity: async () => true,
    isPublished: async () => false,
    listStaged: async () => {
      listCalls += 1
      return listCalls === 1
        ? [
            {
              name: '@vowen/a',
              shasum: 'sha-a',
              stageId: 'st-a',
              version: '1.2.3',
            },
            {
              name: '@vowen/b',
              shasum: 'sha-b',
              stageId: 'st-b',
              version: '1.2.3',
            },
          ]
        : []
    },
    otp: '654321',
    resolveLayout: () => multiLayout,
    resolveStageCommand: () => ({
      argsPrefix: ['exec'],
      command: 'pnpm',
      env: {},
    }),
    runInheritTty: async (cmd, args, cwd) => {
      ttyCalls.push({ args: [...args], cmd, cwd })
      return 0
    },
    sourceBinding: { publishRunId: 42, sourceSha: 'b'.repeat(40) },
    verifyEntry: async () => true,
    yes: false,
  })
  assert.equal(process.exitCode, 0)
  assert.deepEqual(authCalls, [
    { integrity: 'sha1-sha-a', sourceSha: 'b'.repeat(40), stageId: 'st-a' },
    { integrity: 'sha1-sha-b', sourceSha: 'b'.repeat(40), stageId: 'st-b' },
  ])
  assert.deepEqual(ttyCalls, [
    {
      args: ['exec', 'stage', 'approve', 'st-a', '--otp', '654321'],
      cmd: 'pnpm',
      cwd: os.tmpdir(),
    },
    {
      args: ['exec', 'stage', 'approve', 'st-b', '--otp', '654321'],
      cmd: 'pnpm',
      cwd: os.tmpdir(),
    },
  ])
  assert.ok(out.successes.includes('Approved 2 packages'))

  // 2. Non-zero exit code recovered via browser verification (not remaining & trust matches).
  out.successes.length = 0
  let browserListCalls = 0
  await runApprove({
    authorizeRelease: async () => {},
    dryRun: false,
    ensureIdentity: async () => true,
    fetchVersionTrust: async () => ({
      '1.2.3': { integrity: 'sha512-ok', shasum: 'sha-single' },
    }),
    isPublished: async () => false,
    listStaged: async () => {
      browserListCalls += 1
      return browserListCalls === 1
        ? [
            {
              name: '@vowen/example',
              shasum: 'sha-single',
              stageId: 'st-single',
              version: '1.2.3',
            },
          ]
        : [{ name: '@other/unrelated' }]
    },
    readPkg: () => ({ name: '@vowen/example', version: '1.2.3' }),
    resolveLayout: () => makeSingleLayout(dir),
    resolveStageCommand: () => ({ argsPrefix: [], command: 'npm', env: {} }),
    runInheritTty: async () => 1,
    sourceBinding: { publishRunId: 43, sourceSha: 'c'.repeat(40) },
    verifyEntry: async () => true,
    yes: true,
  })
  assert.equal(process.exitCode, 0)
  assert.ok(
    out.successes.includes(
      'Approve st-single completed in the browser; verified @vowen/example@1.2.3 on the registry.',
    ),
  )
  assert.ok(out.successes.includes('Approved 1 package'))

  // 3. Unverified success (code=0 but still in remaining), non-zero remaining, and non-zero not remaining without trust match.
  out.fails.length = 0
  const multi3 = makeMultiLayout(
    dir,
    [pkgA, pkgB, makeWorkspacePackage(dir, '@vowen/c')],
    pkgA,
  )
  let failListCalls = 0
  await runApprove({
    authorizeRelease: async () => {},
    dryRun: false,
    ensureIdentity: async () => true,
    fetchVersionTrust: async () => ({
      '1.2.3': { integrity: '', shasum: 'sha-c' },
    }),
    isPublished: async () => false,
    listStaged: async () => {
      failListCalls += 1
      return failListCalls === 1
        ? [
            {
              name: '@vowen/a',
              shasum: 'sha-a',
              stageId: 'st-a',
              version: '1.2.3',
            },
            {
              name: '@vowen/b',
              shasum: 'sha-b',
              stageId: 'st-b',
              version: '1.2.3',
            },
            {
              name: '@vowen/c',
              shasum: 'sha-c',
              stageId: 'st-c',
              version: '1.2.3',
            },
          ]
        : [{ stageId: 'st-a' }, { stageId: 'st-b' }]
    },
    resolveLayout: () => multi3,
    resolveStageCommand: () => ({ argsPrefix: [], command: 'npm', env: {} }),
    runInheritTty: async (_cmd, args) => (args.includes('st-a') ? 0 : 2),
    sourceBinding: { publishRunId: 44, sourceSha: 'd'.repeat(40) },
    verifyEntry: async () => true,
    yes: true,
  })
  assert.equal(process.exitCode, 1)
  assert.ok(
    out.fails.includes(
      'Approval reported success but 1 stage(s) remain pending: st-a',
    ),
  )
  assert.ok(out.fails.includes('Approve st-b exited 2'))
  assert.ok(out.fails.includes('Approve st-c exited 2'))
  assert.ok(out.fails.includes('3/3 failed; 0 approved'))

  // 4. Rejects missing release identity (e.g. entry without shasum) before calling stage approve.
  process.exitCode = 0
  await assert.rejects(
    () =>
      runApprove({
        authorizeRelease: async () => {},
        dryRun: false,
        ensureIdentity: async () => true,
        isPublished: async () => false,
        listStaged: async () => [
          { name: '@vowen/example', stageId: 'st-nosha', version: '1.2.3' },
        ],
        readPkg: () => ({ name: '@vowen/example', version: '1.2.3' }),
        resolveLayout: () => makeSingleLayout(dir),
        resolveStageCommand: () => ({
          argsPrefix: [],
          command: 'npm',
          env: {},
        }),
        runInheritTty: async () => 0,
        verifyEntry: async () => true,
        yes: true,
      }),
    /Approval lacks a complete release identity\./,
  )
})

test('runApprove uses default collaborators and handles runNativeStageApproval auth errors and exit codes', async t => {
  resetMocks()
  preserveExitCode(t)
  const out = captureLogger(t)

  // Success path with all default collaborators (including npmReleaseSourceSha & runNativeNpmOperation).
  let callCount = 0
  mockState.listStagedImpl = async () => {
    callCount += 1
    return callCount === 1
      ? [
          {
            name: '@vowen/example',
            shasum: 'sha-default',
            stageId: 'st-def',
            version: '1.2.3',
          },
        ]
      : []
  }
  mockState.nativeImpl = async () => ({ code: 0, output: 'approved' })
  await runApprove({ dryRun: false, yes: true })
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.authorizeCalls.length, 1)
  assert.equal(mockState.authorizeCalls[0]?.identity.sourceSha, 'a'.repeat(40))
  assert.equal(mockState.nativeCalls.length, 1)
  assert.deepEqual(mockState.nativeCalls[0]?.args, [
    'stage',
    'approve',
    'st-def',
  ])
  assert.equal(
    mockState.nativeCalls[0]?.publishContext?.taskName,
    'Example publish',
  )
  assert.ok(out.successes.includes('Approved 1 package'))

  // Auth code in native output with non-zero exit throws non-retryable NpmPublishRetryError.
  for (const authOutput of ['npm error code EOTP', 'ERR_PNPM_OTP_REQUIRED']) {
    resetMocks()
    process.exitCode = 0
    mockState.listStagedImpl = async () => [
      {
        name: '@vowen/example',
        shasum: 'sha-auth',
        stageId: 'st-auth',
        version: '1.2.3',
      },
    ]
    mockState.nativeImpl = async () => ({ code: 1, output: authOutput })
    await assert.rejects(
      () => runApprove({ dryRun: false, yes: true }),
      (error: unknown) =>
        error instanceof NpmPublishRetryError &&
        error.code === 'NPM_AUTH_REQUIRED' &&
        error.retryable === false,
    )
  }

  // Non-zero exit without auth code returns exit code instead of throwing.
  resetMocks()
  process.exitCode = 0
  out.fails.length = 0
  let nonAuthCalls = 0
  mockState.listStagedImpl = async () => {
    nonAuthCalls += 1
    return nonAuthCalls === 1
      ? [
          {
            name: '@vowen/example',
            shasum: 'sha-fail',
            stageId: 'st-fail',
            version: '1.2.3',
          },
        ]
      : [{ stageId: 'st-fail' }]
  }
  mockState.nativeImpl = async () => ({ code: 3, output: 'network hiccup' })
  await runApprove({ dryRun: false, yes: true })
  assert.equal(process.exitCode, 1)
  assert.ok(out.fails.includes('Approve st-fail exited 3'))
})

test('runNpmApprove covers identity refusal, already-published, mismatch, dry-run, completion checks, and exitCode restoration', async t => {
  resetMocks()
  captureLogger(t)
  const previous = process.exitCode
  process.exitCode = 7
  t.after(() => {
    process.exitCode = previous
  })

  const expectedStage = {
    name: '@vowen/example',
    shasum: 'sha-expected',
    stageId: 'st-expected',
    version: '1.2.3',
  }

  // 1. Identity refused -> refused, restores exitCode.
  const idRefused = await runNpmApprove({
    dependencies: {
      ensureIdentity: async () => false,
    },
    expectedStage,
  })
  assert.deepEqual(idRefused, { stage: expectedStage, status: 'refused' })
  assert.equal(process.exitCode, 7)

  // 2. No staged matches, already published: valid trust -> already-published; invalid trust -> refused.
  const alreadyValid = await runNpmApprove({
    dependencies: {
      ensureIdentity: async () => true,
      fetchVersionTrust: async () => ({
        '1.2.3': { integrity: 'sha512-valid', shasum: 'sha-expected' },
      }),
      isPublished: async () => true,
      listStaged: async () => [],
    },
    expectedStage,
  })
  assert.deepEqual(alreadyValid, {
    registry: { integrity: 'sha512-valid', published: true },
    stage: expectedStage,
    status: 'already-published',
  })

  const alreadyInvalid = await runNpmApprove({
    dependencies: {
      ensureIdentity: async () => true,
      fetchVersionTrust: async () => ({
        '1.2.3': { integrity: '', shasum: 'sha-expected' },
      }),
      isPublished: async () => true,
      listStaged: async () => [],
    },
    expectedStage,
  })
  assert.deepEqual(alreadyInvalid, { stage: expectedStage, status: 'refused' })

  // 3. Stage match checks: missing, duplicate, or mismatched fields -> refused.
  for (const entries of [
    [],
    [expectedStage, expectedStage],
    [{ ...expectedStage, name: '@vowen/other' }],
    [{ ...expectedStage, version: '9.9.9' }],
    [{ ...expectedStage, shasum: 'wrong-sha' }],
  ]) {
    const mismatchResult = await runNpmApprove({
      dependencies: {
        ensureIdentity: async () => true,
        isPublished: async () => false,
        listStaged: async () => entries,
      },
      expectedStage,
    })
    assert.deepEqual(mismatchResult, {
      stage: expectedStage,
      status: 'refused',
    })
  }

  // 4. Exact stage match present AND already published -> already-published or refused.
  const stagedAlreadyValid = await runNpmApprove({
    dependencies: {
      ensureIdentity: async () => true,
      fetchVersionTrust: async () => ({
        '1.2.3': { integrity: 'sha512-ok', shasum: 'sha-expected' },
      }),
      isPublished: async () => true,
      listStaged: async () => [expectedStage],
    },
    expectedStage,
  })
  assert.deepEqual(stagedAlreadyValid, {
    registry: { integrity: 'sha512-ok', published: true },
    stage: expectedStage,
    status: 'already-published',
  })

  const stagedAlreadyBadShasum = await runNpmApprove({
    dependencies: {
      ensureIdentity: async () => true,
      fetchVersionTrust: async () => ({
        '1.2.3': { integrity: 'sha512-ok', shasum: 'wrong' },
      }),
      isPublished: async () => true,
      listStaged: async () => [expectedStage],
    },
    expectedStage,
  })
  assert.deepEqual(stagedAlreadyBadShasum, {
    stage: expectedStage,
    status: 'refused',
  })

  // 5. Dry-run returns dry-run status.
  const dryRunResult = await runNpmApprove({
    dependencies: {
      ensureIdentity: async () => true,
      isPublished: async () => false,
      listStaged: async () => [expectedStage],
      readPkg: () => ({ name: '@vowen/example', version: '1.2.3' }),
      resolveLayout: rootDir => makeSingleLayout(rootDir),
      verifyEntry: async () => true,
    },
    dryRun: true,
    expectedStage,
  })
  assert.deepEqual(dryRunResult, { stage: expectedStage, status: 'dry-run' })

  // 6. Completion checks after runApprove: exitCode != 0 -> refused; not published -> refused; trust mismatch -> refused; valid -> approved.
  const verifyFailRefused = await runNpmApprove({
    dependencies: {
      ensureIdentity: async () => true,
      isPublished: async () => false,
      listStaged: async () => [expectedStage],
      readPkg: () => ({ name: '@vowen/example', version: '1.2.3' }),
      resolveLayout: rootDir => makeSingleLayout(rootDir),
      verifyEntry: async () => false,
    },
    expectedStage,
  })
  assert.deepEqual(verifyFailRefused, {
    stage: expectedStage,
    status: 'refused',
  })

  const notPublishedAfterRun = await runNpmApprove({
    dependencies: {
      authorizeRelease: async () => {},
      ensureIdentity: async () => true,
      isPublished: async () => false,
      listStaged: async () => [expectedStage],
      readPkg: () => ({ name: '@vowen/example', version: '1.2.3' }),
      resolveLayout: rootDir => makeSingleLayout(rootDir),
      resolveStageCommand: () => ({ argsPrefix: [], command: 'npm', env: {} }),
      runInheritTty: async () => 0,
      verifyEntry: async () => true,
    },
    expectedStage,
    sourceBinding: { publishRunId: 1, sourceSha: 'e'.repeat(40) },
  })
  assert.deepEqual(notPublishedAfterRun, {
    stage: expectedStage,
    status: 'refused',
  })

  let publishCheckCount = 0
  let trustMismatchListCount = 0
  const trustMismatchRefused = await runNpmApprove({
    dependencies: {
      authorizeRelease: async () => {},
      ensureIdentity: async () => true,
      fetchVersionTrust: async () => ({
        '1.2.3': { integrity: 'sha512-x', shasum: 'other' },
      }),
      isPublished: async () => {
        publishCheckCount += 1
        return publishCheckCount >= 3
      },
      listStaged: async () => {
        trustMismatchListCount += 1
        return trustMismatchListCount <= 2 ? [expectedStage] : []
      },
      readPkg: () => ({ name: '@vowen/example', version: '1.2.3' }),
      resolveLayout: rootDir => makeSingleLayout(rootDir),
      resolveStageCommand: () => ({ argsPrefix: [], command: 'npm', env: {} }),
      runInheritTty: async () => 0,
      verifyEntry: async () => true,
    },
    expectedStage,
    sourceBinding: { publishRunId: 2, sourceSha: 'e'.repeat(40) },
  })
  assert.deepEqual(trustMismatchRefused, {
    stage: expectedStage,
    status: 'refused',
  })

  let missingIntegrityPubCount = 0
  let missingIntegrityListCount = 0
  const missingIntegrityRefused = await runNpmApprove({
    dependencies: {
      authorizeRelease: async () => {},
      ensureIdentity: async () => true,
      fetchVersionTrust: async () => ({
        '1.2.3': { integrity: '', shasum: 'sha-expected' },
      }),
      isPublished: async () => {
        missingIntegrityPubCount += 1
        return missingIntegrityPubCount >= 3
      },
      listStaged: async () => {
        missingIntegrityListCount += 1
        return missingIntegrityListCount <= 2 ? [expectedStage] : []
      },
      readPkg: () => ({ name: '@vowen/example', version: '1.2.3' }),
      resolveLayout: rootDir => makeSingleLayout(rootDir),
      resolveStageCommand: () => ({ argsPrefix: [], command: 'npm', env: {} }),
      runInheritTty: async () => 0,
      verifyEntry: async () => true,
    },
    expectedStage,
    sourceBinding: { publishRunId: 3, sourceSha: 'e'.repeat(40) },
  })
  assert.deepEqual(missingIntegrityRefused, {
    stage: expectedStage,
    status: 'refused',
  })

  // 7. Full approved path using default dependencies fallback in runNpmApprove.
  resetMocks()
  let defaultListCount = 0
  let defaultPubCount = 0
  mockState.listStagedImpl = async () => {
    defaultListCount += 1
    return defaultListCount <= 2 ? [expectedStage] : []
  }
  mockState.isPublishedImpl = async () => {
    defaultPubCount += 1
    return defaultPubCount >= 3
  }
  mockState.fetchVersionTrustImpl = async () => ({
    '1.2.3': { integrity: 'sha512-approved', shasum: 'sha-expected' },
  })
  const approvedResult = await runNpmApprove({
    expectedStage,
    otp: '123456',
  })
  assert.deepEqual(approvedResult, {
    registry: { integrity: 'sha512-approved', published: true },
    stage: expectedStage,
    status: 'approved',
  })
  assert.equal(process.exitCode, 7)
})
