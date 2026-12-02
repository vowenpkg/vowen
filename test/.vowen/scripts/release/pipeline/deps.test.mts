import assert from 'node:assert/strict'
import { rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import type { RegistryDistInfo } from '../../../../../.vowen/scripts/release/pipeline/deps.mts'
import type { NpmIdentityReport } from '../../../../../.vowen/scripts/registry/npm/auth-identity.mts'
import type { StageListEntry } from '../../../../../.vowen/scripts/registry/npm/shared.mts'
import type { NpmWorkspaceLayout } from '../../../../../.vowen/scripts/registry/npm/workspace.mts'
import type { ReleaseSubject } from '../../../../../.vowen/scripts/release/subject.mts'

interface DepsMockState {
  compareExtractedTarballs: (
    tarA: string,
    tarB: string,
  ) => Promise<{ detail: string; equal: boolean }>
  defaultDownloadStagedTarball: (stageId: string) => Promise<string | undefined>
  defaultPackTarball: (
    name: string,
    version: string,
  ) => Promise<string | undefined>
  ensureGithubRelease: (
    pkg: { name: string; version: string },
    options?: {
      commit?: string | undefined
      packAssets?: (() => Promise<string[]>) | undefined
    },
  ) => Promise<boolean | void>
  fetchVersionTrustInfo: (
    name: string,
    format: string,
  ) => Promise<Record<string, RegistryDistInfo>>
  isAlreadyPublished: (name: string, version: string) => Promise<boolean>
  listStagedPackages: () => Promise<StageListEntry[]>
  npmIdentityFor: (pkg: string) => Promise<NpmIdentityReport>
  requireRegistryLive: (config: {
    isLive: () => Promise<boolean>
    registry: string
    subject: string
  }) => Promise<boolean>
  resolveNpmWorkspaceLayout: (cwd: string) => NpmWorkspaceLayout
  resolveReleaseSubject: (rootPath: string) => ReleaseSubject
  runCapture: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<{ code: number; stdout: string }>
  runInherit: (
    cmd: string,
    args: string[],
    cwd: string,
    env?: NodeJS.ProcessEnv | undefined,
  ) => Promise<number>
  runPtyPumped: (
    pty: { args: readonly string[]; command: string },
    cwd: string,
    env?: NodeJS.ProcessEnv | undefined,
  ) => Promise<number>
  verifyReservedTag: (
    pkg: { version: string },
    commit: string,
  ) => Promise<boolean>
  verifyStagedEntryRouted: (entry: StageListEntry) => Promise<boolean>
}

const MOCK_KEY = Symbol.for('vowen.test.pipelineDepsMocks')

const mockState: DepsMockState = {
  compareExtractedTarballs: async () => ({ detail: 'match', equal: true }),
  defaultDownloadStagedTarball: async () => '/mock/staged.tgz',
  defaultPackTarball: async () => '/mock/packed.tgz',
  ensureGithubRelease: async () => true,
  fetchVersionTrustInfo: async () => ({}),
  isAlreadyPublished: async () => true,
  listStagedPackages: async () => [],
  npmIdentityFor: async () =>
    ({ ok: true, username: 'tester' }) as unknown as NpmIdentityReport,
  requireRegistryLive: async config => await config.isLive(),
  resolveNpmWorkspaceLayout: cwd =>
    ({ kind: 'single', rootPath: cwd }) as unknown as NpmWorkspaceLayout,
  resolveReleaseSubject: rootPath =>
    ({
      changelogPath: path.join(rootPath, 'CHANGELOG.md'),
      dir: rootPath,
      manifestPath: path.join(rootPath, 'package.json'),
      name: 'default-pkg',
      packDir: rootPath,
      readmePath: path.join(rootPath, 'README.md'),
      redirected: false,
      rootPath,
      version: '1.0.0',
    }) as ReleaseSubject,
  runCapture: async () => ({ code: 0, stdout: '' }),
  runInherit: async () => 0,
  runPtyPumped: async () => 0,
  verifyReservedTag: async () => true,
  verifyStagedEntryRouted: async () => true,
}

;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const mocks: Record<string, string> = {
      'mock:deps-auth-identity': `
        const state = globalThis[Symbol.for('vowen.test.pipelineDepsMocks')]
        export function npmIdentityFor(pkg) { return state.npmIdentityFor(pkg) }
      `,
      'mock:deps-default-pack': `
        const state = globalThis[Symbol.for('vowen.test.pipelineDepsMocks')]
        export function defaultPackTarball(name, version) { return state.defaultPackTarball(name, version) }
      `,
      'mock:deps-npm-registry': `
        const state = globalThis[Symbol.for('vowen.test.pipelineDepsMocks')]
        export function fetchVersionTrustInfo(name, format) { return state.fetchVersionTrustInfo(name, format) }
        export function isAlreadyPublished(name, version) { return state.isAlreadyPublished(name, version) }
      `,
      'mock:deps-npm-shared': `
        const state = globalThis[Symbol.for('vowen.test.pipelineDepsMocks')]
        export function listStagedPackages() { return state.listStagedPackages() }
      `,
      'mock:deps-npm-staged': `
        const state = globalThis[Symbol.for('vowen.test.pipelineDepsMocks')]
        export function compareExtractedTarballs(a, b) { return state.compareExtractedTarballs(a, b) }
        export function defaultDownloadStagedTarball(id) { return state.defaultDownloadStagedTarball(id) }
        export function verifyStagedEntryRouted(entry) { return state.verifyStagedEntryRouted(entry) }
      `,
      'mock:deps-npm-workspace': `
        const state = globalThis[Symbol.for('vowen.test.pipelineDepsMocks')]
        export function resolveNpmWorkspaceLayout(cwd) { return state.resolveNpmWorkspaceLayout(cwd) }
      `,
      'mock:deps-reconcile-run': `
        const state = globalThis[Symbol.for('vowen.test.pipelineDepsMocks')]
        export function ensureGithubRelease(pkg, options) { return state.ensureGithubRelease(pkg, options) }
        export function verifyReservedTag(pkg, commit) { return state.verifyReservedTag(pkg, commit) }
      `,
      'mock:deps-registry-release': `
        const state = globalThis[Symbol.for('vowen.test.pipelineDepsMocks')]
        export function requireRegistryLive(config) { return state.requireRegistryLive(config) }
      `,
      'mock:deps-registry-shared': `
        const state = globalThis[Symbol.for('vowen.test.pipelineDepsMocks')]
        export function runCapture(cmd, args, cwd) { return state.runCapture(cmd, args, cwd) }
        export function runInherit(cmd, args, cwd, env) { return state.runInherit(cmd, args, cwd, env) }
        export function runPtyPumped(pty, cwd, env) { return state.runPtyPumped(pty, cwd, env) }
      `,
      'mock:deps-subject': `
        const state = globalThis[Symbol.for('vowen.test.pipelineDepsMocks')]
        export function resolveReleaseSubject(rootPath) { return state.resolveReleaseSubject(rootPath) }
      `,
    }
    const source = mocks[url]
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/release/pipeline/deps.mts')
    ) {
      const mapping: Record<string, string> = {
        '../../registry/npm/auth-identity.mts': 'mock:deps-auth-identity',
        '../../registry/npm/default-pack-tarball.mts': 'mock:deps-default-pack',
        '../../registry/npm/registry.mts': 'mock:deps-npm-registry',
        '../../registry/npm/shared.mts': 'mock:deps-npm-shared',
        '../../registry/npm/staged.mts': 'mock:deps-npm-staged',
        '../../registry/npm/workspace.mts': 'mock:deps-npm-workspace',
        '../../registry/release.mts': 'mock:deps-registry-release',
        '../../registry/shared.mts': 'mock:deps-registry-shared',
        '../subject.mts': 'mock:deps-subject',
        './reconcile/run.mts': 'mock:deps-reconcile-run',
      }
      const mapped = mapping[specifier]
      if (mapped !== undefined) {
        return { shortCircuit: true, url: mapped }
      }
    }
    return nextResolve(specifier, context)
  },
})

