import crypto from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { errorMessage } from '@fleet/lib-stable/errors/message'
import { safeDelete } from '@fleet/lib-stable/fs/safe'
import { httpDownload } from '@fleet/lib-stable/http-request/download'
import { httpRequest } from '@fleet/lib-stable/http-request/request'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'

import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { SECURITY_TOOLS_CONFIG_PATH } from './tool-config.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { getUpdateSoakDays } from '../../../update/categories.mts'

const logger = getDefaultLogger()

const securityToolsDir = path.dirname(SECURITY_TOOLS_CONFIG_PATH)

const MS_PER_MINUTE = 60_000
const MINUTES_PER_DAY = 1440
// 10080 minutes = 7 days. The keel-wide soak default is 7 days; we
// store it in minutes here because pnpm's `minimumReleaseAge` field
// is in minutes too, so the conversion is one place.
const DEFAULT_SOAK_MINUTES = 10_080

// Format a soak time for log output. The pnpm unit
// (`minimumReleaseAge`) is minutes, so we lead with minutes and
// append the day conversion in parentheses. The user editing
// pnpm-workspace.yaml needs to know the field is in minutes; the
// parenthetical day count saves them the mental arithmetic.
//
// Examples:
//   10080  →  "10080 minutes (7 days)"
//   1500   →  "1500 minutes (1.04 days)"
//   60     →  "60 minutes (0.04 days)"
export function formatSoakWindow(minutes: number): string {
  const days = minutes / MINUTES_PER_DAY
  const daysLabel = Number.isInteger(days)
    ? `${days} day${days === 1 ? '' : 's'}`
    : `${days.toFixed(2)} days`
  return `${minutes} minutes (${daysLabel})`
}

// Read the soak time from pnpm-workspace.yaml (the
// `minimumReleaseAge` field, in minutes) and convert to ms. The
// regex literal MUST match pnpm's exact field name — this isn't
// renameable. User-facing log messages call it "soak time" to
// match the rest of the keel's terminology.
export function readSoakWindowMs(): number {
  let dir = securityToolsDir
  for (let i = 0; i < 10; i += 1) {
    const candidate = path.join(dir, 'pnpm-workspace.yaml')
    if (existsSync(candidate)) {
      try {
        const content = readFileSync(candidate, 'utf8')
        const match = /^minimumReleaseAge:\s*(?<value>\d+)/m.exec(content)
        if (match) {
          return Number(match.groups!['value']) * MS_PER_MINUTE
        }
      } catch {
        // Read error.
      }
      logger.warn(
        `Could not read soak time (minimumReleaseAge) from ${candidate}; defaulting to ${formatSoakWindow(DEFAULT_SOAK_MINUTES)}`,
      )
      return DEFAULT_SOAK_MINUTES * MS_PER_MINUTE
    }
    const parent = path.dirname(dir)
    if (parent === dir) {
      break
    }
    dir = parent
  }
  logger.warn(
    `pnpm-workspace.yaml not found; defaulting soak time to ${formatSoakWindow(DEFAULT_SOAK_MINUTES)}`,
  )
  return DEFAULT_SOAK_MINUTES * MS_PER_MINUTE
}

export const SOAK_WINDOW_MS = readSoakWindowMs()

export function updateSoakWindowMs(toolName: string): number {
  return getUpdateSoakDays(toolName) * MINUTES_PER_DAY * MS_PER_MINUTE
}

// Soak Time bypass: if the operator explicitly sets one of these env
// vars to a truthy value, we accept the latest release regardless of
// how old it is. Used in emergency-patch situations (e.g. a CVE in
// zizmor that lands a same-day fix). All three spellings are accepted
// because the canonical name spelled three ways across CLAUDE.md and
// human notes; documented in the README.
export const SOAK_TIME_BYPASS = Boolean(
  getEnvValue('KEEL_SOAKTIME_BYPASS') ||
  getEnvValue('KEEL_SOAK_TIME_BYPASS') ||
  getEnvValue('KEEL_SOAK_BYPASS'),
)

