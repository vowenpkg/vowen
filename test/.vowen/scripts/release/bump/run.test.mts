import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { BackupBranchUnreleased } from '../../../../.vowen/scripts/backup/branches/naming.mts'
import type { BumpReleaseAdvice } from '../../../../.vowen/scripts/bump/aiah-release.mts'
import type { PlaceholderReleaseDecision } from '../../../../.vowen/scripts/bump/placeholder-release.mts'
import type { ReleaseSectionOutcome } from '../../../../.vowen/scripts/bump/release-section.mts'
import type { BumpVersionResolution } from '../../../../.vowen/scripts/bump/version-resolution.mts'
import type { ConventionalCommit } from '../../../../.vowen/scripts/changelog/commits.mts'
import type {
  ReleaseDerivation,
  ReleaseLane,
} from '../../../../.vowen/scripts/lib/release-anchor.mts'
import type { BumpReentryOutcome } from '../../../../.vowen/scripts/release/bump/reentry.mts'
import type { BumpSubjectResolution } from '../../../../.vowen/scripts/release/bump/subject.mts'

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

interface CaptureResult {
  code: number
  stderr: string
  stdout: string
}

interface RunMockState {
  addBumpReleaseNotesCalls: Array<{ notes: readonly string[]; section: string }>
  announcePlaceholderCalls: PlaceholderReleaseDecision[]
  backupBranchesResult: BackupBranchUnreleased[] | Error
  composeChangelogResult: {
    baseChangelog: string
    promotedUnreleased: boolean
    section: string
  }
  decidePlaceholderResult: PlaceholderReleaseDecision
  deriveAnchoredCalls: Array<{
    cwd: string
    lane: ReleaseLane
    manifestVersion: string
  }>
  deriveAnchoredImpl: (config: {
    cwd: string
    lane: ReleaseLane
    manifestVersion: string
  }) => Promise<ReleaseDerivation | undefined>
  describeAnchorResult: string
  ensureHistoryResult: boolean
  ensureSectionResult: ReleaseSectionOutcome
  fetchLatestResult: { latest?: string | undefined; reachable: boolean }
  fetchPrevSourceResult: string | undefined
  fetchRegistryStateResult: { timeMap: Record<string, string> } | undefined
  findVersionFlipCalls: Array<{
    cwd: string
    lane: ReleaseLane
    version: string
  }>
  findVersionFlipResult: string | undefined
  insertSectionResult: string
  isMainModule: boolean
  isPreparedBumpResult: boolean
  isUnpublishedTaggedResult: boolean
  listSectionsResult: string[]
  logs: LogEntry[]
  reclaimChangelogCalls: Array<Record<string, unknown>>
  reclaimChangelogResult: string
  reentryCalls: Array<Record<string, unknown>>
  reentryResult: BumpReentryOutcome
  releaseAdviceResult: BumpReleaseAdvice
  repoRoot: string
  reservedBumpResult: string | undefined
  resolveBumpSubjectResult: BumpSubjectResolution
  resolveBumpVersionCalls: Array<Record<string, unknown>>
  resolveBumpVersionResult: BumpVersionResolution
  runCaptureCalls: Array<{ args: readonly string[]; cmd: string; cwd: string }>
  runCaptureHandler: (
    cmd: string,
    args: readonly string[],
    cwd: string,
  ) => CaptureResult
  runMainCalls: Array<{ fn: () => Promise<void>; meta: unknown }>
  scriptArgs: string[]
  unpublishedReservationResult: string | undefined
  versionPolicyResult: Record<string, unknown>
  workspaceLayoutResult: {
    kind: 'multi' | 'single'
    packages: unknown[]
    repository: undefined
    subject:
      | { changelogPath?: string; readmePath?: string; redirected: boolean }
      | undefined
    versionSource: { name?: string; relManifestPath: string; version?: string }
  }
  writeAndCommitCalls: Array<Record<string, unknown>>
  writeAndCommitResult: 'committed' | 'failed' | 'written-only'
}

const TEMP_ROOT = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-release-bump-root-'),
)

const DEFAULT_LAYOUT = {
  kind: 'single' as const,
  packages: [],
  repository: undefined,
  subject: undefined,
  versionSource: {
    name: 'vowen',
    relManifestPath: 'package.json',
    version: '1.0.0',
  },
}

