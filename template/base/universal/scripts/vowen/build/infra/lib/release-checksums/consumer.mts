/**
 * Release-checksum consumer: network fetch + cache for sibling-repo releases.
 *
 * Use this when your repo _consumes_ releases produced by another repo (e.g. a
 * wrapper package republishing binaries a builder repo produced). Composes the
 * embedded-checksum loader from `core.mts` with a `checksums.txt` fetch that
 * falls back to the network when the embedded manifest is missing a tag.
 *
 * The returned `checksums` map mixes two formats by design, keyed off `source`:
 * `embedded` (from `release-assets.json`) is SRI, `network`/`cache` (parsed
 * from the downloaded `checksums.txt`) is sha256-hex. Compare either form with
 * `@fleet/lib/crypto/integrity`'s `equalHashes`/`verifyHash`, which
 * are encoding-agnostic — don't branch on `source` to reformat first.
 *
 * Repos that _produce_ releases don't need this file — see `producer.mts`.
 *
 * Keel-canonical: byte-identical across every repo that ships
 * `scripts/vowen/build/infra/lib/release-checksums/`.
 */

import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { safeGet } from '@fleet/lib-stable/cacache/read'
import { put } from '@fleet/lib-stable/cacache/write'
import { safeDelete } from '@fleet/lib-stable/fs/safe'
import { httpDownload } from '@fleet/lib-stable/http-request/download'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { safeMkdir } from '@fleet/lib-stable/fs/safe'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import { getLatestRelease } from '@fleet/lib-stable/releases/github-listing'
import { downloadReleaseAsset } from '@fleet/lib-stable/releases/github-downloads'
import type { RepoConfig } from '@fleet/lib-stable/releases/github-types'

import {
  computeFileHash,
  getEmbeddedChecksums,
  parseChecksums,
} from './core.mts'
import type { ToolConfig } from './core.mts'
import { REPO_ROOT } from '../../../../paths.mts'

const logger = getDefaultLogger()

export interface ChecksumsResult {
  // SRI when `source` is `embedded`; sha256-hex when `source` is
  // `cache`/`network` (parsed from checksums.txt).
  checksums: Record<string, string>
  source: 'cache' | 'embedded' | 'network'
  tag: string
}

const checksumCache = new Map<string, ChecksumsResult>()

/**
 * Clear the checksum cache. Useful for testing or forcing re-download.
 */
export function clearChecksumCache(): void {
  checksumCache.clear()
}

/**
 * The injected download transport's shape: fetch `url` into the file at
 * `destPath`. `httpDownload` satisfies it; tests inject a stub that writes
 * bytes to `destPath` so no network is touched.
 */
export type FetchVerifiedTransport = (
  url: string,
  destPath: string,
) => Promise<unknown>

export interface FetchVerifiedConfig {
  /**
   * Expected digest of the asset as `sha256:<64 lowercase hex digits>`.
   */
  integrity: string
  /**
   * Download transport. Defaults to `httpDownload`.
   */
  transport?: FetchVerifiedTransport | undefined
}

/**
 * Fetch a URL's bytes and verify them against a `sha256:<hex>` pin — the one
 * download path for consuming release assets. Verified bytes are cached in
 * the Keel shared cacache keyed by the integrity hash, so a repeat fetch of
 * the same pinned asset is served from cache without touching the transport.
 * Mismatched bytes are never cached and always throw; a transport failure
 * with no cache entry throws loud.
 */
export async function fetchVerified(
  url: string,
  config: FetchVerifiedConfig,
): Promise<Buffer> {
  const { integrity, transport = httpDownload } = {
    __proto__: null,
    ...config,
  } as typeof config

  // Match a sha256 integrity pin: the literal `sha256:` scheme prefix, then
  // the digest as exactly 64 lowercase hex digits, captured for the cache key.
  const match = integrity.match(/^sha256:([a-f0-9]{64})$/)
  if (!match) {
    throw new Error(
      `Malformed integrity pin for download.\n` +
        `  Where: ${url}\n` +
        `  Saw: "${integrity}"\n` +
        `  Wanted: "sha256:<64 lowercase hex digits>"\n` +
        `  Fix: pass the asset's sha256 hex digest prefixed with "sha256:".`,
    )
  }
  const expectedHex = match[1]!
  const cacheKey = `release-checksums:fetch-verified:sha256:${expectedHex}`

  // A cache hit skips the fetch entirely. Only verified bytes are ever
  // written under this key, and cacache re-checks content integrity on read.
  const cached = await safeGet(cacheKey)
  if (cached) {
    return cached.data
  }

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fetch-verified-'))
  try {
    const destPath = path.join(tempDir, 'asset.bin')
    try {
      await transport(url, destPath)
    } catch (e) {
      throw new Error(
        `Download failed with no cached copy to fall back on.\n` +
          `  Where: ${url}\n` +
          `  Saw: ${errorMessage(e)}\n` +
          `  Wanted: a successful download, or a prior verified fetch cached under ${cacheKey}\n` +
          `  Fix: check network access to the release host, then retry.`,
      )
    }
    const actualHex = await computeFileHash(destPath)
    if (actualHex !== expectedHex) {
      throw new Error(
        `Downloaded bytes failed integrity verification and were not cached.\n` +
          `  Where: ${url}\n` +
          `  Saw: sha256:${actualHex}\n` +
          `  Wanted: sha256:${expectedHex}\n` +
          `  Fix: re-run the download; if the mismatch repeats, refresh the ` +
          `pin from the producer's published checksums before trusting the asset.`,
      )
    }
    const bytes = await fs.readFile(destPath)
    await put(cacheKey, bytes)
    return bytes
  } finally {
    await safeDelete(tempDir)
  }
}

