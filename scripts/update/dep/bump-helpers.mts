/**
 * @file Pure YAML, package.json, and npm registry resolution helpers for
 *   canonical cross-repo dependency bumps (`scripts/update/dep/bump.mts`).
 */

import { SOAK_DAYS } from '../../../.vowen/scripts/constants/soak.mts'
import {
  parseCatalogBlock,
  parseNamedCatalogs,
  spliceCatalogEntry,
} from '../../../.vowen/scripts/lib/workspace-yaml.mts'
import {
  addDays,
  escapeRegExp,
} from '../../../.vowen/scripts/update/admin-soak.mts'
import { compare as compareSemver } from '../../../.vowen/scripts/versions/compare.mts'
import {
  isVersionAheadOrAtFloor,
  parseCatalogHolds,
} from '../../vowen/pin-policy.mts'
import {
  updateWorkspacePeerAllowedVersions,
  updateWorkspacePeerOverrides,
} from './bump-peer-overrides.mts'
import {
  pruneFamilyFromCanonicalSoak,
  pruneFamilyFromRepoSoak,
  syncCanonicalSoakBlock,
  syncRepoSoakBlock,
} from './bump-soak.mts'

export {
  parseCatalogHolds,
  pruneFamilyFromCanonicalSoak,
  pruneFamilyFromRepoSoak,
  updateWorkspacePeerAllowedVersions,
  updateWorkspacePeerOverrides,
}

export interface NpmPackument {
  readonly name?: string | undefined
  readonly 'dist-tags'?: Readonly<Record<string, string>> | undefined
  readonly time?: Readonly<Record<string, string>> | undefined
  readonly versions?:
    | Readonly<
        Record<
          string,
          {
            readonly optionalDependencies?:
              | Readonly<Record<string, string>>
              | undefined
          }
        >
      >
    | undefined
}

export interface ResolvedDepRelease {
  readonly pkg: string
  readonly version: string
  readonly publishedDate: string
  readonly removableDate: string
  readonly needsSoakExclude: boolean
  readonly nativeOptionalDeps: readonly string[]
  readonly soakEntries: readonly string[]
}

const PRERELEASE_RE = /-/u
const ISO_DATE_PREFIX_RE = /^\d{4}-\d{2}-\d{2}/u
const EXACT_VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u

function selectTargetVersion(
  requestedVersion: string | undefined,
  packument: NpmPackument,
): string | undefined {
  const explicit = requestedVersion?.trim()
  if (explicit) {
    return explicit
  }
  const distTags = packument['dist-tags'] ?? {}
  const versions = packument.versions ?? {}
  const time = packument.time ?? {}
  const latest = distTags['latest']
  if (latest && !PRERELEASE_RE.test(latest) && versions[latest]) {
    return latest
  }
  const stable = Object.keys(versions)
    .filter(v => !PRERELEASE_RE.test(v))
    .toSorted((a, b) => {
      const cmp = compareSemver(b, a)
      if (cmp !== undefined && cmp !== 0) {
        return cmp
      }
      return String(time[b] ?? '').localeCompare(String(time[a] ?? ''))
    })
  return stable[0] ?? latest
}

