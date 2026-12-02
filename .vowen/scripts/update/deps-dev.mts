#!/usr/bin/env node
/**
 * @file Multi-ecosystem soak (`publishedAt`) and deprecation (`isDeprecated`)
 *   metadata checker for `.vowen/scripts/update/` backed by Google Open Source
 *   Insights (`api.deps.dev`, `POST /v3alpha/purlbatch`).
 *   Enforces a conservative client-side rate limit (`<= 60 req/min`), `429`/
 *   `503` exponential backoff with `Retry-After` handling, and a 30-day TTL
 *   on-disk cache for immutable publish dates. Non-malware metadata only —
 *   malware detection remains strictly on Socket.
 *   All network traffic goes through vowen-lib's `httpRequest` (never bare
 *   `fetch()`). Fail-open on unreachable API: unverified packages are reported
 *   as warnings without false-failing offline runs.
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { errorMessage } from '../errors/message.mts'
import { httpRequest } from '../http-request.mts'
import type { HttpRequestOptions } from '../http-request/request-types.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'
import { assertKnownFlags, findOwnFiles, requireSoakDays } from './shared.mts'
import { parseGoMod } from './go.mts'

const logger = getScriptLogger()

const DAY_MS = 86_400_000

export const DEPS_DEV_PURL_BATCH_URL = 'https://api.deps.dev/v3alpha/purlbatch'
export const DEPS_DEV_MAX_BATCH_SIZE = 1000
export const DEPS_DEV_RATE_LIMIT_PER_MINUTE = 60
export const DEPS_DEV_PUBLISH_DATE_TTL_MS = 30 * DAY_MS
export const DEPS_DEV_CACHE_MAX_ENTRIES = 20_000
export const DEPS_DEV_MAX_RETRY_AFTER_MS = 60_000

export const DEPS_DEV_SOAK_STATUS = Object.freeze({
  CLEARED: 'cleared',
  DEPRECATED: 'deprecated',
  UNDER_SOAK: 'under-soak',
  UNDER_SOAK_AND_DEPRECATED: 'under-soak-and-deprecated',
  UNVERIFIED: 'unverified',
} as const)

export type DepsDevSoakStatus =
  (typeof DEPS_DEV_SOAK_STATUS)[keyof typeof DEPS_DEV_SOAK_STATUS]

export type DepsDevUpdateEcosystem =
  | 'cargo'
  | 'gem'
  | 'golang'
  | 'maven'
  | 'npm'
  | 'nuget'
  | 'pypi'

const ECOSYSTEM_TO_PURL_TYPE: Readonly<Record<string, DepsDevUpdateEcosystem>> =
  Object.freeze({
    cargo: 'cargo',
    'crates.io': 'cargo',
    gem: 'gem',
    go: 'golang',
    golang: 'golang',
    maven: 'maven',
    npm: 'npm',
    nuget: 'nuget',
    pypi: 'pypi',
    python: 'pypi',
    rubygems: 'gem',
    rust: 'cargo',
  })

export interface DepsDevVersionMetadata {
  readonly purl: string
  readonly publishedAt?: string | undefined
  readonly publishedDate?: string | undefined
  readonly isDeprecated: boolean
  readonly deprecatedReason?: string | undefined
  readonly cooldownEnd?: string | undefined
  readonly licenses: readonly string[]
  readonly advisories: readonly string[]
  readonly fetchedAt: number
}

export interface DepsDevHttpResponseLike {
  readonly headers: Readonly<Record<string, string | string[] | undefined>>
  readonly json: () => unknown
  readonly ok: boolean
  readonly status: number
}

export type DepsDevHttpRequestLike = (
  url: string,
  options?: HttpRequestOptions | undefined,
) => Promise<DepsDevHttpResponseLike>

export interface DepsDevUpdateOptions {
  readonly apiUrl?: string | undefined
  readonly cacheDir?: string | false | undefined
  readonly cacheTtlMs?: number | undefined
  readonly maxRequestsPerMinute?: number | undefined
  readonly maxRetries?: number | undefined
  readonly now?: (() => number) | undefined
  readonly request?: DepsDevHttpRequestLike | undefined
  readonly signal?: AbortSignal | undefined
  readonly sleep?: ((ms: number) => Promise<void>) | undefined
}

export interface DepsDevSoakCheckResult {
  readonly purl: string
  readonly status: DepsDevSoakStatus
  readonly meetsSoak?: boolean | undefined
  readonly publishedAt?: string | undefined
  readonly publishedDate?: string | undefined
  readonly ageMs?: number | undefined
  readonly remainingMs?: number | undefined
  readonly soakDays: number
  readonly isDeprecated: boolean
  readonly deprecatedReason?: string | undefined
  readonly fromCache: boolean
}

export interface DepsDevSoakReport {
  readonly soakDays: number
  readonly results: readonly DepsDevSoakCheckResult[]
  readonly underSoak: readonly DepsDevSoakCheckResult[]
  readonly deprecated: readonly DepsDevSoakCheckResult[]
  readonly unverified: readonly DepsDevSoakCheckResult[]
  readonly warnings: readonly string[]
  readonly stats: {
    readonly requested: number
    readonly cacheHits: number
    readonly fetched: number
  }
}

interface CacheFileShape {
  version: 1
  entries: Record<string, DepsDevVersionMetadata>
}

export function defaultDepsDevUpdateCacheDir(): string {
  const xdg = process.env['XDG_CACHE_HOME']?.trim()
  if (xdg) {
    return path.join(xdg, 'vowen', 'deps-dev')
  }
  return path.join(os.homedir(), '.cache', 'vowen', 'deps-dev')
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms)
  })
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/**
 * Build a normalized deps.dev PURL for a supported ecosystem, package name, and
 * exact version.
 */