const MOCK_KEY = Symbol.for('vowen.release.bump.run.test.mocks')
const mockState: RunMockState = {
  addBumpReleaseNotesCalls: [],
  announcePlaceholderCalls: [],
  backupBranchesResult: [],
  composeChangelogResult: {
    baseChangelog: '# Changelog\n',
    promotedUnreleased: false,
    section:
      '## [1.1.0](https://github.com/org/repo/compare/v1.0.0...v1.1.0)\n\n- feat: add x\n',
  },
  decidePlaceholderResult: {
    announcement: [],
    placeholder: false,
    version: undefined,
    warning: undefined,
  },
  deriveAnchoredCalls: [],
  deriveAnchoredImpl: async () => undefined,
  describeAnchorResult: 'tag v1.0.0',
  ensureHistoryResult: true,
  ensureSectionResult: {
    kind: 'section',
    section: '## [1.1.0]\n\n- feat: add x\n',
  },
  fetchLatestResult: { latest: '1.0.0', reachable: true },
  fetchPrevSourceResult: '{"version":"1.0.0"}',
  fetchRegistryStateResult: {
    timeMap: { '1.0.0': '2026-01-01T00:00:00.000Z' },
  },
  findVersionFlipCalls: [],
  findVersionFlipResult: 'abc1234',
  insertSectionResult: '# Changelog\n\n## [1.1.0]\n',
  isMainModule: false,
  isPreparedBumpResult: false,
  isUnpublishedTaggedResult: false,
  listSectionsResult: ['1.0.0'],
  logs: [],
  reclaimChangelogCalls: [],
  reclaimChangelogResult: '# Changelog\n',
  reentryCalls: [],
  reentryResult: 'fresh',
  releaseAdviceResult: { level: 'minor', notes: [] },
  repoRoot: TEMP_ROOT,
  reservedBumpResult: undefined,
  resolveBumpSubjectResult: {
    changelogPath: path.join(TEMP_ROOT, 'CHANGELOG.md'),
    kind: 'subject',
    layout: DEFAULT_LAYOUT as never,
    manifestPath: 'package.json',
    manifestVersion: '1.0.0',
    packageJsonRaw: '{"name":"vowen","version":"1.0.0"}',
    pkg: {
      name: 'vowen',
      repository: 'https://github.com/org/repo',
      version: '1.0.0',
    },
  },
  resolveBumpVersionCalls: [],
  resolveBumpVersionResult: {
    kind: 'resolved',
    level: 'minor',
    levelLabel: undefined,
    logLines: ['Resolved minor bump to 1.1.0.'],
    nextVersion: '1.1.0',
  },
  runCaptureCalls: [],
  runCaptureHandler: () => ({ code: 0, stderr: '', stdout: '' }),
  runMainCalls: [],
  scriptArgs: [],
  unpublishedReservationResult: undefined,
  versionPolicyResult: {},
  workspaceLayoutResult: DEFAULT_LAYOUT,
  writeAndCommitCalls: [],
  writeAndCommitResult: 'committed',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const RUN_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/release/bump/run.mts',
    import.meta.url,
  ),
)
const RUN_URL = pathToFileURL(RUN_PATH).href
const resolveUrl = (rel: string) =>
  pathToFileURL(fileURLToPath(new URL(rel, import.meta.url))).href

const URL_AIAH_RELEASE = resolveUrl(
  '../../../../../.vowen/scripts/bump/aiah-release.mts',
)
const URL_SCRIPT_OUT = resolveUrl(
  '../../../../../.vowen/scripts/process/script-output.mts',
)
const URL_PLACEHOLDER = resolveUrl(
  '../../../../../.vowen/scripts/bump/placeholder-release.mts',
)
const URL_MANIFEST_WRITE = resolveUrl(
  '../../../../../.vowen/scripts/release/bump/manifest-write.mts',
)
const URL_REENTRY = resolveUrl(
  '../../../../../.vowen/scripts/release/bump/reentry.mts',
)
const URL_RELEASE_SECTION = resolveUrl(
  '../../../../../.vowen/scripts/bump/release-section.mts',
)
const URL_SUBJECT = resolveUrl(
  '../../../../../.vowen/scripts/release/bump/subject.mts',
)
const URL_VERSION_RES = resolveUrl(
  '../../../../../.vowen/scripts/bump/version-resolution.mts',
)
const URL_COMPOSE = resolveUrl(
  '../../../../../.vowen/scripts/changelog/compose.mts',
)
const URL_SECTIONS = resolveUrl(
  '../../../../../.vowen/scripts/changelog/sections.mts',
)
const URL_BACKUP = resolveUrl(
  '../../../../../.vowen/scripts/backup/branches/naming.mts',
)
const URL_RELEASE_ANCHOR = resolveUrl(
  '../../../../../.vowen/scripts/lib/release-anchor.mts',
)
const URL_RELEASE_HISTORY = resolveUrl(
  '../../../../../.vowen/scripts/lib/release-history.mts',
)
const URL_PATHS = resolveUrl('../../../../../.vowen/scripts/paths.mts')
const URL_NPM_REG = resolveUrl(
  '../../../../../.vowen/scripts/registry/npm/registry.mts',
)
const URL_NPM_WS = resolveUrl(
  '../../../../../.vowen/scripts/registry/npm/workspace.mts',
)
const URL_REG_SHARED = resolveUrl(
  '../../../../../.vowen/scripts/registry/shared.mts',
)
const URL_IS_MAIN = resolveUrl(
  '../../../../../.vowen/scripts/process/is-main-module.mts',
)
const URL_RUN_MAIN = resolveUrl(
  '../../../../../.vowen/scripts/process/main/run.mts',
)

const MOCK_MAP = new Map<string, string>([
  [URL_AIAH_RELEASE, 'mock:bump-run-aiah-release'],
  [URL_SCRIPT_OUT, 'mock:bump-run-script-output'],
  [URL_PLACEHOLDER, 'mock:bump-run-placeholder'],
  [URL_MANIFEST_WRITE, 'mock:bump-run-manifest-write'],
  [URL_REENTRY, 'mock:bump-run-reentry'],
  [URL_RELEASE_SECTION, 'mock:bump-run-release-section'],
  [URL_SUBJECT, 'mock:bump-run-subject'],
  [URL_VERSION_RES, 'mock:bump-run-version-res'],
  [URL_COMPOSE, 'mock:bump-run-compose'],
  [URL_SECTIONS, 'mock:bump-run-sections'],
  [URL_BACKUP, 'mock:bump-run-backup'],
  [URL_RELEASE_ANCHOR, 'mock:bump-run-release-anchor'],
  [URL_RELEASE_HISTORY, 'mock:bump-run-release-history'],
  [URL_PATHS, 'mock:bump-run-paths'],
  [URL_NPM_REG, 'mock:bump-run-npm-reg'],
  [URL_NPM_WS, 'mock:bump-run-npm-ws'],
  [URL_REG_SHARED, 'mock:bump-run-reg-shared'],
  [URL_IS_MAIN, 'mock:bump-run-is-main'],
  [URL_RUN_MAIN, 'mock:bump-run-run-main'],
])

