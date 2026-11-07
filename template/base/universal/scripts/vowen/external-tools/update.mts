/* max-file-lines: orchestration — soak-clear → fetch-latest → rewrite pipeline for both tool entry shapes; the phases share the soak-policy + entry-shape state. */
/**
 * @file Bump external-tools.json entries to their newest soak-cleared release.
 *   "Soak-cleared" means published longer ago than `minimumReleaseAge` minutes,
 *   read from the repo's own `pnpm-workspace.yaml`. That mirrors the soak pnpm
 *   applies to npm catalog entries — same policy, a different distribution
 *   channel. GitHub asset integrity is recomputed from downloaded bytes. Native
 *   client metadata supplies publisher SHA256 pins, verified against downloaded
 *   bytes by the shared installer before activation. A pin only ever moves
 *   FORWARD; see `isForwardBump` for the two downgrades that invariant stops.
 *   Both entry shapes are keyed by `repository`. A GitHub release asset carries
 *   `origin: 'gh-asset'`, `repository: 'github:owner/repo'`, `version`, and a
 *   `platforms` map holding each platform's asset name and integrity; the
 *   releases API picks the highest soak-cleared semver tag, then every platform
 *   asset is downloaded and re-hashed into an SRI `sha512-<base64>`. An npm
 *   registry tarball carries `origin: 'npm'`, plus `repository: 'npm:<name>'`,
 *   `version`, and ONE top-level `integrity`; the registry packument picks the
 *   newest soak-cleared version and its `dist.integrity`. A tool bumped while
 *   still inside its soak window carries a dated `soakBypass` block of
 *   `version`, `published`, and `removable`. A bump that has cleared the window
 *   drops any stale block, and `external-tools/prune.mts` owns retiring a block
 *   whose window has since closed. Dry-run is the DEFAULT: the plan prints and
 *   nothing is written. `--apply` flushes. Idempotent — re-running against an
 *   up-to-date manifest is a no-op. Every shipped manifest is swept unless
 *   `--target <file>` narrows it to one, matching the sibling list / show /
 *   edit / prune / delete verbs.
 */

import {
  getScriptArgs,
  scriptStdio,
  writeScriptStdout,
} from '../process/script-output.mts'
import { parseToolsConfig } from '../lib/external-tools-schema.mts'
import type { ToolEntryType } from '../lib/external-tools-schema.mts'
import { isObject } from '@fleet/lib-stable/objects/predicates'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'

// Keel convention (keel/prefer-async-spawn): use the lib's
// spawnSync, not node:child_process. Drop `encoding:` from options —
// the lib's `stdioString: true` default already returns strings.
// Audit/cascade script needs sync stdin/stdout + typed string return; v5 lib
// spawnSync omits 'encoding' from SpawnSyncOptions and returns
// string-or-Buffer. v6 lib, when published, will obviate this.
// oxlint-disable-next-line keel/prefer-async-spawn -- audit/cascade script
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { gt } from '@fleet/lib-stable/versions/compare'
import { coerceVersion } from '@fleet/lib-stable/versions/parse'
import { maxVersion } from '@fleet/lib-stable/versions/range'

import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'
import { NPM_REGISTRY_URL } from '../constants/npm-registry.mts'
import { isKeelSourcedPackage } from '../constants/vowen-scopes.mts'
import {
  npmPackageName,
  relPath,
  requireValue,
  resolveTargets,
} from './_shared.mts'
import { computeSoakBypass, planGithubUpdate } from './github.mts'
import { isNativeClientTool, planNativeClientUpdate } from './native-client.mts'
import type { NativeClientTool } from './native-client.mts'
import { isChromeTool, planChromeUpdate } from './chrome.mts'
import type { ChromeTool } from './chrome.mts'

import { PNPM_WORKSPACE_YAML, REPO_ROOT } from '../paths.mts'
import { isSoakExcluded, readSoakRules } from '../soak-rules.mts'
import type { SoakRules } from '../soak-rules.mts'
import { SOAK_MINUTES } from '../constants/soak.mts'
import { getUpdateSoakDays } from '../update/categories.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { reconcileGitSubmodules } from './git/submodule.mts'
import { reconcileNpm } from '../update/npm.mts'

// Inline soak-bypass annotation: a version adopted while still inside the 7-day
// minimumReleaseAge soak carries this so the install-time soak check honors it
// until `removable`; dropped once the release clears the soak.
export interface SoakBypass {
  version: string
  published: string
  removable: string
}

export interface NpmTool {
  description?: string | undefined
  integrity: string
  notes?: readonly string[] | undefined
  // `npm:<package-name>` — the registry-tarball marker isNpmTool keys on.
  repository: string
  origin: 'npm'
  soakBypass?: SoakBypass | undefined
  version: string
}

export interface PlatformEntry {
  requiredFiles?: readonly string[] | undefined
  binary?: string | undefined
  source?: string | undefined
  asset: string
  integrity: string
}

export interface GithubReleaseTool {
  archiveLayout?: 'preserve' | undefined
  archivePrefixes?: readonly string[] | undefined
  binaryName?: string | undefined
  tag: string
  description?: string | undefined
  version: string
  repository: string
  origin: 'gh-asset'
  platforms: Record<string, PlatformEntry>
  soakBypass?: SoakBypass | undefined
}

