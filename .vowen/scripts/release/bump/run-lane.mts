/**
 * @file Parameterized npm release-lane binding, release-commit derivation, and
 *   prepared-bump resume logic extracted from `run.mts`.
 */

import { changelogVersionHint } from '../../changelog/commits.mts'

import { isLaterVersion, resolveCommittedBumpInfo } from './run-helpers.mts'

import type {
  BumpVersionResolution,
  loadReleaseVersionPolicy,
  releaseVersionLevel,
  resolveBumpVersion,
} from '../../bump/version-resolution.mts'
import type { ConventionalCommit } from '../../changelog/commits.mts'
import type {
  ReleaseDerivation,
  ReleaseLane,
} from '../../lib/release-anchor.mts'
import type { ScriptResult } from '../../process/script-result.mts'
import type { NpmWorkspaceLayout } from '../../registry/npm/workspace.mts'
import type { DirtyTreePolicy } from './dirty-tree.mts'
import type { BumpWriteConfig, BumpWriteOutcome } from './manifest-write.mts'
import type { BumpResult } from './release-plan.mts'
import type { BumpRunCapture } from './run-helpers.mts'

export interface NpmLaneDeps {
  readonly ensurePublishedReleaseHistory: (config: {
    currentVersion: string
    cwd: string
    readSource: () => Promise<string | undefined>
  }) => Promise<boolean>
  readonly fetchLatestPublishedVersionChecked: (
    packageName: string,
  ) => Promise<{ latest?: string | undefined; reachable: boolean }>
  readonly fetchPreviousSameMajorNpmSource: (
    packageName: string,
    currentVersion: string,
  ) => Promise<string | undefined>
  readonly fetchRegistryReleaseState: (
    packageName: string,
  ) => Promise<{ timeMap: Record<string, string> } | undefined>
}

export function createNpmReleaseLane(
  deps: NpmLaneDeps,
  packageName: string | undefined,
  manifestPath = 'package.json',
): ReleaseLane {
  return {
    async fetchLatest() {
      if (!packageName) {
        return { __proto__: null, latest: undefined, reachable: true }
      }
      return await deps.fetchLatestPublishedVersionChecked(packageName)
    },
    async fetchPublishedAt(version) {
      if (!packageName) {
        return undefined
      }
      const state = await deps.fetchRegistryReleaseState(packageName)
      return state?.timeMap[version]
    },
    manifestPath,
    ...(packageName
      ? {
          prepareHistory: async (currentVersion: string, cwd: string) =>
            await deps.ensurePublishedReleaseHistory({
              currentVersion,
              cwd,
              readSource: () =>
                deps.fetchPreviousSameMajorNpmSource(
                  packageName,
                  currentVersion,
                ),
            }),
        }
      : {}),
    parseManifestVersion(text) {
      try {
        const parsed = JSON.parse(text) as { version?: string | undefined }
        return typeof parsed.version === 'string' ? parsed.version : undefined
      } catch {
        return undefined
      }
    },
  }
}

export async function deriveNpmReleaseCommits(
  deps: {
    readonly buildLane: (
      packageName: string | undefined,
      manifestPath: string,
    ) => ReleaseLane
    readonly deriveAnchoredReleaseCommits: (config: {
      cwd: string
      lane: ReleaseLane
      manifestVersion: string
    }) => Promise<ReleaseDerivation | undefined>
    readonly defaultCwd: string
  },
  config: {
    cwd?: string | undefined
    manifestPath?: string | undefined
    manifestVersion: string
    reservedVersion?: string | undefined
    packageName?: string | undefined
  },
): Promise<ReleaseDerivation | undefined> {
  const {
    cwd = deps.defaultCwd,
    manifestPath = 'package.json',
    manifestVersion,
    packageName,
  } = {
    __proto__: null,
    ...config,
  } as {
    cwd?: string | undefined
    manifestPath?: string | undefined
    manifestVersion: string
    packageName?: string | undefined
  }
  const lane = deps.buildLane(packageName, manifestPath)
  const fetchLatest = lane.fetchLatest
  const landingVersion =
    changelogVersionHint(manifestVersion) ?? manifestVersion
  let publishedVersion: string | undefined
  lane.fetchLatest = async () => {
    const result = await fetchLatest()
    publishedVersion = result.reachable ? result.latest : undefined
    if (
      result.reachable &&
      config.reservedVersion &&
      config.reservedVersion !== landingVersion &&
      (!result.latest || isLaterVersion(config.reservedVersion, result.latest))
    ) {
      return {
        __proto__: null,
        latest: config.reservedVersion,
        reachable: true,
      }
    }
    return result
  }
  const derivation = await deps.deriveAnchoredReleaseCommits({
    cwd,
    lane,
    manifestVersion,
  })
  if (!derivation || publishedVersion === undefined) {
    return derivation
  }
  return { ...derivation, publishedVersion }
}

export type PreparedBumpResume =
  | { readonly kind: 'done' }
  | { readonly kind: 'fresh' }
  | { readonly kind: 'reservation'; readonly version: string }

