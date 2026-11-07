/**
 * @file Npm-registry reads for the publish flow: the already-published probe
 *   and the packument trust-metadata fetch (provenance attestations,
 *   staged-publish approver, trusted-publisher attribution).
 */

import crypto from 'node:crypto'

import {
  httpJson,
  HttpResponseError,
} from '@fleet/lib-stable/http-request'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

import { NPM_REGISTRY_URL } from '../../constants/npm-registry.mts'

import type { RegistryLatestRead } from '../../lib/release-anchor.mts'
import { selectPreviousSameMajorVersion } from '../../lib/release-history.mts'
import type { PublishedReleaseSourceRead } from '../../lib/release-history.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { fetchAttestedGitSource } from './provenance.mts'
import type { AttestationRead } from './provenance.mts'

/**
 * A cache-busting registry read: the packument URL with a unique `_cb` nonce
 * query param appended, plus no-cache request headers layered over `accept`.
 *
 * WHY: the npm registry serves packuments through a CDN that caches them for
 * MINUTES. A release gate that trusts a cached read can see a version that is
 * already LIVE on the registry as ABSENT — or read a stale `dist-tags.latest`
 * — and mis-decide. The @fleet-registry/packageurl-js@X.Y.Z near-miss staged
 * an already-published version because both `npm view` and a raw packument
 * fetch were served a stale CDN copy that still showed the prior version. A
 * unique query param defeats the CDN cache key; `Cache-Control: no-cache` +
 * `Pragma: no-cache` defeat any intermediary proxy. Pure — `nonce` is
 * injectable so a test can assert the exact busting applied.
 */
export function cacheBustedRead(
  url: string,
  accept: string,
  nonce: string = crypto.randomUUID(),
): { headers: Record<string, string>; url: string } {
  const separator = url.includes('?') ? '&' : '?'
  return {
    headers: {
      accept,
      'cache-control': 'no-cache',
      pragma: 'no-cache',
    },
    url: `${url}${separator}_cb=${nonce}`,
  }
}

/**
 * The registry `dist-tags.latest` for a package, distinguishing "the registry
 * answered: never published" (a 404 — `reachable: true, latest: undefined`)
 * from "the registry could not be consulted" (network failure, timeout, 5xx —
 * `reachable: false`). Reads the packument (not `npm view`, which trips this
 * repo's pnpm devEngines). The changelog anchor derivation hard-stops on
 * `reachable: false`: offline, the released base cannot be confirmed and a
 * stale local tag would silently widen the range.
 */
export async function fetchLatestPublishedVersionChecked(
  name: string,
): Promise<RegistryLatestRead> {
  const url = `${NPM_REGISTRY_URL}/${encodeURIComponent(name).replaceAll('%40', '@')}`
  const read = cacheBustedRead(url, 'application/vnd.npm.install-v1+json')
  try {
    const json = await httpJson<{
      'dist-tags'?: { latest?: string | undefined } | undefined
    }>(read.url, {
      headers: read.headers,
      timeout: 15_000,
    })
    return { latest: json['dist-tags']?.latest, reachable: true }
  } catch (e) {
    if (e instanceof HttpResponseError && e.response.status === 404) {
      return { latest: undefined, reachable: true }
    }
    return { reachable: false }
  }
}

/**
 * The npm `nightly` dist-tag, with unreachable state kept distinct from absent.
 */
export async function fetchNpmNightlyVersionChecked(
  name: string,
): Promise<RegistryLatestRead> {
  const url = `${NPM_REGISTRY_URL}/${encodeURIComponent(name).replaceAll('%40', '@')}`
  const read = cacheBustedRead(url, 'application/vnd.npm.install-v1+json')
  try {
    const json = await httpJson<{
      'dist-tags'?: { nightly?: unknown | undefined } | undefined
    }>(read.url, { headers: read.headers, timeout: 15_000 })
    const nightly = json['dist-tags']?.nightly
    if (nightly !== undefined && typeof nightly !== 'string') {
      return { reachable: false }
    }
    return { latest: nightly, reachable: true }
  } catch (error) {
    if (error instanceof HttpResponseError && error.response.status === 404) {
      return { latest: undefined, reachable: true }
    }
    return { reachable: false }
  }
}

