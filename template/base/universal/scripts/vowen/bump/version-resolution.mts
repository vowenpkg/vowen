/**
 * @file Resolve minor defaults, optional patch advice, and authoritative
 *   committed version hints.
 */

import { maxVersion } from '@fleet/lib-stable/versions/range'
import { gt } from '@fleet/lib-stable/versions/compare'

import {
  changelogVersionHint,
  isPrereleaseVersion,
  nextChangelogVersion,
} from '../changelog/commits.mts'
import { loadKeelConfig } from '../paths.mts'
import { listChangelogVersionSections } from '../changelog/sections.mts'
import { npmCandidateChannel } from '../npm/release-target.mts'

import type { BumpLevel, ConventionalCommit } from '../changelog/commits.mts'

const EXACT_VERSION_PATTERN = /^\d+\.\d+\.\d+$/

export function isPreparedBumpRelease(config: {
  base: string
  changelog: string
  manifestVersion: string
  releaseAs: string | undefined
  writeOnly?: boolean | undefined
}): boolean {
  return (
    !config.releaseAs &&
    !changelogVersionHint(config.manifestVersion) &&
    gt(config.manifestVersion, config.base) &&
    listChangelogVersionSections(config.changelog).includes(
      config.manifestVersion,
    )
  )
}

export function isUnpublishedTaggedBumpRelease(config: {
  anchorKind: string
  anchorVersion: string | undefined
  changelog: string
  commitCount: number
  headSha: string
  manifestVersion: string
  publishedTimeMap: Readonly<Record<string, string>> | undefined
  releaseAs: string | undefined
  tagSha: string
  writeOnly: boolean
}): boolean {
  return (
    config.writeOnly &&
    !config.releaseAs &&
    config.anchorKind === 'tag' &&
    config.anchorVersion === config.manifestVersion &&
    config.commitCount === 0 &&
    config.headSha === config.tagSha &&
    !changelogVersionHint(config.manifestVersion) &&
    listChangelogVersionSections(config.changelog).includes(
      config.manifestVersion,
    ) &&
    config.publishedTimeMap !== undefined &&
    !Object.hasOwn(config.publishedTimeMap, config.manifestVersion)
  )
}

export function unpublishedChangelogReservation(config: {
  changelog: string
  manifestVersion: string
  publishedVersion: string | undefined
  releaseAs: string | undefined
  reservedVersion: string | undefined
  writeOnly: boolean
}): string | undefined {
  const hintedVersion =
    (npmCandidateChannel(config.manifestVersion) !== undefined
      ? config.manifestVersion
      : changelogVersionHint(config.manifestVersion)) ??
    (EXACT_VERSION_PATTERN.test(config.manifestVersion)
      ? config.manifestVersion
      : undefined)
  return config.writeOnly &&
    !config.releaseAs &&
    hintedVersion !== undefined &&
    hintedVersion === config.reservedVersion &&
    config.publishedVersion !== undefined &&
    gt(hintedVersion, config.publishedVersion) &&
    listChangelogVersionSections(config.changelog).includes(hintedVersion)
    ? hintedVersion
    : undefined
}

export function reservedBumpVersion(config: {
  changelog: string
  manifestVersion: string
  releaseAs?: string | undefined
  writeOnly: boolean
}): string | undefined {
  if (!config.writeOnly) {
    return undefined
  }
  if (
    npmCandidateChannel(config.releaseAs ?? '') !== undefined ||
    npmCandidateChannel(config.manifestVersion) !== undefined
  ) {
    return npmCandidateReservationFloor(config.changelog)
  }
  return changelogReservationFloor(config.changelog)
}

export function npmCandidateReservationFloor(
  changelog: string,
  options: { beforeVersion?: string | undefined } = {},
): string | undefined {
  return maxVersion(
    listChangelogVersionSections(changelog).filter(
      version =>
        (/^\d+\.\d+\.\d+$/u.test(version) ||
          npmCandidateChannel(version) !== undefined) &&
        (!options.beforeVersion || gt(options.beforeVersion, version)),
    ),
  )
}

