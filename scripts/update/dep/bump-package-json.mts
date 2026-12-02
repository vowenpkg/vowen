/**
 * @file Pure `package.json` dependency-pin, pnpm packageManager/engine, `:peer`
 *   override, and legacy `peerDependencyRules.allowedVersions` update helpers
 *   for `scripts/update/dep/bump.mts`.
 */

import { satisfiesVersion } from '../../../.vowen/scripts/versions/range.mts'
import { isVersionAheadOrAtFloor } from '../../vowen/pin-policy.mts'

const MAJOR_RE = /^(\d+)\./u

const PKG_DEP_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
] as const

function isProtocolSpec(spec: string): boolean {
  return (
    spec.startsWith('catalog:') ||
    spec.startsWith('workspace:') ||
    spec.startsWith('file:') ||
    spec.startsWith('link:') ||
    spec.startsWith('npm:') ||
    spec.startsWith('git+') ||
    spec.startsWith('http://') ||
    spec.startsWith('https://')
  )
}

export function ensureAllowedVersionIncludesMajor(
  currentRange: string,
  targetVersion: string,
): string {
  const majorMatch = MAJOR_RE.exec(targetVersion)
  if (!majorMatch?.[1]) {
    return currentRange
  }
  const major = majorMatch[1]
  const trimmed = currentRange.trim()
  if (trimmed === '*' || trimmed === '-' || trimmed.startsWith('$')) {
    return currentRange
  }
  try {
    if (satisfiesVersion(targetVersion, trimmed)) {
      return currentRange
    }
  } catch {
    // Fall back to exact major branch matching for non-semver ranges.
  }
  const exactBranchRe = new RegExp(
    `(?:^|\\|)\\s*${major}(?:\\.x)?\\s*(?:\\||$)`,
    'u',
  )
  if (exactBranchRe.test(trimmed)) {
    return currentRange
  }
  return `${trimmed} || ${major}`
}

function updateDepBlockPin(
  doc: Record<string, unknown>,
  pkg: string,
  version: string,
  allowDowngrade: boolean,
): {
  readonly changed: boolean
  readonly hasDirectPin: boolean
  readonly skippedAhead: boolean
} {
  let changed = false
  let hasDirectPin = false
  let skippedAhead = false
  for (const field of PKG_DEP_FIELDS) {
    const block = doc[field]
    if (!block || typeof block !== 'object' || Array.isArray(block)) {
      continue
    }
    const map = block as Record<string, unknown>
    const cur = map[pkg]
    if (typeof cur === 'string' && !isProtocolSpec(cur)) {
      if (cur === version) {
        hasDirectPin = true
      } else if (!allowDowngrade && isVersionAheadOrAtFloor(cur, version)) {
        skippedAhead = true
      } else {
        hasDirectPin = true
        map[pkg] = version
        changed = true
      }
    }
  }
  return { changed, hasDirectPin, skippedAhead }
}

function updateDevEnginesPnpm(
  doc: Record<string, unknown>,
  version: string,
  allowDowngrade: boolean,
): { readonly changed: boolean; readonly skippedAhead: boolean } {
  const devEngines = doc['devEngines'] as Record<string, unknown> | undefined
  if (!devEngines || typeof devEngines !== 'object') {
    return { changed: false, skippedAhead: false }
  }
  const pm = devEngines['packageManager']
  const entries = Array.isArray(pm)
    ? pm
    : pm && typeof pm === 'object'
      ? [pm]
      : []
  let changed = false
  let skippedAhead = false
  for (const item of entries) {
    if (!item || typeof item !== 'object') {
      continue
    }
    const entry = item as Record<string, unknown>
    if (
      entry['name'] === 'pnpm' &&
      typeof entry['version'] === 'string' &&
      entry['version'] !== `>=${version}`
    ) {
      if (
        !allowDowngrade &&
        isVersionAheadOrAtFloor(entry['version'], version)
      ) {
        skippedAhead = true
      } else {
        entry['version'] = `>=${version}`
        changed = true
      }
    }
  }
  return { changed, skippedAhead }
}