export function resolveReleaseFromPackument(options: {
  readonly pkg: string
  readonly requestedVersion?: string | undefined
  readonly packument: NpmPackument
  readonly today?: string | undefined
}): ResolvedDepRelease {
  const { pkg, requestedVersion, packument } = options
  const today = options.today ?? new Date().toISOString().slice(0, 10)
  const versions = packument.versions ?? {}
  const time = packument.time ?? {}

  const version = selectTargetVersion(requestedVersion, packument)
  if (!version) {
    throw new Error(
      `Could not resolve a version for "${pkg}" from npm registry.`,
    )
  }
  const versionManifest = versions[version]
  if (!versionManifest && Object.keys(versions).length > 0) {
    throw new Error(
      `Version "${pkg}@${version}" was not found on npm registry.`,
    )
  }
  const rawTime = time[version]
  const dateMatch = rawTime ? ISO_DATE_PREFIX_RE.exec(rawTime) : null
  const publishedDate = dateMatch?.[0] ?? today
  const removableDate = addDays(publishedDate, SOAK_DAYS)
  const needsSoakExclude = removableDate > today

  const optionalDeps = versionManifest?.optionalDependencies ?? {}
  const nativeOptionalDeps = Object.entries(optionalDeps)
    .filter(([, spec]) => spec === version)
    .map(([name]) => name)
    .toSorted()

  const soakEntries = [
    `${pkg}@${version}`,
    ...nativeOptionalDeps.map(dep => `${dep}@${version}`),
  ]

  return {
    pkg,
    version,
    publishedDate,
    removableDate,
    needsSoakExclude,
    nativeOptionalDeps,
    soakEntries,
  }
}