export interface ResumePreparedBumpDeps {
  readonly execCapture: BumpRunCapture
  readonly fetchRegistryReleaseState: NpmLaneDeps['fetchRegistryReleaseState']
  readonly isPreparedBumpRelease: (config: {
    base: string
    changelog: string
    manifestVersion: string
    releaseAs: string | undefined
    writeOnly: boolean
  }) => boolean
  readonly isUnpublishedTaggedBumpRelease: (config: {
    anchorKind: ReleaseDerivation['anchor']['kind']
    anchorVersion: string | undefined
    changelog: string
    commitCount: number
    headSha: string
    manifestVersion: string
    publishedTimeMap: Record<string, string> | undefined
    releaseAs: string | undefined
    tagSha: string
    writeOnly: boolean
  }) => boolean
  readonly logSuccess: (message: string) => void
  readonly rootPath: string
  readonly unpublishedChangelogReservation: (config: {
    changelog: string
    manifestVersion: string
    publishedVersion: string | undefined
    releaseAs: string | undefined
    reservedVersion: string | undefined
    writeOnly: boolean
  }) => string | undefined
}

export async function evaluatePreparedBumpResume(
  deps: ResumePreparedBumpDeps,
  config: {
    derivation: ReleaseDerivation
    manifestVersion: string
    originalChangelog: string
    packageName: string | undefined
    releaseAs: string | undefined
    reservedVersion: string | undefined
    writeOnly: boolean
  },
): Promise<PreparedBumpResume> {
  const { anchor, commits } = config.derivation
  let resumesTaggedRelease = false
  if (
    config.packageName &&
    anchor.kind === 'tag' &&
    anchor.version === config.manifestVersion &&
    commits.length === 0
  ) {
    const state = await deps.fetchRegistryReleaseState(config.packageName)
    const head = await deps.execCapture(
      'git',
      ['rev-parse', 'HEAD'],
      deps.rootPath,
    )
    const tag = await deps.execCapture(
      'git',
      ['rev-parse', `${anchor.ref}^{commit}`],
      deps.rootPath,
    )
    resumesTaggedRelease = deps.isUnpublishedTaggedBumpRelease({
      anchorKind: anchor.kind,
      anchorVersion: anchor.version,
      changelog: config.originalChangelog,
      commitCount: commits.length,
      headSha: head.code === 0 ? head.stdout.trim() : '',
      manifestVersion: config.manifestVersion,
      publishedTimeMap: state?.timeMap,
      releaseAs: config.releaseAs,
      tagSha: tag.code === 0 ? tag.stdout.trim() : '',
      writeOnly: config.writeOnly,
    })
  }
  const preparedRelease = deps.isPreparedBumpRelease({
    base: config.derivation.base,
    changelog: config.originalChangelog,
    manifestVersion: config.manifestVersion,
    releaseAs: config.releaseAs,
    writeOnly: config.writeOnly,
  })
  if (resumesTaggedRelease) {
    deps.logSuccess(
      `Bump already applied: releasing prepared version ${config.manifestVersion}.`,
    )
    return { kind: 'done' }
  }
  const reservation = deps.unpublishedChangelogReservation({
    changelog: config.originalChangelog,
    manifestVersion: config.manifestVersion,
    publishedVersion: config.derivation.publishedVersion,
    releaseAs: config.releaseAs,
    reservedVersion: config.reservedVersion,
    writeOnly: config.writeOnly,
  })
  if (reservation) {
    return { kind: 'reservation', version: reservation }
  }
  if (preparedRelease) {
    deps.logSuccess(
      `Bump already applied: releasing prepared version ${config.manifestVersion}.`,
    )
    return { kind: 'done' }
  }
  return { kind: 'fresh' }
}

export function resolveBumpLandingVersionWith(
  deps: {
    readonly loadReleaseVersionPolicy: typeof loadReleaseVersionPolicy
    readonly releaseVersionLevel: typeof releaseVersionLevel
    readonly resolveBumpVersion: typeof resolveBumpVersion
    readonly rootPath: string
  },
  config: {
    anchorDescription: string
    assistedLevel: 'patch' | 'minor' | undefined
    base: string
    commits: readonly ConventionalCommit[]
    firstRelease: boolean
    manifestVersion: string
    nightlyVersion: string | undefined
    placeholderVersion: string | undefined
    publishedVersion: string | undefined
    releaseAs: string | undefined
    reservationVersion: string | undefined
  },
): BumpVersionResolution {
  if (config.reservationVersion) {
    return {
      kind: 'resolved',
      level: deps.releaseVersionLevel(
        config.publishedVersion ?? config.base,
        config.reservationVersion,
      ),
      levelLabel: 'reserved',
      logLines: [
        `Recomposing unpublished reserved version ${config.reservationVersion}.`,
      ],
      nextVersion: config.reservationVersion,
    }
  }
  return deps.resolveBumpVersion({
    assistedLevel: config.assistedLevel,
    anchorDescription: config.anchorDescription,
    base: config.base,
    firstRelease: config.firstRelease,
    commits: config.commits,
    manifestVersion: config.manifestVersion,
    nightlyVersion: config.nightlyVersion,
    placeholderVersion: config.placeholderVersion,
    releaseAs: config.releaseAs,
    versionPolicy: deps.loadReleaseVersionPolicy(deps.rootPath),
  })
}

