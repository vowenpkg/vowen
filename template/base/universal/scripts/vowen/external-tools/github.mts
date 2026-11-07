import { isObject } from '@fleet/lib-stable/objects/predicates'
/**
 * @file GitHub-release path of the external-tools updater: fetch the newest
 *   soak-cleared GitHub release for a tool and plan the version plus
 *   per-platform-integrity rewrite. Split out of `update.mts` so the npm path
 *   and orchestration stay in
 *   the main file; the leaf network/SRI helpers (curlSha512 /
 *   hexToSri) and shared types are imported from it
 *   (function-import cycle; nothing runs at module load, so ESM resolves it).
 */

import { compare } from '@fleet/lib-stable/versions/compare'
import { coerceVersion } from '@fleet/lib-stable/versions/parse'
import { fetchGitHub } from '@fleet/lib-stable/github/request'

import { SOAK_MINUTES } from '../constants/soak.mts'
import { isKeelSourcedRepository } from '../constants/vowen-scopes.mts'
import {
  curlAssetDigests,
  curlSha512,
  fetchNpmVersionIntegrity,
  hexToSri,
  isForwardBump,
} from './update.mts'
import type {
  GithubReleaseTool,
  PlatformEntry,
  SoakBypass,
  ToolUpdate,
} from './update.mts'

import { isSoakExcluded } from '../soak-rules.mts'

export const GITHUB_RELEASES_TIMEOUT_MS = 380_000

/**
 * Build the inline soak-bypass annotation for a release adopted while still
 * inside the soak window, or `undefined` once it has cleared (so a stale bypass
 * is dropped). Pure — the caller supplies the release date, soak window, and
 * clock. Dates are `YYYY-MM-DD` (what the install-time soak check +
 * soak-pin-needs-annotation expect).
 */
export function computeSoakBypass(config: {
  newVersion: string
  nowMs: number
  publishedAt: string
  soakMinutes: number
}): SoakBypass | undefined {
  const cfg = { __proto__: null, ...config } as typeof config
  const publishedMs = Date.parse(cfg.publishedAt)
  if (!Number.isFinite(publishedMs)) {
    return undefined
  }
  const soakMs = SOAK_MINUTES * 60_000
  // Cleared the soak → no bypass needed.
  if (publishedMs <= cfg.nowMs - soakMs) {
    return undefined
  }
  const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10)
  return {
    published: isoDay(publishedMs),
    removable: isoDay(publishedMs + soakMs),
    version: cfg.newVersion,
  }
}

export interface GithubRelease {
  tag_name: string
  draft: boolean
  prerelease: boolean
  published_at: string
  assets: Array<{
    name: string
    browser_download_url: string
    digest?: string | null | undefined
  }>
}

export interface PickNewestSoakedReleaseDeps {
  requiredAssets?: { version: string; names: readonly string[] } | undefined
  releases?: unknown | undefined
}

/**
 * Pick the HIGHEST-SEMVER GitHub release for `owner/repo` that has cleared the
 * soak window (`published_at` older than the soak time, unless bypassed). Skips
 * drafts, prereleases, and non-semver tags. Highest-semver — NOT newest by
 * publish date — so an old-line LTS patch published after a newer major never
 * shadows it, which would drive a major downgrade the caller then refuses.
 */