// ── GitHub API helpers ──

export interface GhRelease {
  assets: GhAsset[]
  published_at: string
  tag_name: string
}

export interface GhAsset {
  browser_download_url: string
  name: string
}

export async function ghApiLatestRelease(repo: string): Promise<GhRelease> {
  const result = await spawn(
    'gh',
    ['api', `repos/${repo}/releases/latest`, '--cache', '1h'],
    { stdio: 'pipe' },
  )
  const stdout =
    typeof result.stdout === 'string' ? result.stdout : String(result.stdout)
  return JSON.parse(stdout) as GhRelease
}

export interface GhCommit {
  commit: { committer: { date: string } }
  sha: string
}

export async function ghApiCommit(
  repo: string,
  ref: string,
): Promise<GhCommit> {
  const result = await spawn('gh', ['api', `repos/${repo}/commits/${ref}`], {
    stdio: 'pipe',
  })
  return JSON.parse(String(result.stdout)) as GhCommit
}

export function isOlderThanSoakWindow(
  publishedAt: string,
  soakWindowMs: number = SOAK_WINDOW_MS,
): boolean {
  const published = new Date(publishedAt).getTime()
  return Date.now() - published >= soakWindowMs
}

export function versionFromTag(tag: string): string {
  return tag.replace(/^v/, '')
}

/**
 * The same asset filename, pointed at a new version.
 *
 * Several tools embed the version in the filename
 * (`trivy_0.73.0_macOS-ARM64.tar.gz`), so a bump changes the name as well as
 * the bytes. Substituting the bare version also fixes a `v`-prefixed spelling,
 * because that string contains the bare one. A name with no version in it
 * (`uv-aarch64-apple-darwin.tar.gz`) comes back untouched.
 */
export function retargetAssetName(
  asset: string,
  fromVersion: string,
  toVersion: string,
): string {
  const from = versionFromTag(fromVersion)
  const to = versionFromTag(toVersion)
  if (!from || from === to) {
    return asset
  }
  return asset.split(from).join(to)
}

// ── Config file I/O ──

/**
 * One platform's pinned asset in external-tools.json.
 *
 * `asset` is the release-asset filename verbatim, so a platform whose upstream
 * naming does not follow the others needs no special case here. `integrity` is
 * an SRI string, `sha512-<base64>`, which the installer verifies the download
 * against.
 */
export interface PlatformEntry {
  asset: string
  integrity: string
}

export type PlatformKey = `${NodeJS.Platform}-${string}`

export interface ToolConfig {
  checksums?: Record<string, string> | undefined
  description?: string | undefined
  version: string
  repository?: string | undefined
  assets?: Record<string, string> | undefined
  platforms?: Partial<Record<PlatformKey, PlatformEntry>> | undefined
  ecosystems?: string[] | undefined
  origin?: string | undefined
  purl?: string | undefined
  integrity?: string | undefined
  manager?: string | undefined
  soakBypass?:
    | {
        version: string
        published: string
        removable: string
      }
    | undefined
  versionDate?: string | undefined
}

/**
 * Tools a dedicated branch above already handled this run.
 *
 * The generic sweep skips them rather than checking each one twice: zizmor and
 * agentshield have their own repo defaults, and sfw needs the keel-owned
 * soak exemption.
 */
export const DEDICATED_BRANCH_TOOLS: ReadonlySet<string> = new Set([
  'agentshield',
  'sfw-enterprise',
  'sfw-free',
  'zizmor',
])

export interface Config {
  description?: string | undefined
  tools: Record<string, ToolConfig>
}

export function readConfig(): Config {
  return JSON.parse(readFileSync(SECURITY_TOOLS_CONFIG_PATH, 'utf8')) as Config
}

export async function writeConfig(config: Config): Promise<void> {
  await fs.writeFile(
    SECURITY_TOOLS_CONFIG_PATH,
    JSON.stringify(config, undefined, 2) + '\n',
    'utf8',
  )
}