export function changelogReservationFloor(
  changelog: string,
  options: { beforeVersion?: string | undefined } = {},
): string | undefined {
  const { beforeVersion } = options
  return maxVersion(
    listChangelogVersionSections(changelog).filter(
      version =>
        !isPrereleaseVersion(version) &&
        (!beforeVersion || gt(beforeVersion, version)),
    ),
  )
}

export function priorBumpReservation(
  changelog: string,
  manifestVersion: string,
): string | undefined {
  return changelogReservationFloor(changelog, {
    beforeVersion: changelogVersionHint(manifestVersion)
      ? undefined
      : manifestVersion,
  })
}

/**
 * Whether a committed prerelease hint may be released, and why not when it
 * cannot.
 *
 * A committed prerelease hint can name a major release. Its stable version
 * must advance past the released base.
 */
export function hintReleaseVerdict(
  hinted: string,
  base: string,
): { ok: true } | { ok: false; reason: string } {
  if (!gt(hinted, base)) {
    return {
      ok: false,
      reason:
        `which is not ahead of the last released version ${base} - it would ` +
        `re-publish or move backward. Name a version greater than ${base}.`,
    }
  }
  return { ok: true }
}

export function loadReleaseVersionPolicy(repoRoot: string): string | undefined {
  const config = loadKeelConfig(repoRoot)?.value as
    | { release?: { versionPolicy?: string | undefined } | undefined }
    | undefined
  return config?.release?.versionPolicy
}

/**
 * The version source, before it is turned into a landing version: a level to
 * increment the released base by, an outright version, or a refusal.
 */
export type BumpVersionChoice =
  | { readonly kind: 'refuse'; readonly message: string }
  | {
      readonly hintedVersion: string | undefined
      readonly kind: 'choice'
      readonly level: BumpLevel | undefined
      readonly levelLabel: string | undefined
      readonly logLines: readonly string[]
    }

/**
 * The bump's landing version, or the reason it refuses to name one.
 */
export type BumpVersionResolution =
  | {
      readonly kind: 'refuse'
      readonly logLines: readonly string[]
      readonly message: string
    }
  | {
      readonly kind: 'resolved'
      readonly level: BumpLevel | undefined
      readonly levelLabel: string | undefined
      readonly logLines: readonly string[]
      readonly nextVersion: string
    }

export type BumpVersionConfig = {
  readonly assistedLevel?: 'patch' | 'minor' | undefined
  readonly firstRelease?: boolean | undefined
  readonly anchorDescription: string
  readonly base: string
  readonly commits: readonly ConventionalCommit[]
  readonly manifestVersion: string
  readonly nightlyVersion?: string | undefined
  readonly placeholderVersion: string | undefined
  readonly releaseAs: string | undefined
  readonly versionPolicy: string | undefined
}

// An exact `--release-as X.Y.Z` names the landing version outright — the
// release pipeline forwards the USER-named version this way, since translating
// it into a level is lossy (the bump increments from the released base, never
// the manifest, so base+level can land somewhere other than the named
// version). Same guardrails as a committed hint.
function exactReleaseAsChoice(
  releaseAs: string,
  base: string,
): BumpVersionChoice {
  if (!gt(releaseAs, base)) {
    return {
      kind: 'refuse',
      message:
        'The requested version does not advance this release line.\n' +
        'Where: bump --release-as.\n' +
        `Current release: ${base}; Requested target: ${releaseAs}.\n` +
        'Fix: Choose the next patch or minor release on this line, ' +
        'or select the intended older release branch and channel.',
    }
  }
  const level = releaseVersionLevel(base, releaseAs)
  if (level === 'major') {
    return {
      kind: 'refuse',
      message:
        'The requested version advances the major release line.\n' +
        'Where: bump --release-as.\n' +
        `Current release: ${base}; Requested target: ${releaseAs}.\n` +
        'Fix: Commit an X.Y.Z-prerelease version hint to select a major release.',
    }
  }
  return {
    hintedVersion: releaseAs,
    kind: 'choice',
    level,
    levelLabel: undefined,
    logLines: [`--release-as names the exact landing version ${releaseAs}.`],
  }
}