export function pickNewestSoakedRelease(
  repository: string,
  soakMinutes: number,
  soakExclude: readonly string[],
  toolName: string,
  deps?: PickNewestSoakedReleaseDeps | undefined,
): GithubRelease | undefined {
  const opts = {
    __proto__: null,
    ...deps,
  }
  // `repository` shape is `github:owner/repo`.
  const slug = repository.startsWith('github:')
    ? repository.slice('github:'.length)
    : repository
  const data = opts.releases
  const releases = Array.isArray(data)
    ? data.map((value: unknown): GithubRelease => {
        if (
          !isObject(value) ||
          typeof value['tag_name'] !== 'string' ||
          typeof value['published_at'] !== 'string' ||
          typeof value['draft'] !== 'boolean' ||
          typeof value['prerelease'] !== 'boolean' ||
          !Array.isArray(value['assets'])
        ) {
          throw new Error('Invalid GitHub release metadata')
        }
        const assets = value['assets'].map((asset: unknown) => {
          if (
            !isObject(asset) ||
            typeof asset['name'] !== 'string' ||
            typeof asset['browser_download_url'] !== 'string' ||
            (asset['digest'] !== undefined &&
              asset['digest'] !== null &&
              typeof asset['digest'] !== 'string')
          ) {
            throw new Error('Invalid GitHub release asset metadata')
          }
          return {
            __proto__: null,
            name: asset['name'],
            browser_download_url: asset['browser_download_url'],
            ...(typeof asset['digest'] === 'string' || asset['digest'] === null
              ? { digest: asset['digest'] }
              : {}),
          }
        })
        return {
          tag_name: value['tag_name'],
          published_at: value['published_at'],
          draft: value['draft'],
          prerelease: value['prerelease'],
          assets,
        }
      })
    : undefined
  if (!releases) {
    // A successful fetch returns a JSON array, possibly empty; `undefined`
    // means curl errored or the body didn't parse. FAIL LOUD — never treat a
    // fetch failure as "no newer release", which silently reports "already
    // current" and skips the bump (the pnpm-11.9 false-green this repo's
    // code-first-then-ai rule exists to stop).
    throw new Error(
      `GitHub releases response for ${slug} is invalid.\n` +
        `  Where: GET /repos/${slug}/releases\n` +
        `  Saw:   expected a release array.\n` +
        `  Fix:   check GitHub reachability and the API response shape.`,
    )
  }
  // Bypass the soak window when the repo is keel-owned (internal repos like
  // example-org/sfw-free go through Keel's own provenance pipeline; the 7-day
  // soak there just makes keel adoption lag our publish cadence) OR the tool's
  // entry name is in the workspace's `minimumReleaseAgeExclude` — the SAME
  // bypass surface pnpm honors, read via soak-rules. Keel-repo source of
  // truth: scripts/constants/vowen-scopes.mts KEEL_GITHUB_ORGS.
  const bypass =
    isKeelSourcedRepository(repository) ||
    isSoakExcluded(toolName, undefined, soakExclude)
  const cutoff = bypass ? Date.now() : Date.now() - soakMinutes * 60_000
  const cleared = releases.filter(r => {
    if (r.draft || r.prerelease || !coerceVersion(r.tag_name)) {
      return false
    }
    const t = Date.parse(r.published_at)
    if (!Number.isFinite(t) || t > cutoff) {
      return false
    }
    const required = opts.requiredAssets
    if (required) {
      const version = releaseTagToVersion(r.tag_name, required.version)
      return required.names.every(name =>
        r.assets.some(
          asset =>
            asset.name === name.replaceAll(required.version, () => version),
        ),
      )
    }
    return true
  })
  if (cleared.length === 0) {
    return undefined
  }
  // Highest SEMVER wins, NOT newest by publish date: a maintainer may ship an
  // old-line LTS patch (e.g. pnpm 10.34.5) AFTER a newer major (11.11.0), and
  // newest-by-date would pick the patch — a major downgrade the caller refuses.
  // Tags are `vX.Y.Z`; coerce, non-null after the filter above + compare(b,a)
  // for descending order.
  cleared.sort(
    (a, b) =>
      compare(coerceVersion(b.tag_name)!, coerceVersion(a.tag_name)!) ?? 0,
  )
  return cleared[0]
}

export async function fetchGitHubReleases(
  repository: string,
): Promise<unknown> {
  const slug = repository.startsWith('github:')
    ? repository.slice('github:'.length)
    : repository
  return await fetchGitHub<unknown>(
    `https://api.github.com/repos/${slug}/releases?per_page=100`,
    {
      headers: { 'User-Agent': 'keel-update-external-tools' },
      timeout: GITHUB_RELEASES_TIMEOUT_MS,
    },
  )
}

/**
 * Normalize a GitHub release tag into the version string a manifest stores,
 * preserving the pin's own `v` convention. Upstreams tag three ways the keel
 * already pins against: bare `0.12.0`, `v`-prefixed `v1.15.0`, and
 * name-prefixed `kani-0.67.0`. Coercing covers all three, so a name-prefixed
 * tag no longer lands in `version` verbatim — which previously turned an
 * already-current kani into a `0.67.0` → `kani-0.67.0` "bump" and derived
 * `kani-kani-0.67.0-…` asset names that cannot resolve. Falls back to a
 * leading-`v` strip when the tag cannot be coerced at all.
 */
export function releaseTagToVersion(
  tag: string,
  currentVersion: string,
): string {
  const bare = coerceVersion(tag) ?? tag.replace(/^v/, '')
  return currentVersion.startsWith('v') ? `v${bare}` : bare
}