export function buildDepsDevPurl(
  ecosystem: string,
  name: string,
  version: string,
): string {
  const purlType = ECOSYSTEM_TO_PURL_TYPE[ecosystem.trim().toLowerCase()]
  if (!purlType) {
    throw new Error(`Unsupported deps.dev ecosystem: "${ecosystem}".`)
  }
  const trimmedName = name.trim()
  const trimmedVersion = version.trim()
  if (!trimmedName || !trimmedVersion) {
    throw new Error(
      `Package name and version are required to build a deps.dev PURL (got "${name}"@"${version}").`,
    )
  }
  const encodedPath =
    purlType === 'maven' && trimmedName.includes(':')
      ? trimmedName
          .split(':')
          .map(seg => encodeURIComponent(seg))
          .join('/')
      : trimmedName
          .split('/')
          .map(seg => encodeURIComponent(seg))
          .join('/')
  return `pkg:${purlType}/${encodedPath}@${encodeURIComponent(trimmedVersion)}`
}

function isExactNpmVersion(spec: string): boolean {
  const trimmed = spec.trim()
  if (!trimmed) {
    return false
  }
  // Exact semver only (skip ranges, workspace/catalog protocols, tags, URLs).
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(
    trimmed,
  )
}

export function collectPackageJsonPurls(text: string): string[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return []
  }
  const record = asRecord(parsed)
  if (!record) {
    return []
  }
  const purls = new Set<string>()
  const sections = [
    'dependencies',
    'devDependencies',
    'optionalDependencies',
    'peerDependencies',
  ]
  for (let i = 0; i < sections.length; i += 1) {
    const deps = asRecord(record[sections[i]!])
    if (!deps) {
      continue
    }
    for (const [name, version] of Object.entries(deps)) {
      if (typeof version === 'string' && isExactNpmVersion(version)) {
        purls.add(buildDepsDevPurl('npm', name, version))
      }
    }
  }
  return [...purls].toSorted()
}

export function collectCargoLockPurls(lockToml: string): string[] {
  const purls = new Set<string>()
  const blocks = lockToml.split('[[package]]')
  for (let i = 1, { length } = blocks; i < length; i += 1) {
    const block = blocks[i]!
    if (!block.includes('source = "registry+')) {
      continue
    }
    const name = /^name = "([^"]+)"$/m.exec(block)?.[1]
    const version = /^version = "([^"]+)"$/m.exec(block)?.[1]
    if (name && version) {
      purls.add(buildDepsDevPurl('cargo', name, version))
    }
  }
  return [...purls].toSorted()
}

export function collectGoModPurls(goModText: string): string[] {
  const purls = new Set<string>()
  const modules = parseGoMod(goModText)
  for (let i = 0, { length } = modules; i < length; i += 1) {
    const mod = modules[i]!
    purls.add(buildDepsDevPurl('golang', mod.module, mod.version))
  }
  return [...purls].toSorted()
}

