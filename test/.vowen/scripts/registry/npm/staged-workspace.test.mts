import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import type {
  NpmWorkspaceLayout,
  WorkspaceManifestShape,
  WorkspacePackage,
} from '../../../../../.vowen/scripts/registry/npm/workspace.mts'

const STAGED_WORKSPACE_URL = new URL(
  '../../../../../.vowen/scripts/registry/npm/staged-workspace.mts',
  import.meta.url,
).href

const RELEASE_URL = new URL(
  '../../../../../.vowen/scripts/registry/release.mts',
  import.meta.url,
).href
const REGISTRY_SHARED_URL = new URL(
  '../../../../../.vowen/scripts/registry/shared.mts',
  import.meta.url,
).href
const PIN_README_URL = new URL(
  '../../../../../.vowen/scripts/registry/pin-readme.mts',
  import.meta.url,
).href
const PACK_MANIFEST_URL = new URL(
  '../../../../../.vowen/scripts/registry/npm/pack-manifest.mts',
  import.meta.url,
).href
const PNPM_COMMAND_URL = new URL(
  '../../../../../.vowen/scripts/process/pnpm-command.mts',
  import.meta.url,
).href
const PUBLISH_COMMAND_URL = new URL(
  '../../../../../.vowen/scripts/registry/npm/publish-command.mts',
  import.meta.url,
).href
const PACK_PREFLIGHT_URL = new URL(
  '../../../../../.vowen/scripts/registry/npm/pack-preflight.mts',
  import.meta.url,
).href
const PACK_BIN_ATTRIBUTES_URL = new URL(
  '../../../../../.vowen/scripts/registry/npm/pack-bin-attributes.mts',
  import.meta.url,
).href
const PUBLISH_FAILURE_URL = new URL(
  '../../../../../.vowen/scripts/registry/npm/publish-failure.mts',
  import.meta.url,
).href
const REGISTRY_URL = new URL(
  '../../../../../.vowen/scripts/registry/npm/registry.mts',
  import.meta.url,
).href
const NPM_SHARED_URL = new URL(
  '../../../../../.vowen/scripts/registry/npm/shared.mts',
  import.meta.url,
).href
const TAR_EXECUTABLE_URL = new URL(
  '../../../../../.vowen/scripts/archives/tar-executable.mts',
  import.meta.url,
).href

interface LogEntry {
  level: 'fail' | 'log' | 'success' | 'warn'
  message: string
}

interface RunCaptureCall {
  args: string[]
  cmd: string
  cwd: string
  options?: { env?: NodeJS.ProcessEnv | undefined } | undefined
}

interface PinTargetCall {
  readmePath: string
  repository: string | { url?: string | undefined } | undefined
  rootPath: string
  version: string
}

interface UploadCall {
  cwd: string
  dryRun: boolean
  manifestPath: string
  mode: 'direct' | 'staged'
  tag: string
  tarball: string | undefined
}

interface StagedWorkspaceMockState {
  approveHandoffCalls: number
  checkBinEolImpl: (
    dir: string,
    manifest: WorkspaceManifestShape,
  ) => Promise<string[]>
  diagnoseFailureImpl: (config: {
    mode: string
    name: string
    output: string
    version: string
  }) => Promise<string[]>
  isAlreadyPublishedImpl: (name: string, version: string) => Promise<boolean>
  isStagingExpectedImpl: (name: string) => Promise<boolean>
  logs: LogEntry[]
  matchEvidenceImpl: (config: {
    distTag: string
    name: string
    output: string
    sha1: string
    sha512: string
    version: string
  }) => {
    distTag: string
    name: string
    stageId: string
    stageSha1: string
    stageSha512: string
    version: string
  }
  pinCalls: PinTargetCall[]
  pruneCalls: string[]
  releaseBehindLiveGateImpl: (config: {
    isLive: () => Promise<boolean>
    packAssets: () => Promise<string[]>
    pkg: { name: string; version: string }
    registry: string
  }) => Promise<boolean>
  runCaptureCalls: RunCaptureCall[]
  runCaptureImpl: (
    cmd: string,
    args: string[],
    cwd: string,
    options?: { env?: NodeJS.ProcessEnv | undefined },
  ) => Promise<{ code: number; stdout: string }>
  uploadCalls: UploadCall[]
  uploadImpl: (config: {
    cwd: string
    dryRun: boolean
    manifestPath: string
    mode: 'direct' | 'staged'
    onUploaded?: ((result: { output: string }) => Promise<void>) | undefined
    tag: string
    tarball?: string | undefined
  }) => Promise<{
    code: number
    output: string
    postureOk: boolean
    ran: boolean
  }>
  verifyPackedPayloadImpl: (config: {
    dir: string
    manifest: WorkspaceManifestShape
    name: string
    tarball?: string | undefined
    version: string
  }) => Promise<boolean>
}

const MOCK_KEY = Symbol.for('vowen.test.stagedWorkspaceMocks')