/**
 * The registry `dist-tags.latest` for a package — the currently-published
 * version — or undefined on any failure/unpublished. The tolerant twin of
 * reconcile's throwing reader and of `fetchLatestPublishedVersionChecked`:
 * callers that only display or compare a best-effort latest (version-ahead
 * check, reconcile) must NOT throw on a first-publish / offline registry — it
 * returns undefined and the caller falls back.
 */
export async function fetchLatestPublishedVersion(
  name: string,
): Promise<string | undefined> {
  const read = await fetchLatestPublishedVersionChecked(name)
  return read.reachable ? read.latest : undefined
}

/**
 * The source commit npm recorded for a package's newest published version —
 * `versions[<latest>].gitHead` — a squash-freeze-boundary anchor: the exact
 * commit a published tarball was built from. Requires the FULL packument;
 * `gitHead` is dropped from the abbreviated `install-v1+json` format the other
 * reads in this file use for their smaller payload. Fail-open, matching every
 * other registry read here: `reachable: false` on any network failure (never
 * treated as "unpublished"); `reachable: true, sha: undefined` when the
 * registry answers but the published version carries no recorded `gitHead`
 * (an old npm CLI, or a publish that never had a git checkout) — the caller
 * (`resolveFreezeBoundary`) treats an unresolvable anchor on a confirmed
 * release as a fail-loud condition, never a silent full-root squash.
 */
export interface NpmGitHeadRead {
  readonly reachable: boolean
  readonly sha?: string | undefined
  readonly version?: string | undefined
}

export async function fetchLatestGitHead(
  name: string,
): Promise<NpmGitHeadRead> {
  const url = `${NPM_REGISTRY_URL}/${encodeURIComponent(name).replaceAll('%40', '@')}`
  const read = cacheBustedRead(url, 'application/json')
  try {
    const json = await httpJson<{
      'dist-tags'?: { latest?: string | undefined } | undefined
      versions?:
        | Record<string, { gitHead?: string | undefined } | undefined>
        | undefined
    }>(read.url, {
      headers: read.headers,
      timeout: 15_000,
    })
    const version = json['dist-tags']?.latest
    if (!version) {
      // The registry answered: never published.
      return { reachable: true }
    }
    const gitHead = json.versions?.[version]?.gitHead
    return {
      reachable: true,
      sha: typeof gitHead === 'string' && gitHead ? gitHead : undefined,
      version,
    }
  } catch {
    return { reachable: false }
  }
}

export function classifyPreviousSameMajorNpmSource(
  currentVersion: string,
  versions: Record<string, { gitHead?: unknown | undefined } | undefined>,
  attestation: AttestationRead | undefined,
): PublishedReleaseSourceRead {
  const version = selectPreviousSameMajorVersion(
    currentVersion,
    Object.keys(versions),
  )
  if (!version) {
    return { reachable: true, release: undefined }
  }
  if (!attestation || attestation.kind !== 'attested') {
    return { reachable: false }
  }
  const sha = attestation.source.gitCommit?.toLowerCase()
  if (!sha) {
    return { reachable: false }
  }
  const gitHead = versions[version]?.gitHead
  if (typeof gitHead === 'string' && gitHead.toLowerCase() !== sha) {
    return { reachable: false }
  }
  return { reachable: true, release: { sha, version } }
}

