import { Buffer } from 'node:buffer'
import { compare } from '@fleet/lib-stable/versions/compare'
import { isObject } from '@fleet/lib-stable/objects/predicates'

import { PACK_APP_TRIPLETS } from '../util/pack-app-triplets.mts'
import { fetchNativeClientCandidate } from './native-client-fetch.mts'
import { validateOpenCodeCandidate } from './opencode/metadata.mts'
import type { PackAppTriplet } from '../util/pack-app-triplets.mts'
import type { PlatformEntry, ToolUpdate } from './update.mts'

export interface NativeCandidate {
  version: string
  published: string
  platforms: Partial<Record<PackAppTriplet, PlatformEntry>>
}
export interface NativeClientTool {
  origin: 'native'
  repository: 'claude' | 'opencode'
  version: string
  published?: string | undefined
  description?: string | undefined
  platforms: Partial<Record<PackAppTriplet, PlatformEntry>>
  pending?: NativeCandidate | undefined
}

export function isNativeClientTool(value: unknown): value is NativeClientTool {
  return (
    isObject(value) &&
    value['origin'] === 'native' &&
    ['claude', 'opencode'].includes(String(value['repository']))
  )
}

export function nativeClientCandidate(
  repository: NativeClientTool['repository'],
  metadata: unknown,
): NativeCandidate {
  if (repository === 'opencode') {
    return validateOpenCodeCandidate(metadata)
  }
  if (!isObject(metadata) || Array.isArray(metadata)) {
    throw new Error('Invalid native client metadata')
  }
  const version = metadata['version']
  const published = metadata['buildDate']
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/u.test(version)) {
    throw new Error('Invalid native client version')
  }
  if (
    typeof published !== 'string' ||
    !Number.isFinite(Date.parse(published))
  ) {
    throw new Error('Invalid native publication time')
  }
  const source = metadata['platforms']
  if (!isObject(source)) {
    throw new Error('Missing native integrity')
  }
  const platforms: NativeCandidate['platforms'] = {}
  for (const platform of PACK_APP_TRIPLETS) {
    platforms[platform] = claudePlatformEntry(
      version,
      platform,
      source[platform],
    )
  }
  return { version, published, platforms }
}

function claudePlatformEntry(
  version: string,
  platform: PackAppTriplet,
  value: unknown,
): PlatformEntry {
  const binary = `claude${platform.startsWith('win32') ? '.exe' : ''}`
  if (
    !isObject(value) ||
    typeof value['checksum'] !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(value['checksum']) ||
    !Number.isSafeInteger(value['size']) ||
    Number(value['size']) < 1
  ) {
    throw new Error('Missing native integrity')
  }
  if (value['binary'] !== binary) {
    throw new Error('Unexpected Claude binary name')
  }
  return {
    asset: binary,
    binary,
    source: `https://downloads.claude.ai/claude-code-releases/${version}/${platform}/${binary}`,
    integrity: `sha256-${Buffer.from(value['checksum'], 'hex').toString('base64')}`,
  }
}

function validateNativeCandidate(
  repository: NativeClientTool['repository'],
  candidate: NativeCandidate,
): void {
  if (repository === 'opencode') {
    validateOpenCodeCandidate(candidate)
    return
  }
  if (!/^\d+\.\d+\.\d+$/u.test(candidate.version)) {
    throw new Error('Invalid retained native version')
  }
  if (Object.keys(candidate.platforms).length !== PACK_APP_TRIPLETS.length) {
    throw new Error('Incomplete retained native candidate')
  }
  for (const platform of PACK_APP_TRIPLETS) {
    const entry = candidate.platforms[platform]
    const binary = `claude${platform.startsWith('win32') ? '.exe' : ''}`
    if (
      !entry ||
      entry.asset !== binary ||
      entry.binary !== binary ||
      entry.source !==
        `https://downloads.claude.ai/claude-code-releases/${candidate.version}/${platform}/${binary}` ||
      !/^sha256-[A-Za-z0-9+/]{43}=$/u.test(entry.integrity)
    ) {
      throw new Error('Invalid retained native candidate integrity')
    }
  }
}

export async function planNativeClientUpdate(
  name: string,
  tool: NativeClientTool,
  soakMinutes: number,
  soakExclude: readonly string[],
  options: {
    now?: number | undefined
    fetch?: typeof fetchNativeClientCandidate | undefined
  } = {},
): Promise<ToolUpdate | undefined> {
  const opts = { __proto__: null, ...options }
  const now = opts.now ?? Date.now()
  const cutoff = now - soakMinutes * 60_000
  void soakExclude
  const pending = tool.pending
  const candidate =
    pending ??
    (await (opts.fetch ?? fetchNativeClientCandidate)(tool.repository, cutoff))
  if (!candidate) {
    return undefined
  }
  const published = Date.parse(candidate.published)
  if (!Number.isFinite(published) || published > now) {
    throw new Error('Invalid native candidate date')
  }
  if (
    tool.version !== 'uninstalled' &&
    compare(candidate.version, tool.version) !== 1
  ) {
    return undefined
  }
  validateNativeCandidate(tool.repository, candidate)
  const oldVersion = tool.version
  if (published > cutoff) {
    if (pending) {
      return undefined
    }
    tool.pending = candidate
    return {
      name,
      oldVersion,
      newVersion: oldVersion,
      changes: [
        `record ${candidate.version} pending the central soak window; no binary activated`,
      ],
    }
  }
  tool.version = candidate.version
  tool.published = candidate.published
  tool.platforms = candidate.platforms
  delete tool.pending
  return {
    name,
    oldVersion,
    newVersion: candidate.version,
    changes: ['promote verified native metadata after the central soak window'],
  }
}