// All fields optional: planGithubUpdate spreads these over real-function
// defaults and casts the result to Required, so a caller, a test, overrides
// only the deps it cares about.
export interface PlanGithubUpdateDeps {
  fetchNpmVersionIntegrity?:
    | ((name: string, version: string) => Promise<string | undefined>)
    | undefined
  pickNewestSoakedRelease?:
    | ((
        repository: string,
        soakMinutes: number,
        soakExclude: readonly string[],
        toolName: string,
        deps?: PickNewestSoakedReleaseDeps | undefined,
      ) => GithubRelease | undefined)
    | undefined
  fetchGitHubReleases?: ((repository: string) => Promise<unknown>) | undefined
  curlSha512?: ((url: string) => string | undefined) | undefined
  curlAssetDigests?:
    | ((url: string) => { sha256: string; sha512: string } | undefined)
    | undefined
  hexToSri?: ((hex: string) => string) | undefined
}

// `PlanGithubUpdateDeps` with every override resolved to its real default, the
// shape the plan's helpers actually call.
type ResolvedGithubUpdateDeps = {
  [K in keyof PlanGithubUpdateDeps]-?: NonNullable<PlanGithubUpdateDeps[K]>
}

// What a plan helper needs to name one release's assets: the tool, the release
// it is pinned to, and the npm tarball name that marks the npm-sourced entry.
interface GithubAssetContext {
  name: string
  npmTarballAsset: string
  slug: string
  tag: string
}

/**
 * Recheck every pinned asset's integrity against the live release and report
 * the drift as change lines. Surfaces release-bytes drift even when the version
 * is unchanged and fails closed when a current asset cannot be verified.
 */
async function assetIntegrityDriftChanges(
  platforms: GithubReleaseTool['platforms'],
  version: string,
  deps: ResolvedGithubUpdateDeps,
  config: GithubAssetContext,
  releaseAssets: GithubRelease['assets'],
): Promise<string[]> {
  const { name, npmTarballAsset, slug, tag } = config
  const changes: string[] = []
  const repairs: Record<string, string> = Object.create(null)
  for (const [arch, entry] of Object.entries(platforms)) {
    if (entry.asset === npmTarballAsset) {
      const liveIntegrity = await deps.fetchNpmVersionIntegrity(name, version)
      if (!liveIntegrity) {
        throw new Error(
          `${name}: ${arch} npm integrity verification failed for ${name}@${version}.`,
        )
      }
      if (liveIntegrity !== entry.integrity) {
        throw new Error(
          `${name}: immutable release integrity drift detected at ${tag}. ` +
            `Saw ${arch} (npm) ${entry.integrity} → ${liveIntegrity}; wanted the manifest integrity to match npm. ` +
            `Fix: investigate the replaced release asset before changing any pin.`,
        )
      }
      continue
    }
    const assetUrl = `https://github.com/${slug}/releases/download/${tag}/${entry.asset}`
    const liveDigests = deps.curlAssetDigests(assetUrl)
    if (!liveDigests) {
      throw new Error(
        `${name}: ${arch} asset verification failed for "${entry.asset}" at ${tag}.`,
      )
    }
    const liveIntegrity = deps.hexToSri(liveDigests.sha512)
    if (liveIntegrity !== entry.integrity) {
      const publisherDigest = releaseAssets.find(
        asset => asset.name === entry.asset,
      )?.digest
      const match =
        typeof publisherDigest === 'string'
          ? /^sha256:([a-f0-9]{64})$/i.exec(publisherDigest)
          : undefined
      if (!match || match[1]!.toLowerCase() !== liveDigests.sha256) {
        throw new Error(
          `${name}: ${arch} immutable release integrity drift detected at ${tag}. ` +
            `Saw ${entry.integrity} → ${liveIntegrity}; GitHub SHA-256 proof was missing, invalid, or mismatched. ` +
            `Fix: investigate the release asset before changing the pin.`,
        )
      }
      changes.push(
        `${arch} integrity repaired from verified GitHub SHA-256: ${entry.integrity} → ${liveIntegrity}`,
      )
      repairs[arch] = liveIntegrity
    }
  }
  for (const [arch, integrity] of Object.entries(repairs)) {
    platforms[arch]!.integrity = integrity
  }
  return changes
}

/**
 * The npm-sourced platform entry for a new version: rename the tarball to the
 * new version and take its integrity from the npm registry, not the GitHub
 * release. Missing registry integrity aborts the update before any platform
 * map or version can be committed.
 */