export interface GetChecksumsConfig {
  /**
   * The producing repo whose releases we're verifying against.
   */
  repoConfig: RepoConfig
  /**
   * Tool name prefix used in the producing repo's release tag (e.g. `lief`).
   */
  tool: string
  /**
   * Specific tag to fetch. If omitted, uses the embedded tag, then `latest`.
   */
  releaseTag?: string | undefined
  /**
   * Where to cache the downloaded `checksums.txt`. Defaults to
   * `<cwd>/build/temp`.
   */
  tempDir?: string | undefined
  /**
   * Suppress info/warn logging, errors still log.
   */
  quiet?: boolean | undefined
  /**
   * If true (default), use embedded checksums when available even if a network
   * fetch could find newer ones. Set false to force a network fetch — useful
   * when bumping checksums.
   */
  preferEmbedded?: boolean | undefined
}

/**
 * Store `result` under every key in `cacheKeys` and hand it back, so a caller
 * can memoize and return in one step.
 */
function memoizeChecksumsResult(
  cacheKeys: readonly string[],
  result: ChecksumsResult,
): ChecksumsResult {
  for (
    let keyIndex = 0, { length } = cacheKeys;
    keyIndex < length;
    keyIndex += 1
  ) {
    checksumCache.set(cacheKeys[keyIndex]!, result)
  }
  return result
}

/**
 * True when the embedded manifest actually carries checksums for the tool.
 * Narrows the entry so callers can read `checksums`/`tag` without a re-check.
 */
function hasEmbeddedChecksums(
  toolEmbedded: ToolConfig | undefined,
): toolEmbedded is ToolConfig {
  return (
    !!toolEmbedded?.checksums && Object.keys(toolEmbedded.checksums).length > 0
  )
}

/**
 * Emit one lookup-ladder message, or nothing when the caller asked for quiet.
 * `level` is a mode name rather than a flag so the call site reads as prose.
 */
function logChecksumsNotice(config: {
  level: 'info' | 'warn'
  message: string
  quiet: boolean
}): void {
  const { level, message, quiet } = config
  if (quiet) {
    return
  }
  if (level === 'warn') {
    logger.warn(message)
    return
  }
  logger.info(message)
}

/**
 * The embedded manifest's answer when it is allowed to win: the caller asked
 * to prefer it, and either wants no specific tag or wants the embedded one.
 * Returns undefined when the network ladder has to run instead.
 */
function selectEmbeddedChecksums(config: {
  preferEmbedded: boolean
  releaseTag: string | undefined
  toolEmbedded: ToolConfig | undefined
}): ChecksumsResult | undefined {
  const { preferEmbedded, releaseTag, toolEmbedded } = config
  if (!hasEmbeddedChecksums(toolEmbedded) || !preferEmbedded) {
    return undefined
  }
  if (releaseTag && releaseTag !== toolEmbedded.tag) {
    return undefined
  }
  return {
    checksums: toolEmbedded.checksums,
    source: 'embedded',
    tag: toolEmbedded.tag,
  }
}

/**
 * The release tag to fetch: the caller's pin, else the embedded manifest's
 * tag, else the producing repo's latest release for this tool.
 */
async function resolveChecksumsReleaseTag(config: {
  releaseTag: string | undefined
  repoConfig: RepoConfig
  toolPrefix: string
  toolEmbedded: ToolConfig | undefined
}): Promise<string | undefined> {
  const { releaseTag, repoConfig, toolEmbedded, toolPrefix } = config
  return (
    releaseTag ??
    toolEmbedded?.tag ??
    (await getLatestRelease(toolPrefix, repoConfig))
  )
}

/**
 * Parse a `checksums.txt` already sitting in the temp dir from an earlier run.
 * A missing or unreadable file yields undefined so the caller downloads.
 */
