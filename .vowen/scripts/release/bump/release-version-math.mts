/**
 * @file Semver bump increment math, prerelease-line continuation rules, and
 *   structured `BumpResult` JSON contract types.
 */

import semver from 'semver'

import type { BumpEcosystem } from './workspace-ranges.mts'

export type BumpType =
  | 'major'
  | 'minor'
  | 'patch'
  | 'premajor'
  | 'preminor'
  | 'prepatch'
  | 'prerelease'

export type BumpUnitReason =
  | 'target'
  | 'first'
  | 'adopted'
  | 'changed'
  | 'all'
  | 'dependent'
  | 'reserved'
  | 'hinted'

export interface BumpResultPackage {
  readonly name: string
  readonly ecosystem: BumpEcosystem
  readonly dir: string
  readonly publish: boolean
}

export interface BumpResultUnit {
  readonly name: string | undefined
  readonly type: BumpType | 'exact'
  readonly tag: string
  readonly from: string
  readonly to: string
  readonly reason: BumpUnitReason
  readonly packages: readonly BumpResultPackage[]
}

export interface BumpResultRange {
  readonly file: string
  readonly package: string | undefined
  readonly dependency: string
  readonly field: string
  readonly from: string
  readonly to: string
}

export interface BumpResult {
  readonly dryRun: boolean
  readonly type: BumpType | 'exact'
  readonly commit: string | undefined
  readonly message: string | undefined
  readonly units: readonly BumpResultUnit[]
  readonly ranges: readonly BumpResultRange[]
  readonly files: readonly string[]
}

const PREID_PATTERN = /^[A-Za-z][0-9A-Za-z-]*$/u

export function isValidPreid(preid: string): boolean {
  return PREID_PATTERN.test(preid)
}

export function extractPreid(version: string): string | undefined {
  const parsed = semver.parse(version)
  const first = parsed?.prerelease[0]
  return typeof first === 'string' ? first : undefined
}

export function isPrereleaseVersion(version: string): boolean {
  return (semver.parse(version)?.prerelease.length ?? 0) > 0
}

function incrementPrereleaseLine(
  version: string,
  parsed: {
    readonly major: number
    readonly minor: number
    readonly patch: number
    readonly prerelease: ReadonlyArray<string | number>
  },
  preid: string | undefined,
  defaultId: string,
): string {
  const { major, minor, patch, prerelease } = parsed
  if (prerelease.length === 0) {
    return `${major}.${minor}.${patch + 1}-${defaultId}.0`
  }
  const core = `${major}.${minor}.${patch}`
  const [name, count, ...rest] = prerelease
  if (typeof name !== 'string') {
    throw new Error(
      `Cannot continue the "${version}" prerelease; use an exact version`,
    )
  }
  if (preid && preid !== name) {
    return `${core}-${preid}.0`
  }
  if (
    rest.length > 0 ||
    !isValidPreid(name) ||
    (count !== undefined && typeof count !== 'number')
  ) {
    throw new Error(
      `Cannot continue the "${version}" prerelease; use an exact version`,
    )
  }
  return `${core}-${name}.${count === undefined ? 0 : count + 1}`
}

function incrementStableOrPreBase(
  parsed: {
    readonly major: number
    readonly minor: number
    readonly patch: number
    readonly prerelease: ReadonlyArray<string | number>
  },
  type: Exclude<BumpType, 'prerelease'>,
  id: string,
): string {
  const { major, minor, patch, prerelease } = parsed
  const hasPre = prerelease.length > 0
  if (type === 'major') {
    return hasPre && minor === 0 && patch === 0
      ? `${major}.0.0`
      : `${major + 1}.0.0`
  }
  if (type === 'minor') {
    return hasPre && patch === 0
      ? `${major}.${minor}.0`
      : `${major}.${minor + 1}.0`
  }
  if (type === 'patch') {
    return hasPre
      ? `${major}.${minor}.${patch}`
      : `${major}.${minor}.${patch + 1}`
  }
  if (type === 'premajor') {
    return `${major + 1}.0.0-${id}.0`
  }
  if (type === 'preminor') {
    return `${major}.${minor + 1}.0-${id}.0`
  }
  return `${major}.${minor}.${patch + 1}-${id}.0`
}

/**
 * Increment a semver version according to `type`, honoring prerelease-line
 * continuation and `preid` switching semantics.
 */
export function incrementBumpVersion(
  version: string,
  type: BumpType,
  preid?: string | undefined,
  basePreid = 'next',
): string {
  const parsed = semver.parse(version)
  if (!parsed) {
    throw new Error(`Invalid version: "${version}"`)
  }
  const id = preid ?? basePreid
  return type === 'prerelease'
    ? incrementPrereleaseLine(version, parsed, preid, id)
    : incrementStableOrPreBase(parsed, type, id)
}