export type Tool =
  | NpmTool
  | GithubReleaseTool
  | NativeClientTool
  | ChromeTool
  | ToolEntryType

export interface ExternalToolsJson {
  description?: string | undefined
  tools: Record<string, Tool>
}

export function isNpmTool(t: Tool): t is NpmTool {
  // npm-registry tools carry `origin: 'npm'` — ONE platform-agnostic tarball,
  // so no `platforms` map (that shape is the gh-asset tools').
  return t.origin === 'npm' && typeof t.version === 'string'
}

export function isGithubTool(t: Tool): t is GithubReleaseTool {
  // A real gh-asset tool carries `origin: 'gh-asset'` AND a per-arch
  // `platforms` map. A `github:` repo with no platforms (an informational /
  // version-only pin that happens to name its upstream) is NOT bumpable this
  // way — without this platforms guard it routed to planGithubUpdate and crashed
  // on `Object.entries(undefined)`; now it falls through to the graceful skip.
  return t.origin === 'gh-asset' && 'platforms' in t && !!t.platforms
}

/**
 * Read the soak policy (`minimumReleaseAge` minutes + the
 * `minimumReleaseAgeExclude` bypass list) from a pnpm-workspace.yaml, via the
 * shared `soak-rules` reader so every soak surface decides identically. A tool
 * listed in `minimumReleaseAgeExclude` bypasses the soak here exactly as pnpm
 * bypasses it for npm installs — instead of only the `isKeelSourced` rule.
 */
export function readSoakPolicy(yamlPath: string): SoakRules {
  return readSoakRules(yamlPath)
}

/**
 * Fetch JSON via curl. Avoids a hard dependency on node:https + manual stream
 * handling — the script runs interactively, not on a hot path.
 */
export function curlJson(
  url: string,
  options?: { headers?: readonly string[] | undefined } | undefined,
): unknown {
  const opts = { __proto__: null, ...options }
  const headers = ['Accept: application/json', ...(opts.headers ?? [])]
  if (headers.some(header => /[\r\n\0]/.test(header))) {
    return undefined
  }
  const args = ['-fsSL', '-H', '@-', url]
  // GitHub's `?per_page=100` releases payload for an active repo (pnpm's is
  // ~2.5MB of release-note markdown) blows past Node's 1MB default maxBuffer,
  // which truncates stdout → JSON.parse fails → a silent `undefined` the caller
  // mistakes for "no newer release" (the pnpm-11.9 false-green). Lift it.
  // BOUNDED. Both curls used to run with no timeout under spawnSync, which
  // has none either: a stalled connection hung the whole sweep indefinitely
  // rather than failing loud, so an operator's run just stopped producing
  // output. A dry run that never returns is worse than one that reports a
  // fetch failure, because nothing names the tool it died on.
  const r = spawnSync(
    'curl',
    ['--connect-timeout', '10', '--max-time', '120', '--retry', '2', ...args],
    // The spawn ceiling sits just above curl's own worst case (3 attempts of
    // 120s) so curl reports the failure itself; the spawn timeout is only the
    // backstop for a curl that hangs without honoring its own flags.
    {
      input: `${headers.join('\n')}\n`,
      maxBuffer: 64 * 1024 * 1024,
      timeout: 380_000,
    },
  )
  if (r.status !== 0) {
    return undefined
  }
  try {
    const data: unknown = JSON.parse(r.stdout)
    return data
  } catch {
    return undefined
  }
}

/**
 * Fetch raw bytes via curl, return the SHA-512 hex digest. Used to verify a
 * GitHub release asset matches its declared SHA before we stamp the JSON.
 *
 * GitHub release assets can be hundreds of MB (sfw binaries are ~50MB). Bumping
 * `maxBuffer` to 256MB so a large asset isn't silently truncated — spawnSync
 * defaults to 1MB which is below most binaries.
 */
export function curlSha512(url: string): string | undefined {
  return curlAssetDigests(url)?.sha512
}

export function curlAssetDigests(
  url: string,
): { sha256: string; sha512: string } | undefined {
  // The lib's SpawnSyncOptions types extend NodeSpawnOptions (async)
  // rather than NodeSpawnSyncOptions, so `encoding` and `maxBuffer`
  // aren't typed. The runtime accepts both. Cast through unknown.
  const r = spawnSync(
    'curl',
    [
      '--connect-timeout',
      '10',
      // Assets reach ~50MB, so the transfer ceiling is generous where the
      // connect ceiling is strict. No --retry here: retrying a 50MB transfer
      // twice triples the worst case for no real gain, and a miss is reported
      // rather than silently swallowed.
      '--max-time',
      '600',
      '-fsSL',
      url,
    ],
    {
      encoding: 'buffer',
      maxBuffer: 256 * 1024 * 1024,
      timeout: 660_000,
    },
  )
  if (r.status !== 0 || !r.stdout) {
    return undefined
  }
  return {
    sha256: crypto.createHash('sha256').update(r.stdout).digest('hex'),
    sha512: crypto.createHash('sha512').update(r.stdout).digest('hex'),
  }
}

