/**
 * @file Version Range Specifier (`vers:<scheme>/<constraints>`) parser,
 *   formatter, and semver evaluator per the PURL `vers` specification.
 */

import { PurlError } from './types.mts'

export type VersComparator = '=' | '!=' | '<' | '<=' | '>' | '>='

export interface VersConstraint {
  readonly comparator: VersComparator
  readonly version: string
}

const SCHEME_RE = /^[a-z][a-z0-9.+-]*$/u
const CONSTRAINT_RE = /^(<=|>=|!=|<|>|=)?(.+)$/u
const SEMVER_RE =
  /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/u

interface ParsedSemver {
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly prerelease: readonly string[]
}

function parseSemver(raw: string): ParsedSemver | undefined {
  const m = SEMVER_RE.exec(raw.trim())
  if (!m?.[1]) {
    return undefined
  }
  return {
    major: Number(m[1]),
    minor: Number(m[2] ?? '0'),
    patch: Number(m[3] ?? '0'),
    prerelease: m[4] ? m[4].split('.') : [],
  }
}

function comparePrereleaseIdentifier(
  ai: string | undefined,
  bi: string | undefined,
): number {
  if (ai === undefined) {
    return -1
  }
  if (bi === undefined) {
    return 1
  }
  const aNum = /^\d+$/u.test(ai) ? Number(ai) : undefined
  const bNum = /^\d+$/u.test(bi) ? Number(bi) : undefined
  if (aNum !== undefined && bNum !== undefined) {
    return aNum - bNum
  }
  if (aNum !== undefined) {
    return -1
  }
  if (bNum !== undefined) {
    return 1
  }
  return ai < bi ? -1 : 1
}

function comparePrerelease(
  aPre: readonly string[],
  bPre: readonly string[],
): number {
  if (aPre.length === 0 && bPre.length === 0) {
    return 0
  }
  if (aPre.length === 0) {
    return 1
  }
  if (bPre.length === 0) {
    return -1
  }
  const len = Math.max(aPre.length, bPre.length)
  for (let i = 0; i < len; i += 1) {
    const ai = aPre[i]
    const bi = bPre[i]
    if (ai !== bi) {
      return comparePrereleaseIdentifier(ai, bi)
    }
  }
  return 0
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) {
    return a < b ? -1 : a > b ? 1 : 0
  }
  if (pa.major !== pb.major) {
    return pa.major - pb.major
  }
  if (pa.minor !== pb.minor) {
    return pa.minor - pb.minor
  }
  if (pa.patch !== pb.patch) {
    return pa.patch - pb.patch
  }
  return comparePrerelease(pa.prerelease, pb.prerelease)
}

function satisfiesConstraint(version: string, c: VersConstraint): boolean {
  const cmp = compareSemver(version, c.version)
  switch (c.comparator) {
    case '=':
      return cmp === 0
    case '!=':
      return cmp !== 0
    case '<':
      return cmp < 0
    case '<=':
      return cmp <= 0
    case '>':
      return cmp > 0
    case '>=':
      return cmp >= 0
  }
}

export class Vers {
  readonly scheme: string
  readonly wildcard: boolean
  readonly constraints: readonly VersConstraint[]

  constructor(
    scheme: string,
    constraints: readonly VersConstraint[],
    wildcard = false,
  ) {
    const normScheme = scheme.trim().toLowerCase()
    if (!SCHEME_RE.test(normScheme)) {
      throw new PurlError(`invalid vers scheme "${scheme}"`, 'VERS_INVALID')
    }
    this.scheme = normScheme
    this.wildcard = wildcard
    this.constraints = wildcard ? [] : Object.freeze([...constraints])
    Object.freeze(this)
  }

  static parse(raw: string): Vers {
    const trimmed = raw.trim()
    if (!trimmed.toLowerCase().startsWith('vers:')) {
      throw new PurlError('vers string must start with "vers:"', 'VERS_INVALID')
    }
    const rest = trimmed.slice(5)
    const slash = rest.indexOf('/')
    if (slash === -1) {
      throw new PurlError(
        'vers string must separate scheme and constraints with "/"',
        'VERS_INVALID',
      )
    }
    const scheme = rest.slice(0, slash)
    const body = rest.slice(slash + 1).trim()
    if (!body) {
      throw new PurlError(
        'vers string must include at least one constraint or "*"',
        'VERS_INVALID',
      )
    }
    if (body === '*') {
      return new Vers(scheme, [], true)
    }
    const constraints: VersConstraint[] = []
    for (const token of body.split('|')) {
      const part = token.trim()
      if (!part) {
        continue
      }
      if (part === '*') {
        throw new PurlError(
          'wildcard "*" cannot be combined with other vers constraints',
          'VERS_INVALID',
        )
      }
      const match = CONSTRAINT_RE.exec(part)
      if (!match?.[2]) {
        throw new PurlError(`invalid vers constraint "${part}"`, 'VERS_INVALID')
      }
      const comparator = (match[1] ?? '=') as VersComparator
      const version = decodeURIComponent(match[2].trim())
      constraints.push({ comparator, version })
    }
    if (constraints.length === 0) {
      throw new PurlError(
        'vers string has no valid constraints',
        'VERS_INVALID',
      )
    }
    return new Vers(scheme, constraints, false)
  }

  contains(version: string): boolean {
    if (this.wildcard) {
      return true
    }
    const exclusions = this.constraints.filter(c => c.comparator === '!=')
    for (const ex of exclusions) {
      if (!satisfiesConstraint(version, ex)) {
        return false
      }
    }
    const inclusions = this.constraints.filter(c => c.comparator !== '!=')
    if (inclusions.length === 0) {
      return true
    }
    // Group exact equals as OR; bounded ranges as AND.
    const exact = inclusions.filter(c => c.comparator === '=')
    const bounds = inclusions.filter(c => c.comparator !== '=')
    if (exact.some(c => satisfiesConstraint(version, c))) {
      return true
    }
    if (bounds.length > 0) {
      return bounds.every(c => satisfiesConstraint(version, c))
    }
    return false
  }

  toString(): string {
    if (this.wildcard) {
      return `vers:${this.scheme}/*`
    }
    const parts = this.constraints.map(c =>
      c.comparator === '=' ? c.version : `${c.comparator}${c.version}`,
    )
    return `vers:${this.scheme}/${parts.join('|')}`
  }
}