const YAML_SCALAR_VALUE_RE = /(:\s*)(['"]?)([^'"#\s]+)(\2)(\s*(?:#.*)?)$/u

function rewriteScalarVersionLine(
  line: string,
  version: string,
): { readonly line: string; readonly changed: boolean } {
  const m = YAML_SCALAR_VALUE_RE.exec(line)
  if (m?.[3] === version) {
    return { line, changed: false }
  }
  if (m) {
    const rewritten = line.replace(
      YAML_SCALAR_VALUE_RE,
      `${m[1]}${m[2]}${version}${m[4]}${m[5]}`,
    )
    return { line: rewritten, changed: rewritten !== line }
  }
  const rewritten = line.replace(
    /(:\s*).*$/u,
    (_match, sep: string) => `${sep}${version}`,
  )
  return { line: rewritten, changed: rewritten !== line }
}

export function spliceNamedBlockEntry(
  content: string,
  blockKey: string,
  name: string,
  version: string,
): string {
  const lines = content.split(/\r?\n/u)
  const headerRe = new RegExp(`^${escapeRegExp(blockKey)}:\\s*(?:#.*)?$`, 'u')
  const headerIdx = lines.findIndex(line => headerRe.test(line))
  if (headerIdx === -1) {
    return blockKey === 'catalog'
      ? spliceCatalogEntry(content, name, version)
      : content
  }
  const needle = escapeRegExp(name)
  const lineRe = new RegExp(`^\\s*['"]?${needle}['"]?\\s*:`, 'u')
  for (let i = headerIdx + 1, { length } = lines; i < length; i += 1) {
    const ln = lines[i]!
    if (ln.length > 0 && !/^\s/u.test(ln) && !ln.trimStart().startsWith('#')) {
      break
    }
    if (lineRe.test(ln)) {
      const res = rewriteScalarVersionLine(ln, version)
      if (!res.changed) {
        return content
      }
      const next = [...lines]
      next[i] = res.line
      return next.join('\n')
    }
  }
  return blockKey === 'catalog'
    ? spliceCatalogEntry(content, name, version)
    : content
}

export function spliceNamedCatalogsEntry(
  content: string,
  name: string,
  version: string,
  options?: { readonly allowDowngrade?: boolean | undefined },
): string {
  const allowDowngrade = options?.allowDowngrade === true
  const lines = content.split(/\r?\n/u)
  const headerIdx = lines.findIndex(line =>
    /^catalogs:\s*(?:#.*)?$/u.test(line),
  )
  if (headerIdx === -1) {
    return content
  }
  const needle = escapeRegExp(name)
  const lineRe = new RegExp(`^ {4}['"]?${needle}['"]?\\s*:`, 'u')
  let changed = false
  const next = [...lines]
  for (let i = headerIdx + 1, { length } = lines; i < length; i += 1) {
    const ln = lines[i]!
    if (ln.length > 0 && !/^\s/u.test(ln) && !ln.trimStart().startsWith('#')) {
      break
    }
    if (lineRe.test(ln)) {
      const m = YAML_SCALAR_VALUE_RE.exec(ln)
      const curVal = m?.[3]
      if (
        !allowDowngrade &&
        curVal &&
        isVersionAheadOrAtFloor(curVal, version)
      ) {
        continue
      }
      const res = rewriteScalarVersionLine(ln, version)
      if (res.changed) {
        next[i] = res.line
        changed = true
      }
    }
  }
  return changed ? next.join('\n') : content
}

export function findAheadCanonicalPin(
  yamlText: string,
  pkg: string,
  targetVersion: string,
): string | undefined {
  const catalog = parseCatalogBlock(yamlText, { blockKey: 'catalog' })
  if (
    catalog[pkg] !== undefined &&
    isVersionAheadOrAtFloor(catalog[pkg]!, targetVersion)
  ) {
    return catalog[pkg]
  }
  const optional = parseCatalogBlock(yamlText, { blockKey: 'catalogOptional' })
  if (
    optional[pkg] !== undefined &&
    isVersionAheadOrAtFloor(optional[pkg]!, targetVersion)
  ) {
    return optional[pkg]
  }
  return undefined
}

export function updateCanonicalWorkspaceYaml(
  yamlText: string,
  release: ResolvedDepRelease,
  options?: { readonly allowDowngrade?: boolean | undefined },
): string {
  const allowDowngrade = options?.allowDowngrade === true
  const catalog = parseCatalogBlock(yamlText, { blockKey: 'catalog' })
  const optional = parseCatalogBlock(yamlText, { blockKey: 'catalogOptional' })
  const family = new Set<string>([release.pkg, ...release.nativeOptionalDeps])
  let next = yamlText
  let inCanonical = false
  if (catalog[release.pkg] !== undefined) {
    if (
      !allowDowngrade &&
      isVersionAheadOrAtFloor(catalog[release.pkg]!, release.version)
    ) {
      return yamlText
    }
    if (catalog[release.pkg] !== release.version) {
      next = spliceNamedBlockEntry(
        next,
        'catalog',
        release.pkg,
        release.version,
      )
    }
    inCanonical = true
  } else if (optional[release.pkg] !== undefined) {
    if (
      !allowDowngrade &&
      isVersionAheadOrAtFloor(optional[release.pkg]!, release.version)
    ) {
      return yamlText
    }
    if (optional[release.pkg] !== release.version) {
      next = spliceNamedBlockEntry(
        next,
        'catalogOptional',
        release.pkg,
        release.version,
      )
    }
    inCanonical = true
  }

  return syncCanonicalSoakBlock(next, family, release, { inCanonical })
}

export function findAheadRepoWorkspacePin(
  yamlText: string,
  pkg: string,
  targetVersion: string,
): string | undefined {
  const catalog = parseCatalogBlock(yamlText, { blockKey: 'catalog' })
  if (
    catalog[pkg] !== undefined &&
    isVersionAheadOrAtFloor(catalog[pkg]!, targetVersion)
  ) {
    return `catalog:${catalog[pkg]}`
  }
  const namedCatalogs = parseNamedCatalogs(yamlText)
  for (const [catalogName, entries] of Object.entries(namedCatalogs)) {
    const cur = entries[pkg]
    if (cur !== undefined && isVersionAheadOrAtFloor(cur, targetVersion)) {
      return `catalogs.${catalogName}:${cur}`
    }
  }
  const overrides = parseCatalogBlock(yamlText, { blockKey: 'overrides' })
  if (
    overrides[pkg] !== undefined &&
    EXACT_VERSION_RE.test(overrides[pkg]!) &&
    isVersionAheadOrAtFloor(overrides[pkg]!, targetVersion)
  ) {
    return `overrides:${overrides[pkg]}`
  }
  return undefined
}

function spliceRepoBlockIfNotAhead(
  yamlText: string,
  blockKey: 'catalog' | 'overrides',
  currentVal: string | undefined,
  release: ResolvedDepRelease,
  allowDowngrade: boolean,
): { readonly yaml: string; readonly touched: boolean } {
  if (currentVal === undefined) {
    return { yaml: yamlText, touched: false }
  }
  if (!allowDowngrade && isVersionAheadOrAtFloor(currentVal, release.version)) {
    return { yaml: yamlText, touched: false }
  }
  const yaml =
    currentVal === release.version
      ? yamlText
      : spliceNamedBlockEntry(yamlText, blockKey, release.pkg, release.version)
  return { yaml, touched: true }
}

function syncRepoSoakIfAffected(
  yamlText: string,
  release: ResolvedDepRelease,
  affected: boolean,
): string {
  if (!affected) {
    return yamlText
  }
  let next = yamlText
  let hasSoakBlock = /^minimumReleaseAgeExclude:/mu.test(next)
  const hasMinReleaseAge = /^minimumReleaseAge:\s*\d+/mu.test(next)
  if (!hasSoakBlock && hasMinReleaseAge && release.needsSoakExclude) {
    next = next.replace(
      /^(minimumReleaseAge:\s*[^\n]+)$/mu,
      '$1\nminimumReleaseAgeExclude:',
    )
    hasSoakBlock = true
  }
  if (!hasSoakBlock) {
    return next
  }
  const family = new Set<string>([release.pkg, ...release.nativeOptionalDeps])
  return syncRepoSoakBlock(next, family, release)
}

export function updateRepoWorkspaceYaml(
  yamlText: string,
  release: ResolvedDepRelease,
  options?: {
    readonly forceSoakBlock?: boolean | undefined
    readonly allowDowngrade?: boolean | undefined
    readonly hasAheadPin?: boolean | undefined
  },
): string {
  const allowDowngrade = options?.allowDowngrade === true
  const hasAheadPin =
    !allowDowngrade &&
    (options?.hasAheadPin === true ||
      findAheadRepoWorkspacePin(yamlText, release.pkg, release.version) !==
        undefined)
  const catalog = parseCatalogBlock(yamlText, { blockKey: 'catalog' })
  const namedCatalogs = parseNamedCatalogs(yamlText)
  const overrides = parseCatalogBlock(yamlText, { blockKey: 'overrides' })

  const catRes = spliceRepoBlockIfNotAhead(
    yamlText,
    'catalog',
    catalog[release.pkg],
    release,
    allowDowngrade,
  )
  let next = catRes.yaml
  let touched = catRes.touched

  const matchingNamed = Object.values(namedCatalogs)
    .map(entries => entries[release.pkg])
    .filter((v): v is string => v !== undefined)
  if (
    matchingNamed.some(
      cur => allowDowngrade || !isVersionAheadOrAtFloor(cur, release.version),
    )
  ) {
    next = spliceNamedCatalogsEntry(next, release.pkg, release.version, {
      allowDowngrade,
    })
    touched = true
  }

  const overrideCur = overrides[release.pkg]
  if (overrideCur !== undefined && EXACT_VERSION_RE.test(overrideCur)) {
    const ovRes = spliceRepoBlockIfNotAhead(
      next,
      'overrides',
      overrideCur,
      release,
      allowDowngrade,
    )
    next = ovRes.yaml
    touched = touched || ovRes.touched
  }

  const peerOverrideUpdated = updateWorkspacePeerOverrides(
    next,
    release.pkg,
    release.version,
  )
  if (peerOverrideUpdated !== next) {
    next = peerOverrideUpdated
    touched = true
  }

  const peerUpdated = updateWorkspacePeerAllowedVersions(
    next,
    release.pkg,
    release.version,
  )
  if (peerUpdated !== next) {
    next = peerUpdated
    touched = true
  }

  return syncRepoSoakIfAffected(
    next,
    release,
    !hasAheadPin && (touched || options?.forceSoakBlock === true),
  )
}