async function rebuiltNpmPlatformEntry(
  entry: PlatformEntry,
  arch: string,
  newVersion: string,
  deps: ResolvedGithubUpdateDeps,
  config: Pick<GithubAssetContext, 'name'>,
): Promise<{ entry: PlatformEntry; changes: string[] }> {
  const { name } = config
  const newAsset = `${name}-${newVersion}.tgz`
  const integrity = await deps.fetchNpmVersionIntegrity(name, newVersion)
  if (!integrity) {
    throw new Error(
      `${name}: ${arch} npm integrity fetch failed for ${name}@${newVersion}. ` +
        `Saw no registry integrity; wanted the new asset and integrity pair. ` +
        `Fix: confirm the published npm version, then retry.`,
    )
  }
  const changes =
    integrity === entry.integrity
      ? []
      : [
          `${arch} (npm) integrity: ${entry.integrity.slice(0, 18)}… → ${integrity.slice(0, 18)}…`,
        ]
  return { changes, entry: { ...entry, asset: newAsset, integrity } }
}

/**
 * The GitHub-sourced platform entry for a new version. A version-embedded asset
 * name is regenerated (trufflehog_3.93.8_… → trufflehog_3.95.7_…) so the fetch
 * targets the NEW release's asset; names that don't embed the version are left
 * as they are. Throws when the asset will not fetch — a version bump must never
 * write a version + stale-integrity mismatch.
 */
function rebuiltReleasePlatformEntry(
  entry: PlatformEntry,
  arch: string,
  versions: { current: string; next: string },
  deps: ResolvedGithubUpdateDeps,
  config: GithubAssetContext,
): { entry: PlatformEntry; changes: string[] } {
  const { name, slug, tag } = config
  const curBare = versions.current.replace(/^v/, '')
  const newBare = versions.next.replace(/^v/, '')
  const newAsset =
    curBare && entry.asset.includes(curBare)
      ? entry.asset.split(curBare).join(newBare)
      : entry.asset
  const assetUrl = `https://github.com/${slug}/releases/download/${tag}/${newAsset}`
  const sha = deps.curlSha512(assetUrl)
  if (!sha) {
    // Fail LOUD, never false-green: a version bump whose asset can't be fetched
    // must NOT write a version+stale-integrity mismatch (the previous behavior
    // — keep old integrity, bump version — shipped a broken pin). Abort the
    // whole bump; the file keeps its current valid pins.
    throw new Error(
      `${name}: ${arch} asset fetch failed for "${newAsset}" at ${tag}. ` +
        `Refusing to write a ${versions.current} → ${versions.next} bump with ` +
        `a stale integrity. Fix: confirm the release + asset-name pattern, ` +
        `then retry.`,
    )
  }
  const integrity = deps.hexToSri(sha)
  const changes: string[] = []
  if (newAsset !== entry.asset) {
    changes.push(`${arch} asset: ${entry.asset} → ${newAsset}`)
  }
  if (integrity !== entry.integrity) {
    changes.push(
      `${arch} integrity: ${entry.integrity.slice(0, 18)}… → ${integrity.slice(0, 18)}…`,
    )
  }
  return { changes, entry: { ...entry, asset: newAsset, integrity } }
}

/**
 * Every platform entry recomputed against the new tag, plus the change lines
 * the recompute produced.
 */
async function rebuiltPlatformEntries(
  platforms: GithubReleaseTool['platforms'],
  versions: { current: string; next: string },
  deps: ResolvedGithubUpdateDeps,
  config: GithubAssetContext,
): Promise<{
  changes: string[]
  newPlatforms: GithubReleaseTool['platforms']
}> {
  const changes: string[] = []
  const newPlatforms: GithubReleaseTool['platforms'] = {}
  for (const [arch, entry] of Object.entries(platforms)) {
    const rebuilt =
      entry.asset === config.npmTarballAsset
        ? await rebuiltNpmPlatformEntry(
            entry,
            arch,
            versions.next,
            deps,
            config,
          )
        : rebuiltReleasePlatformEntry(entry, arch, versions, deps, config)
    newPlatforms[arch] = rebuilt.entry
    changes.push(...rebuilt.changes)
  }
  return { changes, newPlatforms }
}

/**
 * Stamp or drop the tool's inline soak-bypass annotation. Reaching a bump with
 * a soaking release means a bypass admitted it (pickNewestSoakedRelease
 * excludes soaking releases otherwise), so record the annotation the
 * install-time soak check honors until `removable`; a cleared release drops any
 * stale bypass. Returns the change line, if any.
 */
