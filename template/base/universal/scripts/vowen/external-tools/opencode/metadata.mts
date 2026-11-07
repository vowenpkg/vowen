import { isObject } from '@fleet/lib-stable/objects/predicates'

import { PACK_APP_TRIPLETS } from '../../util/pack-app-triplets.mts'
import { curlJson } from '../update.mts'
import type { PackAppTriplet } from '../../util/pack-app-triplets.mts'
import type { NativeCandidate } from '../native-client.mts'
import type { PlatformEntry } from '../update.mts'

const REGISTRY = 'https://registry.npmjs.org/'
const PACKAGE = '@opencode/cli'
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/u
const INTEGRITY_PATTERN = /^sha512-[A-Za-z0-9+/]{86}==$/u

function platformTarget(platform: PackAppTriplet): string {
  return platform.replace('win32', 'windows').replace('x64', 'x64-baseline')
}

export function openCodePlatformArtifact(
  platform: PackAppTriplet,
  version: string,
): PlatformEntry {
  const target = platformTarget(platform)
  const name = `${PACKAGE}-${target}`
  const asset = `cli-${target}-${version}.tgz`
  return {
    asset,
    binary: `package/bin/opencode${platform.startsWith('win32') ? '.exe' : ''}`,
    source: `${REGISTRY}${name}/-/${asset}`,
    integrity: '',
  }
}

function record(value: unknown): Record<string, unknown> {
  if (!isObject(value) || Array.isArray(value)) {
    throw new Error('Invalid OpenCode registry metadata')
  }
  return value
}

function releaseDate(value: unknown): number {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    throw new Error('Invalid OpenCode publication date')
  }
  return Date.parse(value)
}

export function validateOpenCodeCandidate(value: unknown): NativeCandidate {
  const candidate = record(value)
  const version = candidate['version']
  if (
    typeof version !== 'string' ||
    !VERSION_PATTERN.test(version) ||
    Number(version.split('.')[0]) < 2
  ) {
    throw new Error('Invalid OpenCode native version')
  }
  const published = new Date(releaseDate(candidate['published'])).toISOString()
  const source = record(candidate['platforms'])
  const platforms: NativeCandidate['platforms'] = {}
  if (Object.keys(source).length !== PACK_APP_TRIPLETS.length) {
    throw new Error('Incomplete OpenCode platform integrity')
  }
  for (const platform of PACK_APP_TRIPLETS) {
    const expected = openCodePlatformArtifact(platform, version)
    const entry = record(source[platform])
    if (
      entry['source'] !== expected.source ||
      entry['asset'] !== expected.asset ||
      entry['binary'] !== expected.binary
    ) {
      throw new Error('Unexpected OpenCode artifact URL or filename integrity')
    }
    const integrity = entry['integrity']
    if (typeof integrity !== 'string' || !INTEGRITY_PATTERN.test(integrity)) {
      throw new Error('Invalid OpenCode artifact integrity')
    }
    platforms[platform] = { ...expected, integrity }
  }
  return { version, published, platforms }
}

export interface FetchOpenCodeCandidateOptions {
  readJson?: ((url: string) => unknown) | undefined
}

export function fetchOpenCodeCandidate(
  options: FetchOpenCodeCandidateOptions = {},
): NativeCandidate {
  const { readJson = curlJson } = options
  const metadata = record(readJson(`${REGISTRY}${PACKAGE}`))
  const version = record(metadata['dist-tags'])['latest']
  if (
    typeof version !== 'string' ||
    !VERSION_PATTERN.test(version) ||
    Number(version.split('.')[0]) < 2
  ) {
    throw new Error('Invalid OpenCode stable release')
  }
  let published = releaseDate(record(metadata['time'])[version])
  const cli = record(record(metadata['versions'])[version])
  if (cli['name'] !== PACKAGE || cli['version'] !== version) {
    throw new Error('Unexpected OpenCode package identity')
  }
  const platforms: NativeCandidate['platforms'] = {}
  for (const platform of PACK_APP_TRIPLETS) {
    const expected = openCodePlatformArtifact(platform, version)
    const target = platformTarget(platform)
    const name = `${PACKAGE}-${target}`
    if (record(cli['optionalDependencies'])[name] !== version) {
      throw new Error('OpenCode native dependency version mismatch')
    }
    const packument = record(readJson(`${REGISTRY}${name}`))
    const release = record(record(packument['versions'])[version])
    if (release['name'] !== name || release['version'] !== version) {
      throw new Error('Unexpected OpenCode platform package identity')
    }
    published = Math.max(
      published,
      releaseDate(record(packument['time'])[version]),
    )
    const dist = record(release['dist'])
    const integrity = dist['integrity']
    if (
      dist['tarball'] !== expected.source ||
      typeof integrity !== 'string' ||
      !INTEGRITY_PATTERN.test(integrity)
    ) {
      throw new Error('Unexpected OpenCode registry artifact URL or integrity')
    }
    platforms[platform] = { ...expected, integrity }
  }
  return validateOpenCodeCandidate({
    version,
    published: new Date(published).toISOString(),
    platforms,
  })
}
