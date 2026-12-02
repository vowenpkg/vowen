/**
 * @file Prepare the reserved release version and union generated and
 *   handwritten changelog notes.
 */

import path from 'node:path'
import process from 'node:process'

import { findBackupBranchesWithUnreleasedCommits } from '../../backup/branches/naming.mts'
import {
  addBumpReleaseNotes,
  resolveBumpReleaseAdvice,
} from '../../bump/aiah-release.mts'
import { BUMP_USAGE } from '../../bump/invocation.mts'
import {
  announcePlaceholderRelease,
  decidePlaceholderRelease,
} from '../../bump/placeholder-release.mts'
import {
  bumpSummaryLine,
  ensureReleaseSectionEntries,
  reclaimChangelogDrafts,
} from '../../bump/release-section.mts'
import {
  isPreparedBumpRelease,
  isUnpublishedTaggedBumpRelease,
  loadReleaseVersionPolicy,
  releaseVersionLevel,
  reservedBumpVersion,
  resolveBumpVersion,
  unpublishedChangelogReservation,
} from '../../bump/version-resolution.mts'
import {
  changelogHeading,
  composeChangelogReleaseSection,
} from '../../changelog/compose.mts'
import { changelogRepoUrl } from '../../changelog/links.mts'
import {
  insertChangelogVersionSection,
  listChangelogVersionSections,
} from '../../changelog/sections.mts'
import {
  deriveReleaseCommits as deriveAnchoredReleaseCommits,
  describeAnchor,
  findVersionFlipCommit as findAnchorVersionFlipCommit,
} from '../../lib/release-anchor.mts'
import { ensurePublishedReleaseHistory } from '../../lib/release-history.mts'
import { REPO_ROOT } from '../../paths.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import { getScriptArgs, getScriptLogger } from '../../process/script-output.mts'
import {
  fetchLatestPublishedVersionChecked,
  fetchPreviousSameMajorNpmSource,
  fetchRegistryReleaseState,
} from '../../registry/npm/registry.mts'
import { resolveNpmWorkspaceLayout } from '../../registry/npm/workspace.mts'
import { runCapture } from '../../registry/shared.mts'

import { DIRTY_TREE_POLICIES } from './dirty-tree.mts'
import { writeAndCommitBump } from './manifest-write.mts'
import { resolveBumpReentry } from './reentry.mts'
import {
  buildBumpResult,
  collectCommitTouchedFiles,
  emitBackupBranchesWarning,
  emitDerivationInvisibleWarning,
  filterInvisibleSrcCommits,
  resolveBumpMainContextWith,
} from './run-helpers.mts'
import {
  composeValidatedBumpSection,
  createNpmReleaseLane,
  deriveNpmReleaseCommits,
  evaluatePreparedBumpResume,
  finishBumpWriteWith,
  resolveBumpLandingVersionWith,
} from './run-lane.mts'
import { packageRepositoryUrl, resolveBumpSubject } from './subject.mts'

import type { BackupBranchGitExec } from '../../backup/branches/naming.mts'
import type { ConventionalCommit } from '../../changelog/commits.mts'
import type {
  ReleaseDerivation,
  ReleaseLane,
} from '../../lib/release-anchor.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import type { ScriptResult } from '../../process/script-result.mts'
import type { NpmWorkspaceLayout } from '../../registry/npm/workspace.mts'
import type { DirtyTreePolicy } from './dirty-tree.mts'

const logger = getScriptLogger()
const rootPath = REPO_ROOT

export function bumpReadmePath(
  layout: NpmWorkspaceLayout,
  root: string,
): string {
  return layout.subject?.readmePath ?? path.join(root, 'README.md')
}

/**
 * The npm binding of the shared anchor chain (`lib/release-anchor.mts`).
 */
export function npmReleaseLane(
  packageName: string | undefined,
  manifestPath = 'package.json',
): ReleaseLane {
  return createNpmReleaseLane(
    {
      ensurePublishedReleaseHistory,
      fetchLatestPublishedVersionChecked,
      fetchPreviousSameMajorNpmSource,
      fetchRegistryReleaseState,
    },
    packageName,
    manifestPath,
  )
}

