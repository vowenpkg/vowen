import { isObject } from '@fleet/lib-stable/objects/predicates'
import { httpRequest } from '@fleet/lib-stable/http-request'
import { parseChecksumFile } from '../../../.github/actions/vowen/_shared/verify-integrity-provenance.mjs'
import { isSoakExcluded } from '../soak-rules.mts'
import { curlSha512, hexToSri } from './update.mts'
import type { ToolUpdate } from './update.mts'
import { computeSoakBypass } from './github.mts'

export const CHROME_PACKAGES_URL =
  'https://dl.google.com/linux/chrome/deb/dists/stable/main/binary-amd64/Packages'

export type ChromeChannel = 'stable' | 'beta'

export interface ChromeTool {
  origin: 'node-dist'
  version: string
  versionDate?: string | undefined
  chromeVersionExclusions?:
    | ReadonlyArray<{ version: string; reason: string }>
    | undefined
  soakBypass?:
    | { version: string; published: string; removable: string }
    | undefined
  platforms: {
    'linux-x64': {
      asset: string
      integrity: string | { value: string; src: string; date: string }
    }
  }
}

export interface ChromeRelease {
  version: string
  published: string
}

export interface ChromeUpdateDeps {
  fetchText?: ((url: string) => Promise<string>) | undefined
  hashAsset?: ((url: string) => string | undefined) | undefined
  now?: number | undefined
}

export function chromeChannel(name: string): ChromeChannel | undefined {
  if (name === 'google-chrome-beta') {
    return 'beta'
  }
  if (name === 'google-chrome-stable') {
    return 'stable'
  }
  return undefined
}

export function isChromeTool(
  name: string,
  value: unknown,
): value is ChromeTool {
  return (
    chromeChannel(name) !== undefined &&
    typeof value === 'object' &&
    value !== null &&
    'origin' in value &&
    value.origin === 'node-dist' &&
    'version' in value &&
    typeof value.version === 'string'
  )
}

export function compareChromeVersions(left: string, right: string): number {
  const pattern = /^\d+\.\d+\.\d+\.\d+(?:-\d+)?$/
  if (!pattern.test(left) || !pattern.test(right)) {
    throw new Error(
      'Invalid Chrome version; expected four numeric components and an optional Debian revision',
    )
  }
  const leftParts = left.split(/[.-]/).map(Number)
  const rightParts = right.split(/[.-]/).map(Number)
  for (let index = 0; index < 5; index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0)
    if (difference !== 0) {
      return Math.sign(difference)
    }
  }
  return 0
}

export function chromeAssetUrl(
  channel: ChromeChannel,
  version: string,
): string {
  compareChromeVersions(version, version)
  const name = `google-chrome-${channel}`
  return `https://dl.google.com/linux/chrome/deb/pool/main/g/${name}/${name}_${version}_amd64.deb`
}

export async function fetchChromeText(url: string): Promise<string> {
  const response = await httpRequest(url, { timeout: 30_000 })
  if (!response.ok) {
    throw new Error(
      `Chrome metadata request failed: HTTP ${response.status} at ${url}`,
    )
  }
  return response.text()
}

function parseChromeRelease(release: unknown): ChromeRelease {
  const record = isObject(release) ? release : {}
  const version = record['version']
  const serving = record['serving']
  const published = isObject(serving) ? serving['startTime'] : undefined
  if (
    typeof version !== 'string' ||
    !version ||
    typeof published !== 'string' ||
    !published ||
    !Number.isFinite(Date.parse(published))
  ) {
    throw new Error(
      'Chrome version history has an invalid version or publication date',
    )
  }
  compareChromeVersions(version, version)
  return { version, published }
}