export function releaseVersionLevel(base: string, target: string): BumpLevel {
  const { 0: baseMajor, 1: baseMinor } = base.split('.')
  const { 0: targetMajor, 1: targetMinor } = target.split('.')
  if (targetMajor !== baseMajor) {
    return 'major'
  }
  return targetMinor !== baseMinor ? 'minor' : 'patch'
}

// `--release-as <minor|patch|X.Y.Z>`.
function releaseAsChoice(
  releaseAs: string,
  base: string,
  manifestVersion: string,
): BumpVersionChoice {
  if (releaseAs === 'major') {
    return {
      kind: 'refuse',
      message:
        'Major releases require a committed X.Y.Z-prerelease version hint.',
    }
  }
  if (releaseAs === 'minor' || releaseAs === 'patch') {
    return {
      hintedVersion: undefined,
      kind: 'choice',
      level: releaseAs,
      levelLabel: undefined,
      logLines: [],
    }
  }
  const channel = npmCandidateChannel(releaseAs)
  if (channel !== undefined) {
    const coreVersion = releaseAs.slice(0, releaseAs.lastIndexOf('-'))
    const committedHint = /^(\d+\.\d+\.\d+)-prerelease$/u.exec(
      manifestVersion,
    )?.[1]
    if (committedHint !== undefined && committedHint !== coreVersion) {
      return {
        kind: 'refuse',
        message:
          `Requested ${channel} target ${releaseAs} conflicts with committed ` +
          `version hint ${manifestVersion}.`,
      }
    }
    if (!gt(releaseAs, base)) {
      return {
        kind: 'refuse',
        message:
          'The requested version does not advance this release line.\n' +
          'Where: bump --release-as.\n' +
          `Current release: ${base}; Requested target: ${releaseAs}.\n` +
          'Fix: choose an unused candidate ahead of the released and reserved versions.',
      }
    }
    const level = releaseVersionLevel(base, releaseAs)
    if (level === 'major' && committedHint !== coreVersion) {
      return {
        kind: 'refuse',
        message:
          'Major release candidates require a matching committed X.Y.Z-prerelease version hint.',
      }
    }
    return {
      hintedVersion: releaseAs,
      kind: 'choice',
      level,
      levelLabel: undefined,
      logLines: [`--release-as names the exact landing version ${releaseAs}.`],
    }
  }
  if (EXACT_VERSION_PATTERN.test(releaseAs)) {
    return exactReleaseAsChoice(releaseAs, base)
  }
  return {
    kind: 'refuse',
    message:
      `--release-as must be minor | patch, an exact X.Y.Z version, or an exact beta/rc candidate ` +
      `version (got "${releaseAs}").`,
  }
}

// A committed `X.Y.Z-prerelease` version in the manifest.
function hintedChoice(
  hinted: string,
  manifestVersion: string,
  base: string,
): BumpVersionChoice {
  if (
    releaseVersionLevel(base, hinted) === 'major' &&
    !/^\d+\.\d+\.\d+-prerelease$/.test(manifestVersion)
  ) {
    return {
      kind: 'refuse',
      message:
        'Major releases require a committed X.Y.Z-prerelease version hint.',
    }
  }
  const verdict = hintReleaseVerdict(hinted, base)
  if (!verdict.ok) {
    return {
      kind: 'refuse',
      message: `Version hint ${manifestVersion} names ${hinted}, ${verdict.reason}`,
    }
  }
  return {
    hintedVersion: hinted,
    kind: 'choice',
    level: releaseVersionLevel(base, hinted),
    levelLabel: undefined,
    logLines: [
      `Version hint found: ${manifestVersion} → releasing as ${hinted} ` +
        `(committed hint selects the release version).`,
    ],
  }
}

function placeholderBumpChoice(
  config: BumpVersionConfig,
  base: string,
  placeholderVersion: string | undefined,
): BumpVersionChoice {
  if (config.firstRelease && placeholderVersion) {
    return {
      hintedVersion: placeholderVersion,
      kind: 'choice',
      level: releaseVersionLevel(base, placeholderVersion),
      levelLabel: undefined,
      logLines: [],
    }
  }
  return {
    hintedVersion: config.assistedLevel ? undefined : placeholderVersion,
    kind: 'choice',
    level: config.assistedLevel === 'patch' ? 'patch' : 'minor',
    levelLabel: undefined,
    logLines: [],
  }
}