// ── Checksum computation ──

export async function computeSha256(filePath: string): Promise<string> {
  const content = await fs.readFile(filePath)
  return crypto.createHash('sha256').update(content).digest('hex')
}

export async function downloadAndHash(url: string): Promise<string> {
  const tmpFile = path.join(
    os.tmpdir(),
    `security-tools-update-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  )
  try {
    await httpDownload(url, tmpFile, { retries: 2 })
    return await computeSha256(tmpFile)
  } finally {
    await safeDelete(tmpFile)
  }
}

/**
 * A file's SHA-512 as a Subresource Integrity string, `sha512-<base64>`.
 *
 * External-tools.json records every platform asset's `integrity` in SRI form,
 * and the installer verifies the download against it. sha256 hex is a
 * different value in a different encoding, so the two are never
 * interchangeable.
 */
export async function computeSha512Sri(filePath: string): Promise<string> {
  const content = await fs.readFile(filePath)
  const hex = crypto.createHash('sha512').update(content).digest('hex')
  return `sha512-${Buffer.from(hex, 'hex').toString('base64')}`
}

/**
 * Asset names a release uses for its digest manifest, in the order projects
 * most commonly publish them.
 */
const CHECKSUM_ASSET_NAMES: readonly string[] = [
  'checksums.txt',
  'CHECKSUMS.txt',
  'SHA256SUMS',
  'SHA256SUMS.txt',
  'sha256sums.txt',
]

/**
 * Parse a `<hex> <filename>` digest manifest into SRI keyed by filename.
 *
 * The two-space separator is the coreutils convention, but one space and a
 * `*binary` marker both appear in the wild, so the split is on whitespace. A
 * line that is not a hex digest followed by a name is skipped rather than
 * guessed at: this feeds integrity, and a wrong entry is worse than a missing
 * one.
 *
 * Digests are sha256 here, so the SRI they produce is `sha256-…`. That is a
 * valid SRI hash and the installer verifies it the same way it verifies the
 * `sha512-…` a direct download produces.
 */
export function parseChecksumManifest(text: string): Map<string, string> {
  const out = new Map<string, string>()
  const lines = text.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const parts = lines[i]!.trim().split(/\s+/)
    if (parts.length < 2) {
      continue
    }
    const digest = parts[0]!
    // 64 hex characters is sha256. Anything else is a header, a comment, or a
    // digest this cannot name, and is left alone.
    if (!/^[0-9a-fA-F]{64}$/.test(digest)) {
      continue
    }
    const name = parts[parts.length - 1]!.replace(/^\*/, '')
    if (name) {
      out.set(name, `sha256-${Buffer.from(digest, 'hex').toString('base64')}`)
    }
  }
  return out
}

/**
 * The release's digest manifest as SRI keyed by asset name, or an empty map.
 *
 * Reading one small text asset replaces downloading every binary in the
 * release, which is the difference between a few kilobytes and hundreds of
 * megabytes on each version check. An absent or unreadable manifest is not an
 * error: the caller falls back to downloading each asset.
 */
export async function fetchChecksumManifest(
  release: GhRelease,
): Promise<Map<string, string>> {
  const asset = release.assets.find(a => CHECKSUM_ASSET_NAMES.includes(a.name))
  if (!asset) {
    return new Map()
  }
  try {
    const response = await httpRequest(asset.browser_download_url)
    if (!response.ok) {
      return new Map()
    }
    return parseChecksumManifest(await response.text())
  } catch (e) {
    logger.warn(`  Could not read ${asset.name}: ${errorMessage(e)}`)
    return new Map()
  }
}

/**
 * Download a URL and return its SRI, the form the manifest stores.
 */
export async function downloadAndSri(url: string): Promise<string> {
  const tmpFile = path.join(
    os.tmpdir(),
    `security-tools-update-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  )
  try {
    await httpDownload(url, tmpFile, { retries: 2 })
    return await computeSha512Sri(tmpFile)
  } finally {
    await safeDelete(tmpFile)
  }
}