/**
 * The commit that flipped the repo's version-source manifest to `version`.
 */
export async function findVersionFlipCommit(
  version: string,
  cwd: string = rootPath,
): Promise<string | undefined> {
  const layout = resolveNpmWorkspaceLayout(cwd)
  return await findAnchorVersionFlipCommit(
    npmReleaseLane(undefined, layout.versionSource.relManifestPath),
    version,
    cwd,
  )
}

/**
 * Single npm-lane derivation code path shared by `bump/run.mts` and
 * `check/changelog-is-commit-derived.mts`.
 */
export async function deriveReleaseCommits(config: {
  cwd?: string | undefined
  manifestPath?: string | undefined
  manifestVersion: string
  reservedVersion?: string | undefined
  packageName?: string | undefined
}): Promise<ReleaseDerivation | undefined> {
  return await deriveNpmReleaseCommits(
    {
      buildLane: npmReleaseLane,
      defaultCwd: rootPath,
      deriveAnchoredReleaseCommits,
    },
    config,
  )
}

export function invisibleSrcCommits(
  commits: readonly ConventionalCommit[],
  touchedFiles: ReadonlyMap<string, readonly string[]>,
  srcDir = 'src',
): ConventionalCommit[] {
  return filterInvisibleSrcCommits(commits, touchedFiles, srcDir)
}

export async function collectTouchedFiles(
  hashes: readonly string[],
  cwd: string,
): Promise<Map<string, string[]>> {
  return await collectCommitTouchedFiles(hashes, cwd, runCapture)
}

export function warnDerivationInvisibleCommits(
  invisible: readonly ConventionalCommit[],
  anchorLabel: string,
): void {
  emitDerivationInvisibleWarning(invisible, anchorLabel, logger)
}

export async function warnBackupBranchesWithUnreleased(
  baseRef: string,
  exec: BackupBranchGitExec,
): Promise<void> {
  await emitBackupBranchesWarning(
    baseRef,
    exec,
    findBackupBranchesWithUnreleasedCommits,
    logger,
  )
}

export interface BumpMainOptions {
  readonly dirtyTreePolicy?: DirtyTreePolicy | undefined
}