test.after(() => {
  hooks.deregister()
})

const { readPkg, resolveDeps } =
  await import('../../../../../.vowen/scripts/release/pipeline/deps.mts')

test('resolveDeps populates defaults and delegates registry and download helpers', async t => {
  const createdTempDirs: string[] = []
  t.after(() => {
    for (const dir of createdTempDirs) {
      rmSync(dir, { force: true, recursive: true })
    }
  })

  const deps = resolveDeps(undefined)
  assert.equal(typeof deps.sleep, 'function')
  assert.equal(typeof deps.isTty, 'boolean')
  assert.equal(await deps.runInherit('cmd', ['a'], '/tmp'), 0)
  assert.equal(await deps.runPtyPumped({ args: [], command: 'cmd' }, '/tmp'), 0)

  let sawFormat = ''
  mockState.fetchVersionTrustInfo = async (name, format) => {
    assert.equal(name, 'vowen')
    sawFormat = format
    return { '1.0.0': { integrity: 'sha512-abc', shasum: 'deadbeef' } }
  }
  assert.deepEqual(await deps.fetchRegistryDist('vowen'), {
    '1.0.0': { integrity: 'sha512-abc', shasum: 'deadbeef' },
  })
  assert.equal(sawFormat, 'abbreviated')

  let verifiedCommit = ''
  mockState.verifyReservedTag = async (pkg, commit) => {
    assert.equal(pkg.version, '1.2.3')
    verifiedCommit = commit
    return true
  }
  assert.equal(
    await deps.ensureTag({ version: '1.2.3' }, { commit: 'abc123' }),
    true,
  )
  assert.equal(verifiedCommit, 'abc123')

  let liveChecked = false
  mockState.isAlreadyPublished = async (name, version) => {
    assert.equal(name, 'vowen')
    assert.equal(version, '1.2.3')
    liveChecked = true
    return true
  }
  mockState.requireRegistryLive = async config => {
    assert.equal(config.registry, 'npm')
    assert.equal(config.subject, 'vowen@1.2.3')
    return await config.isLive()
  }
  assert.equal(await deps.registryLive('vowen', '1.2.3'), true)
  assert.equal(liveChecked, true)

  mockState.runCapture = async (_cmd, _args, cwd) => {
    createdTempDirs.push(cwd)
    return { code: 1, stdout: '' }
  }
  assert.equal(await deps.downloadRegistryTarball('vowen', '1.2.3'), undefined)

  mockState.runCapture = async (_cmd, _args, cwd) => {
    createdTempDirs.push(cwd)
    return { code: 0, stdout: '' }
  }
  assert.equal(await deps.downloadRegistryTarball('vowen', '1.2.3'), undefined)

  mockState.runCapture = async (cmd, args, cwd) => {
    createdTempDirs.push(cwd)
    assert.equal(cmd, 'npm')
    assert.deepEqual(args, ['pack', 'vowen@1.2.3'])
    writeFileSync(path.join(cwd, 'vowen-1.2.3.tgz'), 'tarball-bytes')
    return { code: 0, stdout: 'vowen-1.2.3.tgz\n' }
  }
  const tarballPath = await deps.downloadRegistryTarball('vowen', '1.2.3')
  assert.ok(tarballPath?.endsWith('/vowen-1.2.3.tgz'))
})

