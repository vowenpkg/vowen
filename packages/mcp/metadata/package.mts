/**
 * @file Keyless package-metadata & OpenSSF Scorecard lookup tool for `@vowen/mcp`
 *   backed by Google Open Source Insights (`api.deps.dev`). Enforces a
 *   conservative client rate limit (`<= 60 req/min`), `429`/`503` exponential
 *   backoff with `Retry-After` support, and a multi-tier long-TTL disk cache.
 *   Non-malware metadata only (malware detection remains strictly on Socket).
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

export const DEPS_DEV_API_BASE_URL = 'https://api.deps.dev'
export const DEPS_DEV_RATE_LIMIT_PER_MINUTE = 60
export const DEPS_DEV_PACKAGE_TTL_MS = 24 * 60 * 60 * 1000
export const DEPS_DEV_METADATA_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const DEPS_DEV_GRAPH_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const DEPS_DEV_SCORECARD_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const DEPS_DEV_CACHE_MAX_ENTRIES = 10_000
export const DEPS_DEV_MAX_RETRY_AFTER_MS = 60_000
export const DEPS_DEV_DEFAULT_TIMEOUT_MS = 15_000

export const DEPS_DEV_SYSTEMS = Object.freeze([
  'cargo',
  'go',
  'maven',
  'npm',
  'nuget',
  'pypi',
  'rubygems',
] as const)

export type DepsDevSystem = (typeof DEPS_DEV_SYSTEMS)[number]

const SYSTEM_ALIASES: Readonly<Record<string, DepsDevSystem>> = Object.freeze({
  cargo: 'cargo',
  'crates.io': 'cargo',
  gem: 'rubygems',
  go: 'go',
  golang: 'go',
  maven: 'maven',
  npm: 'npm',
  nuget: 'nuget',
  pypi: 'pypi',
  python: 'pypi',
  rubygems: 'rubygems',
  rust: 'cargo',
})

const SYSTEM_TO_PURL_TYPE: Readonly<Record<DepsDevSystem, string>> =
  Object.freeze({
    cargo: 'cargo',
    go: 'golang',
    maven: 'maven',
    npm: 'npm',
    nuget: 'nuget',
    pypi: 'pypi',
    rubygems: 'gem',
  })

export interface PackageMetadataInput {
  readonly purl?: string | undefined
  readonly system?: string | undefined
  readonly name?: string | undefined
  readonly version?: string | undefined
  readonly includeVersions?: boolean | undefined
  readonly includeDependencies?: boolean | undefined
  readonly includeScorecard?: boolean | undefined
  readonly maxVersions?: number | undefined
  readonly maxDependencies?: number | undefined
}

export interface PackageVersionSummary {
  readonly version: string
  readonly publishedAt?: string | undefined
  readonly isDefault: boolean
  readonly isDeprecated: boolean
  readonly deprecatedReason?: string | undefined
}

export interface PackageDependencyNode {
  readonly system: string
  readonly name: string
  readonly version: string
  readonly bundled: boolean
}

export interface PackageDependencyGraph {
  readonly directCount: number
  readonly indirectCount: number
  readonly totalCount: number
  readonly edgesCount: number
  readonly truncated: boolean
  readonly direct: readonly PackageDependencyNode[]
  readonly indirect: readonly PackageDependencyNode[]
  readonly error?: string | undefined
}

export interface OpenSsfScorecardCheck {
  readonly name: string
  readonly score: number
  readonly reason?: string | undefined
  readonly documentationUrl?: string | undefined
}

export interface OpenSsfScorecardSummary {
  readonly projectId: string
  readonly overallScore: number
  readonly date?: string | undefined
  readonly repository?: string | undefined
  readonly commit?: string | undefined
  readonly scorecardVersion?: string | undefined
  readonly checks: readonly OpenSsfScorecardCheck[]
}

export interface PackageProjectSummary {
  readonly id: string
  readonly starsCount?: number | undefined
  readonly forksCount?: number | undefined
  readonly openIssuesCount?: number | undefined
  readonly license?: string | undefined
  readonly ossFuzz: boolean
}

export interface PackageMetadataResult {
  readonly found: boolean
  readonly source: 'deps.dev'
  readonly system: DepsDevSystem
  readonly name: string
  readonly version?: string | undefined
  readonly purl: string
  readonly publishedAt?: string | undefined
  readonly isDefault?: boolean | undefined
  readonly isDeprecated: boolean
  readonly deprecatedReason?: string | undefined
  readonly licenses: readonly string[]
  readonly advisories: readonly string[]
  readonly links: {
    readonly sourceRepo?: string | undefined
    readonly homepage?: string | undefined
  }
  readonly slsaProvenances: readonly string[]
  readonly versions?: readonly PackageVersionSummary[] | undefined
  readonly totalVersions?: number | undefined
  readonly dependencies?: PackageDependencyGraph | undefined
  readonly scorecard?: OpenSsfScorecardSummary | undefined
  readonly project?: PackageProjectSummary | undefined
  readonly warnings: readonly string[]
  readonly cache: {
    readonly hits: number
    readonly misses: number
  }
}

export type DepsDevMcpFetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<{
  ok: boolean
  status: number
  headers?: { get: (name: string) => string | null } | undefined
  json: () => Promise<unknown>
}>

export interface DepsDevMcpClientOptions {
  readonly apiBaseUrl?: string | undefined
  readonly cacheDir?: string | false | undefined
  readonly packageTtlMs?: number | undefined
  readonly metadataTtlMs?: number | undefined
  readonly graphTtlMs?: number | undefined
  readonly scorecardTtlMs?: number | undefined
  readonly maxRequestsPerMinute?: number | undefined
  readonly maxRetries?: number | undefined
  readonly timeoutMs?: number | undefined
  readonly fetchImpl?: DepsDevMcpFetchLike | undefined
  readonly now?: (() => number) | undefined
  readonly sleep?: ((ms: number) => Promise<void>) | undefined
  readonly signal?: AbortSignal | undefined
}

interface CacheEntry {
  readonly data: Record<string, unknown>
  readonly fetchedAt: number
  readonly ttlMs: number
}

interface CacheFileShape {
  version: 1
  entries: Record<string, CacheEntry>
}

export const PACKAGE_METADATA_TOOL = Object.freeze({
  name: 'lookup_package_metadata',
  description:
    'Look up keyless package metadata and OpenSSF Scorecard via api.deps.dev. Returns versions, licenses, publishedAt, deprecation status, OSV advisory IDs, dependency graph, and OpenSSF Scorecard across npm, Go, Cargo, PyPI, Maven, NuGet, and RubyGems. Non-malware metadata only; use Socket for malware detection.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      purl: {
        type: 'string' as const,
        minLength: 5,
        maxLength: 512,
        description:
          'Package URL such as "pkg:npm/lodash@4.17.21" or "pkg:pypi/requests". Alternative to system + name.',
      },
      system: {
        type: 'string' as const,
        enum: [
          'cargo',
          'gem',
          'go',
          'golang',
          'maven',
          'npm',
          'nuget',
          'pypi',
          'rubygems',
        ],
        description: 'Package ecosystem when not passing a purl.',
      },
      name: {
        type: 'string' as const,
        minLength: 1,
        maxLength: 300,
        description:
          'Package name (e.g. "lodash", "@types/node", "golang.org/x/sync", "org.apache.commons:commons-lang3").',
      },
      version: {
        type: 'string' as const,
        minLength: 1,
        maxLength: 128,
        description:
          'Exact package version. Omit to resolve the default/latest version.',
      },
      includeVersions: {
        type: 'boolean' as const,
        description:
          'Include recent published versions summary (defaults to true).',
      },
      includeDependencies: {
        type: 'boolean' as const,
        description:
          'Include direct and indirect dependency graph for the resolved version (defaults to true).',
      },
      includeScorecard: {
        type: 'boolean' as const,
        description:
          'Include OpenSSF Scorecard and repository health for the linked source project (defaults to true).',
      },
      maxVersions: {
        type: 'integer' as const,
        minimum: 1,
        maximum: 100,
        description: 'Maximum versions to return in versions[] (default: 20).',
      },
      maxDependencies: {
        type: 'integer' as const,
        minimum: 1,
        maximum: 500,
        description:
          'Maximum direct and indirect nodes to return in dependencies (default: 100).',
      },
    },
    required: [] as string[],
    additionalProperties: false,
  },
  annotations: Object.freeze({
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  }),
})

export function defaultDepsDevMcpCacheDir(): string {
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

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) {
      return true
    }
  }
  return false
}

export function normalizeDepsDevSystem(raw: string): DepsDevSystem | undefined {
  const key = raw.trim().toLowerCase()
  return Object.hasOwn(SYSTEM_ALIASES, key) ? SYSTEM_ALIASES[key] : undefined
}

export function buildDepsDevPurl(
  system: DepsDevSystem,
  name: string,
  version?: string | undefined,
): string {
  const purlType = SYSTEM_TO_PURL_TYPE[system]
  const encodedPath =
    system === 'maven' && name.includes(':')
      ? name
          .split(':')
          .map(seg => encodeURIComponent(seg))
          .join('/')
      : name
          .split('/')
          .map(seg => encodeURIComponent(seg))
          .join('/')
  return version
    ? `pkg:${purlType}/${encodedPath}@${encodeURIComponent(version)}`
    : `pkg:${purlType}/${encodedPath}`
}

function safeDecodeURIComponent(value: string, rawPurl: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    throw new Error(
      `Invalid PURL: "${rawPurl}" contains malformed percent-encoding.`,
    )
  }
}

function normalizePackageName(system: DepsDevSystem, name: string): string {
  if (system === 'maven' && !name.includes(':')) {
    const parts = name.split('/').filter(Boolean)
    if (parts.length === 2) {
      return `${parts[0]}:${parts[1]}`
    }
  }
  return name
}

export function parsePackageLookupInput(input: PackageMetadataInput): {
  readonly system: DepsDevSystem
  readonly name: string
  readonly version?: string | undefined
  readonly purl: string
} {
  if (typeof input.purl === 'string' && input.purl.trim()) {
    const raw = input.purl.trim()
    if (!raw.startsWith('pkg:') || hasControlChars(raw)) {
      throw new Error(`Invalid PURL: "${raw}". Expected "pkg:<type>/<name>".`)
    }
    const withoutSubpath = raw.split('#')[0]!
    const withoutQualifiers = withoutSubpath.split('?')[0]!
    const body = withoutQualifiers.slice('pkg:'.length)
    const firstSlash = body.indexOf('/')
    if (firstSlash <= 0 || firstSlash === body.length - 1) {
      throw new Error(`Invalid PURL: "${raw}". Expected "pkg:<type>/<name>".`)
    }
    const rawType = body.slice(0, firstSlash)
    const system = normalizeDepsDevSystem(rawType)
    if (!system) {
      throw new Error(`Unsupported package ecosystem in PURL: "${rawType}".`)
    }
    const remainder = body.slice(firstSlash + 1)
    const lastSlash = remainder.lastIndexOf('/')
    const tail = lastSlash >= 0 ? remainder.slice(lastSlash + 1) : remainder
    const atIndex = tail.lastIndexOf('@')
    let rawPath: string
    let version: string | undefined
    if (atIndex > 0) {
      rawPath =
        lastSlash >= 0
          ? `${remainder.slice(0, lastSlash + 1)}${tail.slice(0, atIndex)}`
          : tail.slice(0, atIndex)
      version =
        safeDecodeURIComponent(tail.slice(atIndex + 1), raw) || undefined
    } else {
      rawPath = remainder
    }
    const decodedSegments = rawPath
      .split('/')
      .filter(Boolean)
      .map(seg => safeDecodeURIComponent(seg, raw))
    if (decodedSegments.length === 0) {
      throw new Error(`Invalid PURL: "${raw}" has an empty package name.`)
    }
    const name = normalizePackageName(system, decodedSegments.join('/'))
    if (hasControlChars(name)) {
      throw new Error('Package name contains invalid control characters.')
    }
    if (typeof input.version === 'string' && hasControlChars(input.version)) {
      throw new Error('Package version contains invalid control characters.')
    }
    const resolvedVersion = input.version?.trim() || version
    if (resolvedVersion && hasControlChars(resolvedVersion)) {
      throw new Error('Package version contains invalid control characters.')
    }
    return {
      system,
      name,
      version: resolvedVersion,
      purl: buildDepsDevPurl(system, name, resolvedVersion),
    }
  }

  if (typeof input.name === 'string' && hasControlChars(input.name)) {
    throw new Error('Package name contains invalid control characters.')
  }
  const rawSystem = input.system?.trim()
  const rawName = input.name?.trim()
  if (!rawSystem || !rawName) {
    throw new Error(
      'Provide either "purl" or both "system" and "name" to look up package metadata.',
    )
  }
  const system = normalizeDepsDevSystem(rawSystem)
  if (!system) {
    throw new Error(`Unsupported package ecosystem: "${rawSystem}".`)
  }
  const normalizedName = normalizePackageName(system, rawName)
  if (typeof input.version === 'string' && hasControlChars(input.version)) {
    throw new Error('Package version contains invalid control characters.')
  }
  const version = input.version?.trim() || undefined
  return {
    system,
    name: normalizedName,
    version,
    purl: buildDepsDevPurl(system, normalizedName, version),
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

function loadCache(cacheFile: string): Record<string, CacheEntry> {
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
    const entries: Record<string, CacheEntry> = Object.create(null)
    for (const [key, value] of Object.entries(parsed.entries)) {
      const rec = asRecord(value)
      if (
        rec &&
        asRecord(rec['data']) &&
        typeof rec['fetchedAt'] === 'number' &&
        typeof rec['ttlMs'] === 'number'
      ) {
        entries[key] = rec as unknown as CacheEntry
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
  entries: Record<string, CacheEntry>,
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

const KNOWN_PROJECT_HOSTS = new Set([
  'bitbucket.org',
  'github.com',
  'gitlab.com',
])

function parseProjectIdFromUrl(rawUrl: string): string | undefined {
  const cleaned = rawUrl.trim().replace(/^git\+/i, '')
  let parsed: URL
  try {
    parsed = new URL(cleaned)
  } catch {
    return undefined
  }
  const host = parsed.hostname.toLowerCase()
  if (!KNOWN_PROJECT_HOSTS.has(host)) {
    return undefined
  }
  const segments = parsed.pathname.split('/').filter(Boolean)
  if (segments.length < 2) {
    return undefined
  }
  const repo = segments[1]!.replace(/\.git$/i, '')
  if (!repo) {
    return undefined
  }
  return `${host}/${segments[0]}/${repo}`
}

export function extractProjectId(
  versionObj: Record<string, unknown>,
): string | undefined {
  if (Array.isArray(versionObj['relatedProjects'])) {
    let fallback: string | undefined
    for (const item of versionObj['relatedProjects']) {
      const rec = asRecord(item)
      const id = asRecord(rec?.['projectKey'])?.['id']
      if (typeof id === 'string' && id.trim()) {
        if (rec?.['relationType'] === 'SOURCE_REPO') {
          return id.trim()
        }
        fallback ??= id.trim()
      }
    }
    if (fallback) {
      return fallback
    }
  }
  if (Array.isArray(versionObj['links'])) {
    let fallback: string | undefined
    for (const link of versionObj['links']) {
      const rec = asRecord(link)
      const url = rec?.['url']
      if (typeof url !== 'string') {
        continue
      }
      const projectId = parseProjectIdFromUrl(url)
      if (projectId) {
        if (rec?.['label'] === 'SOURCE_REPO') {
          return projectId
        }
        fallback ??= projectId
      }
    }
    if (fallback) {
      return fallback
    }
  }
  return undefined
}

function parseVersionsList(
  pkgObj: Record<string, unknown>,
  maxVersions: number,
): {
  readonly defaultVersion?: string | undefined
  readonly totalVersions: number
  readonly versions: readonly PackageVersionSummary[]
  readonly byVersion: ReadonlyMap<string, PackageVersionSummary>
} {
  const rawVersions = Array.isArray(pkgObj['versions'])
    ? pkgObj['versions']
    : []
  const parsed: PackageVersionSummary[] = []
  const byVersion = new Map<string, PackageVersionSummary>()
  let defaultVersion: string | undefined

  for (const item of rawVersions) {
    const rec = asRecord(item)
    const version = asRecord(rec?.['versionKey'])?.['version']
    if (typeof version !== 'string' || !version) {
      continue
    }
    const publishedAt =
      typeof rec?.['publishedAt'] === 'string' ? rec['publishedAt'] : undefined
    const isDefault = rec?.['isDefault'] === true
    const isDeprecated = rec?.['isDeprecated'] === true
    const deprecatedReason =
      typeof rec?.['deprecatedReason'] === 'string' &&
      rec['deprecatedReason'].trim()
        ? rec['deprecatedReason'].trim()
        : undefined
    if (isDefault && !defaultVersion) {
      defaultVersion = version
    }
    const summary: PackageVersionSummary = {
      version,
      publishedAt,
      isDefault,
      isDeprecated,
      ...(deprecatedReason ? { deprecatedReason } : {}),
    }
    parsed.push(summary)
    byVersion.set(version, summary)
  }

  const sorted = parsed.toSorted((a, b) => {
    const aMs = a.publishedAt ? Date.parse(a.publishedAt) : Number.NaN
    const bMs = b.publishedAt ? Date.parse(b.publishedAt) : Number.NaN
    const aFinite = Number.isFinite(aMs)
    const bFinite = Number.isFinite(bMs)
    if (aFinite !== bFinite) {
      return aFinite ? -1 : 1
    }
    if (aFinite && bFinite && aMs !== bMs) {
      return bMs - aMs
    }
    return b.version.localeCompare(a.version)
  })

  if (!defaultVersion && sorted.length > 0) {
    defaultVersion = sorted[0]!.version
  }

  return {
    defaultVersion,
    totalVersions: sorted.length,
    versions: sorted.slice(0, maxVersions),
    byVersion,
  }
}

function parseVersionFields(versionObj: Record<string, unknown>): {
  readonly publishedAt?: string | undefined
  readonly isDefault?: boolean | undefined
  readonly isDeprecated: boolean
  readonly deprecatedReason?: string | undefined
  readonly licenses: readonly string[]
  readonly advisories: readonly string[]
  readonly links: {
    readonly sourceRepo?: string | undefined
    readonly homepage?: string | undefined
  }
  readonly slsaProvenances: readonly string[]
} {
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
    for (const item of versionObj['slsaProvenances']) {
      const rec = asRecord(item)
      const src = rec?.['sourceRepository'] ?? rec?.['url']
      if (typeof src === 'string' && src.trim()) {
        slsaProvenances.push(src.trim())
      }
    }
  }

  return {
    publishedAt:
      typeof versionObj['publishedAt'] === 'string'
        ? versionObj['publishedAt']
        : undefined,
    isDefault:
      typeof versionObj['isDefault'] === 'boolean'
        ? versionObj['isDefault']
        : undefined,
    isDeprecated: versionObj['isDeprecated'] === true,
    deprecatedReason:
      typeof versionObj['deprecatedReason'] === 'string' &&
      versionObj['deprecatedReason'].trim()
        ? versionObj['deprecatedReason'].trim()
        : undefined,
    licenses: [...licenses].toSorted(),
    advisories: [...advisories].toSorted(),
    links: {
      ...(sourceRepo ? { sourceRepo } : {}),
      ...(homepage ? { homepage } : {}),
    },
    slsaProvenances: slsaProvenances.toSorted(),
  }
}

function parseDependencyGraph(
  graphObj: Record<string, unknown>,
  maxDependencies: number,
): PackageDependencyGraph {
  const nodes = Array.isArray(graphObj['nodes']) ? graphObj['nodes'] : []
  const edges = Array.isArray(graphObj['edges']) ? graphObj['edges'] : []
  const direct: PackageDependencyNode[] = []
  const indirect: PackageDependencyNode[] = []

  for (const item of nodes) {
    const rec = asRecord(item)
    const relation = rec?.['relation']
    if (relation === 'SELF') {
      continue
    }
    const vk = asRecord(rec?.['versionKey'])
    const system = vk?.['system']
    const name = vk?.['name']
    const version = vk?.['version']
    if (
      typeof system !== 'string' ||
      typeof name !== 'string' ||
      typeof version !== 'string'
    ) {
      continue
    }
    const node: PackageDependencyNode = {
      system: system.toLowerCase(),
      name,
      version,
      bundled: rec?.['bundled'] === true,
    }
    if (relation === 'DIRECT') {
      direct.push(node)
    } else {
      indirect.push(node)
    }
  }

  const cmp = (a: PackageDependencyNode, b: PackageDependencyNode): number =>
    a.name.localeCompare(b.name) || a.version.localeCompare(b.version)
  direct.sort(cmp)
  indirect.sort(cmp)

  const truncated =
    direct.length > maxDependencies || indirect.length > maxDependencies
  const error =
    typeof graphObj['error'] === 'string' && graphObj['error'].trim()
      ? graphObj['error'].trim()
      : undefined

  return {
    directCount: direct.length,
    indirectCount: indirect.length,
    totalCount: direct.length + indirect.length,
    edgesCount: edges.length,
    truncated,
    direct: direct.slice(0, maxDependencies),
    indirect: indirect.slice(0, maxDependencies),
    ...(error ? { error } : {}),
  }
}

function parseProjectAndScorecard(
  projectId: string,
  projectObj: Record<string, unknown>,
): {
  readonly project: PackageProjectSummary
  readonly scorecard?: OpenSsfScorecardSummary | undefined
} {
  const project: PackageProjectSummary = {
    id:
      typeof asRecord(projectObj['projectKey'])?.['id'] === 'string'
        ? (asRecord(projectObj['projectKey'])?.['id'] as string)
        : projectId,
    ...(typeof projectObj['starsCount'] === 'number'
      ? { starsCount: projectObj['starsCount'] }
      : {}),
    ...(typeof projectObj['forksCount'] === 'number'
      ? { forksCount: projectObj['forksCount'] }
      : {}),
    ...(typeof projectObj['openIssuesCount'] === 'number'
      ? { openIssuesCount: projectObj['openIssuesCount'] }
      : {}),
    ...(typeof projectObj['license'] === 'string' &&
    projectObj['license'].trim()
      ? { license: projectObj['license'].trim() }
      : {}),
    ossFuzz: Boolean(asRecord(projectObj['ossFuzz'])),
  }

  const rawScorecard = asRecord(projectObj['scorecard'])
  if (!rawScorecard || typeof rawScorecard['overallScore'] !== 'number') {
    return { project }
  }

  const checks: OpenSsfScorecardCheck[] = []
  if (Array.isArray(rawScorecard['checks'])) {
    for (const item of rawScorecard['checks']) {
      const rec = asRecord(item)
      const name = rec?.['name']
      const score = rec?.['score']
      if (typeof name !== 'string' || typeof score !== 'number') {
        continue
      }
      const reason =
        typeof rec?.['reason'] === 'string' && rec['reason'].trim()
          ? rec['reason'].trim()
          : undefined
      const documentationUrl =
        typeof asRecord(rec?.['documentation'])?.['url'] === 'string'
          ? (asRecord(rec?.['documentation'])?.['url'] as string)
          : undefined
      checks.push({
        name,
        score,
        ...(reason ? { reason } : {}),
        ...(documentationUrl ? { documentationUrl } : {}),
      })
    }
  }

  const repoRec = asRecord(rawScorecard['repository'])
  const metaRec = asRecord(rawScorecard['scorecard'])
  const scorecard: OpenSsfScorecardSummary = {
    projectId: project.id,
    overallScore: rawScorecard['overallScore'],
    ...(typeof rawScorecard['date'] === 'string'
      ? { date: rawScorecard['date'] }
      : {}),
    ...(typeof repoRec?.['name'] === 'string'
      ? { repository: repoRec['name'] }
      : {}),
    ...(typeof repoRec?.['commit'] === 'string'
      ? { commit: repoRec['commit'] }
      : {}),
    ...(typeof metaRec?.['version'] === 'string'
      ? { scorecardVersion: metaRec['version'] }
      : {}),
    checks: checks.toSorted((a, b) => a.name.localeCompare(b.name)),
  }

  return { project, scorecard }
}

export interface DepsDevMcpClient {
  readonly lookupPackageMetadata: (
    input: PackageMetadataInput,
  ) => Promise<PackageMetadataResult>
  readonly clearMemoryCache: () => void
}

export function createDepsDevMcpClient(
  options: DepsDevMcpClientOptions = {},
): DepsDevMcpClient {
  const apiBaseUrl = (options.apiBaseUrl ?? DEPS_DEV_API_BASE_URL).replace(
    /\/+$/,
    '',
  )
  const now = options.now ?? (() => Date.now())
  const sleep = options.sleep ?? defaultSleep
  const fetchImpl =
    options.fetchImpl ?? (fetch as unknown as DepsDevMcpFetchLike)
  const maxRpm = options.maxRequestsPerMinute ?? DEPS_DEV_RATE_LIMIT_PER_MINUTE
  const minIntervalMs = maxRpm > 0 ? Math.ceil(60_000 / maxRpm) : 0
  const maxRetries = options.maxRetries ?? 3
  const timeoutMs = options.timeoutMs ?? DEPS_DEV_DEFAULT_TIMEOUT_MS
  const packageTtlMs = options.packageTtlMs ?? DEPS_DEV_PACKAGE_TTL_MS
  const metadataTtlMs = options.metadataTtlMs ?? DEPS_DEV_METADATA_TTL_MS
  const graphTtlMs = options.graphTtlMs ?? DEPS_DEV_GRAPH_TTL_MS
  const scorecardTtlMs = options.scorecardTtlMs ?? DEPS_DEV_SCORECARD_TTL_MS
  const cacheFile =
    options.cacheDir === false
      ? undefined
      : path.join(
          options.cacheDir ?? defaultDepsDevMcpCacheDir(),
          'mcp-cache.json',
        )

  const rateState = { nextSlotAt: 0 }
  let memoryCache: Record<string, CacheEntry> | undefined

  function getMemoryCache(): Record<string, CacheEntry> {
    if (!memoryCache) {
      memoryCache = cacheFile ? loadCache(cacheFile) : {}
    }
    return memoryCache
  }

  async function fetchJsonCached(
    cacheKey: string,
    url: string,
    ttlMs: number,
    stats: { hits: number; misses: number },
    warnings: string[],
  ): Promise<{
    readonly data?: Record<string, unknown> | undefined
    readonly notFound?: boolean | undefined
    readonly dirty: boolean
  }> {
    const cache = getMemoryCache()
    const cached = cache[cacheKey]
    if (cached && now() - cached.fetchedAt < Math.min(cached.ttlMs, ttlMs)) {
      stats.hits += 1
      return { data: cached.data, dirty: false }
    }
    stats.misses += 1

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (options.signal?.aborted) {
        warnings.push('deps.dev request aborted.')
        return { dirty: false }
      }
      if (minIntervalMs > 0) {
        const current = now()
        const scheduled = Math.max(current, rateState.nextSlotAt)
        rateState.nextSlotAt = scheduled + minIntervalMs
        if (scheduled > current) {
          await sleep(scheduled - current)
        }
      }
      let res: Awaited<ReturnType<DepsDevMcpFetchLike>>
      const timeoutSignal =
        timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined
      const requestSignal =
        options.signal && timeoutSignal
          ? AbortSignal.any([options.signal, timeoutSignal])
          : (options.signal ?? timeoutSignal)
      try {
        res = await fetchImpl(url, {
          method: 'GET',
          headers: { accept: 'application/json' },
          signal: requestSignal,
        })
      } catch (error) {
        if (options.signal?.aborted) {
          warnings.push('deps.dev request aborted.')
          return { dirty: false }
        }
        if (attempt < maxRetries) {
          const waitMs = Math.min(30_000, 1000 * 2 ** attempt)
          if (minIntervalMs > 0) {
            rateState.nextSlotAt = Math.max(
              rateState.nextSlotAt,
              now() + waitMs,
            )
          }
          await sleep(waitMs)
          continue
        }
        warnings.push(
          `deps.dev request failed for ${cacheKey}: ${error instanceof Error ? error.message : String(error)}`,
        )
        return { dirty: false }
      }

      if (res.status === 404) {
        return { notFound: true, dirty: false }
      }
      if (res.status === 429 || res.status === 503) {
        const retryAfter = parseRetryAfterMs(
          res.headers?.get('retry-after'),
          now(),
        )
        if (
          retryAfter !== undefined &&
          retryAfter > DEPS_DEV_MAX_RETRY_AFTER_MS
        ) {
          warnings.push(
            `deps.dev rate-limited for ${cacheKey} (HTTP ${res.status}, Retry-After ${Math.ceil(retryAfter / 1000)}s exceeds ${DEPS_DEV_MAX_RETRY_AFTER_MS / 1000}s cap).`,
          )
          return { dirty: false }
        }
        if (attempt < maxRetries) {
          const backoff = Math.min(30_000, 1000 * 2 ** attempt)
          const waitMs = Math.max(backoff, retryAfter ?? 0)
          if (minIntervalMs > 0) {
            rateState.nextSlotAt = Math.max(
              rateState.nextSlotAt,
              now() + waitMs,
            )
          }
          await sleep(waitMs)
          continue
        }
        warnings.push(
          `deps.dev rate-limited or unavailable for ${cacheKey} (HTTP ${res.status}).`,
        )
        return { dirty: false }
      }
      if (!res.ok) {
        warnings.push(`deps.dev returned HTTP ${res.status} for ${cacheKey}.`)
        return { dirty: false }
      }
      try {
        const data = asRecord(await res.json())
        if (!data) {
          warnings.push(`deps.dev returned malformed JSON for ${cacheKey}.`)
          return { dirty: false }
        }
        cache[cacheKey] = { data, fetchedAt: now(), ttlMs }
        return { data, dirty: true }
      } catch {
        warnings.push(`deps.dev returned unreadable JSON for ${cacheKey}.`)
        return { dirty: false }
      }
    }
    return { dirty: false }
  }

  function flushCache(warnings: string[]): void {
    if (!cacheFile || !memoryCache) {
      return
    }
    try {
      saveCache(cacheFile, memoryCache)
    } catch (error) {
      warnings.push(
        `deps.dev cache write failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  async function lookup(
    input: PackageMetadataInput,
  ): Promise<PackageMetadataResult> {
    const parsed = parsePackageLookupInput(input)
    const includeVersions = input.includeVersions ?? true
    const includeDependencies = input.includeDependencies ?? true
    const includeScorecard = input.includeScorecard ?? true
    const maxVersions = input.maxVersions ?? 20
    const maxDependencies = input.maxDependencies ?? 100
    if (
      !Number.isSafeInteger(maxVersions) ||
      maxVersions < 1 ||
      maxVersions > 100
    ) {
      throw new Error(
        `Invalid maxVersions (${maxVersions}); expected an integer between 1 and 100.`,
      )
    }
    if (
      !Number.isSafeInteger(maxDependencies) ||
      maxDependencies < 1 ||
      maxDependencies > 500
    ) {
      throw new Error(
        `Invalid maxDependencies (${maxDependencies}); expected an integer between 1 and 500.`,
      )
    }

    const warnings: string[] = []
    const cacheStats = { hits: 0, misses: 0 }
    let cacheDirty = false

    const encodedName = encodeURIComponent(parsed.name)
    let resolvedVersion = parsed.version
    let versionsSummary: readonly PackageVersionSummary[] | undefined
    let totalVersions: number | undefined
    let pkgVersionMap: ReadonlyMap<string, PackageVersionSummary> | undefined

    if (includeVersions || !resolvedVersion) {
      const pkgKey = `pkg:${parsed.system}:${parsed.name}`
      const pkgUrl = `${apiBaseUrl}/v3/systems/${parsed.system}/packages/${encodedName}`
      const pkgRes = await fetchJsonCached(
        pkgKey,
        pkgUrl,
        packageTtlMs,
        cacheStats,
        warnings,
      )
      cacheDirty ||= pkgRes.dirty
      if (pkgRes.data) {
        const list = parseVersionsList(pkgRes.data, maxVersions)
        pkgVersionMap = list.byVersion
        if (includeVersions) {
          versionsSummary = list.versions
          totalVersions = list.totalVersions
        }
        resolvedVersion ??= list.defaultVersion
      } else if (!resolvedVersion) {
        return {
          found: false,
          source: 'deps.dev',
          system: parsed.system,
          name: parsed.name,
          purl: parsed.purl,
          isDeprecated: false,
          licenses: [],
          advisories: [],
          links: {},
          slsaProvenances: [],
          warnings,
          cache: cacheStats,
        }
      }
    }

    if (!resolvedVersion) {
      if (cacheDirty) {
        flushCache(warnings)
      }
      return {
        found: false,
        source: 'deps.dev',
        system: parsed.system,
        name: parsed.name,
        purl: parsed.purl,
        isDeprecated: false,
        licenses: [],
        advisories: [],
        links: {},
        slsaProvenances: [],
        ...(versionsSummary
          ? { versions: versionsSummary, totalVersions }
          : {}),
        warnings,
        cache: cacheStats,
      }
    }

    const encodedVersion = encodeURIComponent(resolvedVersion)
    const verKey = `ver:${parsed.system}:${parsed.name}@${resolvedVersion}`
    const verUrl = `${apiBaseUrl}/v3/systems/${parsed.system}/packages/${encodedName}/versions/${encodedVersion}`
    const verRes = await fetchJsonCached(
      verKey,
      verUrl,
      metadataTtlMs,
      cacheStats,
      warnings,
    )
    cacheDirty ||= verRes.dirty

    const resolvedPurl = buildDepsDevPurl(
      parsed.system,
      parsed.name,
      resolvedVersion,
    )

    if (!verRes.data) {
      if (cacheDirty) {
        flushCache(warnings)
      }
      return {
        found: false,
        source: 'deps.dev',
        system: parsed.system,
        name: parsed.name,
        version: resolvedVersion,
        purl: resolvedPurl,
        isDeprecated: false,
        licenses: [],
        advisories: [],
        links: {},
        slsaProvenances: [],
        ...(versionsSummary
          ? { versions: versionsSummary, totalVersions }
          : {}),
        warnings,
        cache: cacheStats,
      }
    }

    const parsedVersionFields = parseVersionFields(verRes.data)
    const pkgEntry = pkgVersionMap?.get(resolvedVersion)
    const versionFields = pkgEntry
      ? {
          ...parsedVersionFields,
          publishedAt: parsedVersionFields.publishedAt ?? pkgEntry.publishedAt,
          isDefault: parsedVersionFields.isDefault ?? pkgEntry.isDefault,
          isDeprecated:
            parsedVersionFields.isDeprecated || pkgEntry.isDeprecated,
          deprecatedReason:
            parsedVersionFields.deprecatedReason ?? pkgEntry.deprecatedReason,
        }
      : parsedVersionFields

    let dependencies: PackageDependencyGraph | undefined
    if (includeDependencies) {
      const depKey = `deps:${parsed.system}:${parsed.name}@${resolvedVersion}`
      const depUrl = `${verUrl}:dependencies`
      const depRes = await fetchJsonCached(
        depKey,
        depUrl,
        graphTtlMs,
        cacheStats,
        warnings,
      )
      cacheDirty ||= depRes.dirty
      if (depRes.data) {
        dependencies = parseDependencyGraph(depRes.data, maxDependencies)
      }
    }

    let project: PackageProjectSummary | undefined
    let scorecard: OpenSsfScorecardSummary | undefined
    if (includeScorecard) {
      const projectId = extractProjectId(verRes.data)
      if (projectId) {
        const projKey = `proj:${projectId}`
        const projUrl = `${apiBaseUrl}/v3/projects/${encodeURIComponent(projectId)}`
        const projRes = await fetchJsonCached(
          projKey,
          projUrl,
          scorecardTtlMs,
          cacheStats,
          warnings,
        )
        cacheDirty ||= projRes.dirty
        if (projRes.data) {
          const parsedProject = parseProjectAndScorecard(
            projectId,
            projRes.data,
          )
          project = parsedProject.project
          scorecard = parsedProject.scorecard
        }
      }
    }

    if (cacheDirty) {
      flushCache(warnings)
    }

    return {
      found: true,
      source: 'deps.dev',
      system: parsed.system,
      name: parsed.name,
      version: resolvedVersion,
      purl: resolvedPurl,
      ...versionFields,
      ...(versionsSummary ? { versions: versionsSummary, totalVersions } : {}),
      ...(dependencies ? { dependencies } : {}),
      ...(scorecard ? { scorecard } : {}),
      ...(project ? { project } : {}),
      warnings,
      cache: cacheStats,
    }
  }

  return {
    lookupPackageMetadata: lookup,
    clearMemoryCache() {
      memoryCache = {}
    },
  }
}

export async function lookupPackageMetadata(
  input: PackageMetadataInput,
  options?: DepsDevMcpClientOptions | undefined,
): Promise<PackageMetadataResult> {
  return await createDepsDevMcpClient(options).lookupPackageMetadata(input)
}

export function createPackageMetadataToolHandler(
  options?: DepsDevMcpClientOptions | undefined,
): (args: PackageMetadataInput) => Promise<PackageMetadataResult> {
  const client = createDepsDevMcpClient(options)
  return (args: PackageMetadataInput) => client.lookupPackageMetadata(args)
}
