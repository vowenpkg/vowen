/**
 * @file Crates.io registry reads for the cargo-publish flow: the
 *   already-published probe, the latest-published-version lookup, and the
 *   crate-name availability status. Reads need no auth. crates.io REQUIRES a
 *   descriptive `User-Agent` header (it 403s requests without one), so every
 *   GET carries one. The cargo analog of npm/registry.mts.
 */

import { logger, rootPath, runCapture } from '../shared.mts'
import { crateReleaseInfo } from '../../crate-release-sha.mts'
import { selectPreviousSameMajorVersion } from '../../lib/release-history.mts'
import { compare } from '@fleet/lib-stable/versions/compare'

import type { RegistryLatestRead } from '../../lib/release-anchor.mts'
import type { PublishedReleaseSourceRead } from '../../lib/release-history.mts'

const CRATES_IO_API = 'https://crates.io/api/v1'

// crates.io rejects requests without a descriptive User-Agent (HTTP 403); this
// identifies the keel publish tooling per their crawler policy.
const USER_AGENT_HEADER =
  'User-Agent: keel-publish (github.com/example-org/vowen)'

/**
 * GET a crates.io API path with the required User-Agent, a 20s timeout, and no
 * fail-on-http-error. Keep the HTTP status separate from curl's transport
 * status so only a genuine 404 can mean that a crate or version is absent.
 */
async function cratesIoGet(
  apiPath: string,
): Promise<{ code: number; httpStatus: number; stdout: string }> {
  const result = await runCapture(
    'curl',
    [
      '-sS',
      '-m',
      '20',
      '-H',
      USER_AGENT_HEADER,
      '-w',
      '\\n%{http_code}',
      `${CRATES_IO_API}${apiPath}`,
    ],
    rootPath,
  )
  const statusLine = /\n(?<status>\d{3})$/u.exec(result.stdout)
  return {
    code: result.code,
    httpStatus: Number(statusLine?.groups?.['status'] ?? 0),
    stdout: statusLine
      ? result.stdout.slice(0, statusLine.index)
      : result.stdout,
  }
}

/**
 * Whether `name@version` already exists on crates.io. crates.io NEVER allows
 * re-publishing a version, a version can only be yanked, never overwritten, so
 * this must be surfaced before any publish attempt. HTTP 200 returns a
 * `version` object; a 404 returns an `errors` array. Network / parse failure is
 * reported as `unknown`, never as permission to publish.
 */
export type PublishedCrateVersionStatus = 'available' | 'published' | 'unknown'

export function classifyPublishedCrateVersion(
  code: number,
  stdout: string,
  httpStatus: number = 200,
): PublishedCrateVersionStatus {
  if (code !== 0 || (httpStatus !== 200 && httpStatus !== 404)) {
    return 'unknown'
  }
  let parsed: {
    errors?: unknown | undefined
    version?: unknown | undefined
  }
  try {
    parsed = JSON.parse(stdout) as typeof parsed
  } catch {
    return 'unknown'
  }
  if (httpStatus === 404 && parsed.errors) {
    return 'available'
  }
  if (
    httpStatus === 200 &&
    parsed.version &&
    typeof parsed.version === 'object'
  ) {
    return 'published'
  }
  return 'unknown'
}

export async function publishedCrateVersionStatus(
  name: string,
  version: string,
): Promise<PublishedCrateVersionStatus> {
  const { code, httpStatus, stdout } = await cratesIoGet(
    `/crates/${name}/${version}`,
  )
  const status = classifyPublishedCrateVersion(code, stdout, httpStatus)
  if (status === 'unknown') {
    logger.warn(
      `[cargo] crates.io state for ${name}@${version} is unknown; refusing to treat the version as available.`,
    )
  }
  return status
}

export async function isAlreadyPublished(
  name: string,
  version: string,
): Promise<boolean> {
  const status = await publishedCrateVersionStatus(name, version)
  if (status === 'unknown') {
    throw new Error(
      `Crates.io state is unknown. Where: ${name}@${version}. Saw a failed or unrecognized registry response; wanted published or available. Fix: restore crates.io access and retry before publishing.`,
    )
  }
  return status === 'published'
}

/**
 * The checksum crates.io records for the exact published crate archive.
 * Returns undefined only for a real 404; transport, auth, rate-limit, server,
 * and malformed responses throw so release finalization cannot treat them as
 * absence.
 */