/**
 * Convert a SHA-512 hex digest to a Subresource Integrity (SRI) string —
 * `sha512-<base64>`. external-tools.json stores `integrity` in SRI form; the
 * setup action's installer reads that field for fetch-time verification.
 * sha512 is the keel standard (every external-tools.json entry + npm's own
 * registry `dist.integrity`); install-tool.mjs parses the algo from the prefix.
 */
export function hexToSri(hex: string): string {
  return `sha512-${Buffer.from(hex, 'hex').toString('base64')}`
}

/**
 * The npm packument for `name`, BOUNDED at 30s. The lib's
 * fetchPackageManifest takes no timeout and inherits none, so one stalled
 * socket parked the whole sweep: 35 minutes elapsed against 1.9s of CPU. A
 * read that cannot answer inside the ceiling reports a miss, which callers
 * already treat as "no newer release".
 */
async function fetchNpmPackument(
  name: string,
): Promise<Record<string, unknown> | undefined> {
  try {
    // A direct read so the AbortSignal ceiling applies.
    // oxlint-disable-next-line keel/no-fetch-prefer-http-request -- bounded
    const res = await fetch(`${NPM_REGISTRY_URL}/${encodeURIComponent(name)}`, {
      headers: { accept: 'application/vnd.npm.install-v1+json' },
      signal: AbortSignal.timeout(30_000),
    })
    if (!res.ok) {
      return undefined
    }
    const data: unknown = await res.json()
    return isObject(data) ? data : undefined
  } catch {
    return undefined
  }
}

/**
 * Fetch the npm-registry `dist.integrity` (sha512 SRI) for an EXACT version.
 * Used for a GitHub tool's npm-tarball asset — pnpm's darwin-x64 ships the
 * `pnpm-<version>.tgz` npm tarball (the SEA binary was dropped upstream), whose
 * integrity comes from the registry, not the GitHub release. Returns undefined
 * if the version or its integrity is missing.
 */
export async function fetchNpmVersionIntegrity(
  name: string,
  version: string,
): Promise<string | undefined> {
  const packument = await fetchNpmPackument(name)
  const versions = packument?.['versions']
  const manifest = isObject(versions) ? versions[version] : undefined
  const dist = isObject(manifest) ? manifest['dist'] : undefined
  const integrity = isObject(dist) ? dist['integrity'] : undefined
  return typeof integrity === 'string' ? integrity : undefined
}

/**
 * Pick the HIGHEST-SEMVER npm version of `name` that has cleared the soak
 * window. Returns the version string, its integrity hash, and the registry's
 * publish timestamp for that version. `planNpmUpdate` dates a soak-bypass
 * annotation from that timestamp. Returns undefined when the registry has no
 * soak-cleared release at all, which is the case for a package published within
 * the window.
 *
 * Highest semver, NOT newest by publish date — the same rule
 * `pickNewestSoakedRelease` applies to GitHub releases. Maintainers ship
 * old-line patches after newer majors. Note: npm published 10.9.9 on
 * 2026-07-29, well after 12.0.1, so newest-by-date picks the back-line patch
 * and drives a MAJOR downgrade.
 */
function isNpmMetadata(value: unknown): value is {
  time: Record<string, unknown>
  versions: Record<string, unknown>
} {
  return (
    isObject(value) && isObject(value['time']) && isObject(value['versions'])
  )
}

function npmManifestIntegrity(manifest: unknown): string | undefined {
  const dist = isObject(manifest) ? manifest['dist'] : undefined
  return isObject(dist) && typeof dist['integrity'] === 'string'
    ? dist['integrity']
    : undefined
}

export function pickNewestSoakedNpm(
  name: string,
  soakMinutes: number,
  soakExclude: readonly string[],
): { version: string; integrity: string; publishedAt: string } | undefined {
  const meta = curlJson(
    `https://registry.npmjs.org/${encodeURIComponent(name)}`,
  )
  if (!isNpmMetadata(meta)) {
    return undefined
  }
  // Bypass the soak window when the package is keel-owned (trust model — see
  // pickNewestSoakedRelease) OR explicitly listed in the workspace's
  // `minimumReleaseAgeExclude`, so this tool follows the SAME bypass surface
  // pnpm honors for npm installs, one rule, read via soak-rules.
  const bypass =
    isKeelSourcedPackage(name) || isSoakExcluded(name, undefined, soakExclude)
  const cutoff = bypass ? Date.now() : Date.now() - soakMinutes * 60_000
  const candidates: Array<{
    version: string
    publishedAt: number
    publishedRaw: string
  }> = []
  for (const [version, when] of Object.entries(meta.time)) {
    if (
      typeof when !== 'string' ||
      version === 'created' ||
      version === 'modified'
    ) {
      continue
    }
    const t = Date.parse(when)
    if (!Number.isFinite(t)) {
      continue
    }
    if (t > cutoff) {
      continue
    }
    // Skip prereleases for the npm case — keel pins always reference
    // stable semver. (Prerelease support could be added behind a flag.)
    if (/-/.test(version)) {
      continue
    }
    candidates.push({ version, publishedAt: t, publishedRaw: when })
  }
  if (candidates.length === 0) {
    return undefined
  }
  const highest = maxVersion(candidates.map(c => c.version))
  const newest = candidates.find(c => c.version === highest)
  if (!newest) {
    return undefined
  }
  const integrity = npmManifestIntegrity(meta.versions[newest.version])
  if (!integrity) {
    return undefined
  }
  return {
    version: newest.version,
    integrity,
    publishedAt: newest.publishedRaw,
  }
}