const S = `const s = () => globalThis[Symbol.for('vowen.release.bump.run.test.mocks')]`

const MOCK_SOURCES: Record<string, string> = {
  'mock:bump-run-backup': `
    ${S}
    export async function findBackupBranchesWithUnreleasedCommits(_baseRef, exec) {
      await exec(['branch', '--list', 'backup/*'])
      const r = s().backupBranchesResult
      if (r instanceof Error) throw r
      return r
    }
  `,
  'mock:bump-run-compose': `
    ${S}
    export { changelogHeading, UNRELEASED_HEADING } from ${JSON.stringify(URL_COMPOSE)}
    export function composeChangelogReleaseSection() {
      return s().composeChangelogResult
    }
  `,
  'mock:bump-run-is-main': `
    ${S}
    export function isMainModule() { return s().isMainModule }
  `,
  'mock:bump-run-manifest-write': `
    ${S}
    export async function writeAndCommitBump(cfg) {
      s().writeAndCommitCalls.push(cfg)
      return s().writeAndCommitResult
    }
  `,
  'mock:bump-run-npm-reg': `
    ${S}
    export async function fetchLatestPublishedVersionChecked() {
      return s().fetchLatestResult
    }
    export async function fetchPreviousSameMajorNpmSource() {
      return s().fetchPrevSourceResult
    }
    export async function fetchRegistryReleaseState() {
      return s().fetchRegistryStateResult
    }
  `,
  'mock:bump-run-npm-ws': `
    ${S}
    export function resolveNpmWorkspaceLayout() {
      return s().workspaceLayoutResult
    }
  `,
  'mock:bump-run-aiah-release': `
    ${S}
    export function addBumpReleaseNotes(section, notes) {
      s().addBumpReleaseNotesCalls.push({ section, notes })
      return notes?.length ? section + '\\nnotes:' + notes.join(',') : section
    }
    export async function resolveBumpReleaseAdvice() {
      return s().releaseAdviceResult
    }
  `,
  'mock:bump-run-paths': `
    ${S}
    export const REPO_ROOT = s().repoRoot
  `,
  'mock:bump-run-placeholder': `
    ${S}
    export function announcePlaceholderRelease(decision) {
      s().announcePlaceholderCalls.push(decision)
    }
    export function decidePlaceholderRelease() {
      return s().decidePlaceholderResult
    }
  `,
  'mock:bump-run-reentry': `
    ${S}
    export async function resolveBumpReentry(cfg) {
      s().reentryCalls.push(cfg)
      return s().reentryResult
    }
  `,
  'mock:bump-run-reg-shared': `
    ${S}
    export async function runCapture(cmd, args, cwd) {
      s().runCaptureCalls.push({ cmd, args, cwd })
      return s().runCaptureHandler(cmd, args, cwd)
    }
  `,
  'mock:bump-run-release-anchor': `
    ${S}
    export async function deriveReleaseCommits(cfg) {
      s().deriveAnchoredCalls.push(cfg)
      return await s().deriveAnchoredImpl(cfg)
    }
    export function describeAnchor() {
      return s().describeAnchorResult
    }
    export async function findVersionFlipCommit(lane, version, cwd) {
      s().findVersionFlipCalls.push({ lane, version, cwd })
      return s().findVersionFlipResult
    }
  `,
  'mock:bump-run-release-history': `
    ${S}
    export async function ensurePublishedReleaseHistory(cfg) {
      await cfg.readSource()
      return s().ensureHistoryResult
    }
  `,
  'mock:bump-run-release-section': `
    ${S}
    export { bumpSummaryLine } from ${JSON.stringify(URL_RELEASE_SECTION)}
    export function ensureReleaseSectionEntries() {
      return s().ensureSectionResult
    }
    export function reclaimChangelogDrafts(cfg) {
      s().reclaimChangelogCalls.push(cfg)
      return s().reclaimChangelogResult
    }
  `,
  'mock:bump-run-run-main': `
    ${S}
    export function runMain(fn, meta) {
      s().runMainCalls.push({ fn, meta })
    }
  `,
  'mock:bump-run-script-output': `
    ${S}
    export function getScriptArgs() {
      return s().scriptArgs
    }
    export function getScriptLogger() {
      const push = level => message => s().logs.push({ level, message })
      return {
        error: push('error'),
        fail: push('fail'),
        info: push('info'),
        log: push('log'),
        success: push('success'),
        warn: push('warn'),
      }
    }
  `,
  'mock:bump-run-sections': `
    ${S}
    export function insertChangelogVersionSection() {
      return s().insertSectionResult
    }
    export function listChangelogVersionSections() {
      return s().listSectionsResult
    }
  `,
  'mock:bump-run-subject': `
    ${S}
    export { packageRepositoryUrl } from ${JSON.stringify(URL_SUBJECT)}
    export function resolveBumpSubject() {
      return s().resolveBumpSubjectResult
    }
  `,
  'mock:bump-run-version-res': `
    ${S}
    export function isPreparedBumpRelease() {
      return s().isPreparedBumpResult
    }
    export function isUnpublishedTaggedBumpRelease() {
      return s().isUnpublishedTaggedResult
    }
    export function loadReleaseVersionPolicy() {
      return s().versionPolicyResult
    }
    export function releaseVersionLevel() {
      return 'minor'
    }
    export function reservedBumpVersion() {
      return s().reservedBumpResult
    }
    export function resolveBumpVersion(cfg) {
      s().resolveBumpVersionCalls.push(cfg)
      return s().resolveBumpVersionResult
    }
    export function unpublishedChangelogReservation() {
      return s().unpublishedReservationResult
    }
  `,
}

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL) {
      const resolved = nextResolve(specifier, context)
      const mocked = MOCK_MAP.get(resolved.url)
      if (mocked) {
        return { shortCircuit: true, url: mocked }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = MOCK_SOURCES[url]
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
})