async function readCachedChecksumsFile(
  checksumPath: string,
): Promise<Record<string, string> | undefined> {
  if (!existsSync(checksumPath)) {
    return undefined
  }
  try {
    return parseChecksums(await fs.readFile(checksumPath, 'utf8'))
  } catch {
    return undefined
  }
}

/**
 * Download the release's `checksums.txt` to `checksumPath` and parse it.
 * Throws when the asset is missing so the caller can fall back to embedded.
 */
async function downloadChecksumsTxt(config: {
  checksumPath: string
  repoConfig: RepoConfig
  tag: string
}): Promise<Record<string, string>> {
  const { checksumPath, repoConfig, tag } = config
  await downloadReleaseAsset(tag, 'checksums.txt', checksumPath, repoConfig, {
    quiet: true,
  })
  return parseChecksums(await fs.readFile(checksumPath, 'utf8'))
}

/**
 * Get checksums for a producing repo's release.
 *
 * Lookup priority: 1. In-memory cache (per-process) 2. Embedded checksums from
 * `release-assets.json`, works offline, 3. Download `checksums.txt` from the
 * producing repo's GitHub release.
 *
 * Network failures fall back to embedded checksums when available.
 */
export async function readReleaseChecksumsTxt(
  config: GetChecksumsConfig,
): Promise<ChecksumsResult> {
  const {
    preferEmbedded = true,
    quiet = false,
    releaseTag,
    repoConfig,
    tempDir,
    tool,
  } = { __proto__: null, ...config } as typeof config
  const toolPrefix = `${tool}-`

  const cacheKey = `${tool}:${releaseTag ?? 'latest'}`
  const cached = checksumCache.get(cacheKey)
  if (cached) {
    return cached
  }

  const toolEmbedded = getEmbeddedChecksums()?.[tool]
  const preferred = selectEmbeddedChecksums({
    preferEmbedded,
    releaseTag,
    toolEmbedded,
  })
  if (preferred) {
    logChecksumsNotice({
      level: 'info',
      message: `Using embedded checksums for ${tool} (${preferred.tag})`,
      quiet,
    })
    return memoizeChecksumsResult(
      [cacheKey, `${tool}:${preferred.tag}`],
      preferred,
    )
  }

  const tag = await resolveChecksumsReleaseTag({
    releaseTag,
    repoConfig,
    toolEmbedded,
    toolPrefix,
  })
  if (!tag) {
    logChecksumsNotice({
      level: 'warn',
      message: `No ${tool} release found, cannot fetch checksums`,
      quiet,
    })
    return { checksums: {}, source: 'network', tag: '' }
  }

  // A caller-pinned tag never claims the bare `latest` key: the next
  // unpinned call must still resolve the tag for itself.
  const tagCacheKey = `${tool}:${tag}`
  const networkCacheKeys = releaseTag ? [tagCacheKey] : [tagCacheKey, cacheKey]

  const tagCached = checksumCache.get(tagCacheKey)
  if (tagCached) {
    return memoizeChecksumsResult(networkCacheKeys, tagCached)
  }

  const resolvedTempDir = tempDir ?? path.join(REPO_ROOT, 'build', 'temp')
  await safeMkdir(resolvedTempDir)
  const checksumPath = path.join(
    resolvedTempDir,
    `${tool}-checksums-${tag}.txt`,
  )

  const onDisk = await readCachedChecksumsFile(checksumPath)
  if (onDisk) {
    return memoizeChecksumsResult(networkCacheKeys, {
      checksums: onDisk,
      source: 'network',
      tag,
    })
  }

  try {
    logChecksumsNotice({
      level: 'info',
      message: `Downloading checksums for ${tool} release ${tag}...`,
      quiet,
    })
    const checksums = await downloadChecksumsTxt({
      checksumPath,
      repoConfig,
      tag,
    })
    logChecksumsNotice({
      level: 'info',
      message: `Loaded ${Object.keys(checksums).length} checksums for ${tool}`,
      quiet,
    })
    return memoizeChecksumsResult(networkCacheKeys, {
      checksums,
      source: 'network',
      tag,
    })
  } catch (e) {
    if (hasEmbeddedChecksums(toolEmbedded)) {
      logChecksumsNotice({
        level: 'warn',
        message: `Network fetch failed, using embedded checksums for ${tool}: ${errorMessage(e)}`,
        quiet,
      })
      return memoizeChecksumsResult([cacheKey], {
        checksums: toolEmbedded.checksums,
        source: 'embedded',
        tag: toolEmbedded.tag,
      })
    }
    logChecksumsNotice({
      level: 'warn',
      message: `Failed to download checksums.txt for ${tool}: ${errorMessage(e)}`,
      quiet,
    })
    return { checksums: {}, source: 'network', tag }
  }
}