export async function fetchPreviousSameMajorNpmSource(
  name: string,
  currentVersion: string,
): Promise<PublishedReleaseSourceRead> {
  const url = `${NPM_REGISTRY_URL}/${encodeURIComponent(name).replaceAll('%40', '@')}`
  const read = cacheBustedRead(url, 'application/json')
  try {
    const json = await httpJson<{
      versions?:
        | Record<string, { gitHead?: unknown | undefined } | undefined>
        | undefined
    }>(read.url, { headers: read.headers, timeout: 15_000 })
    const versions = json.versions
    if (!versions) {
      return { reachable: false }
    }
    const version = selectPreviousSameMajorVersion(
      currentVersion,
      Object.keys(versions),
    )
    if (!version) {
      return { reachable: true, release: undefined }
    }
    const attestation = await fetchAttestedGitSource(name, version)
    return classifyPreviousSameMajorNpmSource(
      currentVersion,
      versions,
      attestation,
    )
  } catch (error) {
    if (error instanceof HttpResponseError && error.response.status === 404) {
      return { reachable: true, release: undefined }
    }
    return { reachable: false }
  }
}

/**
 * Registry release evidence from the full packument. A recorded publication
 * prevents version reuse. Missing metadata does not prove that a reserved
 * version is available. The abbreviated packument omits `time`.
 */
export interface RegistryReleaseState {
  latest: string | undefined
  timeMap: Record<string, string>
  /**
   * The LIVE `versions` set — what is public right now. Together with the
   * time map it splits publish history: never published, currently
   * published, and published-then-unpublished.
   */
  versions: string[]
}

export type RegistryReleaseStateRead =
  | { reachable: true; state: RegistryReleaseState }
  | { reachable: false }

/**
 * Read release evidence, distinguishing an unreachable registry from a 404.
 * A 404 has no public metadata; it does not clear a release reservation.
 */
export async function fetchRegistryReleaseStateChecked(
  name: string,
): Promise<RegistryReleaseStateRead> {
  const url = `${NPM_REGISTRY_URL}/${encodeURIComponent(name).replaceAll('%40', '@')}`
  // Full packument — the abbreviated install-v1 format drops `time`.
  const read = cacheBustedRead(url, 'application/json')
  function isStringRecord(value: unknown): value is Record<string, string> {
    return (
      isPlainObject(value) &&
      Object.values(value).every(item => typeof item === 'string')
    )
  }
  try {
    const json = await httpJson<unknown>(read.url, {
      headers: read.headers,
      timeout: 15_000,
    })
    if (!isPlainObject(json)) {
      return { reachable: false }
    }
    const tags = json['dist-tags']
    const latest = isPlainObject(tags) ? tags['latest'] : undefined
    const time = json['time']
    const versions = json['versions']
    if (
      !isStringRecord(time) ||
      (tags !== undefined && !isPlainObject(tags)) ||
      (latest !== undefined && typeof latest !== 'string') ||
      (versions !== undefined && !isPlainObject(versions))
    ) {
      return { reachable: false }
    }
    return {
      reachable: true,
      state: {
        latest: typeof latest === 'string' ? latest : undefined,
        timeMap: time,
        versions: Object.keys(versions ?? {}),
      },
    }
  } catch (error) {
    if (error instanceof HttpResponseError && error.response.status === 404) {
      return {
        reachable: true,
        state: { latest: undefined, timeMap: {}, versions: [] },
      }
    }
    return { reachable: false }
  }
}

/**
 * Fetch the registry publish ledger. Unreachable, unpublished, and malformed
 * reads retain the existing tolerant undefined contract for release gates.
 */
export async function fetchRegistryReleaseState(
  name: string,
): Promise<RegistryReleaseState | undefined> {
  const read = await fetchRegistryReleaseStateChecked(name)
  return read.reachable ? read.state : undefined
}

/**
 * Whether `<name>@<version>` exists on the public registry. An abbreviated
 * packument read (not `npm view`: bare npm invocations die on EBADDEVENGINES
 * inside repos whose devEngines pin pnpm, which made this probe false-negative
 * everywhere — including the release stage's registry-liveness gate). Staged
 * entries are absent from the public packument, so a staged-only version
 * correctly reads as not published. Returns false on any network failure,
 * matching the old exit-code semantics.
 */
export async function isAlreadyPublished(
  name: string,
  version: string,
): Promise<boolean> {
  try {
    return await isPublishedVersionChecked(name, version)
  } catch {
    return false
  }
}