test('resolveDeps preserves every injected override', async () => {
  const custom = {
    compareTarballContents: async () => ({ detail: 'custom', equal: false }),
    downloadRegistryTarball: async () => '/custom/registry.tgz',
    downloadStagedTarball: async () => '/custom/staged.tgz',
    ensureRelease: async () => false,
    ensureTag: async () => false,
    fetchRegistryDist: async () => ({ '2.0.0': { shasum: 'cafe' } }),
    identityFor: async () => ({ ok: false }) as unknown as NpmIdentityReport,
    isTty: true,
    listStaged: async () => [],
    packTarball: async () => '/custom/pack.tgz',
    registryLive: async () => false,
    runCapture: async () => ({ code: 2, stdout: 'out' }),
    runInherit: async () => 3,
    runPtyPumped: async () => 4,
    sleep: async () => undefined,
    verifyEntry: async () => false,
  }

  const resolved = resolveDeps(custom)
  assert.equal(resolved.compareTarballContents, custom.compareTarballContents)
  assert.equal(resolved.downloadRegistryTarball, custom.downloadRegistryTarball)
  assert.equal(resolved.downloadStagedTarball, custom.downloadStagedTarball)
  assert.equal(resolved.ensureRelease, custom.ensureRelease)
  assert.equal(resolved.ensureTag, custom.ensureTag)
  assert.equal(resolved.fetchRegistryDist, custom.fetchRegistryDist)
  assert.equal(resolved.identityFor, custom.identityFor)
  assert.equal(resolved.isTty, true)
  assert.equal(resolved.listStaged, custom.listStaged)
  assert.equal(resolved.packTarball, custom.packTarball)
  assert.equal(resolved.registryLive, custom.registryLive)
  assert.equal(resolved.runCapture, custom.runCapture)
  assert.equal(resolved.runInherit, custom.runInherit)
  assert.equal(resolved.runPtyPumped, custom.runPtyPumped)
  assert.equal(resolved.sleep, custom.sleep)
  assert.equal(resolved.verifyEntry, custom.verifyEntry)
})

test('readPkg uses main workspace anchor for multi layouts and subject otherwise', () => {
  let subjectCalled = 0
  mockState.resolveReleaseSubject = rootPath => {
    subjectCalled += 1
    return {
      changelogPath: path.join(rootPath, 'CHANGELOG.md'),
      dir: rootPath,
      manifestPath: path.join(rootPath, 'package.json'),
      name: 'single-pkg',
      packDir: rootPath,
      readmePath: path.join(rootPath, 'README.md'),
      redirected: false,
      rootPath,
      version: '0.9.0',
    }
  }

  mockState.resolveNpmWorkspaceLayout = () =>
    ({
      kind: 'multi',
      main: { name: 'multi-main' },
      versionSource: { version: '2.3.4' },
    }) as unknown as NpmWorkspaceLayout
  assert.deepEqual(readPkg('/repo/multi'), {
    name: 'multi-main',
    version: '2.3.4',
  })
  assert.equal(subjectCalled, 0)

  mockState.resolveNpmWorkspaceLayout = () =>
    ({
      kind: 'multi',
      main: undefined,
      versionSource: { version: '2.3.4' },
    }) as unknown as NpmWorkspaceLayout
  assert.deepEqual(readPkg('/repo/multi-no-main'), {
    name: 'single-pkg',
    version: '0.9.0',
  })
  assert.equal(subjectCalled, 1)

  mockState.resolveNpmWorkspaceLayout = () =>
    ({
      kind: 'single',
    }) as unknown as NpmWorkspaceLayout
  assert.deepEqual(readPkg('/repo/single'), {
    name: 'single-pkg',
    version: '0.9.0',
  })
  assert.equal(subjectCalled, 2)
})