export async function findChromeRelease(
  channel: ChromeChannel,
  cutoff: number,
  options?:
    | {
        fetchText?: ((url: string) => Promise<string>) | undefined
        chromeVersionExclusions?:
          | ChromeTool['chromeVersionExclusions']
          | undefined
      }
    | undefined,
): Promise<ChromeRelease | undefined> {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const fetchText = opts.fetchText ?? fetchChromeText
  const base = `https://versionhistory.googleapis.com/v1/chrome/platforms/linux/channels/${channel}/versions/all/releases`
  let pageToken = ''
  let newest: ChromeRelease | undefined
  for (let page = 0; page < 10; page += 1) {
    const query = new URLSearchParams({
      order_by: 'version desc',
      pageSize: '100',
    })
    if (pageToken) {
      query.set('pageToken', pageToken)
    }
    const parsed: unknown = JSON.parse(await fetchText(`${base}?${query}`))
    const document = isObject(parsed) ? parsed : {}
    if (!Array.isArray(document['releases'])) {
      throw new Error('Chrome version history has no releases array')
    }
    for (const release of document['releases']) {
      const { version, published } = parseChromeRelease(release)
      if (
        Date.parse(published) > cutoff ||
        opts.chromeVersionExclusions?.some(
          exclusion => exclusion.version === `${version}-1`,
        )
      ) {
        continue
      }
      if (!newest || compareChromeVersions(version, newest.version) > 0) {
        newest = { version, published }
      }
    }
    if (newest || !document['nextPageToken']) {
      return newest
    }
    if (typeof document['nextPageToken'] !== 'string') {
      throw new Error('Chrome version history has an invalid page token')
    }
    pageToken = document['nextPageToken']
  }
  throw new Error(
    'Chrome version history exceeded ten pages without an eligible release',
  )
}

export async function planChromeUpdate(
  name: string,
  tool: ChromeTool,
  soakMinutes: number,
  soakExclude: readonly string[],
  deps: ChromeUpdateDeps = {},
): Promise<ToolUpdate | undefined> {
  const channel = chromeChannel(name)
  if (!channel) {
    throw new Error(`Unsupported Chrome package: ${name}`)
  }
  const {
    fetchText = fetchChromeText,
    hashAsset = curlSha512,
    now = Date.now(),
  } = deps
  const cutoff = isSoakExcluded(name, undefined, soakExclude)
    ? now
    : now - soakMinutes * 60_000
  const release = await findChromeRelease(channel, cutoff, {
    fetchText,
    chromeVersionExclusions: tool.chromeVersionExclusions,
  })
  if (!release) {
    return undefined
  }
  const version = `${release.version}-1`
  if (compareChromeVersions(version, tool.version) <= 0) {
    return undefined
  }
  const asset = chromeAssetUrl(channel, version)
  const packages = await fetchText(CHROME_PACKAGES_URL)
  const filename = `${name}_${version}_amd64.deb`
  const checksum = parseChecksumFile(packages, { assetFilename: filename })
  let integrity: ChromeTool['platforms']['linux-x64']['integrity']
  if (/^[a-f0-9]{64}$/.test(checksum)) {
    integrity = {
      value: `sha256-${checksum}`,
      src: CHROME_PACKAGES_URL,
      date: new Date(now).toISOString().slice(0, 10),
    }
  } else {
    const measured = hashAsset(asset)
    if (!measured || !/^[a-f0-9]{128}$/.test(measured)) {
      throw new Error(
        `Chrome integrity measurement failed at ${asset}; expected a complete SHA-512 digest; retry the download`,
      )
    }
    integrity = hexToSri(measured)
  }
  const oldVersion = tool.version
  const soakBypass = computeSoakBypass({
    newVersion: version,
    nowMs: now,
    publishedAt: release.published,
    soakMinutes,
  })
  tool.platforms = { 'linux-x64': { asset, integrity } }
  tool.version = version
  tool.versionDate = release.published
  if (soakBypass) {
    tool.soakBypass = soakBypass
  } else {
    delete tool.soakBypass
  }
  return {
    name,
    oldVersion,
    newVersion: version,
    changes: [`version → ${version}`, 'linux-x64 asset and integrity updated'],
  }
}