export async function isPublishedVersionChecked(
  name: string,
  version: string,
): Promise<boolean> {
  const url = `${NPM_REGISTRY_URL}/${encodeURIComponent(name).replaceAll('%40', '@')}`
  const read = cacheBustedRead(url, 'application/vnd.npm.install-v1+json')
  try {
    const json = await httpJson<unknown>(read.url, {
      headers: read.headers,
      timeout: 15_000,
    })
    if (
      json === null ||
      typeof json !== 'object' ||
      Array.isArray(json) ||
      !('versions' in json) ||
      json.versions === null ||
      typeof json.versions !== 'object' ||
      Array.isArray(json.versions)
    ) {
      throw new TypeError(
        `Cannot determine published version.\n  Where: npm package ${name}.\n  Saw: malformed packument; wanted a versions object.\n  Fix: retry when the registry returns valid package metadata.`,
      )
    }
    return Object.hasOwn(json.versions, version)
  } catch (error) {
    if (error instanceof HttpResponseError && error.response.status === 404) {
      return false
    }
    throw error
  }
}

/**
 * The registry publish state the verify-before-stage guard reads in one
 * cache-busted packument fetch: the `dist-tags.latest` pointer and every
 * published version string. Returns `{ latest: undefined, versions: [] }` on
 * ANY failure — a version absent from an unreadable packument reads as "not
 * published", so the guard falls through to an ordinary stage attempt (which
 * the registry itself rejects with a 409 if the read was wrong), never a false
 * "already published" skip.
 */
export interface PublishedState {
  latest: string | undefined
  versions: string[]
}

export async function fetchPublishedState(
  name: string,
): Promise<PublishedState> {
  const url = `${NPM_REGISTRY_URL}/${encodeURIComponent(name).replaceAll('%40', '@')}`
  const read = cacheBustedRead(url, 'application/vnd.npm.install-v1+json')
  try {
    const json = await httpJson<{
      'dist-tags'?: { latest?: string | undefined } | undefined
      versions?: Record<string, unknown> | undefined
    }>(read.url, {
      headers: read.headers,
      timeout: 15_000,
    })
    return {
      latest: json['dist-tags']?.latest,
      versions: Object.keys(json.versions ?? {}),
    }
  } catch {
    return { latest: undefined, versions: [] }
  }
}

/**
 * Subset of `https://registry.npmjs.org/<name>` packument fields the keel's
 * publish scripts care about. The full shape is much larger; we project to what
 * we use so callers don't have to know the rest.
 */
export interface RegistryVersionInfo {
  /**
   * `_npmUser.approver` — set when the version landed through pnpm's staged-
   * publish flow (a human approver clicked through 2FA). Used by
   * `npm/shared.mts:isStagingExpected` to refuse a --direct downgrade when any
   * prior version of the package chose the staged path.
   */
  approver?: string | undefined
  /**
   * `dist.attestations` — present when the upload included npm provenance
   * (`--provenance` flag). The URL fetches the SLSA provenance bundle.
   */
  attestations?:
    | {
        url: string
        provenance: { predicateType: string }
      }
    | undefined
  /**
   * `dist.integrity` — the SRI digest (`sha512-<base64>`) npm recorded for the
   * published tarball. The strong axis of the three-way release hash gate
   * (`lib/verify-release-hashes.mts`).
   */
  integrity?: string | undefined
  tarball?: string | undefined
  /**
   * `dist.shasum` — the sha1 hex digest npm recorded for the published tarball.
   * The fallback axis when `integrity` is unavailable (e.g. a staged version
   * before it is approved).
   */
  shasum?: string | undefined
  /**
   * `_npmUser.trustedPublisher` — set when the version was uploaded via OIDC
   * trusted publisher (GitHub Actions). Omit when classic token was used.
   */
  trustedPublisher?:
    | { id: string; oidcConfigId?: string | undefined }
    | undefined
}

/**
 * A `versions[<version>]` entry as the registry's own packument document
 * spells it — `dist` for the tarball digests and the provenance bundle
 * pointer, `_npmUser` for the uploader attribution. Projected to the fields
 * `RegistryVersionInfo` carries; the real entry is much larger.
 */