const runMod =
  await import('../../../../../.vowen/scripts/release/bump/run.mts')

test.after(() => {
  hooks.deregister()
  rmSync(TEMP_ROOT, { force: true, recursive: true })
})

function resetMocks(): void {
  mockState.addBumpReleaseNotesCalls = []
  mockState.announcePlaceholderCalls = []
  mockState.backupBranchesResult = []
  mockState.composeChangelogResult = {
    baseChangelog: '# Changelog\n',
    promotedUnreleased: false,
    section: '## [1.1.0]\n\n- feat: add x\n',
  }
  mockState.decidePlaceholderResult = {
    announcement: [],
    placeholder: false,
    version: undefined,
    warning: undefined,
  }
  mockState.deriveAnchoredCalls = []
  mockState.deriveAnchoredImpl = async () => undefined
  mockState.describeAnchorResult = 'tag v1.0.0'
  mockState.ensureHistoryResult = true
  mockState.ensureSectionResult = {
    kind: 'section',
    section: '## [1.1.0]\n\n- feat: add x\n',
  }
  mockState.fetchLatestResult = { latest: '1.0.0', reachable: true }
  mockState.fetchPrevSourceResult = '{"version":"1.0.0"}'
  mockState.fetchRegistryStateResult = {
    timeMap: { '1.0.0': '2026-01-01T00:00:00.000Z' },
  }
  mockState.findVersionFlipCalls = []
  mockState.findVersionFlipResult = 'abc1234'
  mockState.insertSectionResult = '# Changelog\n\n## [1.1.0]\n'
  mockState.isPreparedBumpResult = false
  mockState.isUnpublishedTaggedResult = false
  mockState.listSectionsResult = ['1.0.0']
  mockState.logs = []
  mockState.reclaimChangelogCalls = []
  mockState.reclaimChangelogResult = '# Changelog\n'
  mockState.reentryCalls = []
  mockState.reentryResult = 'fresh'
  mockState.releaseAdviceResult = { level: 'minor', notes: [] }
  mockState.reservedBumpResult = undefined
  mockState.resolveBumpSubjectResult = {
    changelogPath: path.join(TEMP_ROOT, 'CHANGELOG.md'),
    kind: 'subject',
    layout: DEFAULT_LAYOUT as never,
    manifestPath: 'package.json',
    manifestVersion: '1.0.0',
    packageJsonRaw: '{"name":"vowen","version":"1.0.0"}',
    pkg: {
      name: 'vowen',
      repository: 'https://github.com/org/repo',
      version: '1.0.0',
    },
  }
  mockState.resolveBumpVersionCalls = []
  mockState.resolveBumpVersionResult = {
    kind: 'resolved',
    level: 'minor',
    levelLabel: undefined,
    logLines: ['Resolved minor bump to 1.1.0.'],
    nextVersion: '1.1.0',
  }
  mockState.runCaptureCalls = []
  mockState.runCaptureHandler = () => ({ code: 0, stderr: '', stdout: '' })
  mockState.scriptArgs = []
  mockState.unpublishedReservationResult = undefined
  mockState.versionPolicyResult = {}
  mockState.workspaceLayoutResult = DEFAULT_LAYOUT
  mockState.writeAndCommitCalls = []
  mockState.writeAndCommitResult = 'committed'
}

function makeCommit(
  overrides: Partial<ConventionalCommit> = {},
): ConventionalCommit {
  return {
    breaking: false,
    description: 'sample commit',
    hash: 'abcdef1234567890',
    scope: undefined,
    type: 'chore',
    ...overrides,
  }
}

function makeDerivation(
  overrides: Partial<ReleaseDerivation> = {},
): ReleaseDerivation {
  return {
    anchor: { kind: 'tag', ref: 'v1.0.0', version: '1.0.0' },
    base: '1.0.0',
    commits: [makeCommit({ description: 'add feature', type: 'feat' })],
    ...overrides,
  }
}

test('bumpReadmePath returns subject readmePath or falls back to root README.md', () => {
  assert.equal(
    runMod.bumpReadmePath(
      {
        ...DEFAULT_LAYOUT,
        subject: { readmePath: '/custom/README.md', redirected: true },
      } as never,
      '/repo',
    ),
    '/custom/README.md',
  )
  assert.equal(
    runMod.bumpReadmePath(DEFAULT_LAYOUT as never, '/repo'),
    path.join('/repo', 'README.md'),
  )
})

