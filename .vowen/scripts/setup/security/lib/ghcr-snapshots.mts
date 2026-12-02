/**
 * @file Shared anonymous GHCR snapshot puller for security tools.
 *   Downloads pre-built, SHA-256-verified tool archives from one GHCR package
 *   (`vowenpkg/vowen/security-tools`) using a single memoized anonymous pull
 *   token (0 GitHub REST API calls). Fails open to locked upstream installs
 *   when GHCR is unavailable or disabled, and fails closed on checksum mismatch.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { getVowenDlxDir } from './local-helpers.mts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export const SNAPSHOTS_MANIFEST_PATH = path.join(
  __dirname,
  '..',
  'snapshots.json',
)

export type SnapshotToolName =
  | 'zizmor'
  | 'skillspector'
  | 'jactionlint'
  | 'agentshield'

export interface SnapshotPlatformEntry {
  readonly archive: string
  readonly sha256: string
}

export interface SnapshotToolEntry {
  readonly baseVersion: string
  readonly commit?: string | undefined
  readonly integrity?: string | undefined
  readonly lockSha256?: string | undefined
  readonly patchSha256?: string | undefined
  readonly platforms: Record<string, SnapshotPlatformEntry | undefined>
  readonly reason?: string | undefined
}

export interface SnapshotsManifest {
  readonly repository: string
  readonly tools: Partial<Record<SnapshotToolName, SnapshotToolEntry>>
}

export type SnapshotRestoreOutcome =
  | { readonly reason: string; readonly state: 'disabled' }
  | { readonly reason: string; readonly state: 'unavailable' }
  | {
      readonly archivePath: string
      readonly cached: boolean
      readonly commit?: string | undefined
      readonly sha256: string
      readonly state: 'restored'
    }
  | {
      readonly actual: string
      readonly expected: string
      readonly state: 'corrupt'
    }

export type SnapshotTarget =
  | {
      readonly archive: string
      readonly commit?: string | undefined
      readonly repository: string
      readonly sha256: string
    }
  | { readonly disabledReason: string }

const SHA256_HEX_RE = /^[0-9a-f]{64}$/u
const UNAVAILABLE_STATUSES = new Set([401, 403, 404, 429])

const tokenCache = new Map<string, Promise<string | undefined>>()

export function isValidSha256Hex(value: string): boolean {
  return SHA256_HEX_RE.test(value)
}

export function sha256BytesHex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function sha256FileHex(filePath: string): string {
  return sha256BytesHex(readFileSync(filePath))
}

function sha256Matches(actual: string, expected: string): boolean {
  if (!isValidSha256Hex(actual) || !isValidSha256Hex(expected)) {
    return false
  }
  return timingSafeEqual(Buffer.from(actual), Buffer.from(expected))
}

export function clearGhcrTokenCache(): void {
  tokenCache.clear()
}

export function readSnapshotsManifest(
  manifestPath: string = SNAPSHOTS_MANIFEST_PATH,
): SnapshotsManifest | undefined {
  if (!existsSync(manifestPath)) {
    return undefined
  }
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      typeof (parsed as SnapshotsManifest).repository !== 'string' ||
      typeof (parsed as SnapshotsManifest).tools !== 'object' ||
      (parsed as SnapshotsManifest).tools === null
    ) {
      return undefined
    }
    return parsed as SnapshotsManifest
  } catch {
    return undefined
  }
}

export function selectSnapshotTarget(options: {
  readonly expectedIntegrity?: string | undefined
  readonly expectedVersion: string
  readonly lockFilePath?: string | undefined
  readonly manifest?: SnapshotsManifest | undefined
  readonly patchFilePath?: string | undefined
  readonly platformKey?: string | undefined
  readonly tool: SnapshotToolName
}): SnapshotTarget {
  const opts = { __proto__: null, ...options } as typeof options
  const manifest = opts.manifest ?? readSnapshotsManifest()
  if (!manifest?.repository) {
    return { disabledReason: 'snapshots manifest unavailable' }
  }
  const entry = manifest.tools[opts.tool]
  if (!entry) {
    return { disabledReason: `${opts.tool} not declared in snapshots.json` }
  }
  if (entry.baseVersion !== opts.expectedVersion) {
    return {
      disabledReason: `${opts.tool} pin ${opts.expectedVersion} retired snapshot ${entry.baseVersion}`,
    }
  }
  if (entry.lockSha256 && opts.lockFilePath) {
    if (!existsSync(opts.lockFilePath)) {
      return { disabledReason: `missing lockfile ${opts.lockFilePath}` }
    }
    if (!sha256Matches(sha256FileHex(opts.lockFilePath), entry.lockSha256)) {
      return { disabledReason: `${opts.tool} lockfile digest changed` }
    }
  }
  if (entry.patchSha256 && opts.patchFilePath) {
    if (!existsSync(opts.patchFilePath)) {
      return { disabledReason: `missing patch ${opts.patchFilePath}` }
    }
    if (!sha256Matches(sha256FileHex(opts.patchFilePath), entry.patchSha256)) {
      return { disabledReason: `${opts.tool} patch digest changed` }
    }
  }
  if (entry.integrity && opts.expectedIntegrity) {
    if (entry.integrity !== opts.expectedIntegrity) {
      return { disabledReason: `${opts.tool} integrity changed` }
    }
  }
  const platformKey = opts.platformKey ?? `${process.platform}-${process.arch}`
  const platformEntry =
    entry.platforms[platformKey] ??
    (platformKey === 'win32-arm64'
      ? entry.platforms['win32-x64']
      : undefined) ??
    entry.platforms['universal']
  if (!platformEntry) {
    return {
      disabledReason: `no snapshot for ${opts.tool} on ${platformKey}`,
    }
  }
  if (!isValidSha256Hex(platformEntry.sha256)) {
    return { disabledReason: 'snapshot digest not published yet' }
  }
  return {
    archive: platformEntry.archive,
    commit: entry.commit,
    repository: manifest.repository,
    sha256: platformEntry.sha256,
  }
}

export async function requestAnonymousGhcrToken(
  repository: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<string | undefined> {
  const cached = tokenCache.get(repository)
  if (cached) {
    return cached
  }
  const pending = (async () => {
    try {
      const url = new URL('https://ghcr.io/token')
      url.searchParams.set('service', 'ghcr.io')
      url.searchParams.set('scope', `repository:${repository}:pull`)
      const response = await fetchImpl(url)
      if (!response.ok) {
        return undefined
      }
      const body = (await response.json()) as {
        access_token?: string | undefined
        token?: string | undefined
      }
      const token = body.token ?? body.access_token
      return typeof token === 'string' && token.length > 0 ? token : undefined
    } catch {
      return undefined
    }
  })()
  tokenCache.set(repository, pending)
  const resolved = await pending
  if (!resolved) {
    tokenCache.delete(repository)
  }
  return resolved
}

export async function restoreSnapshotArchive(options: {
  readonly cacheDir?: string | undefined
  readonly expectedIntegrity?: string | undefined
  readonly expectedVersion: string
  readonly fetchImpl?: typeof fetch | undefined
  readonly lockFilePath?: string | undefined
  readonly manifest?: SnapshotsManifest | undefined
  readonly patchFilePath?: string | undefined
  readonly platformKey?: string | undefined
  readonly tool: SnapshotToolName
}): Promise<SnapshotRestoreOutcome> {
  const opts = { __proto__: null, ...options } as typeof options
  const target = selectSnapshotTarget(opts)
  if ('disabledReason' in target) {
    return { reason: target.disabledReason, state: 'disabled' }
  }

  const cacheDir =
    opts.cacheDir ?? path.join(getVowenDlxDir(), '_ghcr-snapshots')
  mkdirSync(cacheDir, { recursive: true })
  const archivePath = path.join(
    cacheDir,
    `${opts.tool}-${target.sha256}-${target.archive}`,
  )

  if (existsSync(archivePath)) {
    const actual = sha256FileHex(archivePath)
    if (sha256Matches(actual, target.sha256)) {
      return {
        archivePath,
        cached: true,
        commit: target.commit,
        sha256: target.sha256,
        state: 'restored',
      }
    }
    rmSync(archivePath, { force: true })
    return { actual, expected: target.sha256, state: 'corrupt' }
  }

  const fetchImpl = opts.fetchImpl ?? globalThis.fetch
  const token = await requestAnonymousGhcrToken(target.repository, fetchImpl)
  if (!token) {
    return {
      reason: 'GHCR anonymous pull token unavailable',
      state: 'unavailable',
    }
  }

  let response: Response
  try {
    response = await fetchImpl(
      `https://ghcr.io/v2/${target.repository}/blobs/sha256:${target.sha256}`,
      { headers: { authorization: `Bearer ${token}` } },
    )
  } catch (error) {
    return {
      reason: error instanceof Error ? error.message : String(error),
      state: 'unavailable',
    }
  }

  if (UNAVAILABLE_STATUSES.has(response.status) || response.status >= 500) {
    return {
      reason: `GHCR returned HTTP ${response.status}`,
      state: 'unavailable',
    }
  }
  if (!response.ok) {
    return {
      reason: `Unexpected GHCR response HTTP ${response.status}`,
      state: 'unavailable',
    }
  }

  const bytes = new Uint8Array(await response.arrayBuffer())
  const actual = sha256BytesHex(bytes)
  if (!sha256Matches(actual, target.sha256)) {
    return { actual, expected: target.sha256, state: 'corrupt' }
  }

  const tmpPath = `${archivePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  await fs.writeFile(tmpPath, bytes)
  await fs.rename(tmpPath, archivePath)
  return {
    archivePath,
    cached: false,
    commit: target.commit,
    sha256: target.sha256,
    state: 'restored',
  }
}
