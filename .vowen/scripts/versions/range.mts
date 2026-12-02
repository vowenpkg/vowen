import semver from 'semver'

export function filterVersions(versions: string[], range: string): string[] {
  return versions.filter(version => semver.satisfies(version, range))
}

export function maxVersion(versions: string[]): string | undefined {
  return (
    semver.maxSatisfying(versions, '*', { includePrerelease: true }) ||
    undefined
  )
}

export function minVersion(versions: string[]): string | undefined {
  return (
    semver.minSatisfying(versions, '*', { includePrerelease: true }) ||
    undefined
  )
}

export function satisfiesVersion(version: string, range: string): boolean {
  return semver.satisfies(version, range)
}