export function collectRequirementsPurls(text: string): string[] {
  const purls = new Set<string>()
  const lines = text.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const stripped = lines[i]!.split('#')[0]!.split(';')[0]!.trim()
    if (!stripped || stripped.startsWith('-')) {
      continue
    }
    // Match pinned PyPI requirement lines: `name==version` (optional extras).
    const match = /^([A-Za-z0-9_.-]+)(?:\[[^\]]*\])?\s*==\s*([^\s,]+)$/.exec(
      stripped,
    )
    if (match) {
      purls.add(buildDepsDevPurl('pypi', match[1]!, match[2]!))
    }
  }
  return [...purls].toSorted()
}

export function collectUvLockPurls(lockToml: string): string[] {
  const purls = new Set<string>()
  const blocks = lockToml.split('[[package]]')
  for (let i = 1, { length } = blocks; i < length; i += 1) {
    const block = blocks[i]!
    if (!/source\s*=\s*\{\s*registry\s*=/.test(block)) {
      continue
    }
    const name = /^name = "([^"]+)"$/m.exec(block)?.[1]
    const version = /^version = "([^"]+)"$/m.exec(block)?.[1]
    if (name && version) {
      purls.add(buildDepsDevPurl('pypi', name, version))
    }
  }
  return [...purls].toSorted()
}

export function hasPurlVersion(purl: string): boolean {
  const trimmed = purl.trim()
  if (!trimmed.startsWith('pkg:')) {
    return false
  }
  const body = trimmed.slice('pkg:'.length).split('#')[0]!.split('?')[0]!
  const firstSlash = body.indexOf('/')
  if (firstSlash <= 0 || firstSlash === body.length - 1) {
    return false
  }
  const remainder = body.slice(firstSlash + 1)
  const lastSlash = remainder.lastIndexOf('/')
  const tail = lastSlash >= 0 ? remainder.slice(lastSlash + 1) : remainder
  const atIndex = tail.lastIndexOf('@')
  return atIndex > 0 && atIndex < tail.length - 1
}

export function collectPnpmLockPurls(lockYaml: string): string[] {
  const purls = new Set<string>()
  const lines = lockYaml.split(/\r?\n/)
  let inPackages = false
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (/^packages:\s*$/.test(line)) {
      inPackages = true
      continue
    }
    if (inPackages && /^[^\s#]/.test(line)) {
      inPackages = false
      continue
    }
    if (!inPackages) {
      continue
    }
    const match = /^  (?:'([^']+)'|"([^"]+)"|([^:\s][^:]*)):\s*$/.exec(line)
    if (!match) {
      continue
    }
    let key = (match[1] ?? match[2] ?? match[3] ?? '').trim()
    if (!key) {
      continue
    }
    if (key.startsWith('/')) {
      key = key.slice(1)
    }
    const parenIdx = key.indexOf('(')
    if (parenIdx > 0) {
      key = key.slice(0, parenIdx)
    }
    const atIdx = key.lastIndexOf('@')
    if (atIdx <= 0 || atIdx >= key.length - 1) {
      continue
    }
    const name = key.slice(0, atIdx)
    const version = key.slice(atIdx + 1)
    if (isExactNpmVersion(version)) {
      purls.add(buildDepsDevPurl('npm', name, version))
    }
  }
  return [...purls].toSorted()
}

const COLLECTOR_FILENAMES: ReadonlySet<string> = new Set([
  'Cargo.lock',
  'go.mod',
  'package.json',
  'pnpm-lock.yaml',
  'requirements.txt',
  'uv.lock',
])