function bumpVersionChoice(config: BumpVersionConfig): BumpVersionChoice {
  const {
    base,
    manifestVersion,
    nightlyVersion,
    placeholderVersion,
    releaseAs,
  } = config
  if (nightlyVersion !== undefined) {
    if (releaseAs !== undefined) {
      return {
        kind: 'refuse',
        message:
          'Nightly version conflicts with --release-as. Fix: select one release target.',
      }
    }
    // An explicit nightly target has a date and sequence after its stable core.
    const match = /^(\d+\.\d+\.\d+)-nightly\.(\d{8})\.([1-9]\d*)$/u.exec(
      nightlyVersion,
    )
    if (!match || !gt(nightlyVersion, base)) {
      return {
        kind: 'refuse',
        message: `Invalid nightly version ${nightlyVersion}. Where: bump. Wanted X.Y.Z-nightly.YYYYMMDD.N ahead of ${base}. Fix: plan the next nightly from the registry ledger.`,
      }
    }
    const level = releaseVersionLevel(base, match[1]!)
    if (level === 'major' && manifestVersion !== `${match[1]}-prerelease`) {
      return {
        kind: 'refuse',
        message: 'Major nightlies require a committed X.Y.Z-prerelease hint.',
      }
    }
    return {
      hintedVersion: nightlyVersion,
      kind: 'choice',
      level,
      levelLabel: undefined,
      logLines: [`Nightly target: ${nightlyVersion}.`],
    }
  }
  const hinted = changelogVersionHint(manifestVersion)
  if (typeof releaseAs === 'string' && npmCandidateChannel(releaseAs)) {
    return releaseAsChoice(releaseAs, base, manifestVersion)
  }
  if (hinted) {
    return hintedChoice(hinted, manifestVersion, base)
  }
  if (typeof releaseAs === 'string') {
    return releaseAsChoice(releaseAs, base, manifestVersion)
  }
  if (placeholderVersion && !gt(placeholderVersion, base)) {
    return {
      kind: 'refuse',
      message: 'The placeholder version must advance the release base.',
    }
  }
  if (
    placeholderVersion &&
    releaseVersionLevel(base, placeholderVersion) === 'major'
  ) {
    return {
      kind: 'refuse',
      message:
        'Major releases require a committed X.Y.Z-prerelease version hint.',
    }
  }
  return placeholderBumpChoice(config, base, placeholderVersion)
}

/**
 * Resolve the version this bump lands on. Returns the landing version plus the
 * lines the caller logs, or a refusal message the caller reports with its own
 * `logger.fail` + exit code.
 */
export function resolveBumpVersion(
  config: BumpVersionConfig,
): BumpVersionResolution {
  config = {
    __proto__: null,
    ...config,
    base: config.firstRelease ? '0.0.0' : config.base,
  } as BumpVersionConfig
  const choice = bumpVersionChoice(config)
  if (choice.kind === 'refuse') {
    return { kind: 'refuse', logLines: [], message: choice.message }
  }
  const { hintedVersion, level, levelLabel } = choice
  const logLines = [
    config.placeholderVersion
      ? 'First release: no published base.'
      : `Current release: ${config.base}.`,
    ...choice.logLines,
  ]
  if (hintedVersion) {
    return {
      kind: 'resolved',
      level,
      levelLabel,
      logLines,
      nextVersion: hintedVersion,
    }
  }
  if (level) {
    return {
      kind: 'resolved',
      level,
      levelLabel,
      logLines,
      nextVersion: nextChangelogVersion(config.base, level),
    }
  }
  return {
    kind: 'refuse',
    logLines,
    message:
      `No user-visible commits since ${config.anchorDescription} — ` +
      `nothing to release (feat / fix / perf / breaking only). Land a ` +
      `user-visible change, or pass --release-as <minor|patch> to force.`,
  }
}
