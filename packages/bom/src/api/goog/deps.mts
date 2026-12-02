/**
 * @file Keyless `api.deps.dev` (`POST /v3alpha/purlbatch`) enrichment client
 *   with conservative client-side rate limiting (`<= 60 req/min`), `429`/`503`
 *   exponential backoff, and a long-TTL on-disk cache.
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

import type { BomComponent, BomProperty } from '../../types.mts'

export const DEPS_DEV_PURL_BATCH_URL = 'https://api.deps.dev/v3alpha/purlbatch'
export const DEPS_DEV_MAX_BATCH_SIZE = 1000
export const DEPS_DEV_RATE_LIMIT_PER_MINUTE = 60
export const DEPS_DEV_IMMUTABLE_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const DEPS_DEV_ENRICH_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const DEPS_DEV_CACHE_MAX_ENTRIES = 20_000

export interface DepsDevVersionEnrichment {
  readonly purl: string
  readonly publishedAt?: string | undefined
  readonly licenses: readonly string[]
  readonly advisories: readonly string[]
  readonly sourceRepo?: string | undefined
  readonly homepage?: string | undefined
  readonly slsaProvenances: readonly string[]
  readonly isDeprecated: boolean
  readonly deprecatedReason?: string | undefined
  readonly cooldownEnd?: string | undefined
  readonly fetchedAt: number
}

export type DepsDevFetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<{
  ok: boolean
  status: number
  headers?: { get: (name: string) => string | null } | undefined
  json: () => Promise<unknown>
}>

export interface DepsDevEnrichOptions {
  readonly apiUrl?: string | undefined
  readonly cacheDir?: string | false | undefined
  readonly cacheTtlMs?: number | undefined
  readonly maxRequestsPerMinute?: number | undefined
  readonly maxRetries?: number | undefined
  readonly fetchImpl?: DepsDevFetchLike | undefined
  readonly now?: (() => number) | undefined
  readonly sleep?: ((ms: number) => Promise<void>) | undefined
  readonly signal?: AbortSignal | undefined
}

export interface DepsDevEnrichStats {
  readonly requested: number
  readonly cacheHits: number
  readonly fetched: number
  readonly enriched: number
}

export interface EnrichBomResult {
  readonly components: readonly BomComponent[]
  readonly warnings: readonly string[]
  readonly stats: DepsDevEnrichStats
}

interface CacheFileShape {
  version: 1
  entries: Record<string, DepsDevVersionEnrichment>
}

export function defaultDepsDevCacheDir(): string {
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

function loadCache(
  cacheFile: string,
): Record<string, DepsDevVersionEnrichment> {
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
      typeof parsed.entries !== 'object'
    ) {
      return {}
    }
    return { ...parsed.entries }
  } catch {
    return {}
  }
}

function saveCache(
  cacheFile: string,
  entries: Record<string, DepsDevVersionEnrichment>,
): void {
  const keys = Object.keys(entries)
  if (keys.length > DEPS_DEV_CACHE_MAX_ENTRIES) {
    keys.sort((a, b) => entries[a]!.fetchedAt - entries[b]!.fetchedAt)
    const dropCount = keys.length - DEPS_DEV_CACHE_MAX_ENTRIES
    for (let i = 0; i < dropCount; i += 1) {
      delete entries[keys[i]!]
    }
  }
  const dir = path.dirname(cacheFile)
  mkdirSync(dir, { recursive: true })
  const tmp = `${cacheFile}.tmp.${process.pid}.${Date.now()}`
  try {
    writeFileSync(
      tmp,
      JSON.stringify({ version: 1, entries } satisfies CacheFileShape),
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

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : undefined
}

function parseVersionEnrichment(
  purl: string,
  versionObj: Record<string, unknown>,
  fetchedAt: number,
): DepsDevVersionEnrichment {
  const licenses = new Set<string>()
  const licenseDetails = Array.isArray(versionObj['licenseDetails'])
    ? versionObj['licenseDetails']
    : []
  for (const item of licenseDetails) {
    const spdx = asRecord(item)?.['spdx']
    if (typeof spdx === 'string' && spdx.trim()) {
      licenses.add(spdx.trim())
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
    for (const adv of versionObj['advisoryKeys']) {
      const id = asRecord(adv)?.['id']
      if (typeof id === 'string' && id.trim()) {
        advisories.add(id.trim())
      }
    }
  }

  let sourceRepo: string | undefined
  let homepage: string | undefined
  if (Array.isArray(versionObj['links'])) {
    for (const link of versionObj['links']) {
      const rec = asRecord(link)
      const label = rec?.['label']
      const url = rec?.['url']
      if (typeof url === 'string' && url.trim()) {
        if (label === 'SOURCE_REPO' && !sourceRepo) {
          sourceRepo = url.trim()
        } else if (label === 'HOMEPAGE' && !homepage) {
          homepage = url.trim()
        }
      }
    }
  }

  const slsaProvenances: string[] = []
  if (Array.isArray(versionObj['slsaProvenances'])) {
    for (const slsa of versionObj['slsaProvenances']) {
      const rec = asRecord(slsa)
      const src = rec?.['sourceRepository'] ?? rec?.['url']
      if (typeof src === 'string' && src.trim()) {
        slsaProvenances.push(src.trim())
      }
    }
  }

  const publishedAt =
    typeof versionObj['publishedAt'] === 'string'
      ? versionObj['publishedAt']
      : undefined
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
    licenses: [...licenses].toSorted(),
    advisories: [...advisories].toSorted(),
    sourceRepo,
    homepage,
    slsaProvenances: slsaProvenances.toSorted(),
    isDeprecated,
    deprecatedReason,
    cooldownEnd,
    fetchedAt,
  }
}

function parseRetryAfterMs(
  headerValue: string | null | undefined,
  nowMs: number,
): number | undefined {
  if (!headerValue) {
    return undefined
  }
  const seconds = Number(headerValue)
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1000)
  }
  const targetMs = Date.parse(headerValue)
  if (Number.isFinite(targetMs) && targetMs > nowMs) {
    return targetMs - nowMs
  }
  return undefined
}

async function postBatchWithRetry(
  url: string,
  payload: unknown,
  options: {
    readonly fetchImpl: DepsDevFetchLike
    readonly minIntervalMs: number
    readonly maxRetries: number
    readonly now: () => number
    readonly sleep: (ms: number) => Promise<void>
    readonly signal?: AbortSignal | undefined
    lastRequestAt: number
  },
): Promise<{ data?: Record<string, unknown>; warning?: string }> {
  for (let attempt = 0; attempt <= options.maxRetries; attempt += 1) {
    if (options.signal?.aborted) {
      return { warning: 'deps.dev enrichment aborted.' }
    }
    if (options.minIntervalMs > 0 && options.lastRequestAt > 0) {
      const elapsed = options.now() - options.lastRequestAt
      if (elapsed < options.minIntervalMs) {
        await options.sleep(options.minIntervalMs - elapsed)
      }
    }
    options.lastRequestAt = options.now()
    let res: Awaited<ReturnType<DepsDevFetchLike>>
    try {
      res = await options.fetchImpl(url, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: options.signal,
      })
    } catch (error) {
      if (attempt < options.maxRetries) {
        await options.sleep(Math.min(30_000, 1000 * 2 ** attempt))
        continue
      }
      return {
        warning: `deps.dev request failed: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
    if (res.status === 429 || res.status === 503) {
      if (attempt < options.maxRetries) {
        const retryAfter = parseRetryAfterMs(
          res.headers?.get('retry-after'),
          options.now(),
        )
        const backoff = Math.min(30_000, 1000 * 2 ** attempt)
        await options.sleep(Math.max(backoff, retryAfter ?? 0))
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
      const data = asRecord(await res.json())
      return data ? { data } : { warning: 'deps.dev returned malformed JSON.' }
    } catch {
      return { warning: 'deps.dev returned unreadable JSON.' }
    }
  }
  return { warning: 'deps.dev request exhausted retries.' }
}

export async function fetchDepsDevEnrichment(
  purls: readonly string[],
  options: DepsDevEnrichOptions = {},
): Promise<{
  readonly results: Map<string, DepsDevVersionEnrichment>
  readonly warnings: readonly string[]
  readonly cacheHits: number
  readonly fetched: number
}> {
  const now = options.now ?? (() => Date.now())
  const sleep = options.sleep ?? defaultSleep
  const fetchImpl = options.fetchImpl ?? (fetch as unknown as DepsDevFetchLike)
  const apiUrl = options.apiUrl ?? DEPS_DEV_PURL_BATCH_URL
  const cacheTtlMs = options.cacheTtlMs ?? DEPS_DEV_ENRICH_TTL_MS
  const maxRpm = options.maxRequestsPerMinute ?? DEPS_DEV_RATE_LIMIT_PER_MINUTE
  const minIntervalMs = maxRpm > 0 ? Math.ceil(60_000 / maxRpm) : 0
  const maxRetries = options.maxRetries ?? 3

  const cacheFile =
    options.cacheDir === false
      ? undefined
      : path.join(
          options.cacheDir ?? defaultDepsDevCacheDir(),
          'purl-cache.json',
        )
  const cache = cacheFile ? loadCache(cacheFile) : {}

  const uniquePurls = [...new Set(purls.filter(p => p.includes('@')))]
  const results = new Map<string, DepsDevVersionEnrichment>()
  const missing: string[] = []
  const currentNow = now()
  let cacheHits = 0

  for (const purl of uniquePurls) {
    const cached = cache[purl]
    if (cached && currentNow - cached.fetchedAt < cacheTtlMs) {
      results.set(purl, cached)
      cacheHits += 1
    } else {
      missing.push(purl)
    }
  }

  const warnings: string[] = []
  let fetched = 0
  const state = {
    fetchImpl,
    minIntervalMs,
    maxRetries,
    now,
    sleep,
    signal: options.signal,
    lastRequestAt: 0,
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
      for (const item of responses) {
        const rec = asRecord(item)
        const reqPurl = asRecord(rec?.['request'])?.['purl']
        const versionObj = asRecord(asRecord(rec?.['result'])?.['version'])
        if (typeof reqPurl === 'string' && versionObj) {
          const entry = parseVersionEnrichment(reqPurl, versionObj, stamp)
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
      warnings.push(
        `deps.dev cache write failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  return { results, warnings, cacheHits, fetched }
}

function mergeProperties(
  existing: readonly BomProperty[] | undefined,
  additions: readonly BomProperty[],
): readonly BomProperty[] | undefined {
  if (additions.length === 0) {
    return existing
  }
  const byName = new Map<string, string>()
  for (const prop of existing ?? []) {
    byName.set(prop.name, prop.value)
  }
  for (const prop of additions) {
    byName.set(prop.name, prop.value)
  }
  return [...byName.entries()]
    .toSorted((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([name, value]) => ({ name, value }))
}

export async function enrichBomComponents(
  components: readonly BomComponent[],
  options: DepsDevEnrichOptions = {},
): Promise<EnrichBomResult> {
  const purls = components.map(c => c.purl).filter(Boolean)
  const { results, warnings, cacheHits, fetched } =
    await fetchDepsDevEnrichment(purls, options)

  let enriched = 0
  const updated = components.map(comp => {
    const info = results.get(comp.purl)
    if (!info) {
      return comp
    }
    const additions: BomProperty[] = []
    if (info.publishedAt) {
      additions.push({
        name: 'vowen:deps-dev:publishedAt',
        value: info.publishedAt,
      })
    }
    if (info.sourceRepo) {
      additions.push({
        name: 'vowen:deps-dev:sourceRepo',
        value: info.sourceRepo,
      })
    }
    if (info.advisories.length > 0) {
      additions.push({
        name: 'vowen:deps-dev:advisories',
        value: info.advisories.join(','),
      })
    }
    if (info.slsaProvenances.length > 0) {
      additions.push({
        name: 'vowen:deps-dev:slsaProvenance',
        value: info.slsaProvenances.join(','),
      })
    }
    if (info.isDeprecated) {
      additions.push({
        name: 'vowen:deps-dev:deprecated',
        value: info.deprecatedReason ?? 'true',
      })
    }

    const shouldFillLicenses =
      (!comp.licenses || comp.licenses.length === 0) && info.licenses.length > 0
    if (!shouldFillLicenses && additions.length === 0) {
      return comp
    }
    enriched += 1
    return {
      ...comp,
      ...(shouldFillLicenses
        ? {
            licenses: info.licenses.map(id => ({ license: { id } })),
          }
        : {}),
      ...(additions.length > 0
        ? { properties: mergeProperties(comp.properties, additions) }
        : {}),
    }
  })

  return {
    components: updated,
    warnings,
    stats: {
      requested: purls.length,
      cacheHits,
      fetched,
      enriched,
    },
  }
}