export function collectRepoUpdatePurls(root: string): string[] {
  const files = findOwnFiles(root, name => COLLECTOR_FILENAMES.has(name))
  const purls = new Set<string>()
  for (let i = 0, { length } = files; i < length; i += 1) {
    const file = files[i]!
    let content: string
    try {
      content = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    const base = path.basename(file)
    let found: string[]
    if (base === 'package.json') {
      found = collectPackageJsonPurls(content)
    } else if (base === 'pnpm-lock.yaml') {
      found = collectPnpmLockPurls(content)
    } else if (base === 'Cargo.lock') {
      found = collectCargoLockPurls(content)
    } else if (base === 'go.mod') {
      found = collectGoModPurls(content)
    } else if (base === 'uv.lock') {
      found = collectUvLockPurls(content)
    } else {
      found = collectRequirementsPurls(content)
    }
    for (let j = 0; j < found.length; j += 1) {
      purls.add(found[j]!)
    }
  }
  return [...purls].toSorted()
}

function loadCache(cacheFile: string): Record<string, DepsDevVersionMetadata> {
  if (!existsSync(cacheFile)) {
    return {}
  }
  try {
    const parsed = JSON.parse(
      readFileSync(cacheFile, 'utf8'),
    ) as Partial<CacheFileShape>
    if (
      parsed.version !== 1 ||
      !parsed.entries ||
      typeof parsed.entries !== 'object' ||
      Array.isArray(parsed.entries)
    ) {
      return {}
    }
    const entries: Record<string, DepsDevVersionMetadata> = Object.create(null)
    for (const [key, value] of Object.entries(parsed.entries)) {
      const rec = asRecord(value)
      if (
        rec &&
        typeof rec['purl'] === 'string' &&
        typeof rec['fetchedAt'] === 'number'
      ) {
        entries[key] = rec as unknown as DepsDevVersionMetadata
      }
    }
    return entries
  } catch {
    return {}
  }
}

let cacheTmpCounter = 0

function saveCache(
  cacheFile: string,
  entries: Record<string, DepsDevVersionMetadata>,
): void {
  const merged = loadCache(cacheFile)
  for (const [key, entry] of Object.entries(entries)) {
    const existing = merged[key]
    if (!existing || entry.fetchedAt >= existing.fetchedAt) {
      merged[key] = entry
    }
  }
  const keys = Object.keys(merged)
  if (keys.length > DEPS_DEV_CACHE_MAX_ENTRIES) {
    keys.sort((a, b) => merged[a]!.fetchedAt - merged[b]!.fetchedAt)
    const dropCount = keys.length - DEPS_DEV_CACHE_MAX_ENTRIES
    for (let i = 0; i < dropCount; i += 1) {
      delete merged[keys[i]!]
    }
  }
  mkdirSync(path.dirname(cacheFile), { recursive: true })
  cacheTmpCounter += 1
  const tmp = `${cacheFile}.tmp.${process.pid}.${Date.now()}.${cacheTmpCounter}`
  try {
    writeFileSync(
      tmp,
      JSON.stringify({ version: 1, entries: merged } satisfies CacheFileShape),
      'utf8',
    )
    renameSync(tmp, cacheFile)
  } catch (error) {
    try {
      unlinkSync(tmp)
    } catch {}
    throw error
  }
}

function getHeaderCaseInsensitive(
  headers: Readonly<Record<string, string | string[] | undefined>>,
  target: string,
): string | string[] | undefined {
  if (target in headers) {
    return headers[target]
  }
  const lower = target.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) {
      return value
    }
  }
  return undefined
}

function parseRetryAfterMs(
  headerValue: string | string[] | undefined,
  nowMs: number,
): number | undefined {
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue
  if (!raw) {
    return undefined
  }
  const seconds = Number(raw)
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1000)
  }
  const targetMs = Date.parse(raw)
  if (Number.isFinite(targetMs) && targetMs > nowMs) {
    return targetMs - nowMs
  }
  return undefined
}

function parseVersionMetadata(
  purl: string,
  versionObj: Record<string, unknown>,
  fetchedAt: number,
): DepsDevVersionMetadata {
  const publishedAt =
    typeof versionObj['publishedAt'] === 'string'
      ? versionObj['publishedAt']
      : undefined
  const publishedMs = publishedAt ? Date.parse(publishedAt) : Number.NaN
  const publishedDate = Number.isFinite(publishedMs)
    ? new Date(publishedMs).toISOString().slice(0, 10)
    : undefined

  const licenses = new Set<string>()
  if (Array.isArray(versionObj['licenseDetails'])) {
    for (const item of versionObj['licenseDetails']) {
      const spdx = asRecord(item)?.['spdx']
      if (typeof spdx === 'string' && spdx.trim()) {
        licenses.add(spdx.trim())
      }
    }
  }
  if (licenses.size === 0 && Array.isArray(versionObj['licenses'])) {
    for (const lic of versionObj['licenses']) {
      if (typeof lic === 'string' && lic.trim()) {
        licenses.add(lic.trim())
      }
    }
  }

  const advisories = new Set<string>()
  if (Array.isArray(versionObj['advisoryKeys'])) {
    for (const item of versionObj['advisoryKeys']) {
      const id = asRecord(item)?.['id']
      if (typeof id === 'string' && id.trim()) {
        advisories.add(id.trim())
      }
    }
  }

  const isDeprecated = versionObj['isDeprecated'] === true
  const deprecatedReason =
    typeof versionObj['deprecatedReason'] === 'string' &&
    versionObj['deprecatedReason'].trim()
      ? versionObj['deprecatedReason'].trim()
      : undefined
  const cooldownEnd =
    typeof asRecord(versionObj['cooldown'])?.['end'] === 'string'
      ? (asRecord(versionObj['cooldown'])?.['end'] as string)
      : undefined

  return {
    purl,
    publishedAt,
    publishedDate,
    isDeprecated,
    deprecatedReason,
    cooldownEnd,
    licenses: [...licenses].toSorted(),
    advisories: [...advisories].toSorted(),
    fetchedAt,
  }
}

