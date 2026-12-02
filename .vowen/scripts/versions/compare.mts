import semver from 'semver'

export function compare(a: string, b: string): -1 | 0 | 1 | undefined {
  try {
    return semver.compare(a, b)
  } catch {
    return undefined
  }
}

export function eq(a: string, b: string): boolean {
  return semver.eq(a, b)
}

export function gt(a: string, b: string): boolean {
  return semver.gt(a, b)
}

export function gte(a: string, b: string): boolean {
  return semver.gte(a, b)
}

export function lt(a: string, b: string): boolean {
  return semver.lt(a, b)
}

export function lte(a: string, b: string): boolean {
  return semver.lte(a, b)
}

export function neq(a: string, b: string): boolean {
  return !semver.eq(a, b)
}

export function rsort(versions: readonly string[]): string[] {
  return semver.rsort([...versions])
}

export function sort(versions: readonly string[]): string[] {
  return semver.sort([...versions])
}
