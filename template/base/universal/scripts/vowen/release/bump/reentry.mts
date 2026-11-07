/**
 * @file The bump's re-entry arm, lifted out of `bump.mts` main(). The whole
 *   release chain bumps EXACTLY ONCE: when the CHANGELOG already carries the
 *   section for the landing version, this run is a second pass and must not
 *   write a duplicate section (the CI --bump leg once re-derived the same 6.2.1
 *   and committed one). Three outcomes distinguish the shapes. The manifest
 *   already reads the version, so the run is a no-op. The manifest still
 *   carries the release HINT, so only the manifest side is finished. A
 *   hand-authored section sits ahead of the bump, and the compose step absorbs
 *   it as a legitimate accrual home.
 */

import { getDefaultLogger } from '@fleet/lib-stable/logger/default'

import { commitBumpedFiles, writeBumpedManifests } from './manifest-write.mts'
import { changelogVersionHint } from '../../changelog/commits.mts'
import { hasChangelogVersionSection } from '../../changelog/sections.mts'

import type { NpmWorkspaceLayout } from '../../registry/npm/workspace.mts'

const logger = getDefaultLogger()

/**
 * What the caller does next: `fresh` and `absorbed` both continue into the
 * compose step, `done` returns clean, `failed` returns with an exit code.
 */
export type BumpReentryOutcome = 'absorbed' | 'done' | 'failed' | 'fresh'

export type BumpReentryConfig = {
  readonly changelog: string
  readonly layout: NpmWorkspaceLayout
  readonly manifestVersion: string
  readonly nextVersion: string
  readonly packageJsonRaw: string
  readonly recomposeExistingSection?: boolean | undefined
  readonly rootPath: string
  readonly writeMode?: 'commit' | 'preview' | 'write-only' | undefined
}

// The changelog section landed but the version source still carries the
// release HINT (`X.Y.Z-prerelease`) — a member manifest joined the layout
// after the section was written, or an earlier run finalized only part of the
// tree. Complete the bump: finalize the manifest(s), never the changelog.
async function finalizeManifestHint(
  config: BumpReentryConfig,
): Promise<BumpReentryOutcome> {
  const { layout, manifestVersion, nextVersion, packageJsonRaw, rootPath } =
    config
  logger.log(
    `CHANGELOG.md already carries ${nextVersion}; finalizing the ` +
      `manifest hint ${manifestVersion} → ${nextVersion}.`,
  )
  if (config.writeMode === 'preview') {
    return 'done'
  }
  const write = await writeBumpedManifests({
    layout,
    nextVersion,
    packageJsonRaw,
    rootPath,
  })
  if (write.kind === 'lockstep-failed') {
    return 'failed'
  }
  const { manifests } = write
  if (config.writeMode === 'write-only') {
    logger.success(
      `Finalized ${manifests.join(' + ')} at ${nextVersion} ` +
        '(--write-only: no commit). The provenance workflow commits these via the GitHub API.',
    )
    return 'done'
  }
  const commit = await commitBumpedFiles({
    files: manifests,
    nextVersion,
    rootPath,
  })
  if (!commit.ok) {
    for (const message of commit.messages) {
      logger.fail(message)
    }
    return 'failed'
  }
  logger.success(
    `Finalized ${manifests.join(' + ')} at ${nextVersion}. Push, then ` +
      `trigger the publish workflow (stage), then ` +
      `\`node scripts/vowen/npm/publish/run-cli.mts --approve\` to promote.`,
  )
  return 'done'
}

/**
 * Decide whether this run is a re-entry over an already-written CHANGELOG
 * section, and finish the bump when only the manifest side is outstanding.
 */
export async function resolveBumpReentry(
  config: BumpReentryConfig,
): Promise<BumpReentryOutcome> {
  const { changelog, manifestVersion, nextVersion } = config
  if (!hasChangelogVersionSection(changelog, nextVersion)) {
    return 'fresh'
  }
  if (config.recomposeExistingSection) {
    logger.log(
      `CHANGELOG.md already carries the unpublished ${nextVersion} section; ` +
        'recomposing it with the complete commit-derived release notes.',
    )
    return 'absorbed'
  }
  if (manifestVersion === nextVersion) {
    logger.success(
      `Bump already applied: package.json reads ${nextVersion} and ` +
        `CHANGELOG.md already has its section — nothing to write.`,
    )
    return 'done'
  }
  if (changelogVersionHint(manifestVersion) === nextVersion) {
    return await finalizeManifestHint(config)
  }
  // A hand-authored (or restored) `## [nextVersion]` section ahead of the
  // manifest bump is a legitimate accrual home, same standing as
  // [Unreleased]: composeChangelogReleaseSection absorbs it into the union,
  // preserving its date. Fall through and complete the bump instead of
  // failing — the half-bump this guard once caught is the section landing
  // WITH a mismatched already-released manifest, which the re-entry no-op
  // above still catches.
  logger.log(
    `CHANGELOG.md already carries a ${nextVersion} section; absorbing it ` +
      `into the composed release section and completing the bump.`,
  )
  return 'absorbed'
}