async function postBatchWithRetry(
  url: string,
  payload: unknown,
  state: {
    readonly request: DepsDevHttpRequestLike
    readonly minIntervalMs: number
    readonly maxRetries: number
    readonly now: () => number
    readonly sleep: (ms: number) => Promise<void>
    readonly signal?: AbortSignal | undefined
    nextSlotAt: number
  },
): Promise<{ data?: Record<string, unknown>; warning?: string }> {
  for (let attempt = 0; attempt <= state.maxRetries; attempt += 1) {
    if (state.signal?.aborted) {
      return { warning: 'deps.dev metadata check aborted.' }
    }
    if (state.minIntervalMs > 0) {
      const current = state.now()
      const scheduled = Math.max(current, state.nextSlotAt)
      state.nextSlotAt = scheduled + state.minIntervalMs
      if (scheduled > current) {
        await state.sleep(scheduled - current)
      }
    }
    let res: Awaited<ReturnType<DepsDevHttpRequestLike>>
    try {
      res = await state.request(url, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: state.signal,
        timeout: 30_000,
      })
    } catch (error) {
      if (state.signal?.aborted) {
        return { warning: 'deps.dev metadata check aborted.' }
      }
      if (attempt < state.maxRetries) {
        const waitMs = Math.min(30_000, 1000 * 2 ** attempt)
        if (state.minIntervalMs > 0) {
          state.nextSlotAt = Math.max(state.nextSlotAt, state.now() + waitMs)
        }
        await state.sleep(waitMs)
        continue
      }
      return { warning: `deps.dev request failed: ${errorMessage(error)}` }
    }
    if (res.status === 429 || res.status === 503) {
      const retryAfter = parseRetryAfterMs(
        getHeaderCaseInsensitive(res.headers, 'retry-after'),
        state.now(),
      )
      if (
        retryAfter !== undefined &&
        retryAfter > DEPS_DEV_MAX_RETRY_AFTER_MS
      ) {
        return {
          warning: `deps.dev rate-limited (HTTP ${res.status}, Retry-After ${Math.ceil(retryAfter / 1000)}s exceeds ${DEPS_DEV_MAX_RETRY_AFTER_MS / 1000}s cap).`,
        }
      }
      if (attempt < state.maxRetries) {
        const backoff = Math.min(30_000, 1000 * 2 ** attempt)
        const waitMs = Math.max(backoff, retryAfter ?? 0)
        if (state.minIntervalMs > 0) {
          state.nextSlotAt = Math.max(state.nextSlotAt, state.now() + waitMs)
        }
        await state.sleep(waitMs)
        continue
      }
      return {
        warning: `deps.dev rate-limited or unavailable (HTTP ${res.status}).`,
      }
    }
    if (!res.ok) {
      return { warning: `deps.dev returned HTTP ${res.status}.` }
    }
    try {
      const data = asRecord(res.json())
      return data ? { data } : { warning: 'deps.dev returned malformed JSON.' }
    } catch {
      return { warning: 'deps.dev returned unreadable JSON.' }
    }
  }
  return { warning: 'deps.dev request exhausted retries.' }
}

/**
 * Batch-fetch `publishedAt`, `isDeprecated`, licenses, and OSV advisory IDs
 * from `api.deps.dev` with a 30-day TTL on-disk cache and `<= 60 req/min`
 * client throttling.
 */
