import assert from 'node:assert/strict'
import {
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

import type { ConventionalCommit } from '../../../../../.vowen/scripts/changelog/commits.mts'
import type {
  ReleaseAnchor,
  ReleaseDerivation,
  ReleaseLane,
} from '../../../../../.vowen/scripts/lib/release-anchor.mts'
import type {
  BumpResult,
  ReleaseBranch,
  ReleaseEnv,
} from '../../../../../.vowen/scripts/registry/release-branch.mts'
import type { CargoPackage } from '../../../../../.vowen/scripts/registry/cargo/shared.mts'

interface LogEntry {
  level: 'fail' | 'log' | 'success' | 'warn'
  message: string
}

interface RunCaptureCall {
  args: string[]
  cmd: string
  cwd: string
}

interface MockState {
  commitViaGithubApiCalls: Array<Record<string, unknown>>
  commitViaGithubApiImpl: (config: Record<string, unknown>) => Promise<string>
  deriveReleaseCommitsCalls: Array<{
    cwd: string
    lane: ReleaseLane
    manifestVersion: string
  }>
  deriveReleaseCommitsImpl: (config: {
    cwd: string
    lane: ReleaseLane
    manifestVersion: string
  }) => Promise<ReleaseDerivation | undefined>
  discardedBranches: ReleaseBranch[]
  ensureHistoryCalls: Array<{ currentVersion: string; cwd: string }>
  fetchPreviousSourceCalls: Array<{ currentVersion: string; name: string }>
  fetchPublishedAtCalls: Array<{ name: string; version: string }>
  fetchPublishedLatestCalls: string[]
  logs: LogEntry[]
  openReleaseBranchCalls: Array<Record<string, unknown>>
  pkg: CargoPackage
  publishablePackages: CargoPackage[]
  releaseEnv: ReleaseEnv
  rootPath: string
  runCaptureCalls: RunCaptureCall[]
  runCaptureImpl: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<{ code: number; stdout: string }>
  setRootPath?: ((next: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.cargoBumpMocks')

const DEFAULT_PKG: CargoPackage = {
  manifestPath: '/nonexistent-cargo-bump/Cargo.toml',
  name: 'example-crate',
  repository: 'https://github.com/example-org/vowen.git',
  version: '0.1.0',
}

const DEFAULT_ENV: ReleaseEnv = {
  mainBranch: 'main',
  releaseToken: 'release-token',
  repo: 'example-org/vowen',
  token: 'pr-token',
}

const mockState: MockState = {
  commitViaGithubApiCalls: [],
  commitViaGithubApiImpl: async () =>
    'abcdef1234567890abcdef1234567890abcdef12',
  deriveReleaseCommitsCalls: [],
  deriveReleaseCommitsImpl: async () => undefined,
  discardedBranches: [],
  ensureHistoryCalls: [],
  fetchPreviousSourceCalls: [],
  fetchPublishedAtCalls: [],
  fetchPublishedLatestCalls: [],
  logs: [],
  openReleaseBranchCalls: [],
  pkg: DEFAULT_PKG,
  publishablePackages: [DEFAULT_PKG],
  releaseEnv: DEFAULT_ENV,
  rootPath: '/nonexistent-cargo-bump',
  runCaptureCalls: [],
  runCaptureImpl: async () => ({ code: 0, stdout: '' }),
  setRootPath: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cargo-bump-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoBumpMocks')]
          export let rootPath = state.rootPath
          state.setRootPath = next => {
            state.rootPath = next
            rootPath = next
          }
          export const logger = {
            fail: message => state.logs.push({ level: 'fail', message }),
            log: message => state.logs.push({ level: 'log', message }),
            success: message => state.logs.push({ level: 'success', message }),
            warn: message => state.logs.push({ level: 'warn', message }),
          }
          export function runCapture(cmd, args, cwd) {
            state.runCaptureCalls.push({ cmd, args: [...args], cwd })
            return state.runCaptureImpl(cmd, args, cwd)
          }
        `,
      }
    }
    if (url === 'mock:cargo-bump-cargo-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoBumpMocks')]
          export async function readCargoPackage() {
            return state.pkg
          }
          export async function readPublishableCargoPackages() {
            return state.publishablePackages
          }
        `,
      }
    }
    if (url === 'mock:cargo-bump-registry') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoBumpMocks')]
          export async function fetchPublishedVersionChecked(name) {
            state.fetchPublishedLatestCalls.push(name)
            return { latest: '0.1.0', reachable: true }
          }
          export async function fetchPublishedAt(name, version) {
            state.fetchPublishedAtCalls.push({ name, version })
            return '2026-01-01T00:00:00Z'
          }
          export async function fetchPreviousSameMajorCrateSource(name, currentVersion) {
            state.fetchPreviousSourceCalls.push({ name, currentVersion })
            return { reachable: true, release: undefined }
          }
        `,
      }
    }
    if (url === 'mock:cargo-bump-release-anchor') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoBumpMocks')]
          export async function deriveReleaseCommits(config) {
            state.deriveReleaseCommitsCalls.push(config)
            return state.deriveReleaseCommitsImpl(config)
          }
          export function describeAnchor(anchor) {
            if (anchor.kind === 'first-release') return 'first release'
            if (anchor.kind === 'tag') return anchor.ref
            if (anchor.kind === 'bump-commit') return 'bump ' + anchor.ref.slice(0, 7)
            return 'published-at ' + anchor.since
          }
        `,
      }
    }
    if (url === 'mock:cargo-bump-release-history') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoBumpMocks')]
          export async function ensurePublishedReleaseHistory(config) {
            state.ensureHistoryCalls.push({
              currentVersion: config.currentVersion,
              cwd: config.cwd,
            })
            await config.readSource()
            return true
          }
        `,
      }
    }
    if (url === 'mock:cargo-bump-release-branch') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoBumpMocks')]
          export function resolveReleaseEnv() {
            return state.releaseEnv
          }
          export async function openReleaseBranch(config) {
            state.openReleaseBranchCalls.push(config)
            return {
              branch: config.channel + '-publish-v' + config.version,
              env: config.env,
              version: config.version,
            }
          }
          export async function discardReleaseBranch(releaseBranch) {
            state.discardedBranches.push(releaseBranch)
          }
        `,
      }
    }
    if (url === 'mock:cargo-bump-github-commit') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoBumpMocks')]
          export async function commitViaGithubApi(config) {
            state.commitViaGithubApiCalls.push(config)
            return state.commitViaGithubApiImpl(config)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/registry/cargo/bump.mts')
    ) {
      if (specifier === '../shared.mts') {
        return { shortCircuit: true, url: 'mock:cargo-bump-shared' }
      }
      if (specifier === './shared.mts') {
        return { shortCircuit: true, url: 'mock:cargo-bump-cargo-shared' }
      }
      if (specifier === './registry.mts') {
        return { shortCircuit: true, url: 'mock:cargo-bump-registry' }
      }
      if (specifier === '../../lib/release-anchor.mts') {
        return { shortCircuit: true, url: 'mock:cargo-bump-release-anchor' }
      }
      if (specifier === '../../lib/release-history.mts') {
        return { shortCircuit: true, url: 'mock:cargo-bump-release-history' }
      }
      if (specifier === '../release-branch.mts') {
        return { shortCircuit: true, url: 'mock:cargo-bump-release-branch' }
      }
      if (specifier === '../../lib/commit-via-github-api.mts') {
        return { shortCircuit: true, url: 'mock:cargo-bump-github-commit' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  cargoManifestVersion,
  cargoReleaseLane,
  cargoVersionManifestPath,
  deriveCargoReleaseCommits,
  insertChangelogVersionSection,
  readCargoVersion,
  replaceCargoVersion,
  runBump,
} = await import('../../../../../.vowen/scripts/registry/cargo/bump.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function createTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cargo-bump-'))
  t.after(() => {
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

function makeCommit(
  overrides: Partial<ConventionalCommit> = {},
): ConventionalCommit {
  return {
    breaking: false,
    description: 'add cargo helper',
    hash: '1234567890abcdef1234567890abcdef12345678',
    scope: undefined,
    type: 'feat',
    ...overrides,
  }
}

function resetMocks(t: test.TestContext, rootDir?: string): string {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })
  process.exitCode = undefined

  const dir = rootDir ?? createTempDir(t)
  mockState.setRootPath?.(dir)
  mockState.commitViaGithubApiCalls.length = 0
  mockState.commitViaGithubApiImpl = async () =>
    'abcdef1234567890abcdef1234567890abcdef12'
  mockState.deriveReleaseCommitsCalls.length = 0
  mockState.deriveReleaseCommitsImpl = async () => undefined
  mockState.discardedBranches.length = 0
  mockState.ensureHistoryCalls.length = 0
  mockState.fetchPreviousSourceCalls.length = 0
  mockState.fetchPublishedAtCalls.length = 0
  mockState.fetchPublishedLatestCalls.length = 0
  mockState.logs.length = 0
  mockState.openReleaseBranchCalls.length = 0
  mockState.pkg = {
    manifestPath: path.join(dir, 'Cargo.toml'),
    name: 'example-crate',
    repository: 'https://github.com/example-org/vowen.git',
    version: '0.1.0',
  }
  mockState.publishablePackages = [mockState.pkg]
  mockState.releaseEnv = { ...DEFAULT_ENV }
  mockState.runCaptureCalls.length = 0
  mockState.runCaptureImpl = async () => ({ code: 0, stdout: '' })
  return dir
}

test('readCargoVersion reads table-scoped version and stops at next header', () => {
  const manifest = [
    '[workspace.package]',
    'edition = "2024"',
    'version = "1.2.3"',
    '',
    '[package]',
    'name = "demo"',
    'version = "0.9.0"',
    '',
    '[dependencies]',
    'serde = { version = "1.0.0" }',
  ].join('\n')

  assert.equal(readCargoVersion(manifest, 'workspace.package'), '1.2.3')
  assert.equal(readCargoVersion(manifest, 'package'), '0.9.0')
  assert.equal(readCargoVersion(manifest, 'dependencies'), undefined)
  assert.equal(readCargoVersion(manifest, 'missing'), undefined)
  assert.equal(
    readCargoVersion(
      '[package]\nname = "demo"\n[dependencies]\nversion = "2.0.0"',
      'package',
    ),
    undefined,
  )
  assert.equal(
    readCargoVersion('  [ package ]  \r\n  version = "3.4.5" # ok', 'package'),
    '3.4.5',
  )
})

test('cargoManifestVersion prefers workspace.package over package', () => {
  assert.equal(
    cargoManifestVersion(
      '[workspace.package]\nversion = "2.0.0"\n[package]\nversion = "1.0.0"',
    ),
    '2.0.0',
  )
  assert.equal(
    cargoManifestVersion(
      '[workspace.package]\nedition = "2024"\n[package]\nversion = "1.0.0"',
    ),
    '1.0.0',
  )
  assert.equal(cargoManifestVersion('[dependencies]\nserde = "1.0"'), undefined)
})

test('cargoVersionManifestPath prefers workspace root Cargo.toml when it holds version', t => {
  const dir = resetMocks(t)
  const crateDir = path.join(dir, 'crates', 'sub')
  mkdirSync(crateDir, { recursive: true })
  const pkg: CargoPackage = {
    manifestPath: path.join(crateDir, 'Cargo.toml'),
    name: 'sub',
    version: '0.1.0',
  }

  // Missing root Cargo.toml falls back to relative crate manifest.
  assert.equal(
    cargoVersionManifestPath(pkg),
    path.join('crates', 'sub', 'Cargo.toml'),
  )

  // Root Cargo.toml without workspace.package version still falls back.
  writeFileSync(
    path.join(dir, 'Cargo.toml'),
    '[workspace]\nmembers = ["crates/*"]\n',
  )
  assert.equal(
    cargoVersionManifestPath(pkg, dir),
    path.join('crates', 'sub', 'Cargo.toml'),
  )

  // Root Cargo.toml with workspace.package version returns 'Cargo.toml'.
  writeFileSync(
    path.join(dir, 'Cargo.toml'),
    '[workspace.package]\nversion = "0.1.0"\n',
  )
  assert.equal(cargoVersionManifestPath(pkg, dir), 'Cargo.toml')
})

test('cargoReleaseLane and deriveCargoReleaseCommits wire crates.io and release history callbacks', async t => {
  const dir = resetMocks(t)
  writeFileSync(
    path.join(dir, 'Cargo.toml'),
    '[workspace.package]\nversion = "0.1.0"\n',
  )
  const pkg: CargoPackage = {
    manifestPath: path.join(dir, 'Cargo.toml'),
    name: 'example-crate',
    version: '0.1.0',
  }
  const expected: ReleaseDerivation = {
    anchor: { kind: 'tag', ref: 'v0.1.0', version: '0.1.0' },
    base: '0.1.0',
    commits: [makeCommit()],
  }
  mockState.deriveReleaseCommitsImpl = async cfg => {
    const latest = await cfg.lane.fetchLatest()
    assert.deepEqual(latest, { latest: '0.1.0', reachable: true })
    const publishedAt = await cfg.lane.fetchPublishedAt('0.1.0')
    assert.equal(publishedAt, '2026-01-01T00:00:00Z')
    const prepared = await cfg.lane.prepareHistory?.('0.1.0', cfg.cwd)
    assert.equal(prepared, true)
    assert.equal(
      cfg.lane.parseManifestVersion('[package]\nversion = "0.1.0"'),
      '0.1.0',
    )
    return expected
  }

  const lane = cargoReleaseLane(pkg)
  assert.equal(lane.manifestPath, 'Cargo.toml')

  const result = await deriveCargoReleaseCommits({ pkg })
  assert.deepEqual(result, expected)
  assert.deepEqual(mockState.fetchPublishedLatestCalls, ['example-crate'])
  assert.deepEqual(mockState.fetchPublishedAtCalls, [
    { name: 'example-crate', version: '0.1.0' },
  ])
  assert.deepEqual(mockState.ensureHistoryCalls, [
    { currentVersion: '0.1.0', cwd: dir },
  ])
  assert.deepEqual(mockState.fetchPreviousSourceCalls, [
    { currentVersion: '0.1.0', name: 'example-crate' },
  ])

  const explicitResult = await deriveCargoReleaseCommits({ cwd: dir, pkg })
  assert.deepEqual(explicitResult, expected)
})

test('replaceCargoVersion replaces only the target table version line', () => {
  const manifest = [
    '[workspace.package]',
    'edition = "2024"',
    '  version = "0.1.0" # comment',
    '',
    '[dependencies]',
    'serde = { version = "1.0.0" }',
  ].join('\n')

  assert.equal(
    replaceCargoVersion(manifest, 'workspace.package', '0.2.0'),
    [
      '[workspace.package]',
      'edition = "2024"',
      '  version = "0.2.0" # comment',
      '',
      '[dependencies]',
      'serde = { version = "1.0.0" }',
    ].join('\n'),
  )
  assert.equal(replaceCargoVersion(manifest, 'package', '0.2.0'), undefined)
  assert.equal(
    replaceCargoVersion(manifest, 'dependencies', '0.2.0'),
    undefined,
  )
  assert.equal(
    replaceCargoVersion(
      '[package]\nname = "x"\n[dependencies]\nversion = "1.0.0"',
      'package',
      '0.2.0',
    ),
    undefined,
  )
})

test('insertChangelogVersionSection inserts above first ## heading or appends', () => {
  const section =
    '## [0.2.0](https://github.com/example-org/vowen/releases/tag/v0.2.0) - 2026-11-29\n\n### Added\n\n- Something'
  assert.equal(
    insertChangelogVersionSection('# Changelog\n\nIntro\n  ', section),
    `# Changelog\n\nIntro\n\n${section}\n`,
  )
  assert.equal(
    insertChangelogVersionSection(
      '# Changelog\n\n## [0.1.0] - 2026-01-01\n\n- Old\n',
      section,
    ),
    `# Changelog\n\n${section}\n\n## [0.1.0] - 2026-01-01\n\n- Old\n`,
  )
})

test('runBump fails when nightlyWorkspace has != 1 publishable package', async t => {
  resetMocks(t)
  mockState.publishablePackages = []
  await assert.rejects(
    () => runBump({ nightlyVersion: '0.2.0-nightly.20261129.1' }),
    /Cargo nightly requires one publishable crate/,
  )
})

test('runBump fails with exitCode 1 when derivation cannot resolve anchor', async t => {
  resetMocks(t)
  mockState.deriveReleaseCommitsImpl = async () => undefined
  const result = await runBump({})
  assert.equal(result, undefined)
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes('Cannot anchor the changelog range'),
    ),
  )
})