const mockState: StagedWorkspaceMockState = {
  approveHandoffCalls: 0,
  checkBinEolImpl: async () => [],
  diagnoseFailureImpl: async () => [],
  isAlreadyPublishedImpl: async () => false,
  isStagingExpectedImpl: async () => false,
  logs: [],
  matchEvidenceImpl: config => ({
    distTag: config.distTag,
    name: config.name,
    stageId: '11111111-1111-4111-8111-111111111111',
    stageSha1: config.sha1,
    stageSha512: config.sha512,
    version: config.version,
  }),
  pinCalls: [],
  pruneCalls: [],
  releaseBehindLiveGateImpl: async () => true,
  runCaptureCalls: [],
  runCaptureImpl: async () => ({ code: 0, stdout: '' }),
  uploadCalls: [],
  uploadImpl: async () => ({
    code: 0,
    output: '',
    postureOk: true,
    ran: true,
  }),
  verifyPackedPayloadImpl: async () => true,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:sw-release') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.stagedWorkspaceMocks')]
          export async function releaseBehindLiveGate(config) {
            return await state.releaseBehindLiveGateImpl(config)
          }
        `,
      }
    }
    if (url === 'mock:sw-registry-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.stagedWorkspaceMocks')]
          export const logger = {
            fail: message => state.logs.push({ level: 'fail', message }),
            log: message => state.logs.push({ level: 'log', message }),
            success: message => state.logs.push({ level: 'success', message }),
            warn: message => state.logs.push({ level: 'warn', message }),
          }
          export async function runCapture(cmd, args, cwd, options) {
            state.runCaptureCalls.push({ cmd, args, cwd, options })
            return await state.runCaptureImpl(cmd, args, cwd, options)
          }
        `,
      }
    }
    if (url === 'mock:sw-pin-readme') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.stagedWorkspaceMocks')]
          export async function withPinnedReadme(target, fn) {
            state.pinCalls.push(target)
            return await fn()
          }
        `,
      }
    }
    if (url === 'mock:sw-pack-manifest') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.stagedWorkspaceMocks')]
          export async function withPrunedPackManifest(dir, fn) {
            state.pruneCalls.push(dir)
            return await fn()
          }
        `,
      }
    }
    if (url === 'mock:sw-pnpm-command') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function resolvePnpmCommand(args) {
            return { args, command: 'pnpm' }
          }
        `,
      }
    }
    if (url === 'mock:sw-publish-command') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.stagedWorkspaceMocks')]
          export async function uploadNpmPackage(config) {
            state.uploadCalls.push({
              cwd: config.cwd,
              dryRun: config.dryRun,
              manifestPath: config.manifestPath,
              mode: config.mode,
              tag: config.tag,
              tarball: config.tarball,
            })
            return await state.uploadImpl(config)
          }
        `,
      }
    }
    if (url === 'mock:sw-pack-preflight') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.stagedWorkspaceMocks')]
          export async function verifyPackedPayload(config) {
            return await state.verifyPackedPayloadImpl(config)
          }
        `,
      }
    }
    if (url === 'mock:sw-pack-bin-attributes') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.stagedWorkspaceMocks')]
          export async function checkPackageBinEol(dir, manifest) {
            return await state.checkBinEolImpl(dir, manifest)
          }
        `,
      }
    }
    if (url === 'mock:sw-publish-failure') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.stagedWorkspaceMocks')]
          export async function diagnosePublishFailure(config) {
            return await state.diagnoseFailureImpl(config)
          }
        `,
      }
    }
    if (url === 'mock:sw-registry') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.stagedWorkspaceMocks')]
          export async function isAlreadyPublished(name, version) {
            return await state.isAlreadyPublishedImpl(name, version)
          }
        `,
      }
    }
    if (url === 'mock:sw-npm-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.stagedWorkspaceMocks')]
          export async function isStagingExpected(name) {
            return await state.isStagingExpectedImpl(name)
          }
          export function logNpmApproveHandoff() {
            state.approveHandoffCalls += 1
          }
          export function matchNpmStageUploadEvidence(config) {
            return state.matchEvidenceImpl(config)
          }
        `,
      }
    }
    if (url === 'mock:sw-tar-executable') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function tarExecutable() {
            return 'tar'
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === STAGED_WORKSPACE_URL) {
      const resolved = nextResolve(specifier, context)
      const mockMap: Record<string, string> = {
        [RELEASE_URL]: 'mock:sw-release',
        [REGISTRY_SHARED_URL]: 'mock:sw-registry-shared',
        [PIN_README_URL]: 'mock:sw-pin-readme',
        [PACK_MANIFEST_URL]: 'mock:sw-pack-manifest',
        [PNPM_COMMAND_URL]: 'mock:sw-pnpm-command',
        [PUBLISH_COMMAND_URL]: 'mock:sw-publish-command',
        [PACK_PREFLIGHT_URL]: 'mock:sw-pack-preflight',
        [PACK_BIN_ATTRIBUTES_URL]: 'mock:sw-pack-bin-attributes',
        [PUBLISH_FAILURE_URL]: 'mock:sw-publish-failure',
        [REGISTRY_URL]: 'mock:sw-registry',
        [NPM_SHARED_URL]: 'mock:sw-npm-shared',
        [TAR_EXECUTABLE_URL]: 'mock:sw-tar-executable',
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

const {
  gateWorkspaceForPublish,
  packWorkspaceMemberTarball,
  packWorkspaceReleaseAssets,
  runWorkspacePublish,
  verifyStagedPlatformEntry,
} =
  await import('../../../../../.vowen/scripts/registry/npm/staged-workspace.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetState(t: test.TestContext): string {
  const prevExitCode = process.exitCode
  process.exitCode = undefined
  t.after(() => {
    process.exitCode = prevExitCode
  })
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-staged-ws-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mockState.approveHandoffCalls = 0
  mockState.checkBinEolImpl = async () => []
  mockState.diagnoseFailureImpl = async () => []
  mockState.isAlreadyPublishedImpl = async () => false
  mockState.isStagingExpectedImpl = async () => false
  mockState.logs = []
  mockState.matchEvidenceImpl = config => ({
    distTag: config.distTag,
    name: config.name,
    stageId: '11111111-1111-4111-8111-111111111111',
    stageSha1: config.sha1,
    stageSha512: config.sha512,
    version: config.version,
  })
  mockState.pinCalls = []
  mockState.pruneCalls = []
  mockState.releaseBehindLiveGateImpl = async () => true
  mockState.runCaptureCalls = []
  mockState.runCaptureImpl = async () => ({ code: 0, stdout: '' })
  mockState.uploadCalls = []
  mockState.uploadImpl = async () => ({
    code: 0,
    output: '',
    postureOk: true,
    ran: true,
  })
  mockState.verifyPackedPayloadImpl = async () => true
  return dir
}

function makePkg(
  rootPath: string,
  relDir: string,
  manifest: WorkspaceManifestShape & { name: string; version: string },
  options?: {
    generator?: boolean | undefined
    platform?: boolean | undefined
    platformOwner?: string | undefined
  },
): WorkspacePackage {
  const dir = path.join(rootPath, relDir)
  mkdirSync(dir, { recursive: true })
  const manifestPath = path.join(dir, 'package.json')
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
  return {
    dir,
    generatorPath: options?.generator
      ? path.join(dir, 'scripts', 'make-npm-dirs.mts')
      : undefined,
    manifest,
    manifestPath,
    name: manifest.name,
    platform: options?.platform ?? false,
    platformOwner: options?.platformOwner,
    relDir,
    relManifestPath: path.posix.join(
      relDir.replace(/\\/g, '/'),
      'package.json',
    ),
    version: manifest.version,
  }
}

function makeLayout(
  rootPath: string,
  packages: WorkspacePackage[],
  options?: {
    main?: WorkspacePackage | undefined
    repository?: string | { url?: string | undefined } | undefined
    version?: string | undefined
  },
): NpmWorkspaceLayout {
  const main = options?.main ?? packages[packages.length - 1]
  const version = options?.version ?? main?.version ?? '1.0.0'
  return {
    kind: 'multi',
    main,
    packages,
    repository: options?.repository ?? 'https://github.com/acme/repo',
    rootPath,
    subject: undefined,
    versionSource: {
      name: main?.name ?? 'root',
      relManifestPath: main?.relManifestPath ?? 'package.json',
      version,
    },
  }
}

function tarballFileName(name: string, version: string): string {
  return `${name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`
}

// --- packWorkspaceMemberTarball ---

test('packWorkspaceMemberTarball refuses foreign package names', async t => {
  const root = resetState(t)
  const main = makePkg(root, 'packages/core', {
    name: '@acme/core',
    version: '1.2.3',
  })
  const layout = makeLayout(root, [main])

  const result = await packWorkspaceMemberTarball(
    layout,
    '@acme/other',
    '1.2.3',
  )
  assert.equal(result, undefined)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'fail')
  assert.match(
    mockState.logs[0]?.message ?? '',
    /Refusing to pack @acme\/other@1\.2\.3/,
  )
  assert.match(mockState.logs[0]?.message ?? '', /@acme\/core/)
})

test('packWorkspaceMemberTarball fails when bin entries lack eol=lf', async t => {
  const root = resetState(t)
  const main = makePkg(root, 'packages/core', {
    bin: { cli: 'bin/cli.js' },
    name: '@acme/core',
    version: '1.2.3',
  })
  const layout = makeLayout(root, [main])
  mockState.checkBinEolImpl = async () => ['bin/cli.js']

  const result = await packWorkspaceMemberTarball(layout, '@acme/core', '1.2.3')
  assert.equal(result, undefined)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'fail')
  assert.match(
    mockState.logs[0]?.message ?? '',
    /package bin entries must resolve to eol=lf in \.gitattributes \("bin\/cli\.js"\)/,
  )
})

test('packWorkspaceMemberTarball packs member with repository fallback, env forwarding, and handles missing/nonzero pack', async t => {
  const root = resetState(t)
  const pkgWithRepo = makePkg(root, 'packages/plat', {
    name: '@acme/plat',
    repository: 'https://github.com/acme/custom',
    version: '1.2.3',
  })
  const pkgNoRepo = makePkg(root, 'packages/core', {
    name: 'acme-core',
    version: '1.2.3',
  })
  const layout = makeLayout(root, [pkgWithRepo, pkgNoRepo], {
    main: pkgNoRepo,
    repository: 'https://github.com/acme/layout-repo',
  })

  // 1) Happy path with custom repo & env forwarding
  const tgz1 = path.join(
    pkgWithRepo.dir,
    tarballFileName('@acme/plat', '1.2.3'),
  )
  mockState.runCaptureImpl = async (_cmd, _args, cwd) => {
    if (cwd === pkgWithRepo.dir) {
      writeFileSync(tgz1, 'tarball-bytes')
    }
    return { code: 0, stdout: '' }
  }
  const packed1 = await packWorkspaceMemberTarball(
    layout,
    '@acme/plat',
    '1.2.3',
    { env: { CUSTOM_FLAG: '1' } },
  )
  assert.equal(packed1, tgz1)
  assert.equal(
    mockState.pinCalls[0]?.repository,
    'https://github.com/acme/custom',
  )
  assert.deepEqual(mockState.runCaptureCalls[0]?.args, [
    'pack',
    '--config.ignore-scripts=true',
  ])
  assert.equal(mockState.runCaptureCalls[0]?.options?.env?.CUSTOM_FLAG, '1')
  assert.deepEqual(mockState.pruneCalls, [pkgWithRepo.dir])

  // 2) Fallback to layout.repository when pkg.manifest.repository is omitted,
  //    but pack exits 0 without writing tarball -> undefined
  const packed2 = await packWorkspaceMemberTarball(layout, 'acme-core', '1.2.3')
  assert.equal(packed2, undefined)
  assert.equal(
    mockState.pinCalls[1]?.repository,
    'https://github.com/acme/layout-repo',
  )

  // 3) Non-zero exit even if tarball exists -> undefined
  const tgz2 = path.join(pkgNoRepo.dir, tarballFileName('acme-core', '1.2.3'))
  writeFileSync(tgz2, 'stale-bytes')
  mockState.runCaptureImpl = async () => ({ code: 2, stdout: 'err' })
  const packed3 = await packWorkspaceMemberTarball(layout, 'acme-core', '1.2.3')
  assert.equal(packed3, undefined)
})

// --- gateWorkspaceForPublish ---

test('gateWorkspaceForPublish fails on version lockstep drift', t => {
  const root = resetState(t)
  const plat = makePkg(root, 'packages/plat', {
    name: '@acme/darwin-arm64',
    version: '0.9.0',
  })
  const main = makePkg(root, 'packages/core', {
    name: 'acme',
    optionalDependencies: { '@acme/darwin-arm64': '1.0.0' },
    version: '1.0.0',
  })
  const layout = makeLayout(root, [plat, main], { main, version: '1.0.0' })

  const order = gateWorkspaceForPublish(layout)
  assert.equal(order, undefined)
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.logs[0]?.level, 'fail')
  assert.match(mockState.logs[0]?.message ?? '', /Version lockstep is broken/)
})

test('gateWorkspaceForPublish fails on absent declared platform packages', t => {
  const root = resetState(t)
  const main = makePkg(
    root,
    'packages/core',
    {
      name: 'acme',
      optionalDependencies: { '@acme/linux-x64': '1.0.0' },
      version: '1.0.0',
    },
    { generator: true },
  )
  const layout = makeLayout(root, [main], { main, version: '1.0.0' })

  const order = gateWorkspaceForPublish(layout)
  assert.equal(order, undefined)
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.logs[0]?.level, 'fail')
  assert.match(
    mockState.logs[0]?.message ?? '',
    /declared platform package\(s\) are absent/,
  )
  assert.match(mockState.logs[0]?.message ?? '', /@acme\/linux-x64/)
})

test('gateWorkspaceForPublish fails on hollow platform packages', t => {
  const root = resetState(t)
  const plat = makePkg(
    root,
    'packages/core/npm/darwin-arm64',
    {
      files: ['addon.node'],
      main: 'addon.node',
      name: '@acme/darwin-arm64',
      version: '1.0.0',
    },
    { platform: true, platformOwner: 'acme' },
  )
  const main = makePkg(
    root,
    'packages/core',
    {
      name: 'acme',
      optionalDependencies: { '@acme/darwin-arm64': '1.0.0' },
      version: '1.0.0',
    },
    { generator: true },
  )
  const layout = makeLayout(root, [plat, main], { main, version: '1.0.0' })

  const order = gateWorkspaceForPublish(layout)
  assert.equal(order, undefined)
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.logs[0]?.level, 'fail')
  assert.match(
    mockState.logs[0]?.message ?? '',
    /Refusing to publish hollow platform package\(s\)/,
  )
  assert.match(mockState.logs[0]?.message ?? '', /addon\.node/)
})

test('gateWorkspaceForPublish fails on dependency cycle', t => {
  const root = resetState(t)
  const a = makePkg(root, 'packages/a', {
    dependencies: { '@acme/b': '1.0.0' },
    name: '@acme/a',
    version: '1.0.0',
  })
  const b = makePkg(root, 'packages/b', {
    dependencies: { '@acme/a': '1.0.0' },
    name: '@acme/b',
    version: '1.0.0',
  })
  const layout = makeLayout(root, [a, b], { main: a, version: '1.0.0' })

  const order = gateWorkspaceForPublish(layout)
  assert.equal(order, undefined)
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.logs[0]?.level, 'fail')
  assert.match(mockState.logs[0]?.message ?? '', /cannot be publish-ordered/)
})

test('gateWorkspaceForPublish returns topological publish order when valid', t => {
  const root = resetState(t)
  const plat = makePkg(
    root,
    'packages/core/npm/darwin-arm64',
    {
      files: ['addon.node'],
      main: 'addon.node',
      name: '@acme/darwin-arm64',
      version: '1.0.0',
    },
    { platform: true, platformOwner: 'acme' },
  )
  writeFileSync(path.join(plat.dir, 'addon.node'), 'binary')
  const main = makePkg(
    root,
    'packages/core',
    {
      name: 'acme',
      optionalDependencies: { '@acme/darwin-arm64': '1.0.0' },
      version: '1.0.0',
    },
    { generator: true },
  )
  const layout = makeLayout(root, [main, plat], { main, version: '1.0.0' })

  const order = gateWorkspaceForPublish(layout)
  assert.equal(process.exitCode, undefined)
  assert.deepEqual(
    order?.map(pkg => pkg.name),
    ['@acme/darwin-arm64', 'acme'],
  )
})

// --- verifyStagedPlatformEntry ---

test('verifyStagedPlatformEntry rejects incomplete entry or missing downloader', async t => {
  const root = resetState(t)
  const plat = makePkg(root, 'packages/plat', {
    files: ['addon.node'],
    name: '@acme/darwin-arm64',
    version: '1.0.0',
  })

  assert.equal(
    await verifyStagedPlatformEntry(
      { name: '@acme/darwin-arm64', version: '1.0.0', stageId: 'id-1' },
      plat,
    ),
    false,
  )
  assert.equal(
    await verifyStagedPlatformEntry(
      { name: '', version: '1.0.0', stageId: 'id-1' },
      plat,
      { downloadStagedTarball: async () => undefined },
    ),
    false,
  )
  assert.equal(mockState.logs.filter(l => l.level === 'fail').length, 2)
})

test('verifyStagedPlatformEntry fails when downloadStagedTarball returns undefined', async t => {
  const root = resetState(t)
  const plat = makePkg(root, 'packages/plat', {
    files: ['addon.node'],
    name: '@acme/darwin-arm64',
    version: '1.0.0',
  })

  const ok = await verifyStagedPlatformEntry(
    { name: '@acme/darwin-arm64', version: '1.0.0', stageId: 'stage-1' },
    plat,
    { downloadStagedTarball: async () => undefined },
  )
  assert.equal(ok, false)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /could not be downloaded \(stageId stage-1\)/,
  )
})

test('verifyStagedPlatformEntry handles tar failure, unreadable package.json, manifest mismatch, hollow payload, and success', async t => {
  const root = resetState(t)
  const plat = makePkg(root, 'packages/plat', {
    files: ['addon.node'],
    main: 'addon.node',
    name: '@acme/darwin-arm64',
    version: '1.0.0',
  })
  const fakeTarball = path.join(root, 'staged.tgz')
  writeFileSync(fakeTarball, 'fake-tarball')
  const entry = {
    name: '@acme/darwin-arm64',
    stageId: 'stage-1',
    version: '1.0.0',
  }

  // 1) tar exits non-zero
  mockState.runCaptureImpl = async () => ({ code: 1, stdout: '' })
  assert.equal(
    await verifyStagedPlatformEntry(entry, plat, {
      downloadStagedTarball: async () => fakeTarball,
    }),
    false,
  )
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /extracting the staged tarball failed \(tar exited 1\)/,
  )

  // 2) tar exits 0, no package/package.json
  mockState.runCaptureImpl = async () => ({ code: 0, stdout: '' })
  assert.equal(
    await verifyStagedPlatformEntry(entry, plat, {
      downloadStagedTarball: async () => fakeTarball,
    }),
    false,
  )
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /carries no readable package\.json/,
  )

  // 3) package.json name/version mismatch
  mockState.runCaptureImpl = async (_cmd, _args, cwd) => {
    const pkgDir = path.join(cwd, 'package')
    mkdirSync(pkgDir, { recursive: true })
    writeFileSync(
      path.join(pkgDir, 'package.json'),
      JSON.stringify({ name: '@acme/other', version: '0.0.1' }),
    )
    return { code: 0, stdout: '' }
  }
  assert.equal(
    await verifyStagedPlatformEntry(entry, plat, {
      downloadStagedTarball: async () => fakeTarball,
    }),
    false,
  )
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /@acme\/other@0\.0\.1; wanted @acme\/darwin-arm64@1\.0\.0/,
  )

  // 4) Hollow payload: missing or zero-byte file
  mockState.runCaptureImpl = async (_cmd, _args, cwd) => {
    const pkgDir = path.join(cwd, 'package')
    mkdirSync(pkgDir, { recursive: true })
    writeFileSync(
      path.join(pkgDir, 'package.json'),
      JSON.stringify({ name: '@acme/darwin-arm64', version: '1.0.0' }),
    )
    writeFileSync(path.join(pkgDir, 'addon.node'), '')
    return { code: 0, stdout: '' }
  }
  assert.equal(
    await verifyStagedPlatformEntry(entry, plat, {
      downloadStagedTarball: async () => fakeTarball,
    }),
    false,
  )
  assert.match(mockState.logs.at(-1)?.message ?? '', /staged tarball is hollow/)

  // 5) Missing file (statSync throws)
  mockState.runCaptureImpl = async (_cmd, _args, cwd) => {
    const pkgDir = path.join(cwd, 'package')
    mkdirSync(pkgDir, { recursive: true })
    writeFileSync(
      path.join(pkgDir, 'package.json'),
      JSON.stringify({ name: '@acme/darwin-arm64', version: '1.0.0' }),
    )
    return { code: 0, stdout: '' }
  }
  assert.equal(
    await verifyStagedPlatformEntry(entry, plat, {
      downloadStagedTarball: async () => fakeTarball,
    }),
    false,
  )

  // 6) Valid non-empty payload -> success + cleans up tmpDir
  let seenTmpDir = ''
  mockState.runCaptureImpl = async (_cmd, _args, cwd) => {
    seenTmpDir = cwd
    const pkgDir = path.join(cwd, 'package')
    mkdirSync(pkgDir, { recursive: true })
    writeFileSync(
      path.join(pkgDir, 'package.json'),
      JSON.stringify({ name: '@acme/darwin-arm64', version: '1.0.0' }),
    )
    writeFileSync(path.join(pkgDir, 'addon.node'), 'compiled-binary')
    return { code: 0, stdout: '' }
  }
  assert.equal(
    await verifyStagedPlatformEntry(entry, plat, {
      downloadStagedTarball: async () => fakeTarball,
    }),
    true,
  )
  assert.equal(mockState.logs.at(-1)?.level, 'success')
  assert.equal(existsSync(seenTmpDir), false)
})

// --- packWorkspaceReleaseAssets ---

test('packWorkspaceReleaseAssets packs available members, writes checksums.txt, and skips failed packs', async t => {
  const root = resetState(t)
  const plat = makePkg(root, 'packages/plat', {
    name: '@acme/plat',
    version: '1.2.3',
  })
  const main = makePkg(root, 'packages/core', {
    name: 'acme',
    version: '1.2.3',
  })
  const layout = makeLayout(root, [plat, main], { main, version: '1.2.3' })

  const mainTgz = path.join(main.dir, tarballFileName('acme', '1.2.3'))
  const content = Buffer.from('hello-release-tarball')
  mockState.runCaptureImpl = async (_cmd, _args, cwd) => {
    if (cwd === main.dir) {
      writeFileSync(mainTgz, content)
      return { code: 0, stdout: '' }
    }
    return { code: 1, stdout: '' }
  }

  const assets = await packWorkspaceReleaseAssets(layout)
  const checksumsPath = path.join(root, 'checksums.txt')
  assert.deepEqual(assets, [mainTgz, checksumsPath])
  assert.equal(
    mockState.logs.some(
      l => l.level === 'warn' && l.message.includes('@acme/plat@1.2.3'),
    ),
    true,
  )
  const expectedSha1 = crypto.createHash('sha1').update(content).digest('hex')
  const expectedSha512 = crypto
    .createHash('sha512')
    .update(content)
    .digest('base64')
  const checksumsText = readFileSync(checksumsPath, 'utf8')
  assert.equal(
    checksumsText,
    `sha1: ${expectedSha1}  acme-1.2.3.tgz\nsha512-base64: ${expectedSha512}  acme-1.2.3.tgz\n`,
  )
})

test('packWorkspaceReleaseAssets returns empty array without checksums.txt when all packs fail', async t => {
  const root = resetState(t)
  const main = makePkg(root, 'packages/core', {
    name: 'acme',
    version: '1.2.3',
  })
  const layout = makeLayout(root, [main], { main, version: '1.2.3' })
  mockState.runCaptureImpl = async () => ({ code: 1, stdout: '' })

  const assets = await packWorkspaceReleaseAssets(layout)
  assert.deepEqual(assets, [])
  assert.equal(existsSync(path.join(root, 'checksums.txt')), false)
})

// --- runWorkspacePublish ---

test('runWorkspacePublish exits early when gateWorkspaceForPublish fails', async t => {
  const root = resetState(t)
  const main = makePkg(root, 'packages/core', {
    name: 'acme',
    version: '2.0.0',
  })
  const layout = makeLayout(root, [main], { main, version: '1.0.0' })

  await runWorkspacePublish('staged', 'latest', layout)
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.uploadCalls.length, 0)
})

test('runWorkspacePublish handles partial-publish skip and all-skipped failure', async t => {
  const root = resetState(t)
  const main = makePkg(root, 'packages/core', {
    name: 'acme',
    version: '1.0.0',
  })
  const layout = makeLayout(root, [main], { main, version: '1.0.0' })
  mockState.isAlreadyPublishedImpl = async () => true

  await runWorkspacePublish('staged', 'latest', layout)
  assert.equal(process.exitCode, 1)
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'log' &&
        l.message.includes('Skipping acme@1.0.0 — already on the registry'),
    ),
    true,
  )
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes(
          'Every workspace package is already published at 1.0.0',
        ),
    ),
    true,
  )
})

test('runWorkspacePublish direct mode refuses trust downgrade when staging is expected', async t => {
  const root = resetState(t)
  const main = makePkg(root, 'packages/core', {
    name: 'acme',
    version: '1.0.0',
  })
  const layout = makeLayout(root, [main], { main, version: '1.0.0' })
  mockState.isStagingExpectedImpl = async () => true

  await runWorkspacePublish('direct', 'latest', layout)
  assert.equal(process.exitCode, 1)
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes(
          'direct publishing would downgrade the trust signal',
        ),
    ),
    true,
  )
})

test('runWorkspacePublish throws when reserved tarballs map is missing a member', async t => {
  const root = resetState(t)
  const main = makePkg(root, 'packages/core', {
    name: 'acme',
    version: '1.0.0',
  })
  const layout = makeLayout(root, [main], { main, version: '1.0.0' })

  await assert.rejects(
    () =>
      runWorkspacePublish('staged', 'latest', layout, {
        tarballs: new Map(),
      }),
    /Missing reserved tarball for acme/,
  )
})

test('runWorkspacePublish aborts when packing a member tarball fails', async t => {
  const root = resetState(t)
  const main = makePkg(root, 'packages/core', {
    name: 'acme',
    version: '1.0.0',
  })
  const layout = makeLayout(root, [main], { main, version: '1.0.0' })
  mockState.runCaptureImpl = async () => ({ code: 1, stdout: '' })

  await runWorkspacePublish('staged', 'latest', layout)
  assert.equal(process.exitCode, 1)
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes('Cannot pack acme@1.0.0 before upload.'),
    ),
    true,
  )
})

test('runWorkspacePublish aborts when pack preflight fails and cleans up unpacked tarball', async t => {
  const root = resetState(t)
  const main = makePkg(root, 'packages/core', {
    name: 'acme',
    version: '1.0.0',
  })
  const layout = makeLayout(root, [main], { main, version: '1.0.0' })
  const tgz = path.join(main.dir, tarballFileName('acme', '1.0.0'))
  mockState.runCaptureImpl = async () => {
    writeFileSync(tgz, 'hollow-bytes')
    return { code: 0, stdout: '' }
  }
  mockState.verifyPackedPayloadImpl = async () => false

  await runWorkspacePublish('staged', 'latest', layout)
  assert.equal(process.exitCode, 1)
  assert.equal(existsSync(tgz), false)
  assert.equal(mockState.uploadCalls.length, 0)
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes('Pack preflight failed for acme@1.0.0'),
    ),
    true,
  )
})

test('runWorkspacePublish aborts on non-zero upload exit and logs failure diagnosis for staged and direct', async t => {
  const root = resetState(t)
  const main = makePkg(root, 'packages/core', {
    name: 'acme',
    version: '1.0.0',
  })
  const layout = makeLayout(root, [main], { main, version: '1.0.0' })
  const reserved = path.join(root, 'reserved.tgz')
  writeFileSync(reserved, 'tarball-bytes')

  mockState.uploadImpl = async () => ({
    code: 7,
    output: 'E403 forbidden',
    postureOk: true,
    ran: true,
  })
  mockState.diagnoseFailureImpl = async () => ['Check auth token']

  await runWorkspacePublish('staged', 'latest', layout, {
    tarballs: new Map([['acme', reserved]]),
  })
  assert.equal(process.exitCode, 7)
  assert.equal(existsSync(reserved), true)
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes('pnpm stage publish exited 7 for acme@1.0.0'),
    ),
    true,
  )
  assert.equal(
    mockState.logs.some(
      l => l.level === 'fail' && l.message === 'Check auth token',
    ),
    true,
  )

  process.exitCode = undefined
  mockState.logs = []
  await runWorkspacePublish('direct', 'latest', layout, {
    tarballs: new Map([['acme', reserved]]),
  })
  assert.equal(process.exitCode, 7)
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes('pnpm publish exited 7 for acme@1.0.0'),
    ),
    true,
  )
})

test('runWorkspacePublish aborts when upload succeeds with postureOk=false', async t => {
  const root = resetState(t)
  const main = makePkg(root, 'packages/core', {
    name: 'acme',
    version: '1.0.0',
  })
  const layout = makeLayout(root, [main], { main, version: '1.0.0' })
  const reserved = path.join(root, 'reserved.tgz')
  writeFileSync(reserved, 'tarball-bytes')
  mockState.uploadImpl = async () => ({
    code: 0,
    output: 'oidc failed',
    postureOk: false,
    ran: true,
  })

  await runWorkspacePublish('staged', 'latest', layout, {
    tarballs: new Map([['acme', reserved]]),
  })
  assert.equal(process.exitCode, 1)
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes('Aborting the remaining members after acme@1.0.0'),
    ),
    true,
  )
})

test('runWorkspacePublish staged mode records stage evidence, handles skipped members, and hands off to approve', async t => {
  const root = resetState(t)
  const plat = makePkg(root, 'packages/plat', {
    name: '@acme/plat',
    version: '1.0.0',
  })
  const main = makePkg(root, 'packages/core', {
    dependencies: { '@acme/plat': '1.0.0' },
    name: 'acme',
    version: '1.0.0',
  })
  const layout = makeLayout(root, [plat, main], { main, version: '1.0.0' })
  const mainTgz = path.join(main.dir, tarballFileName('acme', '1.0.0'))
  writeFileSync(mainTgz, 'stage-payload')

  mockState.isAlreadyPublishedImpl = async name => name === '@acme/plat'
  mockState.uploadImpl = async config => {
    await config.onUploaded?.({ output: 'stage-output' })
    return { code: 0, output: 'stage-output', postureOk: true, ran: true }
  }

  const recorded: Array<{
    name: string
    stageSha1: string
    stageSha512: string
  }> = []
  await runWorkspacePublish('staged', 'next', layout, {
    tarballs: new Map([
      ['@acme/plat', path.join(root, 'unused.tgz')],
      ['acme', mainTgz],
    ]),
    onStageUploaded: async evidence => {
      recorded.push(evidence)
    },
  })

  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.approveHandoffCalls, 1)
  assert.equal(recorded.length, 1)
  assert.equal(recorded[0]?.name, 'acme')
  assert.equal(
    recorded[0]?.stageSha1,
    crypto.createHash('sha1').update('stage-payload').digest('hex'),
  )
  assert.equal(
    recorded[0]?.stageSha512,
    crypto.createHash('sha512').update('stage-payload').digest('base64'),
  )
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'success' &&
        l.message ===
          'Staged 1 package(s) at 1.0.0 (1 already published, skipped).',
    ),
    true,
  )

  // Staged mode without skipped members and without onStageUploaded
  mockState.logs = []
  mockState.approveHandoffCalls = 0
  mockState.isAlreadyPublishedImpl = async () => false
  const platTgz = path.join(plat.dir, tarballFileName('@acme/plat', '1.0.0'))
  writeFileSync(platTgz, 'plat-payload')
  await runWorkspacePublish('staged', 'latest', layout, {
    tarballs: new Map([
      ['@acme/plat', platTgz],
      ['acme', mainTgz],
    ]),
  })
  assert.equal(mockState.approveHandoffCalls, 1)
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'success' && l.message === 'Staged 2 package(s) at 1.0.0.',
    ),
    true,
  )
})

test('runWorkspacePublish dry-run logs dry-run completion for staged and direct without handoff or release', async t => {
  const root = resetState(t)
  const main = makePkg(root, 'packages/core', {
    name: 'acme',
    version: '1.0.0',
  })
  const layout = makeLayout(root, [main], { main, version: '1.0.0' })
  const tgz = path.join(main.dir, tarballFileName('acme', '1.0.0'))
  writeFileSync(tgz, 'dry-run-bytes')

  await runWorkspacePublish('staged', 'latest', layout, {
    dryRun: true,
    tarballs: new Map([['acme', tgz]]),
  })
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'success' &&
        l.message.includes('Dry-run complete for 1 package(s) at 1.0.0') &&
        l.message.includes('to upload.'),
    ),
    true,
  )

  mockState.logs = []
  await runWorkspacePublish('direct', 'latest', layout, {
    dryRun: true,
    tarballs: new Map([['acme', tgz]]),
  })
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'success' &&
        l.message.includes('Dry-run complete for 1 package(s) at 1.0.0') &&
        l.message.includes('to publish.'),
    ),
    true,
  )
})

test('runWorkspacePublish direct mode runs releaseBehindLiveGate and sets exitCode when release fails', async t => {
  const root = resetState(t)
  const main = makePkg(root, 'packages/core', {
    name: 'acme',
    version: '1.0.0',
  })
  const layout = makeLayout(root, [main], { main, version: '1.0.0' })
  const tgz = path.join(main.dir, tarballFileName('acme', '1.0.0'))

  mockState.runCaptureImpl = async (_cmd, _args, cwd) => {
    if (cwd === main.dir) {
      writeFileSync(tgz, 'direct-bytes')
    }
    return { code: 0, stdout: '' }
  }

  let liveCheckCount = 0
  mockState.isAlreadyPublishedImpl = async () => {
    liveCheckCount += 1
    // First call is publishWorkspaceMember (false -> not yet published);
    // second call is releaseBehindLiveGate's isLive callback (true).
    return liveCheckCount > 1
  }
  let packedAssets: string[] = []
  mockState.releaseBehindLiveGateImpl = async config => {
    const live = await config.isLive()
    assert.equal(live, true)
    packedAssets = await config.packAssets()
    return true
  }

  await runWorkspacePublish('direct', 'latest', layout)
  assert.equal(process.exitCode, undefined)
  assert.equal(packedAssets.length, 2)
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'success' &&
        l.message === 'Published 1 package(s) at 1.0.0 directly.',
    ),
    true,
  )

  // Now when releaseBehindLiveGate returns false -> process.exitCode = 1
  liveCheckCount = 0
  mockState.logs = []
  mockState.releaseBehindLiveGateImpl = async () => false
  await runWorkspacePublish('direct', 'latest', layout)
  assert.equal(process.exitCode, 1)
})