export async function fetchDepsDevVersionMetadata(
  purls: readonly string[],
  options: DepsDevUpdateOptions = {},
): Promise<{
  readonly results: Map<string, DepsDevVersionMetadata>
  readonly cachedPurls: ReadonlySet<string>
  readonly warnings: readonly string[]
  readonly cacheHits: number
  readonly fetched: number
}> {
  const now = options.now ?? (() => Date.now())
  const sleep = options.sleep ?? defaultSleep
  const request = options.request ?? httpRequest
  const apiUrl = options.apiUrl ?? DEPS_DEV_PURL_BATCH_URL
  const cacheTtlMs = options.cacheTtlMs ?? DEPS_DEV_PUBLISH_DATE_TTL_MS
  const maxRpm = options.maxRequestsPerMinute ?? DEPS_DEV_RATE_LIMIT_PER_MINUTE
  const minIntervalMs = maxRpm > 0 ? Math.ceil(60_000 / maxRpm) : 0
  const maxRetries = options.maxRetries ?? 3

  const cacheFile =
    options.cacheDir === false
      ? undefined
      : path.join(
          options.cacheDir ?? defaultDepsDevUpdateCacheDir(),
          'update-soak-cache.json',
        )
  const cache = cacheFile ? loadCache(cacheFile) : {}

  const uniquePurls = [...new Set(purls.filter(hasPurlVersion))]
  const results = new Map<string, DepsDevVersionMetadata>()
  const cachedPurls = new Set<string>()
  const missing: string[] = []
  const currentNow = now()
  let cacheHits = 0

  for (let i = 0, { length } = uniquePurls; i < length; i += 1) {
    const purl = uniquePurls[i]!
    const cached = cache[purl]
    if (cached && currentNow - cached.fetchedAt < cacheTtlMs) {
      results.set(purl, cached)
      cachedPurls.add(purl)
      cacheHits += 1
    } else {
      missing.push(purl)
    }
  }

  const warnings: string[] = []
  let fetched = 0
  const state = {
    request,
    minIntervalMs,
    maxRetries,
    now,
    sleep,
    signal: options.signal,
    nextSlotAt: 0,
  }

  for (let i = 0; i < missing.length; i += DEPS_DEV_MAX_BATCH_SIZE) {
    const chunk = missing.slice(i, i + DEPS_DEV_MAX_BATCH_SIZE)
    let pageToken: string | undefined
    do {
      const payload = pageToken
        ? { requests: chunk.map(purl => ({ purl })), pageToken }
        : { requests: chunk.map(purl => ({ purl })) }
      const { data, warning } = await postBatchWithRetry(apiUrl, payload, state)
      if (warning) {
        warnings.push(warning)
        break
      }
      const responses = Array.isArray(data?.['responses'])
        ? data!['responses']
        : []
      const stamp = now()
      for (let j = 0, rlen = responses.length; j < rlen; j += 1) {
        const rec = asRecord(responses[j])
        const reqPurl = asRecord(rec?.['request'])?.['purl']
        const versionObj = asRecord(asRecord(rec?.['result'])?.['version'])
        if (typeof reqPurl === 'string' && versionObj) {
          const entry = parseVersionMetadata(reqPurl, versionObj, stamp)
          results.set(reqPurl, entry)
          cache[reqPurl] = entry
          fetched += 1
        }
      }
      pageToken =
        typeof data?.['nextPageToken'] === 'string' && data['nextPageToken']
          ? data['nextPageToken']
          : undefined
    } while (pageToken)
  }

  if (cacheFile && fetched > 0) {
    try {
      saveCache(cacheFile, cache)
    } catch (error) {
      warnings.push(`deps.dev cache write failed: ${errorMessage(error)}`)
    }
  }

  return { results, cachedPurls, warnings, cacheHits, fetched }
}

/**
 * Convenience single-package lookup for publish date and deprecation status
 * across any deps.dev-supported ecosystem. Fail-open: returns `undefined` when
 * metadata cannot be retrieved.
 */
export async function fetchDepsDevPublishDate(
  ecosystem: string,
  name: string,
  version: string,
  options: DepsDevUpdateOptions = {},
): Promise<
  | {
      readonly purl: string
      readonly publishedAt?: string | undefined
      readonly publishedDate?: string | undefined
      readonly isDeprecated: boolean
      readonly deprecatedReason?: string | undefined
    }
  | undefined
