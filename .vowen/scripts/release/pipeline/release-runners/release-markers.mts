/**
 * @file The OBSERVABLE release markers — the `v<version>` tag on origin and a
 *   PUBLISHED (undrafted) GitHub release — and the probe that reads them.
 *   A release receipt is a claim; these two refs are the evidence, so every
 *   claim is settled by reading them. An exit code is not evidence: `gh release
 *   view` exits 0 for a DRAFT, and a draft is invisible to everyone but the
 *   maintainers. The signed version tag is reserved before staging; the
 *   immutable GitHub release is created only after the approved stage is
 *   approved and published. A draft therefore counts as NO release here.
 *   Versions 7.0.0 and 7.0.1 of the lib package both went public on npm
 *   carrying neither marker while the pipeline reported the release stage
 *   done — that is the failure these two reads exist to make impossible.
 *   Same suspicion the verify stage already applies to an unauthenticated
 *   `pnpm stage list` parsing as EMPTY: silence is not a verdict.
 *   Pure parsing/formatting is split from the two reads so tests drive the
 *   verdict table without a network.
 */

export interface CaptureResult {
  code: number
  stdout: string
}

export interface ReleaseMarkers {
  /**
   * A published, undrafted GitHub release exists for the tag.
   */
  hasRelease: boolean
  /**
   * `refs/tags/v<version>` resolves on origin.
   */
  hasTag: boolean
  /**
   * A GitHub release object exists but is still a DRAFT — reported separately
   * from plain absence because the fix differs: publish the draft rather than
   * cut a release.
   */
  isDraft: boolean
}

export interface ReleaseMarkerProbe extends ReleaseMarkers {
  /**
   * Evidence line naming what was read and what it said.
   */
  detail: string
  /**
   * True only when the tag is on origin AND the release is published.
   */
  ok: boolean
}

/**
 * Human-readable list of what is missing, for the four-part failure message.
 * Pure.
 */
export function formatMissingMarkers(config: {
  markers: ReleaseMarkers
  version: string
}): string {
  const cfg = { __proto__: null, ...config } as typeof config
  const tag = `v${cfg.version}`
  const missing: string[] = []
  if (!cfg.markers.hasTag) {
    missing.push(`no ${tag} tag on origin`)
  }
  if (cfg.markers.isDraft) {
    missing.push(`the GitHub release for ${tag} is still a DRAFT`)
  } else if (!cfg.markers.hasRelease) {
    missing.push(`no published GitHub release for ${tag}`)
  }
  return missing.join(' and ')
}

/**
 * Parse `gh release view <tag> --json tagName,isDraft`. Returns undefined on
 * anything unparseable — an unreadable answer is never a yes. Pure.
 */
export function parseReleaseView(
  stdout: string,
): { isDraft: boolean; tagName: string } | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return undefined
  }
  if (!parsed || typeof parsed !== 'object') {
    return undefined
  }
  const view = parsed as {
    isDraft?: unknown | undefined
    tagName?: unknown | undefined
  }
  if (typeof view.tagName !== 'string' || !view.tagName) {
    return undefined
  }
  // A missing isDraft is treated as DRAFT: the field is the whole point of the
  // read, and absent evidence must not read as published.
  return {
    isDraft: view.isDraft !== false,
    tagName: view.tagName,
  }
}

/**
 * Read both markers for a version: `git ls-remote --tags origin` for the tag,
 * `gh release view` for the release. A draft counts as NO release.
 */
export async function probeReleaseMarkers(config: {
  cwd: string
  runCapture: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<CaptureResult>
  version: string
}): Promise<ReleaseMarkerProbe> {
  const cfg = { __proto__: null, ...config } as typeof config
  const tag = `v${cfg.version}`
  const remote = await cfg.runCapture(
    'git',
    ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`],
    cfg.cwd,
  )
  const hasTag = remote.code === 0 && remote.stdout.includes(`refs/tags/${tag}`)
  const view = await cfg.runCapture(
    'gh',
    ['release', 'view', tag, '--json', 'tagName,isDraft'],
    cfg.cwd,
  )
  const parsed = view.code === 0 ? parseReleaseView(view.stdout) : undefined
  const isDraft = parsed?.isDraft === true
  const hasRelease = parsed !== undefined && !isDraft
  const markers: ReleaseMarkers = { hasRelease, hasTag, isDraft }
  const ok = hasTag && hasRelease
  return {
    ...markers,
    detail: ok
      ? `tag ${tag} on origin + published GitHub release confirmed by read-back`
      : `read-back found ${formatMissingMarkers({ markers, version: cfg.version })}`,
    ok,
  }
}