test('runBump rejects invalid bump-level configurations and conflicting flags', async t => {
  const dir = resetMocks(t)
  const anchor: ReleaseAnchor = { kind: 'tag', ref: 'v0.1.0', version: '0.1.0' }
  const setupDerivation = (commits: ConventionalCommit[]) => {
    mockState.deriveReleaseCommitsImpl = async () => ({
      anchor,
      base: '0.1.0',
      commits,
    })
  }

  // Invalid --release-as value.
  setupDerivation([makeCommit()])
  assert.equal(await runBump({ releaseAs: 'bogus' }), undefined)
  assert.equal(process.exitCode, 1)
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /--release-as must be one of/,
  )

  // Breaking commit without --release-as.
  process.exitCode = undefined
  setupDerivation([makeCommit({ breaking: true })])
  assert.equal(await runBump({}), undefined)
  assert.equal(process.exitCode, 1)
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /Breaking commit\(s\) found/,
  )

  // No user-visible commits without --release-as.
  process.exitCode = undefined
  setupDerivation([makeCommit({ type: 'chore' })])
  assert.equal(await runBump({}), undefined)
  assert.equal(process.exitCode, 1)
  assert.match(mockState.logs.at(-1)?.message ?? '', /No user-visible commits/)

  // Prerelease hint not ahead of released base.
  process.exitCode = undefined
  mockState.pkg = { ...mockState.pkg, version: '0.1.0-prerelease' }
  setupDerivation([makeCommit()])
  assert.equal(await runBump({}), undefined)
  assert.equal(process.exitCode, 1)
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /not ahead of the last released version/,
  )

  // Nightly conflicts with --release-as.
  process.exitCode = undefined
  mockState.pkg = {
    ...mockState.pkg,
    manifestPath: path.join(dir, 'Cargo.toml'),
    version: '0.1.0',
  }
  setupDerivation([makeCommit()])
  assert.equal(
    await runBump({
      nightlyVersion: '0.2.0-nightly.20261129.1',
      releaseAs: 'minor',
    }),
    undefined,
  )
  assert.equal(process.exitCode, 1)
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /Nightly version conflicts/,
  )

  // Invalid nightly format or not ahead of base.
  process.exitCode = undefined
  assert.equal(
    await runBump({ nightlyVersion: '0.1.0-nightly.20261129.1' }),
    undefined,
  )
  assert.equal(process.exitCode, 1)
  assert.match(mockState.logs.at(-1)?.message ?? '', /Invalid Cargo nightly/)

  // Major nightly requires committed prerelease hint.
  process.exitCode = undefined
  assert.equal(
    await runBump({ nightlyVersion: '1.0.0-nightly.20261129.1' }),
    undefined,
  )
  assert.equal(process.exitCode, 1)
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /Major Cargo nightlies require a committed prerelease hint/,
  )
})

