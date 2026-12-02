import semver from 'semver'

import type { ParsedVersion } from './types.mts'

export function coerceVersion(version: string): string | undefined {
  return semver.coerce(version)?.version
}

export function getMajorVersion(version: string): number | undefined {
  return semver.parse(version)?.major
}

export function getMinorVersion(version: string): number | undefined {
  return semver.parse(version)?.minor
}

export function getPatchVersion(version: string): number | undefined {
  return semver.parse(version)?.patch
}

export function isValidVersion(version: string): boolean {
  return semver.valid(version) !== null
}

export function parseVersion(version: string): ParsedVersion | undefined {
  const parsed = semver.parse(version)
  if (!parsed) {
    return undefined
  }
  return {
    major: parsed.major,
    minor: parsed.minor,
    patch: parsed.patch,
    prerelease: parsed.prerelease,
    build: parsed.build,
  }
}