export function pickNewestSoakedNpmCli(
  soakMinutes: number,
  soakExclude: readonly string[],
  options: { nowMs?: number | undefined } = {},
): { version: string; integrity: string; publishedAt: string } | undefined {
  const { nowMs = Date.now() } = options
  const releases = curlJson(
    'https://api.github.com/repos/npm/cli/releases?per_page=100',
    { headers: ['User-Agent: keel-update-external-tools'] },
  )
  const metadata = curlJson('https://registry.npmjs.org/npm')
  if (!Array.isArray(releases)) {
    throw new Error(
      'npm/cli release metadata could not be verified.\n' +
        '  Where: GitHub releases API.\n' +
        '  Saw:   no release array.\n' +
        '  Fix:   check GitHub reachability and retry the external-tool update.',
    )
  }
  if (!isNpmMetadata(metadata)) {
    throw new Error(
      'npm registry metadata could not be verified.\n' +
        '  Where: registry.npmjs.org/npm.\n' +
        '  Saw:   no valid package manifest.\n' +
        '  Fix:   check registry reachability and retry the external-tool update.',
    )
  }
  const bypass = isSoakExcluded('npm', undefined, soakExclude)
  const cutoff = bypass ? nowMs : nowMs - soakMinutes * 60_000
  const candidates = selectSoakedNpmCliCandidates(releases, metadata, cutoff)
  return selectNewestNpmCliCandidate(candidates)
}

interface SoakedNpmCliCandidate {
  readonly version: string
  readonly publishedAt: string
  readonly integrity: string
}

interface NpmCliMetadata {
  readonly time: Record<string, unknown>
  readonly versions: Record<string, unknown>
}

function selectSoakedNpmCliCandidates(
  releases: unknown[],
  metadata: NpmCliMetadata,
  cutoff: number,
): SoakedNpmCliCandidate[] {
  const candidates: SoakedNpmCliCandidate[] = []
  for (let i = 0, { length } = releases; i < length; i += 1) {
    const candidate = selectSoakedNpmCliCandidate(releases[i], metadata, cutoff)
    if (candidate) {
      candidates.push(candidate)
    }
  }
  return candidates
}

function selectSoakedNpmCliCandidate(
  release: unknown,
  metadata: NpmCliMetadata,
  cutoff: number,
): SoakedNpmCliCandidate | undefined {
  if (
    !isObject(release) ||
    release['draft'] !== false ||
    release['prerelease'] !== false
  ) {
    return undefined
  }
  const tag = release['tag_name']
  const releasedAt = release['published_at']
  if (typeof tag !== 'string' || typeof releasedAt !== 'string') {
    return undefined
  }
  const version = tag.replace(/^v/, '')
  if (!coerceVersion(version) || version.includes('-')) {
    return undefined
  }
  const publishedAt = metadata.time[version]
  if (!isSoakedNpmCliRelease(releasedAt, publishedAt, cutoff)) {
    return undefined
  }
  const integrity = npmManifestIntegrity(metadata.versions[version])
  return integrity && typeof publishedAt === 'string'
    ? ({
        __proto__: null,
        version,
        publishedAt,
        integrity,
      } as SoakedNpmCliCandidate)
    : undefined
}

function isSoakedNpmCliRelease(
  releasedAt: string,
  publishedAt: unknown,
  cutoff: number,
): boolean {
  if (typeof publishedAt !== 'string') {
    return false
  }
  const releasedMs = Date.parse(releasedAt)
  const publishedMs = Date.parse(publishedAt)
  return (
    Number.isFinite(releasedMs) &&
    Number.isFinite(publishedMs) &&
    releasedMs <= cutoff &&
    publishedMs <= cutoff
  )
}

function selectNewestNpmCliCandidate(
  candidates: readonly SoakedNpmCliCandidate[],
): SoakedNpmCliCandidate | undefined {
  if (candidates.length === 0) {
    return undefined
  }
  const highest = maxVersion(candidates.map(candidate => candidate.version))
  const selected = candidates.find(candidate => candidate.version === highest)
  return selected
}

/**
 * Is `next` strictly newer than `current`? The updater only ever moves a pin
 * FORWARD — a proposal that is equal or lower is not an update.
 *
 * This is the invariant that stops two real downgrades the soak logic alone
 * cannot see: an old-line npm patch published after a newer major, and a pin
 * that deliberately rode a `soakBypass` ahead of the newest soak-cleared
 * release (zizmor 1.29.0 pinned while only 1.28.0 had cleared). Rolling either
 * back would violate the keel's "a pin never moves down" rule. Leading `v` is
 * stripped so a `v`-prefixed GitHub tag compares against a bare pin.
 */
