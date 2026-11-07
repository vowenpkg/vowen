/**
 * @file Detect the unreleased zero version without overriding committed hints.
 */

import { getDefaultLogger } from '@fleet/lib-stable/logger/default'

import { isPrereleaseVersion } from '../changelog/commits.mts'

const logger = getDefaultLogger()

/**
 * The version a package releases FIRST when it still carries the placeholder.
 */
export const FIRST_RELEASE_VERSION = '0.1.0'

const PLACEHOLDER_BASE_VERSION = '0.0.0'

/**
 * True when `version` is a scaffolded placeholder rather than a shipped
 * number: the literal `0.0.0`, or any prerelease form such as
 * `0.1.0-prerelease` or `1.0.0-rc.1`. Build metadata is stripped first —
 * semver puts it after `+`, so `0.0.0+build` is still `0.0.0`.
 */
export function isPlaceholderVersion(version: string): boolean {
  return (
    version.split('+')[0] === PLACEHOLDER_BASE_VERSION ||
    isPrereleaseVersion(version)
  )
}

export interface PlaceholderReleaseConfig {
  /**
   * Every `## <version>` section already in CHANGELOG.md. A changelog that
   * documents a shipped version outranks a placeholder-looking manifest.
   */
  changelogVersions?: readonly string[] | undefined
  /**
   * True when the release anchor resolved a PRIOR release — a reachable
   * release tag, or a registry-published version.
   */
  hasPriorRelease: boolean
  /**
   * The version-source manifest's current version.
   */
  manifestVersion: string
  /**
   * The operator's `--release-as` argument, verbatim and unparsed.
   */
  releaseAs?: string | undefined
}

export interface PlaceholderReleaseDecision {
  /**
   * Lines `bump.mts` prints so the operator sees the reasoning BEFORE the
   * write — a preview prints the identical set.
   */
  announcement: readonly string[]
  /**
   * True when the repo still carries the unreleased placeholder version.
   */
  placeholder: boolean
  /**
   * The version this decision LANDS, or `undefined` when the decision does not
   * own the version: a repo that already released, or a `--release-as` this
   * helper cannot parse. An unparseable argument is left to the CLI's own
   * validation, which fails loud.
   */
  version: string | undefined
  /**
   * A loud caution that never blocks the release.
   */
  warning: string | undefined
}

/**
 * Print a placeholder decision's reasoning before any write, so a preview
 * shows the identical set.
 */
export function announcePlaceholderRelease(
  decision: PlaceholderReleaseDecision,
): void {
  for (const line of decision.announcement) {
    logger.log(line)
  }
  if (decision.warning) {
    logger.warn(decision.warning)
  }
}

const NOT_PLACEHOLDER: PlaceholderReleaseDecision = {
  announcement: [],
  placeholder: false,
  version: undefined,
  warning: undefined,
}

/**
 * Decide what a bump releases when the package still carries the placeholder
 * version. Returns `NOT_PLACEHOLDER`-shaped output — `placeholder: false`,
 * `version: undefined` — for every repo that has already released, so the
 * caller's existing commit-derived path stays untouched.
 */
export function decidePlaceholderRelease(
  config: PlaceholderReleaseConfig,
): PlaceholderReleaseDecision {
  const { changelogVersions, hasPriorRelease, manifestVersion, releaseAs } = {
    __proto__: null,
    ...config,
  } as PlaceholderReleaseConfig
  const isPlaceholder =
    !hasPriorRelease &&
    (changelogVersions?.length ?? 0) === 0 &&
    isPlaceholderVersion(manifestVersion)
  if (!isPlaceholder) {
    return NOT_PLACEHOLDER
  }
  const detected =
    `Placeholder release state: the version source reads ${manifestVersion} ` +
    `and nothing has shipped yet — no release tag, no published version, no ` +
    `CHANGELOG version section.`
  return {
    announcement: [detected],
    placeholder: true,
    version:
      releaseAs === undefined && manifestVersion.split('+')[0] === '0.0.0'
        ? FIRST_RELEASE_VERSION
        : undefined,
    warning: undefined,
  }
}