export async function finishBumpWriteWith(
  deps: {
    readonly bumpReadmePath: (
      layout: NpmWorkspaceLayout,
      root: string,
    ) => string
    readonly execCapture: BumpRunCapture
    readonly insertChangelogVersionSection: (
      changelog: string,
      section: string,
    ) => string
    readonly logSuccess: (message: string) => void
    readonly rootPath: string
    readonly setExitCode: (code: number) => void
    readonly writeAndCommitBump: (
      config: BumpWriteConfig,
    ) => Promise<BumpWriteOutcome>
  },
  config: {
    readonly baseChangelog: string
    readonly changelogPath: string
    readonly dirtyTreePolicy: DirtyTreePolicy
    readonly dryRun: boolean
    readonly layout: NpmWorkspaceLayout
    readonly nextVersion: string
    readonly pkgName: string | undefined
    readonly pkgRaw: string
    readonly section: string
    readonly structuredResult: BumpResult
    readonly writeOnly: boolean
  },
): Promise<ScriptResult | undefined> {
  if (config.dryRun) {
    deps.logSuccess(
      'Dry-run: no files written. Re-run without --dry-run to bump.',
    )
    return { exitCode: 0, data: config.structuredResult }
  }
  const written = await deps.writeAndCommitBump({
    changelogPath: config.changelogPath,
    changelogText: deps.insertChangelogVersionSection(
      config.baseChangelog,
      config.section,
    ),
    commitMode: config.writeOnly ? 'write-only' : 'commit',
    dirtyTreePolicy: config.dirtyTreePolicy,
    layout: config.layout,
    nextVersion: config.nextVersion,
    packageName: config.pkgName,
    packageJsonRaw: config.pkgRaw,
    readmePath: deps.bumpReadmePath(config.layout, deps.rootPath),
    rootPath: deps.rootPath,
  })
  if (written === 'failed') {
    deps.setExitCode(1)
    return undefined
  }
  const committedInfo = await resolveCommittedBumpInfo({
    execCapture: deps.execCapture,
    fallbackFiles: config.structuredResult.files,
    rootPath: deps.rootPath,
    written,
  })
  return {
    exitCode: 0,
    data: {
      ...config.structuredResult,
      commit: committedInfo.commit,
      files: committedInfo.files,
    },
  }
}

export function composeValidatedBumpSection(
  deps: {
    readonly addBumpReleaseNotes: (
      section: string,
      notes: readonly string[],
    ) => string
    readonly changelogHeading: (
      version: string,
      date: string,
      repoUrl: string | undefined,
    ) => string
    readonly composeChangelogReleaseSection: (config: {
      changelog: string
      commits: readonly ConventionalCommit[]
      date: string
      repoUrl: string | undefined
      version: string
      versionHeading: string
    }) => {
      baseChangelog: string
      promotedUnreleased: boolean
      section: string
    }
    readonly ensureReleaseSectionEntries: (config: {
      emptyChangelogEntry: boolean
      nextVersion: string
      section: string
    }) =>
      | { readonly kind: 'refuse'; readonly message: string }
      | { readonly kind: 'section'; readonly section: string }
  },
  config: {
    readonly adviceNotes: readonly string[]
    readonly commits: readonly ConventionalCommit[]
    readonly date: string
    readonly emptyChangelogEntry: boolean
    readonly existingChangelog: string
    readonly nextVersion: string
    readonly repoUrl: string | undefined
  },
):
  | { readonly kind: 'refuse'; readonly message: string }
  | {
      readonly baseChangelog: string
      readonly kind: 'section'
      readonly promotedUnreleased: boolean
      readonly section: string
    } {
  const versionHeading = deps.changelogHeading(
    config.nextVersion,
    config.date,
    config.repoUrl,
  )
  const {
    baseChangelog,
    promotedUnreleased,
    section: composedSection,
  } = deps.composeChangelogReleaseSection({
    changelog: config.existingChangelog,
    commits: config.commits,
    date: config.date,
    repoUrl: config.repoUrl,
    version: config.nextVersion,
    versionHeading,
  })
  const sectioned = deps.ensureReleaseSectionEntries({
    emptyChangelogEntry: config.emptyChangelogEntry,
    nextVersion: config.nextVersion,
    section: deps.addBumpReleaseNotes(composedSection, config.adviceNotes),
  })
  if (sectioned.kind === 'refuse') {
    return sectioned
  }
  return {
    baseChangelog,
    kind: 'section',
    promotedUnreleased,
    section: sectioned.section,
  }
}