export function isForwardBump(current: string, next: string): boolean {
  // TOTAL, never throws: a pin or tag that is not clean semver (`kani-0.67.0`)
  // would make a bare `gt()` throw `Invalid Version` and abort that tool's plan.
  // Coerce both sides, and when either side cannot be coerced the direction is
  // unknowable — hold rather than risk writing a downgrade.
  const a = coerceVersion(current)
  const b = coerceVersion(next)
  if (!a || !b) {
    return false
  }
  return gt(b, a)
}

export interface ToolUpdate {
  name: string
  oldVersion: string
  newVersion: string
  changes: string[]
  npmIntegrity?: string | undefined
  npmPublishedAt?: string | undefined
}

/**
 * Compute the update plan for one tool. Returns undefined when no change is
 * needed, already on the newest soak-cleared release.
 *
 * For GitHub-release-based tools, also re-downloads each platform-arch asset
 * and recomputes its integrity against the current declared value, surfacing a
 * warning if there's a mismatch, release-bytes drift.
 */
export function planNpmUpdate(
  name: string,
  tool: NpmTool,
  soakMinutes: number,
  soakExclude: readonly string[],
): ToolUpdate | undefined {
  // Both spellings resolve here: `repository: 'npm:<name>'` and a `purl`.
  const npmName = npmPackageName(tool)
  if (!npmName) {
    return undefined
  }
  const current = tool.version
  // The tool's entry NAME and its npm package name can differ; check both
  // against the exclude list so either form bypasses the soak.
  const npmExclude = isSoakExcluded(name, undefined, soakExclude)
    ? [npmName, ...soakExclude]
    : soakExclude
  const next =
    name === 'npm'
      ? pickNewestSoakedNpmCli(soakMinutes, npmExclude)
      : pickNewestSoakedNpm(npmName, soakMinutes, npmExclude)
  // Forward-only: an equal or LOWER newest-soaked version is not an update. A
  // pin ahead of the newest soak-cleared release (one that rode a soakBypass)
  // must be left alone, never rolled back.
  if (!next || !isForwardBump(current, next.version)) {
    return undefined
  }
  const changes = [
    `version: ${current} → ${next.version} (npm:${npmName})`,
    `integrity: ${tool.integrity.slice(0, 24)}… → ${next.integrity.slice(0, 24)}…`,
  ]
  // Stamp / drop the inline soak-bypass, the same way planGithubUpdate does for
  // a release-distributed tool. Reaching here with a still-soaking version means
  // a bypass admitted it (`bump-tool --soak-bypass`, or a soakExclude entry), so
  // record the dated annotation the install-time soak check honors until
  // `removable` and `external-tools prune` drops once it clears; a version that
  // has already soaked drops any stale block. Mutating the tool in place matches
  // planGithubUpdate — the caller writes the manifest only under `--apply`.
  const soakBypass = computeSoakBypass({
    newVersion: next.version,
    nowMs: Date.now(),
    publishedAt: next.publishedAt,
    soakMinutes: SOAK_MINUTES,
  })
  if (soakBypass) {
    tool.soakBypass = soakBypass
    changes.push(
      `soakBypass → ${next.version} (removable ${soakBypass.removable})`,
    )
  } else if (tool.soakBypass) {
    delete tool.soakBypass
    changes.push('soakBypass dropped (soak cleared)')
  }
  return {
    name,
    oldVersion: current,
    newVersion: next.version,
    changes,
    npmIntegrity: next.integrity,
    npmPublishedAt: next.publishedAt,
  }
}

// One tool that could not be planned (asset fetch failed, release missing,
// integrity mismatch — the codedb case). Recorded instead of thrown so ONE
// tool's failure never aborts the whole sweep before the others are reached.
export interface ToolFailure {
  name: string
  error: string
}

export interface PlanAllResult {
  updates: ToolUpdate[]
  failures: ToolFailure[]
}

// All optional so a caller, a test, overrides only the planner it wants to
// stub — mirrors PlanGithubUpdateDeps. Defaults are the real planners.
export interface PlanAllDeps {
  verifyChromeCandidate?:
    | ((name: string, tool: ChromeTool) => Promise<void>)
    | undefined
  planChromeUpdate?: typeof planChromeUpdate | undefined
  planNpmUpdate?:
    | ((
        name: string,
        tool: NpmTool,
        soakMinutes: number,
        soakExclude: readonly string[],
      ) => ToolUpdate | undefined)
    | undefined
  planNativeClientUpdate?: typeof planNativeClientUpdate | undefined
  planGithubUpdate?:
    | ((
        name: string,
        tool: GithubReleaseTool,
        soakMinutes: number,
        soakExclude: readonly string[],
      ) => Promise<ToolUpdate | undefined>)
    | undefined
}

/**
 * Plan every tool's update with PER-TOOL ISOLATION. A single tool's planner
 * throwing (a failed asset fetch, a missing release, an integrity mismatch —
 * the codedb `linux-arm64` regression) is CAUGHT, recorded in `failures`, and
 * the sweep CONTINUES to the remaining tools. Never aborts the run before the
 * others are reached. The per-tool "refuse to write a stale integrity" safety
 * still lives in `planGithubUpdate`, it throws; here that throw only skips +
 * reports that one tool.
 *
 * GitHub tools are mutated in place on a successful bump (planGithubUpdate
 * rewrites `platforms`; this stamps `version`), exactly as the old inline loop
 * did — a failing tool threw before its final in-place assignment, so it keeps
 * its current valid pins.
 */