export async function fetchPublishedCrateChecksum(
  name: string,
  version: string,
): Promise<string | undefined> {
  const { code, httpStatus, stdout } = await cratesIoGet(
    `/crates/${name}/${version}`,
  )
  if (code !== 0) {
    throw new Error(`Could not read crates.io checksum for ${name}@${version}.`)
  }
  if (httpStatus === 404) {
    return undefined
  }
  if (httpStatus !== 200) {
    throw new Error(
      `Crates.io returned HTTP ${httpStatus} while reading ${name}@${version}.`,
    )
  }
  let parsed: {
    version?: { checksum?: unknown | undefined } | undefined
  }
  try {
    parsed = JSON.parse(stdout) as typeof parsed
  } catch {
    throw new Error(`Crates.io returned malformed data for ${name}@${version}.`)
  }
  const checksum = parsed.version?.checksum
  if (typeof checksum !== 'string' || !/^[a-f\d]{64}$/iu.test(checksum)) {
    throw new Error(
      `Crates.io returned no valid archive checksum for ${name}@${version}.`,
    )
  }
  return checksum.toLowerCase()
}

/**
 * Classify a crates.io `/crates/{name}` response into a `RegistryLatestRead`:
 * a crate object carries the latest version (`crate.max_stable_version`
 * preferred, else `crate.newest_version`); an `errors` body is crates.io
 * answering "never published" — a readable ledger; a failed curl or an
 * unrecognized body means the registry could not be consulted, which is NEVER
 * treated as unpublished. Pure — exported for tests.
 */
export function classifyCrateLatest(
  code: number,
  stdout: string,
  httpStatus: number = 200,
): RegistryLatestRead {
  if (code !== 0 || (httpStatus !== 200 && httpStatus !== 404)) {
    return { reachable: false }
  }
  let parsed: {
    crate?:
      | {
          max_stable_version?: unknown | undefined
          newest_version?: unknown | undefined
        }
      | undefined
    errors?: unknown | undefined
  }
  try {
    parsed = JSON.parse(stdout) as typeof parsed
  } catch {
    return { reachable: false }
  }
  if (httpStatus === 404 && parsed.errors) {
    return { latest: undefined, reachable: true }
  }
  if (httpStatus !== 200) {
    return { reachable: false }
  }
  const crate = parsed.crate
  if (crate !== null && typeof crate === 'object') {
    if (
      typeof crate.max_stable_version === 'string' &&
      crate.max_stable_version
    ) {
      return { latest: crate.max_stable_version, reachable: true }
    }
    if (typeof crate.newest_version === 'string' && crate.newest_version) {
      return { latest: crate.newest_version, reachable: true }
    }
    return { latest: undefined, reachable: true }
  }
  return { reachable: false }
}

/**
 * The latest published version of `name` on crates.io, distinguishing "the
 * registry answered: never published" from "crates.io could not be consulted"
 * (see `classifyCrateLatest`). The changelog anchor derivation hard-stops on
 * `reachable: false`: offline, the released base cannot be confirmed and a
 * stale local tag would silently widen the range.
 */
export async function fetchPublishedVersionChecked(
  name: string,
): Promise<RegistryLatestRead> {
  const { code, httpStatus, stdout } = await cratesIoGet(`/crates/${name}`)
  return classifyCrateLatest(code, stdout, httpStatus)
}

/**
 * Latest permanent crates.io nightly on one target line, including yanks.
 */
export async function fetchCargoNightlyVersionChecked(
  name: string,
  targetVersion: string,
): Promise<RegistryLatestRead> {
  const prefix = `${targetVersion}-nightly.`
  const versions: string[] = []
  for (let page = 1; page <= 100; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- page order matters
    const { code, httpStatus, stdout } = await cratesIoGet(
      `/crates/${name}/versions?per_page=100&page=${page}`,
    )
    if (httpStatus === 404) {
      return page === 1 && code === 0
        ? { latest: undefined, reachable: true }
        : { reachable: false }
    }
    if (code !== 0 || httpStatus !== 200) {
      return { reachable: false }
    }
    let parsed: { errors?: unknown | undefined; versions?: unknown | undefined }
    try {
      parsed = JSON.parse(stdout) as typeof parsed
    } catch {
      return { reachable: false }
    }
    if (!Array.isArray(parsed.versions)) {
      return { reachable: false }
    }
    for (const entry of parsed.versions) {
      const version = (entry as { num?: unknown | undefined }).num
      if (
        typeof version === 'string' &&
        version.startsWith(prefix) &&
        /^\d+\.\d+\.\d+-nightly\.\d{8}\.[1-9]\d*$/u.test(version)
      ) {
        versions.push(version)
      }
    }
    if (parsed.versions.length < 100) {
      versions.sort((left, right) => compare(left, right) ?? 0)
      return { latest: versions.at(-1), reachable: true }
    }
  }
  return { reachable: false }
}