function updatePnpmManagerFields(
  doc: Record<string, unknown>,
  version: string,
  allowDowngrade: boolean,
): { readonly changed: boolean; readonly skippedAhead: boolean } {
  let changed = false
  let skippedAhead = false
  if (
    typeof doc['packageManager'] === 'string' &&
    doc['packageManager'].startsWith('pnpm@')
  ) {
    const curVer = doc['packageManager'].slice('pnpm@'.length)
    const curBase = curVer.split('+')[0] ?? ''
    if (curBase !== version) {
      if (!allowDowngrade && isVersionAheadOrAtFloor(curVer, version)) {
        skippedAhead = true
      } else {
        doc['packageManager'] = `pnpm@${version}`
        changed = true
      }
    }
  }
  const engines = doc['engines'] as Record<string, unknown> | undefined
  if (
    engines &&
    typeof engines['pnpm'] === 'string' &&
    engines['pnpm'] !== `>=${version}`
  ) {
    if (!allowDowngrade && isVersionAheadOrAtFloor(engines['pnpm'], version)) {
      skippedAhead = true
    } else {
      engines['pnpm'] = `>=${version}`
      changed = true
    }
  }
  const devRes = updateDevEnginesPnpm(doc, version, allowDowngrade)
  if (devRes.changed) {
    changed = true
  }
  if (devRes.skippedAhead) {
    skippedAhead = true
  }
  return { changed, skippedAhead }
}

function isPeerOverrideKeyForPkg(key: string, pkg: string): boolean {
  if (!key.endsWith(':peer')) {
    return false
  }
  const base = key.slice(0, -':peer'.length)
  const leaf = base.includes('>') ? base.slice(base.lastIndexOf('>') + 1) : base
  return leaf === pkg
}

function updatePackagePeerAllowed(
  doc: Record<string, unknown>,
  pkg: string,
  version: string,
): boolean {
  const pnpmBlock = doc['pnpm'] as Record<string, unknown> | undefined
  let changed = false
  const overrides = pnpmBlock?.['overrides'] as
    | Record<string, unknown>
    | undefined
  if (overrides && typeof overrides === 'object' && !Array.isArray(overrides)) {
    for (const [key, value] of Object.entries(overrides)) {
      if (typeof value !== 'string' || !isPeerOverrideKeyForPkg(key, pkg)) {
        continue
      }
      const nextRange = ensureAllowedVersionIncludesMajor(value, version)
      if (nextRange !== value) {
        overrides[key] = nextRange
        changed = true
      }
    }
  }
  const peerRules = pnpmBlock?.['peerDependencyRules'] as
    | Record<string, unknown>
    | undefined
  const allowed = peerRules?.['allowedVersions'] as
    | Record<string, unknown>
    | undefined
  if (allowed && typeof allowed[pkg] === 'string') {
    const nextRange = ensureAllowedVersionIncludesMajor(allowed[pkg], version)
    if (nextRange !== allowed[pkg]) {
      allowed[pkg] = nextRange
      changed = true
    }
  }
  return changed
}

export function updatePackageJsonPins(
  rawJson: string,
  pkg: string,
  version: string,
  options?: { readonly allowDowngrade?: boolean | undefined },
): {
  readonly updated: string
  readonly changed: boolean
  readonly hasDirectPin: boolean
  readonly skippedAhead: boolean
} {
  const allowDowngrade = options?.allowDowngrade === true
  const doc = JSON.parse(rawJson) as Record<string, unknown>
  const depRes = updateDepBlockPin(doc, pkg, version, allowDowngrade)
  let changed = depRes.changed
  let skippedAhead = depRes.skippedAhead
  if (pkg === 'pnpm') {
    const pmRes = updatePnpmManagerFields(doc, version, allowDowngrade)
    if (pmRes.changed) {
      changed = true
    }
    if (pmRes.skippedAhead) {
      skippedAhead = true
    }
  }
  if (updatePackagePeerAllowed(doc, pkg, version)) {
    changed = true
  }
  if (!changed) {
    return {
      updated: rawJson,
      changed: false,
      hasDirectPin: depRes.hasDirectPin,
      skippedAhead,
    }
  }
  return {
    updated: `${JSON.stringify(doc, null, 2)}\n`,
    changed: true,
    hasDirectPin: depRes.hasDirectPin,
    skippedAhead,
  }
}