async function planVerifiedChrome(
  name: string,
  tool: ChromeTool,
  soakMinutes: number,
  soakExclude: readonly string[],
  config: {
    apply: boolean
    planner: typeof planChromeUpdate
    verify?: PlanAllDeps['verifyChromeCandidate'] | undefined
  },
) {
  const opts = { __proto__: null, ...config }
  const candidate = { ...tool }
  const update = await opts.planner(name, candidate, soakMinutes, soakExclude)
  if (!update) {
    return undefined
  }
  if (opts.apply) {
    const verify =
      opts.verify ??
      (await import('../update/chrome.mts')).verifyChromeCandidate
    await verify(name, candidate)
  }
  Object.assign(tool, candidate)
  if (!candidate.soakBypass) {
    delete tool.soakBypass
  }
  return update
}

export async function planAllUpdates(
  tools: Record<string, Tool>,
  soakMinutes: number,
  soakExclude: readonly string[],
  options?: { apply?: boolean | undefined } | undefined,
  deps?: PlanAllDeps | undefined,
): Promise<PlanAllResult> {
  const { apply = false } = {
    __proto__: null,
    ...options,
  } as { apply?: boolean | undefined }
  const d = {
    __proto__: null,
    planNpmUpdate,
    planGithubUpdate,
    planNativeClientUpdate,
    planChromeUpdate,
    ...deps,
  } as {
    planChromeUpdate: NonNullable<PlanAllDeps['planChromeUpdate']>
    planNativeClientUpdate: NonNullable<PlanAllDeps['planNativeClientUpdate']>
    planNpmUpdate: NonNullable<PlanAllDeps['planNpmUpdate']>
    planGithubUpdate: NonNullable<PlanAllDeps['planGithubUpdate']>
  }
  const updates: ToolUpdate[] = []
  const failures: ToolFailure[] = []
  for (const [name, tool] of Object.entries(tools)) {
    try {
      let update: ToolUpdate | undefined
      const targetSoakMinutes =
        getUpdateSoakDays(name, soakMinutes / 1440) * 1440
      if (isNpmTool(tool)) {
        update = d.planNpmUpdate(name, tool, targetSoakMinutes, soakExclude)
      } else if (isGithubTool(tool)) {
        update = await d.planGithubUpdate(
          name,
          tool,
          targetSoakMinutes,
          soakExclude,
        )
        if (update && update.oldVersion !== update.newVersion) {
          // planGithubUpdate already rewrote tool.platforms in place; also
          // stamp the new version.
          tool.version = update.newVersion
        }
      } else if (isNativeClientTool(tool)) {
        update = await d.planNativeClientUpdate(
          name,
          tool,
          targetSoakMinutes,
          soakExclude,
        )
      } else if (isChromeTool(name, tool)) {
        update = await planVerifiedChrome(
          name,
          tool,
          targetSoakMinutes,
          soakExclude,
          {
            apply,
            planner: d.planChromeUpdate,
            verify: deps?.verifyChromeCandidate,
          },
        )
      } else if (tool.origin === 'git') {
        continue
      } else {
        writeScriptStdout(`  - ${name}: skipped (unknown tool shape)\n`)
        continue
      }
      if (update) {
        updates.push(update)
      }
    } catch (e) {
      // ISOLATE: record + continue. One tool's failure must never abort the
      // sweep (the codedb linux-arm64 asset-fetch abort). CI still notices via
      // the non-zero exit the caller derives from a non-empty failures list.
      const error = errorMessage(e)
      failures.push({ name, error })
      writeScriptStdout(`  - ${name}: FAILED — ${error}\n`)
    }
  }
  return { updates, failures }
}

/**
 * Re-stamp each npm tool named in `updates` with its newest soak-cleared
 * version + integrity. planNpmUpdate stamps only the `soakBypass` block, so
 * the version + integrity pair is re-derived here. Shared by the bulk
 * updater's apply step and the CRUD tool's `update` subcommand so the restamp
 * logic lives in one place.
 */
export function applyNpmRestamp(
  json: ExternalToolsJson,
  updates: readonly ToolUpdate[],
  soakMinutes: number,
  soakExclude: readonly string[],
  options: { requirePlannedCandidate?: boolean | undefined } = {},
): void {
  for (let i = 0, { length } = updates; i < length; i += 1) {
    const tool = json.tools[updates[i]!.name]
    if (!tool || !isNpmTool(tool)) {
      continue
    }
    const npmName = npmPackageName(tool)
    if (!npmName) {
      continue
    }
    const update = updates[i]!
    if (update.npmIntegrity && update.npmPublishedAt) {
      tool.version = update.newVersion
      tool.integrity = update.npmIntegrity
      continue
    }
    if (options.requirePlannedCandidate) {
      throw new Error(
        `Missing planned npm candidate. Where: ${updates[i]!.name}. Saw no planned integrity and publish date; wanted the exact candidate selected during planning. Fix: preserve candidate metadata through the apply step.`,
      )
    }
    const next = pickNewestSoakedNpm(npmName, soakMinutes, soakExclude)
    if (!next) {
      continue
    }
    tool.version = next.version
    tool.integrity = next.integrity
  }
}