function annotateSoakBypass(
  tool: GithubReleaseTool,
  newVersion: string,
  soakMinutes: number,
  publishedAt: string | undefined,
): string[] {
  const soakBypass = computeSoakBypass({
    newVersion,
    nowMs: Date.now(),
    // An undated release cannot prove a soak, and an empty string parses to
    // NaN, which computeSoakBypass already reports as no bypass.
    publishedAt: publishedAt ?? '',
    soakMinutes,
  })
  if (soakBypass) {
    tool.soakBypass = soakBypass
    return [`soakBypass → ${newVersion} (removable ${soakBypass.removable})`]
  }
  if (tool.soakBypass) {
    delete tool.soakBypass
    return ['soakBypass dropped (soak cleared)']
  }
  return []
}

export async function planGithubUpdate(
  name: string,
  tool: GithubReleaseTool,
  soakMinutes: number,
  soakExclude: readonly string[],
  deps?: PlanGithubUpdateDeps | undefined,
): Promise<ToolUpdate | undefined> {
  const d = {
    __proto__: null,
    fetchNpmVersionIntegrity,
    fetchGitHubReleases,
    pickNewestSoakedRelease,
    curlAssetDigests,
    curlSha512,
    hexToSri,
    ...deps,
  } as ResolvedGithubUpdateDeps
  const current = tool.version

  const releases = deps?.pickNewestSoakedRelease
    ? undefined
    : await d.fetchGitHubReleases(tool.repository)
  const newest = d.pickNewestSoakedRelease(
    tool.repository,
    soakMinutes,
    soakExclude,
    name,
    {
      releases,
      ...(tool.archiveLayout === 'preserve'
        ? {
            requiredAssets: {
              version: current,
              names: Object.values(tool.platforms).map(entry => entry.asset),
            },
          }
        : {}),
    },
  )
  if (!newest) {
    return undefined
  }
  // The raw `tag` is always used for GitHub download URLs; `newVersion` is what
  // the manifest stores, so it must match the pin's own format.
  const newestVersion = releaseTagToVersion(newest.tag_name, current)
  // A normalized version can have multiple GitHub release aliases. Verify a
  // same-version pin against the tag already stored with its integrity; only a
  // version bump adopts the newly selected release tag.
  const tag = newestVersion === current ? tool.tag : newest.tag_name
  const newVersion =
    newestVersion === current
      ? current
      : releaseTagToVersion(newest.tag_name, current)
  const slug = tool.repository.slice('github:'.length)
  // npm asset shape: pnpm's darwin-x64 ships `pnpm-<version>.tgz` (the
  // SEA binary was dropped upstream), whose name embeds the version and whose
  // integrity comes from the npm registry — NOT the GitHub release. This is the
  // github-release-vs-npm gap that forced pnpm hand-bumps.
  const npmTarballAsset = `${name}-${current}.tgz`
  const assetContext: GithubAssetContext = { name, npmTarballAsset, slug, tag }
  // Forward-only: the newest SOAK-CLEARED release can sit BELOW the current pin
  // when that pin deliberately rode a soakBypass (zizmor pinned 1.29.0 while only
  // 1.28.0 had cleared). Proposing the cleared release would roll the pin
  // backward, which the keel's "a pin never moves down" rule forbids. Leave it.
  if (newVersion !== current && !isForwardBump(current, newVersion)) {
    return undefined
  }
  if (newVersion === current) {
    const changes = await assetIntegrityDriftChanges(
      tool.platforms,
      current,
      d,
      assetContext,
      newest.tag_name === tag ? newest.assets : [],
    )
    if (changes.length === 0) {
      return undefined
    }
    return { name, oldVersion: current, newVersion: current, changes }
  }
  // New release — recompute every asset's integrity against the new tag.
  const versions = { current, next: newVersion }
  const rebuilt = await rebuiltPlatformEntries(
    tool.platforms,
    versions,
    d,
    assetContext,
  )
  const changes: string[] = [
    `version: ${current} → ${newVersion}`,
    ...rebuilt.changes,
    ...annotateSoakBypass(tool, newVersion, soakMinutes, newest.published_at),
  ]
  // Stash the new platforms on the tool in place so applyUpdates can
  // write them back.
  tool.platforms = rebuilt.newPlatforms
  tool.tag = tag
  return { name, oldVersion: current, newVersion, changes }
}