test('runBump fails when CHANGELOG section has no entries or Cargo.toml has no version line', async t => {
  const dir = resetMocks(t)
  mockState.deriveReleaseCommitsImpl = async () => ({
    anchor: { kind: 'first-release' },
    base: '0.1.0',
    commits: [makeCommit({ type: 'chore' })],
  })

  // Forced --release-as patch with only chore commit and no [Unreleased] entries.
  assert.equal(await runBump({ releaseAs: 'patch' }), undefined)
  assert.equal(process.exitCode, 1)
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /has no user-visible entries/,
  )

  // Now give it a feat commit, but a Cargo.toml lacking a version line.
  process.exitCode = undefined
  writeFileSync(
    path.join(dir, 'Cargo.toml'),
    '[package]\nname = "example-crate"\n',
  )
  mockState.deriveReleaseCommitsImpl = async () => ({
    anchor: { kind: 'first-release' },
    base: '0.1.0',
    commits: [makeCommit({ type: 'feat' })],
  })
  assert.equal(await runBump({}), undefined)
  assert.equal(process.exitCode, 1)
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /could not find a version line/,
  )
})

test('runBump writes Cargo.toml and CHANGELOG.md, refreshes Cargo.lock, and commits on release branch', async t => {
  const dir = resetMocks(t)
  writeFileSync(
    path.join(dir, 'Cargo.toml'),
    '[workspace.package]\nversion = "0.1.0"\n',
  )
  writeFileSync(path.join(dir, 'Cargo.lock'), '# lock\n')
  writeFileSync(
    path.join(dir, 'CHANGELOG.md'),
    '# Changelog\n\n## [Unreleased]\n\n### Added\n\n- Hand-written feature\n\n## [0.1.0] - 2026-01-01\n\n### Added\n\n- Initial\n',
  )

  mockState.deriveReleaseCommitsImpl = async () => ({
    anchor: { kind: 'tag', ref: 'v0.1.0', version: '0.1.0' },
    base: '0.1.0',
    commits: [makeCommit({ type: 'feat' })],
  })
  mockState.runCaptureImpl = async (cmd, args) => {
    if (cmd === 'cargo' && args[0] === 'update') {
      return { code: 1, stdout: '' }
    }
    if (cmd === 'git' && args[0] === 'diff') {
      return { code: 0, stdout: 'Cargo.toml\nCHANGELOG.md\n' }
    }
    if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === 'HEAD') {
      return { code: 0, stdout: '1111111111111111111111111111111111111111\n' }
    }
    if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === 'HEAD^{tree}') {
      return { code: 0, stdout: '2222222222222222222222222222222222222222\n' }
    }
    return { code: 0, stdout: '' }
  }

  const result: BumpResult | undefined = await runBump({ releaseAs: 'minor' })
  assert.ok(result)
  assert.equal(result.sha, 'abcdef1234567890abcdef1234567890abcdef12')
  assert.equal(result.releaseBranch.branch, 'cargo-publish-v0.2.0')

  const updatedToml = readFileSync(path.join(dir, 'Cargo.toml'), 'utf8')
  assert.match(updatedToml, /version = "0\.2\.0"/)
  const updatedChangelog = readFileSync(path.join(dir, 'CHANGELOG.md'), 'utf8')
  assert.match(updatedChangelog, /## \[0\.2\.0\]/)
  assert.match(updatedChangelog, /Hand-written feature/)

  // Warned on non-zero `cargo update --workspace`.
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'warn' &&
        l.message.includes('cargo update --workspace exited 1'),
    ),
  )
  // Passed changed files to GitHub commit API and fetched/reset.
  assert.equal(mockState.commitViaGithubApiCalls.length, 1)
  assert.equal(
    mockState.commitViaGithubApiCalls[0]?.['message'],
    'chore: bump version to 0.2.0',
  )
  assert.ok(
    mockState.runCaptureCalls.some(
      c =>
        c.cmd === 'git' &&
        c.args[0] === 'fetch' &&
        c.args[2] === 'cargo-publish-v0.2.0',
    ),
  )
  assert.ok(
    mockState.runCaptureCalls.some(
      c =>
        c.cmd === 'git' &&
        c.args[0] === 'reset' &&
        c.args[2] === 'abcdef1234567890abcdef1234567890abcdef12',
    ),
  )
})