// Every member is resolved by parseArgs, so this is a required `config` rather
// than an optional options bag.
export interface UpdateCliConfig {
  apply: boolean
  forceSoak: boolean
  // Absolute manifest paths to sweep. Defaults to every shipped
  // external-tools.json; `--target <file>` narrows it to one.
  targets: string[]
  tool?: string | undefined
}

/**
 * Parse the updater's flags. `--target` names a manifest FILE, the same
 * contract every sibling verb uses — the soak policy is read from the repo's
 * own `pnpm-workspace.yaml`, so a manifest no longer has to sit beside one. The
 * previous directory-based contract made
 * `scripts/vowen/setup/external-tools.json` unreachable (no
 * `pnpm-workspace.yaml` in that directory), which is how `fff` sat at a version
 * two releases behind its newest soak-cleared release.
 */
export function parseArgs(
  argv: readonly string[] = getScriptArgs(),
): UpdateCliConfig {
  let apply = false
  let forceSoak = false
  let target: string | undefined
  let tool: string | undefined
  for (let i = 0, { length } = argv; i < length; i += 1) {
    const a = argv[i]!
    if (a === '--apply') {
      apply = true
    } else if (a === '--force-soak') {
      forceSoak = true
    } else if (a === '--target') {
      target = requireValue([...argv], i, '--target')
      i += 1
    } else if (a === '--tool') {
      tool = requireValue([...argv], i, '--tool')
      i += 1
    } else {
      throw new Error(`Unknown argument: ${a}`)
    }
  }
  return {
    apply,
    forceSoak,
    targets: resolveTargets({ sources: true, target }),
    tool,
  }
}

export interface ManifestSweepResult {
  failures: ToolFailure[]
  toolFound?: boolean | undefined
  updates: ToolUpdate[]
}

function appendGitSubmoduleUpdates(
  updates: ToolUpdate[],
  failures: ToolFailure[],
  manifestPath: string,
  tools: Record<string, Tool>,
  options?: { apply?: boolean | undefined } | undefined,
): void {
  try {
    const plans = reconcileGitSubmodules(manifestPath, tools, options)
    for (const plan of plans) {
      const entry = tools[plan.name]!
      const version =
        'version' in entry && typeof entry.version === 'string'
          ? entry.version
          : 'ref' in entry && typeof entry.ref === 'string'
            ? entry.ref
            : 'current'
      updates.push({
        changes: plan.changes,
        name: plan.name,
        newVersion: version,
        oldVersion: version,
      })
    }
  } catch (e) {
    failures.push({ name: relPath(manifestPath), error: errorMessage(e) })
  }
}

/**
 * Plan (and under `--apply`, write) one manifest. Returns the manifest's
 * updates + isolated failures so the caller can aggregate across every manifest
 * and derive one exit code.
 */
export async function sweepManifest(
  manifestPath: string,
  soakMinutes: number,
  soakExclude: readonly string[],
  options?:
    | {
        apply?: boolean | undefined
        forceSoak?: boolean | undefined
        tool?: string | undefined
      }
    | undefined,
): Promise<ManifestSweepResult> {
  const {
    apply = false,
    forceSoak = false,
    tool,
  } = {
    __proto__: null,
    ...options,
  } as {
    apply?: boolean | undefined
    forceSoak?: boolean | undefined
    tool?: string | undefined
  }
  const json = readManifest(manifestPath)
  if ('failures' in json) {
    return json
  }
  if (tool && !Object.hasOwn(json.tools, tool)) {
    return { failures: [], toolFound: false, updates: [] }
  }
  writeScriptStdout(`\n--- ${relPath(manifestPath)}\n`)
  // Per-tool-isolated planning: one tool's throw (a failed asset fetch) is
  // caught + recorded, the rest still get planned.
  const effectiveSoakExclude = forceSoak
    ? [...soakExclude, ...(tool ? [tool] : Object.keys(json.tools))]
    : soakExclude
  const tools = selectManifestTools(json, tool)
  const { failures, updates } = await planAllUpdates(
    tools,
    soakMinutes,
    effectiveSoakExclude,
    { apply },
  )
  appendGitSubmoduleUpdates(updates, failures, manifestPath, tools, { apply })
  printManifestUpdates(updates)
  if (apply && updates.length > 0) {
    // Re-stamp npm-tool version + integrity in place (planNpmUpdate stamps
    // only the soakBypass block). GitHub tools were already rewritten by
    // planAllUpdates. A failed tool threw before mutating, so its entry keeps
    // its current valid pins and is written back unchanged.
    applyNpmRestamp(json, updates, soakMinutes, effectiveSoakExclude, {
      requirePlannedCandidate: forceSoak,
    })
    writeThroughMirrorLock(manifestPath, JSON.stringify(json, null, 2) + '\n')
    writeScriptStdout(`  Wrote ${relPath(manifestPath)}\n`)
  }
  return { failures, toolFound: tool !== undefined, updates }
}

function readManifest(
  manifestPath: string,
): ExternalToolsJson | ManifestSweepResult {
  try {
    return parseToolsConfig(JSON.parse(readFileSync(manifestPath, 'utf8')))
  } catch (error) {
    return {
      failures: [{ name: relPath(manifestPath), error: errorMessage(error) }],
      updates: [],
    }
  }
}