> {
  const purl = buildDepsDevPurl(ecosystem, name, version)
  const { results } = await fetchDepsDevVersionMetadata([purl], options)
  const entry = results.get(purl)
  if (!entry) {
    return undefined
  }
  return {
    purl: entry.purl,
    publishedAt: entry.publishedAt,
    publishedDate: entry.publishedDate,
    isDeprecated: entry.isDeprecated,
    deprecatedReason: entry.deprecatedReason,
  }
}

/**
 * Evaluate a single package's soak eligibility and deprecation state. Pure.
 */
export function evaluateDepsDevPackage(
  purl: string,
  metadata: DepsDevVersionMetadata | undefined,
  config: {
    readonly soakDays: number
    readonly nowMs?: number | undefined
    readonly fromCache?: boolean | undefined
  },
): DepsDevSoakCheckResult {
  const { soakDays, fromCache = false } = config
  if (!Number.isSafeInteger(soakDays) || soakDays < 1) {
    throw new Error(
      `Invalid soakDays (${soakDays}); wanted a positive integer.`,
    )
  }
  const nowMs = config.nowMs ?? Date.now()
  if (!metadata) {
    return {
      purl,
      status: DEPS_DEV_SOAK_STATUS.UNVERIFIED,
      soakDays,
      isDeprecated: false,
      fromCache,
    }
  }
  const publishedMs = metadata.publishedAt
    ? Date.parse(metadata.publishedAt)
    : Number.NaN
  const soakMs = soakDays * DAY_MS
  let meetsSoak: boolean | undefined
  let ageMs: number | undefined
  let remainingMs: number | undefined

  if (Number.isFinite(publishedMs) && Number.isFinite(nowMs)) {
    ageMs = nowMs - publishedMs
    meetsSoak = ageMs >= soakMs
    remainingMs = meetsSoak ? 0 : soakMs - ageMs
  }

  let status: DepsDevSoakStatus
  if (meetsSoak === false && metadata.isDeprecated) {
    status = DEPS_DEV_SOAK_STATUS.UNDER_SOAK_AND_DEPRECATED
  } else if (meetsSoak === false) {
    status = DEPS_DEV_SOAK_STATUS.UNDER_SOAK
  } else if (metadata.isDeprecated) {
    status = DEPS_DEV_SOAK_STATUS.DEPRECATED
  } else if (meetsSoak === true) {
    status = DEPS_DEV_SOAK_STATUS.CLEARED
  } else {
    status = DEPS_DEV_SOAK_STATUS.UNVERIFIED
  }

  return {
    purl,
    status,
    meetsSoak,
    publishedAt: metadata.publishedAt,
    publishedDate: metadata.publishedDate,
    ageMs,
    remainingMs,
    soakDays,
    isDeprecated: metadata.isDeprecated,
    deprecatedReason: metadata.deprecatedReason,
    fromCache,
  }
}

/**
 * Check a list of PURLs against `api.deps.dev` for soak age (`publishedAt`)
 * and deprecation (`isDeprecated`) in batches with long-TTL caching.
 */
export async function checkDepsDevPackages(
  purls: readonly string[],
  config: DepsDevUpdateOptions & { readonly soakDays: number },
): Promise<DepsDevSoakReport> {
  const { soakDays, ...fetchOptions } = config
  if (!Number.isSafeInteger(soakDays) || soakDays < 1) {
    throw new Error(
      `Invalid soakDays (${soakDays}); wanted a positive integer.`,
    )
  }
  const uniquePurls = [...new Set(purls.filter(Boolean))].toSorted()
  const { results, cachedPurls, warnings, cacheHits, fetched } =
    await fetchDepsDevVersionMetadata(uniquePurls, fetchOptions)
  const nowMs = (fetchOptions.now ?? (() => Date.now()))()

  const evaluated: DepsDevSoakCheckResult[] = []
  const underSoak: DepsDevSoakCheckResult[] = []
  const deprecated: DepsDevSoakCheckResult[] = []
  const unverified: DepsDevSoakCheckResult[] = []

  for (let i = 0, { length } = uniquePurls; i < length; i += 1) {
    const purl = uniquePurls[i]!
    const item = evaluateDepsDevPackage(purl, results.get(purl), {
      soakDays,
      nowMs,
      fromCache: cachedPurls.has(purl),
    })
    evaluated.push(item)
    if (
      item.status === DEPS_DEV_SOAK_STATUS.UNDER_SOAK ||
      item.status === DEPS_DEV_SOAK_STATUS.UNDER_SOAK_AND_DEPRECATED
    ) {
      underSoak.push(item)
    }
    if (item.isDeprecated) {
      deprecated.push(item)
    }
    if (item.status === DEPS_DEV_SOAK_STATUS.UNVERIFIED) {
      unverified.push(item)
    }
  }

  return {
    soakDays,
    results: evaluated,
    underSoak,
    deprecated,
    unverified,
    warnings,
    stats: {
      requested: uniquePurls.length,
      cacheHits,
      fetched,
    },
  }
}