export interface PackumentVersionEntry {
  dist?:
    | {
        attestations?:
          | {
              url: string
              provenance: { predicateType: string }
            }
          | undefined
        integrity?: string | undefined
        tarball?: string | undefined
        shasum?: string | undefined
      }
    | undefined
  _npmUser?:
    | {
        approver?: string | undefined
        trustedPublisher?:
          | { id: string; oidcConfigId?: string | undefined }
          | undefined
      }
    | undefined
}

/**
 * The `Accept` value that selects which packument format the registry serves.
 * The abbreviated format (~10-20KB) drops `_npmUser`, so trusted-publisher and
 * approver attribution are only readable under the full one (~100KB+).
 */
export function packumentAcceptHeader(variant: 'abbreviated' | 'full'): string {
  return variant === 'abbreviated'
    ? 'application/vnd.npm.install-v1+json'
    : 'application/json'
}

/**
 * The trust metadata of one packument version entry. Every field is omitted
 * rather than set to undefined when the registry did not record it, so a
 * caller's `in`/spread checks see the registry's own silence.
 */
export function projectVersionTrustInfo(
  info: PackumentVersionEntry,
): RegistryVersionInfo {
  return {
    ...(info._npmUser?.approver !== undefined
      ? { approver: info._npmUser.approver }
      : {}),
    ...(info.dist?.attestations
      ? { attestations: info.dist.attestations }
      : {}),
    ...(info.dist?.integrity !== undefined
      ? { integrity: info.dist.integrity }
      : {}),
    ...(info.dist?.tarball !== undefined ? { tarball: info.dist.tarball } : {}),
    ...(info.dist?.shasum !== undefined ? { shasum: info.dist.shasum } : {}),
    ...(info._npmUser?.trustedPublisher
      ? { trustedPublisher: info._npmUser.trustedPublisher }
      : {}),
  }
}

/**
 * Fetch a package's registry packument and return the per-version trust
 * metadata. Returns `{}` for any package not on the registry, or when the
 * fetch itself failed.
 *
 * The npm registry exposes two packument formats:
 *
 * - Full (~100KB+): per-version `_npmUser.trustedPublisher` (OIDC
 *   trusted-publisher attribution) AND `dist.attestations` (SLSA provenance
 *   bundle URL).
 * - Abbreviated (~10-20KB, Accept: application/vnd.npm.install-v1+json): drops
 *   `_npmUser` but keeps `dist.attestations`.
 *
 * Callers pick `'abbreviated'` for cheap attestation-only checks and `'full'`
 * when confirming trusted-publisher attribution. Consumers: the approve flow,
 * prior-version status display, the Stop-hook's freshly-bumped provenance
 * check, and check/provenance-is-attested.mts.
 */
export async function fetchVersionTrustInfo(
  name: string,
  variant: 'abbreviated' | 'full' = 'abbreviated',
  // The packument's versions map is the registry's own JSON document shape;
  // the record mirrors it.
  // oxlint-disable-next-line keel/prefer-refined-record -- packument doc
): Promise<Record<string, RegistryVersionInfo>> {
  const url = `${NPM_REGISTRY_URL}/${encodeURIComponent(name).replaceAll('%40', '@')}`
  let json: {
    // oxlint-disable-next-line keel/prefer-refined-record -- packument doc
    versions?: Record<string, PackumentVersionEntry> | undefined
  }
  try {
    const read = cacheBustedRead(url, packumentAcceptHeader(variant))
    json = await httpJson<typeof json>(read.url, {
      headers: read.headers,
      timeout: 15_000,
    })
  } catch {
    return {}
  }
  // oxlint-disable-next-line keel/prefer-refined-record -- packument doc
  const result: Record<string, RegistryVersionInfo> = {}
  for (const [version, info] of Object.entries(json.versions ?? {})) {
    result[version] = projectVersionTrustInfo(info)
  }
  return result
}

/**
 * Diagnose a possible stage conflict without assuming access to private
 * staging state. Resume verified staged bytes or abandon the release and
 * advance its version; rejection never permits another upload of that version.
 */