test('runBump handles crate-local [package] manifest, prerelease hints, nightly targets, and no-diff exit', async t => {
  const dir = resetMocks(t)
  const crateDir = path.join(dir, 'crates', 'app')
  mkdirSync(crateDir, { recursive: true })
  const crateToml = path.join(crateDir, 'Cargo.toml')
  writeFileSync(
    crateToml,
    '[package]\nname = "app"\nversion = "0.2.0-prerelease"\n',
  )

  mockState.pkg = {
    manifestPath: crateToml,
    name: 'app',
    version: '0.2.0-prerelease',
  }
  mockState.publishablePackages = [mockState.pkg]
  mockState.deriveReleaseCommitsImpl = async () => ({
    anchor: { kind: 'bump-commit', ref: 'deadbeef1234567', version: '0.1.0' },
    base: '0.1.0',
    commits: [makeCommit({ type: 'fix' })],
  })
  // Empty git diff -> returns undefined without committing.
  mockState.runCaptureImpl = async () => ({ code: 0, stdout: '' })

  const hintResult = await runBump({})
  assert.equal(hintResult, undefined)
  assert.match(readFileSync(crateToml, 'utf8'), /version = "0\.2\.0"/)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'log' && l.message.includes('Version hint found:'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'log' && l.message.includes('no changes from the bump'),
    ),
  )

  // Patch nightly, minor nightly, and major nightly with matching prerelease hint.
  for (const [pkgVersion, nightlyVersion] of [
    ['0.1.0', '0.1.1-nightly.20261129.1'],
    ['0.1.0', '0.2.0-nightly.20261129.1'],
    ['1.0.0-prerelease', '1.0.0-nightly.20261129.1'],
  ] as const) {
    mockState.logs.length = 0
    writeFileSync(
      crateToml,
      `[package]\nname = "app"\nversion = "${pkgVersion}"\n`,
    )
    mockState.pkg = { ...mockState.pkg, version: pkgVersion }
    mockState.publishablePackages = [mockState.pkg]
    await runBump({ nightlyVersion })
    assert.ok(
      mockState.logs.some(
        l =>
          l.level === 'log' &&
          l.message.includes(`Cargo nightly target: ${nightlyVersion}`),
      ),
    )
    assert.match(
      readFileSync(crateToml, 'utf8'),
      new RegExp(`version = "${nightlyVersion.replace(/\./g, '\\.')}"`),
    )
  }
})

test('runBump discards release branch and rethrows if commitViaGithubApi fails', async t => {
  const dir = resetMocks(t)
  writeFileSync(
    path.join(dir, 'Cargo.toml'),
    '[package]\nname = "example-crate"\nversion = "0.1.0"\n',
  )
  mockState.deriveReleaseCommitsImpl = async () => ({
    anchor: { kind: 'first-release' },
    base: '0.1.0',
    commits: [makeCommit({ type: 'fix' })],
  })
  mockState.runCaptureImpl = async (cmd, args) => {
    if (cmd === 'git' && args[0] === 'diff') {
      return { code: 0, stdout: 'Cargo.toml\n' }
    }
    return { code: 0, stdout: '3333333333333333333333333333333333333333\n' }
  }
  mockState.commitViaGithubApiImpl = async () => {
    throw new Error('GitHub API 500')
  }

  await assert.rejects(() => runBump({}), /GitHub API 500/)
  assert.equal(mockState.discardedBranches.length, 1)
  assert.equal(mockState.discardedBranches[0]?.branch, 'cargo-publish-v0.1.1')
})