function selectManifestTools(
  json: ExternalToolsJson,
  tool: string | undefined,
): Record<string, Tool> {
  return tool ? { [tool]: json.tools[tool]! } : json.tools
}

function printManifestUpdates(updates: readonly ToolUpdate[]): void {
  if (updates.length === 0) {
    writeScriptStdout('  All tools current.\n')
    return
  }
  writeScriptStdout(`  Proposed updates (${updates.length}):\n`)
  for (const update of updates) {
    writeScriptStdout(`\n  ${update.name}:\n`)
    for (const change of update.changes) {
      writeScriptStdout(`    - ${change}\n`)
    }
  }
}

export async function main(
  argv: readonly string[] = getScriptArgs(),
): Promise<number> {
  const opts = parseArgs(argv)
  // ONE soak policy for the whole sweep, read from the repo's own workspace file
  // rather than a sibling of each manifest.
  const { exclude: soakExclude, minutes: soakMinutes } =
    readSoakPolicy(PNPM_WORKSPACE_YAML)
  writeScriptStdout(
    `Soak time: ${soakMinutes} minutes (${(soakMinutes / 60 / 24).toFixed(1)} days)\n`,
  )
  if (opts.targets.length === 0) {
    writeScriptStdout('No external-tools.json manifests found.\n')
    return 1
  }
  writeScriptStdout(`Manifests: ${opts.targets.length}\n`)
  const result = await sweepTargets({ opts, soakMinutes, soakExclude })
  if (opts.tool && !result.toolFound) {
    return reportToolMissing(opts.tool)
  }
  if (!(await reconcileManagerUpdates({ opts, summary: result }))) {
    return 1
  }
  if (!opts.apply && result.updateCount > 0) {
    writeScriptStdout(`\nDry run. Pass --apply to write changes.\n`)
  }
  // Summarize the isolated failures + exit non-zero so CI still notices, WITHOUT
  // aborting before the healthy tools were planned/written above.
  if (result.failures.length > 0) {
    reportToolFailures(result.failures)
    return 1
  }
  return 0
}

interface ManifestSweepSummary {
  readonly failures: ToolFailure[]
  readonly npmUpdated: boolean
  readonly toolFound: boolean
  readonly updateCount: number
}

interface SweepTargetsConfig {
  readonly opts: ReturnType<typeof parseArgs>
  readonly soakMinutes: number
  readonly soakExclude: readonly string[]
}

async function sweepTargets(
  config: SweepTargetsConfig,
): Promise<ManifestSweepSummary> {
  const { opts, soakMinutes, soakExclude } = {
    __proto__: null,
    ...config,
  } as SweepTargetsConfig
  const failures: ToolFailure[] = []
  let updateCount = 0
  let npmUpdated = false
  let toolFound = false
  for (const target of opts.targets) {
    const result = await sweepManifest(target, soakMinutes, soakExclude, opts)
    updateCount += result.updates.length
    npmUpdated ||= result.updates.some(update => update.name === 'npm')
    failures.push(...result.failures)
    toolFound ||= result.toolFound === true
  }
  return { failures, npmUpdated, toolFound, updateCount }
}

function reportToolMissing(tool: string): number {
  writeScriptStdout(
    `Tool ${tool} was not found in the selected manifests. Check --tool and --target, then retry.\n`,
  )
  return 1
}

function reportToolFailures(failures: readonly ToolFailure[]): void {
  writeScriptStdout(
    `\n${failures.length} tool(s) FAILED (the rest were still processed):\n`,
  )
  for (const failure of failures) {
    writeScriptStdout(`  - ${failure.name}: ${failure.error}\n`)
  }
}

async function reconcileManagerUpdates(config: {
  readonly opts: ReturnType<typeof parseArgs>
  readonly summary: ManifestSweepSummary
}): Promise<boolean> {
  const { opts, summary } = config
  if (!opts.apply || ![undefined, 'pnpm', 'npm'].includes(opts.tool)) {
    return true
  }
  const syncResult = spawnSync(
    process.execPath,
    ['scripts/vowen/update/pnpm.mts'],
    { cwd: REPO_ROOT, stdio: scriptStdio('inherit') },
  )
  if (syncResult.status !== 0) {
    writeScriptStdout(
      'Package-manager reconciliation failed. Run pnpm run update:pnpm before continuing the update.\n',
    )
    return false
  }
  if (summary.npmUpdated) {
    await reconcileNpm()
  }
  return true
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'bump external-tools.json entries to their newest soak-cleared release',
  help: `Usage: node scripts/vowen/external-tools/update.mts [flags]
  --apply          write the planned changes (default is a dry run)
  --target <file>  limit the sweep to one manifest file (default: every shipped manifest)
  --tool <name>    update only this tool; fail if absent from the selected manifests
  --force-soak     allow the newest release and record its dated soakBypass`,
  json: 'result',
}

// Only invoke main() when run directly, not when imported by the vitest specs.
// Without this guard, an import would walk every external-tools.json + hit the
// network during the test process.
if (import.meta.main) {
  runMain(() => main(), SCRIPT_META)
}