test('npmReleaseLane handles packageName presence, registry queries, history, and manifest parsing', async () => {
  resetMocks()

  const bareLane = runMod.npmReleaseLane(undefined)
  assert.equal(bareLane.manifestPath, 'package.json')
  assert.equal(bareLane.prepareHistory, undefined)
  assert.deepEqual(await bareLane.fetchLatest(), {
    __proto__: null,
    latest: undefined,
    reachable: true,
  })
  assert.equal(await bareLane.fetchPublishedAt('1.0.0'), undefined)
  assert.equal(bareLane.parseManifestVersion('{"version":"2.3.4"}'), '2.3.4')
  assert.equal(bareLane.parseManifestVersion('{"version":123}'), undefined)
  assert.equal(bareLane.parseManifestVersion('{bad json'), undefined)

  const pkgLane = runMod.npmReleaseLane('vowen', 'packages/a/package.json')
  assert.equal(pkgLane.manifestPath, 'packages/a/package.json')
  assert.deepEqual(await pkgLane.fetchLatest(), {
    latest: '1.0.0',
    reachable: true,
  })
  assert.equal(
    await pkgLane.fetchPublishedAt('1.0.0'),
    '2026-01-01T00:00:00.000Z',
  )
  mockState.fetchRegistryStateResult = undefined
  assert.equal(await pkgLane.fetchPublishedAt('1.0.0'), undefined)
  assert.equal(await pkgLane.prepareHistory?.('1.1.0', TEMP_ROOT), true)
})

test('findVersionFlipCommit resolves workspace layout and delegates with default or explicit cwd', async () => {
  resetMocks()
  mockState.workspaceLayoutResult = {
    ...DEFAULT_LAYOUT,
    versionSource: {
      name: 'sub',
      relManifestPath: 'packages/sub/package.json',
    },
  }
  assert.equal(await runMod.findVersionFlipCommit('1.2.0'), 'abc1234')
  assert.equal(mockState.findVersionFlipCalls[0]?.cwd, TEMP_ROOT)
  assert.equal(
    mockState.findVersionFlipCalls[0]?.lane.manifestPath,
    'packages/sub/package.json',
  )

  assert.equal(
    await runMod.findVersionFlipCommit('1.2.0', '/custom/cwd'),
    'abc1234',
  )
  assert.equal(mockState.findVersionFlipCalls[1]?.cwd, '/custom/cwd')
})

test('deriveReleaseCommits propagates publishedVersion and exercises reservedVersion + semver comparison', async () => {
  resetMocks()

  // Unreachable / undefined derivation
  mockState.fetchLatestResult = { reachable: false }
  mockState.deriveAnchoredImpl = async ({ lane }) => {
    await lane.fetchLatest()
    return undefined
  }
  assert.equal(
    await runMod.deriveReleaseCommits({ manifestVersion: '1.0.0' }),
    undefined,
  )

  // Derivation present, registry unreachable -> no publishedVersion attached
  const baseDerivation = makeDerivation()
  mockState.deriveAnchoredImpl = async ({ lane }) => {
    await lane.fetchLatest()
    return baseDerivation
  }
  assert.deepEqual(
    await runMod.deriveReleaseCommits({
      manifestVersion: '1.0.0',
      packageName: 'vowen',
    }),
    baseDerivation,
  )

  // Reachable with latest, no reservedVersion
  mockState.fetchLatestResult = { latest: '1.0.0', reachable: true }
  const withPublished = await runMod.deriveReleaseCommits({
    cwd: '/alt',
    manifestPath: 'pkg/package.json',
    manifestVersion: '1.1.0-prerelease',
    packageName: 'vowen',
  })
  assert.equal(withPublished?.publishedVersion, '1.0.0')

  // Helper to verify whether reservedVersion overrode latest in lane.fetchLatest()
  const checkOverride = async (
    reservedVersion: string,
    latest: string | undefined,
    manifestVersion = '9.0.0',
  ): Promise<string | undefined> => {
    mockState.fetchLatestResult = { latest, reachable: true }
    let observedLatest: string | undefined
    mockState.deriveAnchoredImpl = async ({ lane }) => {
      const read = await lane.fetchLatest()
      observedLatest = read.reachable ? read.latest : undefined
      return baseDerivation
    }
    await runMod.deriveReleaseCommits({
      manifestVersion,
      packageName: 'vowen',
      reservedVersion,
    })
    return observedLatest
  }

  // reservedVersion === landingVersion -> not overridden
  assert.equal(
    await checkOverride('1.1.0', '1.0.0', '1.1.0-prerelease'),
    '1.0.0',
  )
  // !result.latest -> overridden
  assert.equal(await checkOverride('1.1.0', undefined), '1.1.0')

  // isLaterVersion cases
  assert.equal(await checkOverride('not-semver', '1.0.0'), '1.0.0')
  assert.equal(await checkOverride('99999999999999999.0.0', '1.0.0'), '1.0.0')
  assert.equal(await checkOverride('1.0.0-01', '1.0.0'), '1.0.0')
  assert.equal(await checkOverride('1.0.0-99999999999999999', '1.0.0'), '1.0.0')
  assert.equal(await checkOverride('2.0.0', '1.9.9'), '2.0.0')
  assert.equal(await checkOverride('1.2.0', '1.3.0'), '1.3.0')
  assert.equal(await checkOverride('1.2.4', '1.2.3'), '1.2.4')
  assert.equal(await checkOverride('1.0.0', '1.0.0-alpha'), '1.0.0')
  assert.equal(await checkOverride('1.0.0-alpha', '1.0.0'), '1.0.0')
  assert.equal(await checkOverride('1.0.0', '1.0.0'), '1.0.0')
  assert.equal(await checkOverride('1.0.0-alpha', '1.0.0-alpha'), '1.0.0-alpha')
  assert.equal(
    await checkOverride('1.0.0-alpha.1', '1.0.0-alpha'),
    '1.0.0-alpha.1',
  )
  assert.equal(
    await checkOverride('1.0.0-alpha', '1.0.0-alpha.1'),
    '1.0.0-alpha.1',
  )
  assert.equal(await checkOverride('1.0.0-10', '1.0.0-2'), '1.0.0-10')
  assert.equal(await checkOverride('1.0.0-2', '1.0.0-10'), '1.0.0-10')
  assert.equal(await checkOverride('1.0.0-alpha', '1.0.0-1'), '1.0.0-alpha')
  assert.equal(await checkOverride('1.0.0-1', '1.0.0-alpha'), '1.0.0-alpha')
  assert.equal(await checkOverride('1.0.0-beta', '1.0.0-alpha'), '1.0.0-beta')
  assert.equal(await checkOverride('1.0.0-alpha', '1.0.0-beta'), '1.0.0-beta')
})