function readRepeatedFlagValues(
  argv: readonly string[],
  flag: string,
): string[] {
  const values: string[] = []
  const prefix = `${flag}=`
  for (let i = 0, { length } = argv; i < length; i += 1) {
    const arg = argv[i]!
    if (arg === flag && argv[i + 1]) {
      values.push(argv[i + 1]!)
      i += 1
    } else if (arg.startsWith(prefix)) {
      values.push(arg.slice(prefix.length))
    }
  }
  return values
}

function readSingleFlagValue(
  argv: readonly string[],
  flag: string,
): string | undefined {
  const values = readRepeatedFlagValues(argv, flag)
  return values.at(-1)
}

export async function main(
  argv: readonly string[],
  options: DepsDevUpdateOptions = {},
): Promise<{ exitCode: number; data: DepsDevSoakReport }> {
  assertKnownFlags(argv, {
    boolean: ['--check-deprecated', '--no-cache'],
    value: ['--purl', '--root', '--soak-days'],
  })
  const soakDays = requireSoakDays(argv, 'update/deps-dev')
  const checkDeprecated = argv.includes('--check-deprecated')
  const noCache = argv.includes('--no-cache')
  const root = readSingleFlagValue(argv, '--root') ?? REPO_ROOT
  const explicitPurls = readRepeatedFlagValues(argv, '--purl')
  const purls =
    explicitPurls.length > 0 ? explicitPurls : collectRepoUpdatePurls(root)

  const report = await checkDepsDevPackages(purls, {
    ...options,
    soakDays,
    ...(noCache ? { cacheDir: false as const } : {}),
  })

  for (const warning of report.warnings) {
    logger.warn(`update/deps-dev: ${warning}`)
  }
  for (const item of report.underSoak) {
    const remDays = Math.ceil((item.remainingMs ?? 0) / DAY_MS)
    logger.error(
      `update/deps-dev: under soak — ${item.purl} (published ${item.publishedDate ?? item.publishedAt}, ${remDays}d left of ${soakDays}d)`,
    )
  }
  for (const item of report.deprecated) {
    const reason = item.deprecatedReason ? `: ${item.deprecatedReason}` : ''
    logger.warn(`update/deps-dev: deprecated — ${item.purl}${reason}`)
  }
  if (report.underSoak.length === 0 && report.deprecated.length === 0) {
    const verifiedCount = report.stats.requested - report.unverified.length
    const unverifiedSuffix =
      report.unverified.length > 0
        ? `, unverified: ${report.unverified.length}`
        : ''
    logger.info(
      `update/deps-dev: checked ${report.stats.requested} package(s) (verified: ${verifiedCount}${unverifiedSuffix}, cache hits: ${report.stats.cacheHits}, fetched: ${report.stats.fetched}); all verified versions clear ${soakDays}d soak with no deprecations.`,
    )
  }

  const failed =
    report.underSoak.length > 0 ||
    (checkDeprecated && report.deprecated.length > 0)
  return { exitCode: failed ? 1 : 0, data: report }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks multi-ecosystem soak age (publishedAt) and deprecation (isDeprecated) via api.deps.dev with a 30-day cache',
  help: `Usage: node .vowen/scripts/update/deps-dev.mts --soak-days <n> [flags]

  --soak-days <n>     soak window in days (required trust gate)
  --root <dir>        repository root to scan (default: repo root)
  --purl <purl>       check explicit PURL(s) instead of scanning manifests (repeatable)
  --check-deprecated  exit non-zero when any deprecated package version is found
  --no-cache          bypass the 30-day on-disk deps.dev publish-date cache
  --json              emit the structured soak and deprecation report as JSON`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(getScriptArgs()), SCRIPT_META)
}
/* c8 ignore stop */