export async function diagnoseStageConflict(
  name: string,
  version: string,
  options?:
    | {
        fetchState?: ((name: string) => Promise<PublishedState>) | undefined
      }
    | undefined,
): Promise<string[]> {
  const { fetchState = fetchPublishedState } = {
    __proto__: null,
    ...options,
  } as { fetchState?: ((name: string) => Promise<PublishedState>) | undefined }
  const published = await fetchState(name)
  if (published.versions.includes(version)) {
    return []
  }
  return [
    `Possible cause: a staged (unpublished) entry for ${name}@${version} may already exist.`,
    `  Where: npm staging — staging is one-shot per version while an entry lives.`,
    `  Saw: the stage was refused, and ${version} is not on the public registry.`,
    `  NOT CHECKED: reading staging needs a login or a read-only token, and this`,
    `  run has neither, so this is a lead to confirm — never a finding.`,
    `  Fix: run \`pnpm stage list\` and resume verification of the matching stage.`,
    `  If abandoning it, keep the version burned and reject its matching stage.`,
    `  Reserve a higher version for the next release; never upload this version again.`,
  ]
}

/**
 * Post-failure diagnosis for a staged upload under CI OIDC. pnpm's token
 * exchange 404s (`ERR_PNPM_AUTH_TOKEN_EXCHANGE`, logged as "Skipped OIDC")
 * when the registry has NO trusted-publisher registration matching this
 * run's OIDC claims — the upload then proceeds tokenless and fails. The
 * packument's per-version `_npmUser.trustedPublisher` splits the two causes:
 * never registered vs. registered-but-claims-drifted. Returns the diagnosis
 * lines to log (empty outside GitHub Actions).
 */
export async function diagnoseStagedAuthFailure(
  name: string,
): Promise<string[]> {
  if (getEnvValue('GITHUB_ACTIONS') !== 'true') {
    return []
  }
  const trust = await fetchVersionTrustInfo(name, 'full')
  const trusted = Object.entries(trust).filter(
    ([, info]) => info.trustedPublisher !== undefined,
  )
  const repo = getEnvValue('GITHUB_REPOSITORY') ?? '<owner>/<repo>'
  const workflowRef = getEnvValue('GITHUB_WORKFLOW_REF') ?? ''
  // Capture the workflow path between the repository slash and ref separator.
  const workflow =
    /\/(?<workflow>\.github\/workflows\/[^@]+)@/.exec(workflowRef)?.groups?.[
      'workflow'
    ] ?? '.github/workflows/publish-npm.yml'
  if (trusted.length === 0) {
    return [
      `Probable cause: npm trusted publishing is NOT registered for ${name}.`,
      `  Where: npmjs.com -> ${name} -> Settings -> Trusted publisher.`,
      `  Saw: the packument shows no version ever published via a trusted`,
      `  publisher, and pnpm's token exchange 404 (ERR_PNPM_AUTH_TOKEN_EXCHANGE,`,
      `  logged as "Skipped OIDC") is the no-registration signature; wanted a`,
      `  registration matching repository ${repo}, workflow ${workflow}, and`,
      `  the GitHub environment this workflow binds.`,
      `  Fix: add the trusted publisher with those exact values, then`,
      `  re-dispatch the publish workflow.`,
    ]
  }
  const { 0: latestTrustedVersion, 1: latestInfo } =
    trusted[trusted.length - 1]!
  return [
    `Probable cause: this run's OIDC claims do not match ${name}'s`,
    `  trusted-publisher registration.`,
    `  Where: npmjs.com -> ${name} -> Settings -> Trusted publisher.`,
    `  Saw: ${latestTrustedVersion} published via trusted publisher`,
    `  ${latestInfo.trustedPublisher?.id ?? '<unknown>'}, but this run presents`,
    `  repository ${repo} and workflow ${workflow}; wanted the registration and`,
    `  the run's claims (repository, workflow file, environment) to agree.`,
    `  Fix: align the npm trusted-publisher entry with this workflow, then`,
    `  re-dispatch.`,
  ]
}
