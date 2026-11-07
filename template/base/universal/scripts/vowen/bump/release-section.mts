/**
 * @file The CHANGELOG side of a bump, lifted out of `bump.mts` main(): reclaim
 *   superseded draft sections before anything is decided, then guarantee the
 *   composed release section documents a user-visible change. Neither step
 *   picks a version; both take the landing version the caller already named.
 */

import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import { gt } from '@fleet/lib-stable/versions/compare'

import {
  changelogSectionHasEntries,
  UNRELEASED_HEADING,
  withChangelogEntry,
} from '../changelog/compose.mts'
import { dropChangelogUnreleasedSections } from '../changelog/sections.mts'
import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'

const logger = getDefaultLogger()

export type ReclaimDraftsConfig = {
  readonly base: string
  readonly changelog: string
  readonly changelogPath: string
  /**
   * `preview` leaves the file alone, the preview shape.
   */
  readonly writeMode: 'preview' | 'write'
}

/**
 * Reclaim stale draft sections before anything is decided. A section for a
 * version NEWER than the last release never shipped: it is a draft this bump
 * owns, written then superseded before it published (a re-cut at a different
 * number, a rejected staging entry, a release that stopped at approve).
 *
 * Gauged against the release BASE, not tag presence: plenty of real history
 * predates the tagging convention, and treating every untagged section as a
 * draft would delete shipped entries. Nothing at or below the base is ever
 * touched.
 *
 * Why this matters: leaving drafts behind blocks the release.
 * `changelog-is-commit-derived` wants the entry to carry every commit since
 * the last tag, while a bump that finds an existing section for its target
 * reports "already applied" and writes nothing — so the entry can never be
 * completed and the only way out is hand-editing a script-owned file.
 */
export function reclaimChangelogDrafts(config: ReclaimDraftsConfig): string {
  const { base, changelog, changelogPath, writeMode } = config
  const reclaimed = dropChangelogUnreleasedSections(changelog, v => gt(v, base))
  if (!reclaimed.dropped.length) {
    return changelog
  }
  logger.log(
    `Reclaiming ${reclaimed.dropped.length} unreleased CHANGELOG draft ` +
      `section(s) above ${base}: ${reclaimed.dropped.join(', ')}.`,
  )
  if (writeMode === 'write') {
    writeThroughMirrorLock(changelogPath, reclaimed.text)
  }
  return reclaimed.text
}

/**
 * The section a bump writes, or the reason it refuses to write one.
 */
export type ReleaseSectionOutcome =
  | { readonly kind: 'refuse'; readonly message: string }
  | { readonly kind: 'section'; readonly section: string }

/**
 * A release documents a user-visible change. An entry-less section (only
 * internal/chore commits, or a squash that collapsed the history) is a loud
 * stop, not a silent bare heading — remedy it, or opt into the canned entry.
 */
export function ensureReleaseSectionEntries(config: {
  readonly emptyChangelogEntry: string | undefined
  readonly nextVersion: string
  readonly section: string
}): ReleaseSectionOutcome {
  const { emptyChangelogEntry, nextVersion, section } = config
  if (changelogSectionHasEntries(section)) {
    return { kind: 'section', section }
  }
  const supplied = emptyChangelogEntry?.trim()
  if (!supplied) {
    return {
      kind: 'refuse',
      message: [
        `[bump] the CHANGELOG for ${nextVersion} has no user-visible entries.`,
        `  Fix: add the user-visible changes under "${UNRELEASED_HEADING}" in CHANGELOG.md and re-run,`,
        '  or re-run with --empty-changelog-entry "<what changed>".',
      ].join('\n'),
    }
  }
  logger.warn(
    `No user-visible changes derived for ${nextVersion} — recording the ` +
      `supplied entry: "${supplied}".`,
  )
  return { kind: 'section', section: withChangelogEntry(section, supplied) }
}

export type BumpSummaryConfig = {
  readonly anchorDescription: string
  readonly commitCount: number
  readonly currentVersion: string
  readonly forcedByReleaseAs: boolean
  readonly level: string | undefined
  readonly levelLabel: string | undefined
  readonly nextVersion: string
  readonly packageName: string | undefined
  readonly promotedUnreleased: boolean
}

/**
 * The one line naming what this bump does and where the version came from.
 */
export function bumpSummaryLine(config: BumpSummaryConfig): string {
  const {
    anchorDescription,
    commitCount,
    currentVersion,
    level,
    levelLabel,
    nextVersion,
    packageName,
    promotedUnreleased,
  } = config
  const forced = config.forcedByReleaseAs ? '; selected via --release-as' : ''
  const source = levelLabel ?? `release level: ${level}${forced}`
  const promoted = promotedUnreleased ? ' + promoted [Unreleased]' : ''
  return (
    `${packageName ?? 'package'}: manifest version: ${currentVersion}; ` +
    `target version: ${nextVersion} ` +
    `(${source}; ${commitCount} commit(s) since ${anchorDescription}${promoted})`
  )
}