test('invisibleSrcCommits and collectTouchedFiles filter commits and collect git diff-tree paths', async () => {
  resetMocks()
  const cChoreSrc = makeCommit({ hash: 'h1', type: 'chore' })
  const cStyleOther = makeCommit({ hash: 'h2', type: 'style' })
  const cBreaking = makeCommit({ breaking: true, hash: 'h3', type: 'test' })
  const cFeat = makeCommit({ hash: 'h4', type: 'feat' })
  const cMissing = makeCommit({ hash: 'h5', type: 'test' })

  const touched = new Map<string, readonly string[]>([
    ['h1', ['README.md', 'src/index.ts']],
    ['h2', ['docs/guide.md', 'lib/foo.ts']],
    ['h3', ['src/breaking.ts']],
    ['h4', ['src/feat.ts']],
  ])

  assert.deepEqual(
    runMod.invisibleSrcCommits(
      [cChoreSrc, cStyleOther, cBreaking, cFeat, cMissing],
      touched,
    ),
    [cChoreSrc],
  )
  assert.deepEqual(runMod.invisibleSrcCommits([cStyleOther], touched, 'lib'), [
    cStyleOther,
  ])

  mockState.runCaptureHandler = (_cmd, args) =>
    args.includes('h1')
      ? { code: 0, stderr: '', stdout: ' src/a.ts \r\n\n docs/b.md \n' }
      : { code: 1, stderr: 'err', stdout: '' }

  const collected = await runMod.collectTouchedFiles(['h1', 'h2'], TEMP_ROOT)
  assert.deepEqual(collected.get('h1'), ['src/a.ts', 'docs/b.md'])
  assert.deepEqual(collected.get('h2'), [])
})

test('warnDerivationInvisibleCommits and warnBackupBranchesWithUnreleased handle logs and GITHUB_STEP_SUMMARY', async t => {
  resetMocks()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-bump-warn-'))
  const prevSummary = process.env['GITHUB_STEP_SUMMARY']
  t.after(() => {
    if (prevSummary === undefined) {
      delete process.env['GITHUB_STEP_SUMMARY']
    } else {
      process.env['GITHUB_STEP_SUMMARY'] = prevSummary
    }
    rmSync(dir, { force: true, recursive: true })
  })

  // Empty inputs are no-ops
  runMod.warnDerivationInvisibleCommits([], 'v1.0.0')
  assert.equal(mockState.logs.length, 0)

  const summaryFile = path.join(dir, 'summary.md')
  process.env['GITHUB_STEP_SUMMARY'] = summaryFile

  runMod.warnDerivationInvisibleCommits(
    [
      makeCommit({
        description: 'first',
        hash: '1111111aa',
        scope: 'cli',
        type: 'chore',
      }),
      makeCommit({ description: 'second', hash: '2222222bb', type: 'test' }),
    ],
    'tag v1.0.0',
  )
  assert.equal(mockState.logs.filter(l => l.level === 'warn').length, 1)
  assert.match(mockState.logs[0]!.message, /chore\(cli\): first/)
  assert.match(mockState.logs[0]!.message, /test: second/)
  assert.match(
    readFileSync(summaryFile, 'utf8'),
    /derivation-invisible commits/,
  )

  // Unwritable summary path (directory) logs catch warning
  process.env['GITHUB_STEP_SUMMARY'] = dir
  mockState.logs = []
  runMod.warnDerivationInvisibleCommits([makeCommit()], 'tag v1.0.0')
  assert.equal(mockState.logs.filter(l => l.level === 'warn').length, 2)
  assert.match(
    mockState.logs[1]!.message,
    /Could not append the CI job summary/,
  )

  // Backup branches: error swallowed, empty silent, non-empty warns + summary
  mockState.logs = []
  mockState.backupBranchesResult = new Error('git failed')
  await runMod.warnBackupBranchesWithUnreleased('HEAD', async () => ({
    code: 0,
    stderr: '',
    stdout: '',
  }))
  assert.equal(mockState.logs.length, 0)

  mockState.backupBranchesResult = []
  await runMod.warnBackupBranchesWithUnreleased('HEAD', async () => ({
    code: 0,
    stderr: '',
    stdout: '',
  }))
  assert.equal(mockState.logs.length, 0)

  delete process.env['GITHUB_STEP_SUMMARY']
  mockState.backupBranchesResult = [
    { branch: 'backup/wip', commits: ['abc1234 feat: parked'] },
  ]
  await runMod.warnBackupBranchesWithUnreleased('HEAD', async () => ({
    code: 0,
    stderr: '',
    stdout: '',
  }))
  assert.equal(mockState.logs.length, 1)
  assert.match(mockState.logs[0]!.message, /backup\/wip/)

  process.env['GITHUB_STEP_SUMMARY'] = summaryFile
  mockState.logs = []
  await runMod.warnBackupBranchesWithUnreleased('HEAD', async () => ({
    code: 0,
    stderr: '',
    stdout: '',
  }))
  assert.match(
    readFileSync(summaryFile, 'utf8'),
    /backup branches with unreleased commits/,
  )

  process.env['GITHUB_STEP_SUMMARY'] = dir
  mockState.logs = []
  await runMod.warnBackupBranchesWithUnreleased('HEAD', async () => ({
    code: 0,
    stderr: '',
    stdout: '',
  }))
  assert.equal(mockState.logs.filter(l => l.level === 'warn').length, 2)
})