export async function main(
  options: BumpMainOptions = {},
): Promise<ScriptResult | undefined> {
  const context = await resolveBumpMainContextWith({
    deriveReleaseCommits,
    describeAnchor,
    execCapture: runCapture,
    getArgs: getScriptArgs,
    logger,
    reservedBumpVersion,
    resolveBumpSubject,
    rootPath,
    setExitCode: code => {
      process.exitCode = code
    },
    warnBackupBranches: warnBackupBranchesWithUnreleased,
  })
  if (!context) {
    return undefined
  }
  const {
    anchor,
    anchorDescription,
    base,
    changelogPath,
    commits,
    derivation,
    dryRun,
    emptyChangelogEntry,
    layout,
    manifestVersion,
    nightlyVersion,
    originalChangelog,
    pkg,
    pkgRaw,
    releaseAs,
    reservedVersion,
    writeOnly,
  } = context
  const resume = await evaluatePreparedBumpResume(
    {
      execCapture: runCapture,
      fetchRegistryReleaseState,
      isPreparedBumpRelease,
      isUnpublishedTaggedBumpRelease,
      logSuccess: message => logger.success(message),
      rootPath,
      unpublishedChangelogReservation,
    },
    {
      derivation,
      manifestVersion,
      originalChangelog,
      packageName: pkg.name,
      releaseAs,
      reservedVersion,
      writeOnly,
    },
  )
  if (resume.kind === 'done') {
    return undefined
  }
  const reservationVersion =
    resume.kind === 'reservation' ? resume.version : undefined

  const placeholderRelease = decidePlaceholderRelease({
    changelogVersions: listChangelogVersionSections(originalChangelog),
    hasPriorRelease: anchor.kind !== 'first-release',
    manifestVersion,
    releaseAs,
  })
  announcePlaceholderRelease(placeholderRelease)

  const advice = await resolveBumpReleaseAdvice(commits, rootPath, {
    firstRelease: anchor.kind === 'first-release',
  })
  const resolution = resolveBumpLandingVersionWith(
    {
      loadReleaseVersionPolicy,
      releaseVersionLevel,
      resolveBumpVersion,
      rootPath,
    },
    {
      anchorDescription,
      assistedLevel: advice.level,
      base,
      commits,
      firstRelease: anchor.kind === 'first-release',
      manifestVersion,
      nightlyVersion,
      placeholderVersion: placeholderRelease.version,
      publishedVersion: derivation.publishedVersion,
      releaseAs,
      reservationVersion,
    },
  )
  for (const line of resolution.logLines) {
    logger.log(line)
  }
  if (resolution.kind === 'refuse') {
    logger.fail(resolution.message)
    process.exitCode = 1
    return undefined
  }
  const { level, levelLabel, nextVersion } = resolution
  const repoUrl = changelogRepoUrl(packageRepositoryUrl(pkg))
  const date = new Date().toISOString().slice(0, 10)
  const existingChangelog = reclaimChangelogDrafts({
    base,
    changelog: originalChangelog,
    changelogPath,
    writeMode: dryRun ? 'preview' : 'write',
  })

  const reentry = await resolveBumpReentry({
    changelog: existingChangelog,
    layout,
    manifestVersion,
    nextVersion,
    packageJsonRaw: pkgRaw,
    recomposeExistingSection: reservationVersion !== undefined,
    rootPath,
    writeMode: dryRun ? 'preview' : writeOnly ? 'write-only' : 'commit',
  })
  if (reentry === 'done') {
    return undefined
  }
  if (reentry === 'failed') {
    process.exitCode = 1
    return undefined
  }
  const sectioned = composeValidatedBumpSection(
    {
      addBumpReleaseNotes,
      changelogHeading,
      composeChangelogReleaseSection,
      ensureReleaseSectionEntries,
    },
    {
      adviceNotes: advice.notes,
      commits,
      date,
      emptyChangelogEntry,
      existingChangelog,
      nextVersion,
      repoUrl,
    },
  )
  if (sectioned.kind === 'refuse') {
    logger.fail(sectioned.message)
    process.exitCode = 1
    return undefined
  }
  const { baseChangelog, promotedUnreleased, section } = sectioned

  logger.log(
    bumpSummaryLine({
      anchorDescription,
      commitCount: commits.length,
      currentVersion: manifestVersion,
      forcedByReleaseAs: Boolean(releaseAs),
      level,
      levelLabel,
      nextVersion,
      packageName: pkg.name,
      promotedUnreleased,
    }),
  )
  logger.log('')
  logger.log(section)
  logger.log('')

  const structuredResult = buildBumpResult({
    changelogPath,
    dryRun,
    layout,
    level,
    manifestVersion,
    nextVersion,
    pkgName: pkg.name,
    releaseAs,
    reservationVersion,
    rootPath,
    writeOnly,
  })

  return await finishBumpWriteWith(
    {
      bumpReadmePath,
      execCapture: runCapture,
      insertChangelogVersionSection,
      logSuccess: message => logger.success(message),
      rootPath,
      setExitCode: code => {
        process.exitCode = code
      },
      writeAndCommitBump,
    },
    {
      baseChangelog,
      changelogPath,
      dirtyTreePolicy:
        options.dirtyTreePolicy ?? DIRTY_TREE_POLICIES.CLEAN_REQUIRED,
      dryRun,
      layout,
      nextVersion,
      pkgName: pkg.name,
      pkgRaw,
      section,
      structuredResult,
      writeOnly,
    },
  )
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'derive the next version from the conventional commits since the last release, write package.json + CHANGELOG.md, and commit the bump',
  help: BUMP_USAGE,
  intents: ['generate changelog', 'write changelog', 'bump release version'],
  json: 'result',
  replaces: ['npm version'],
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