export async function fetchPreviousSameMajorCrateSource(
  name: string,
  currentVersion: string,
): Promise<PublishedReleaseSourceRead> {
  const { code, httpStatus, stdout } = await cratesIoGet(`/crates/${name}`)
  if (code !== 0 || (httpStatus !== 200 && httpStatus !== 404)) {
    return { reachable: false }
  }
  if (httpStatus === 404) {
    return { reachable: true, release: undefined }
  }
  let parsed: { versions?: unknown | undefined }
  try {
    parsed = JSON.parse(stdout) as typeof parsed
  } catch {
    return { reachable: false }
  }
  if (!Array.isArray(parsed.versions)) {
    return { reachable: false }
  }
  const versions = parsed.versions.flatMap(entry => {
    const record = entry as {
      num?: unknown | undefined
      yanked?: unknown | undefined
    }
    return record.yanked !== true && typeof record.num === 'string'
      ? [record.num]
      : []
  })
  const version = selectPreviousSameMajorVersion(currentVersion, versions)
  if (!version) {
    return { reachable: true, release: undefined }
  }
  try {
    const source = await crateReleaseInfo({ crate: name, json: true, version })
    return {
      reachable: true,
      release: { sha: source.sha, version: source.version },
    }
  } catch {
    return { reachable: false }
  }
}

/**
 * The latest published version of `name` on crates.io:
 * `crate.max_stable_version` (preferred) or `crate.newest_version`. Returns
 * undefined when the crate is unpublished or the lookup failed — the tolerant
 * twin of `fetchPublishedVersionChecked` for callers that only display or
 * compare a best-effort latest.
 */
export async function fetchPublishedVersion(
  name: string,
): Promise<string | undefined> {
  const read = await fetchPublishedVersionChecked(name)
  return read.reachable ? read.latest : undefined
}

/**
 * The crates.io publish timestamp for `name@version` — `version.created_at`
 * from `/crates/{name}/{version}`, an ISO 8601 string — or undefined when the
 * version is unknown or the lookup failed. crates.io's publish ledger is
 * PERMANENT, a version can be yanked but its record remains, so this is the
 * last anchor link for a release whose tag and bump commit are both gone.
 */
export async function fetchPublishedAt(
  name: string,
  version: string,
): Promise<string | undefined> {
  const { code, httpStatus, stdout } = await cratesIoGet(
    `/crates/${name}/${version}`,
  )
  if (code !== 0) {
    throw new Error(
      `Could not read crates.io publish time for ${name}@${version}.`,
    )
  }
  if (httpStatus === 404) {
    return undefined
  }
  if (httpStatus !== 200) {
    throw new Error(
      `Crates.io returned HTTP ${httpStatus} while reading ${name}@${version} publish time.`,
    )
  }
  let parsed: {
    version?: { created_at?: unknown | undefined } | undefined
  }
  try {
    parsed = JSON.parse(stdout) as typeof parsed
  } catch {
    throw new Error(
      `Crates.io returned malformed publish time data for ${name}@${version}.`,
    )
  }
  const createdAt = parsed.version?.created_at
  if (typeof createdAt !== 'string' || !createdAt) {
    throw new Error(
      `Crates.io returned no publish time for ${name}@${version}.`,
    )
  }
  return createdAt
}

/**
 * Whether the crate `name` is `'available'` (404 — free to claim),
 * `'published'` (200 — already on crates.io, presumably ours), or `'unknown'`
 * (network / parse failure). Used to warn before a first publish that the name
 * is free or ours.
 */
export async function crateNameStatus(
  name: string,
): Promise<'available' | 'published' | 'unknown'> {
  const { code, httpStatus, stdout } = await cratesIoGet(`/crates/${name}`)
  if (code !== 0 || (httpStatus !== 200 && httpStatus !== 404)) {
    return 'unknown'
  }
  if (httpStatus === 404) {
    return 'available'
  }
  try {
    const parsed = JSON.parse(stdout) as {
      crate?: unknown | undefined
      errors?: unknown | undefined
    }
    if (parsed.crate && typeof parsed.crate === 'object') {
      return 'published'
    }
    return 'unknown'
  } catch {
    return 'unknown'
  }
}