test('main handles CLI usage, refusals, derivation failures, and resume paths', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-bump-main-1-'))
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
    rmSync(dir, { force: true, recursive: true })
  })

  // --help -> usage
  resetMocks()
  process.exitCode = undefined
  mockState.scriptArgs = ['--help']
  await runMod.main()
  assert.equal(process.exitCode, undefined)
  assert.match(mockState.logs[0]!.message, /Usage: node/)

  // unknown flag -> refuse
  resetMocks()
  process.exitCode = undefined
  mockState.scriptArgs = ['--unknown-flag']
  await runMod.main()
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.logs[0]!.level, 'fail')

  // subject refuse
  resetMocks()
  process.exitCode = undefined
  mockState.resolveBumpSubjectResult = {
    kind: 'refuse',
    message: 'package.json has no version field.',
  }
  await runMod.main()
  assert.equal(process.exitCode, 1)
  assert.deepEqual(mockState.logs, [
    { level: 'fail', message: 'package.json has no version field.' },
  ])

  // missing derivation -> refuse (also exercises missing CHANGELOG.md fallback)
  resetMocks()
  process.exitCode = undefined
  mockState.resolveBumpSubjectResult = {
    changelogPath: path.join(dir, 'MISSING_CHANGELOG.md'),
    kind: 'subject',
    layout: DEFAULT_LAYOUT as never,
    manifestPath: 'package.json',
    manifestVersion: '1.0.0',
    packageJsonRaw: '{"version":"1.0.0"}',
    pkg: { name: 'vowen', version: '1.0.0' },
  }
  await runMod.main()
  assert.equal(process.exitCode, 1)
  assert.match(mockState.logs[0]!.message, /Cannot anchor the changelog range/)

  // Resume unpublished tagged release (covers rev-parse failure and success paths)
  const changelogPath = path.join(dir, 'CHANGELOG.md')
  writeFileSync(changelogPath, '# Changelog\n\n## [1.0.0]\n', 'utf8')
  resetMocks()
  process.exitCode = undefined
  mockState.resolveBumpSubjectResult = {
    changelogPath,
    kind: 'subject',
    layout: DEFAULT_LAYOUT as never,
    manifestPath: 'package.json',
    manifestVersion: '1.0.0',
    packageJsonRaw: '{"version":"1.0.0"}',
    pkg: { name: 'vowen', version: '1.0.0' },
  }
  mockState.deriveAnchoredImpl = async () =>
    makeDerivation({
      anchor: { kind: 'tag', ref: 'v1.0.0', version: '1.0.0' },
      commits: [],
    })
  mockState.isUnpublishedTaggedResult = true
  mockState.runCaptureHandler = (_cmd, args) =>
    args.includes('HEAD')
      ? { code: 1, stderr: 'no head', stdout: '' }
      : { code: 1, stderr: 'no tag', stdout: '' }
  await runMod.main()
  assert.equal(process.exitCode, undefined)
  assert.match(
    mockState.logs.find(l => l.level === 'success')!.message,
    /releasing prepared version 1\.0\.0/,
  )

  // Prepared bump release (non-tagged resume)
  resetMocks()
  process.exitCode = undefined
  mockState.resolveBumpSubjectResult = {
    changelogPath,
    kind: 'subject',
    layout: DEFAULT_LAYOUT as never,
    manifestPath: 'package.json',
    manifestVersion: '1.0.0',
    packageJsonRaw: '{"version":"1.0.0"}',
    pkg: { name: 'vowen', version: '1.0.0' },
  }
  mockState.deriveAnchoredImpl = async () =>
    makeDerivation({
      commits: [makeCommit({ hash: 'c1', type: 'chore' })],
    })
  mockState.runCaptureHandler = () => ({
    code: 0,
    stderr: '',
    stdout: 'src/file.ts\n',
  })
  mockState.isPreparedBumpResult = true
  await runMod.main()
  assert.equal(process.exitCode, undefined)
  assert.ok(mockState.logs.some(l => l.level === 'warn'))
  assert.ok(mockState.logs.some(l => l.level === 'success'))
})

test('main handles reservation recomposition, resolution refusal, reentry, dry-run, and write outcomes', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-bump-main-2-'))
  const changelogPath = path.join(dir, 'CHANGELOG.md')
  writeFileSync(changelogPath, '# Changelog\n\n## [1.1.0]\n', 'utf8')
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
    rmSync(dir, { force: true, recursive: true })
  })

  const setSubject = () => {
    mockState.resolveBumpSubjectResult = {
      changelogPath,
      kind: 'subject',
      layout: DEFAULT_LAYOUT as never,
      manifestPath: 'package.json',
      manifestVersion: '1.0.0',
      packageJsonRaw: '{"name":"vowen","version":"1.0.0"}',
      pkg: {
        name: 'vowen',
        repository: 'https://github.com/org/repo',
        version: '1.0.0',
      },
    }
  }

  // Resolution refuse
  resetMocks()
  setSubject()
  process.exitCode = undefined
  mockState.deriveAnchoredImpl = async () => makeDerivation()
  mockState.resolveBumpVersionResult = {
    kind: 'refuse',
    logLines: ['Version policy check'],
    message: 'Refused by policy.',
  }
  await runMod.main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message === 'Refused by policy.',
    ),
  )

  // Reentry done
  resetMocks()
  setSubject()
  process.exitCode = undefined
  mockState.deriveAnchoredImpl = async () => makeDerivation()
  mockState.reentryResult = 'done'
  await runMod.main()
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.writeAndCommitCalls.length, 0)

  // Reentry failed
  resetMocks()
  setSubject()
  process.exitCode = undefined
  mockState.deriveAnchoredImpl = async () => makeDerivation()
  mockState.reentryResult = 'failed'
  await runMod.main()
  assert.equal(process.exitCode, 1)

  // Section refuse
  resetMocks()
  setSubject()
  process.exitCode = undefined
  mockState.deriveAnchoredImpl = async () => makeDerivation()
  mockState.ensureSectionResult = {
    kind: 'refuse',
    message: 'No user-visible entries.',
  }
  await runMod.main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message === 'No user-visible entries.',
    ),
  )

  // Dry-run + reservation recomposition (first-release anchor, no publishedVersion)
  resetMocks()
  setSubject()
  process.exitCode = undefined
  mockState.scriptArgs = ['--dry-run']
  mockState.deriveAnchoredImpl = async () =>
    makeDerivation({ anchor: { kind: 'first-release' } })
  mockState.unpublishedReservationResult = '1.1.0'
  const dryRunResult = await runMod.main()
  assert.equal(process.exitCode, undefined)
  assert.equal(dryRunResult?.exitCode, 0)
  assert.equal((dryRunResult?.data as { dryRun?: boolean })?.dryRun, true)
  assert.equal(mockState.reclaimChangelogCalls[0]?.['writeMode'], 'preview')
  assert.equal(mockState.reentryCalls[0]?.['writeMode'], 'preview')
  assert.equal(mockState.reentryCalls[0]?.['recomposeExistingSection'], true)
  assert.equal(mockState.writeAndCommitCalls.length, 0)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'success' && l.message.includes('Dry-run:'),
    ),
  )

  // Commit mode success (with publishedVersion + reservationVersion) defaults to clean-required dirtyTreePolicy
  resetMocks()
  setSubject()
  process.exitCode = undefined
  mockState.fetchLatestResult = { latest: '1.0.0', reachable: true }
  mockState.deriveAnchoredImpl = async ({ lane }) => {
    await lane.fetchLatest()
    return makeDerivation()
  }
  mockState.unpublishedReservationResult = '1.1.0'
  mockState.writeAndCommitResult = 'committed'
  const commitResult = await runMod.main()
  assert.equal(process.exitCode, undefined)
  assert.equal(commitResult?.exitCode, 0)
  assert.equal((commitResult?.data as { dryRun?: boolean })?.dryRun, false)
  assert.equal(mockState.writeAndCommitCalls[0]?.['commitMode'], 'commit')
  assert.equal(
    mockState.writeAndCommitCalls[0]?.['dirtyTreePolicy'],
    'clean-required',
  )

  // Write-only mode failure + tagged anchor rev-parse success
  resetMocks()
  setSubject()
  process.exitCode = undefined
  mockState.scriptArgs = ['--write-only']
  mockState.deriveAnchoredImpl = async () =>
    makeDerivation({
      anchor: { kind: 'tag', ref: 'v1.0.0', version: '1.0.0' },
      commits: [],
    })
  mockState.runCaptureHandler = () => ({
    code: 0,
    stderr: '',
    stdout: 'deadbeef\n',
  })
  mockState.isUnpublishedTaggedResult = false
  mockState.writeAndCommitResult = 'failed'
  await runMod.main()
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.reentryCalls[0]?.['writeMode'], 'write-only')
  assert.equal(mockState.writeAndCommitCalls[0]?.['commitMode'], 'write-only')
})

test('CLI entrypoint responds to --describe --json in isolated child process', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-bump-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )

  const cliRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, RUN_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(cliRun.status, 0, cliRun.stderr)
  const manifest = JSON.parse(cliRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'run.mts')
  assert.match(manifest.description, /derive the next version/)
})
