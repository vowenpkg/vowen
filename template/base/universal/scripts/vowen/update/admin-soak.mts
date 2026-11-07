import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { httpJson } from '@fleet/lib-stable/http-request'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { gt } from '@fleet/lib-stable/versions/compare'
import { coerceVersion } from '@fleet/lib-stable/versions/parse'
import { satisfiesVersion } from '@fleet/lib-stable/versions/range'

import { NPM_REGISTRY_URL } from '../constants/npm-registry.mts'
import { SOAK_DAYS } from '../constants/soak.mts'
import { PNPM_WORKSPACE_YAML } from '../paths.mts'
import { sharedTemplateBaseConfigKeelPnpmWorkspaceKeelYamlPath } from '../paths/util.mts'
import {
  parseCatalogBlock,
  spliceCatalogEntry,
} from '../lib/workspace-yaml.mts'
import { fetchPackagePublishDate } from '../registry-publish-date.mts'
import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'

const ADMIN_UNSCOPED_BINDING_SCOPES: Readonly<Record<string, string>> = {
  oxfmt: '@oxfmt',
  oxlint: '@oxlint',
  rolldown: '@rolldown',
  tsrs: '@tsrs',
}

export interface AdminDistTagPin {
  readonly version: string
  readonly published: string
}

export function selectAdminDistTagPin(
  value: unknown,
): AdminDistTagPin | undefined {
  if (!isPlainObject(value)) {
    return undefined
  }
  const metadata = value as Record<string, unknown>
  const distTags = metadata['dist-tags']
  const versions = metadata['versions']
  const time = metadata['time']
  if (
    !isPlainObject(distTags) ||
    !isPlainObject(versions) ||
    !isPlainObject(time)
  ) {
    return undefined
  }
  const version = distTags['latest']
  if (typeof version !== 'string' || !coerceVersion(version)) {
    return undefined
  }
  const published = time[version]
  const manifest = versions[version]
  const integrity =
    isPlainObject(manifest) && isPlainObject(manifest['dist'])
      ? manifest['dist']['integrity']
      : undefined
  return isValidAdminDistTag(version, published, integrity)
}

function isValidAdminDistTag(
  version: string,
  published: unknown,
  integrity: unknown,
): AdminDistTagPin | undefined {
  if (
    typeof published !== 'string' ||
    !Number.isFinite(Date.parse(published)) ||
    typeof integrity !== 'string' ||
    !/^sha(?:256|384|512)-[A-Za-z0-9+/]+=*$/.test(integrity)
  ) {
    return undefined
  }
  return { __proto__: null, version, published } as AdminDistTagPin
}

export async function advanceAdminTsrsPin(root: string): Promise<void> {
  const workspacePath = path.join(root, 'pnpm-workspace.yaml')
  const canonicalPath =
    sharedTemplateBaseConfigKeelPnpmWorkspaceKeelYamlPath(root)
  let yaml = readFileSync(workspacePath, 'utf8')
  const canonical = existsSync(canonicalPath)
    ? readFileSync(canonicalPath, 'utf8')
    : undefined
  const current = parseCatalogBlock(yaml)['tsrs']
  if (!current) {
    throw new Error(
      `Admin update could not find the tsrs catalog pin in ${workspacePath}.`,
    )
  }
  const metadata = await httpJson<unknown>(
    `${NPM_REGISTRY_URL}/${encodeURIComponent('tsrs')}`,
    { headers: { accept: 'application/json' }, timeout: 30_000 },
  )
  const latest = selectAdminDistTagPin(metadata)
  if (!latest) {
    throw new Error(
      'Admin update could not verify the tsrs latest dist-tag and publish date.',
    )
  }
  if (!coerceVersion(current) || !coerceVersion(latest.version)) {
    throw new Error(
      `Admin update found an invalid TSRS version: ${current} → ${latest.version}.`,
    )
  }
  if (!gt(latest.version, current)) {
    return
  }
  yaml = spliceCatalogEntry(yaml, 'tsrs', latest.version)
  if (canonical !== undefined) {
    writeThroughMirrorLock(
      canonicalPath,
      spliceCatalogEntry(canonical, 'tsrs', latest.version),
    )
  }
  writeThroughMirrorLock(workspacePath, yaml)
}

export async function recordAdminSoakExclusions(
  packages: readonly string[],
  root: string,
): Promise<number> {
  return await recordSoakExclusions(packages, root, { ignoreMissing: false })
}

export async function recordCategorySoakExclusions(
  packages: readonly string[],
  root: string,
): Promise<number> {
  return await recordSoakExclusions(packages, root, { ignoreMissing: true })
}

interface SoakExclusionOptions {
  readonly ignoreMissing?: boolean | undefined
}

async function recordSoakExclusions(
  packages: readonly string[],
  root: string,
  options?: SoakExclusionOptions | undefined,
): Promise<number> {
  const { ignoreMissing = false } = {
    __proto__: null,
    ...options,
  } as SoakExclusionOptions
  const workspacePath = path.join(root, 'pnpm-workspace.yaml')
  let yaml = readFileSync(workspacePath, 'utf8')
  const canonicalPath =
    sharedTemplateBaseConfigKeelPnpmWorkspaceKeelYamlPath(root)
  const hasCanonical = existsSync(canonicalPath)
  let canonical = hasCanonical ? readFileSync(canonicalPath, 'utf8') : ''
  const canonicalCatalog = hasCanonical ? parseCatalogBlock(canonical) : {}
  const catalog = parseCatalogBlock(yaml)
  const pins = resolveSoakPins(packages, yaml, catalog, workspacePath, {
    ignoreMissing,
  })

  if (pins.length === 0) {
    return 0
  }

  for (let i = 0, { length } = pins; i < length; i += 1) {
    const pin = pins[i]!
    const entries = await datedPackageEntries(pin.name, pin.version)
    const keelCanonical =
      hasCanonical &&
      (!ignoreMissing || canonicalCatalog[pin.name] !== undefined)
    const updated = applyDatedSoakEntries({
      entries,
      yaml,
      canonical,
      keelCanonical,
      skipCleared: true,
    })
    yaml = updated.yaml
    canonical = updated.canonical
  }
  const vitest = pins.find(pin => pin.name === 'vitest')
  if (vitest) {
    const keelCanonical =
      hasCanonical &&
      (!ignoreMissing || canonicalCatalog['vitest'] !== undefined)
    const peerEntries = await datedVitestPeerEntries(vitest.version)
    const updated = applyDatedSoakEntries({
      entries: peerEntries,
      yaml,
      canonical,
      keelCanonical,
      skipCleared: false,
    })
    yaml = updated.yaml
    canonical = updated.canonical
  }
  if (hasCanonical) {
    writeThroughMirrorLock(canonicalPath, canonical)
  }
  writeThroughMirrorLock(workspacePath, yaml)
  return 0
}

function resolveSoakPins(
  packages: readonly string[],
  yaml: string,
  catalog: Record<string, string>,
  workspacePath: string,
  config: SoakExclusionOptions,
): Array<{ name: string; version: string }> {
  const { ignoreMissing = false } = {
    __proto__: null,
    ...config,
  } as SoakExclusionOptions
  const pins: Array<{ name: string; version: string }> = []
  for (let i = 0, { length } = packages; i < length; i += 1) {
    const name = packages[i]!
    const version = catalog[name] ?? readSelectedPin(yaml, name)
    if (!version) {
      if (ignoreMissing) {
        continue
      }
      throw new Error(
        `Admin update could not resolve an exact pin for ${name} in ${workspacePath}.`,
      )
    }
    pins.push({ name, version })
  }
  return pins
}

function applyDatedSoakEntries(config: {
  readonly entries: readonly DatedEntry[]
  readonly yaml: string
  readonly canonical: string
  readonly keelCanonical: boolean
  readonly skipCleared: boolean
}): { canonical: string; yaml: string } {
  const {
    canonical: originalCanonical,
    yaml: originalYaml,
    ...options
  } = {
    __proto__: null,
    ...config,
  } as typeof config
  let canonical = originalCanonical
  let yaml = originalYaml
  const { entries, keelCanonical, skipCleared } = options
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const { entry, published } = entries[i]!
    const removable = addDays(published, SOAK_DAYS)
    if (skipCleared && Date.parse(`${removable}T00:00:00Z`) <= Date.now()) {
      continue
    }
    yaml = setDatedSoakEntry(yaml, entry, published, removable)
    if (keelCanonical) {
      canonical = setCanonicalDatedSoakEntry(canonical, entry, published)
    }
  }
  return { canonical, yaml }
}

interface DatedEntry {
  readonly entry: string
  readonly published: string
}

async function datedPackageEntries(
  name: string,
  version: string,
): Promise<DatedEntry[]> {
  const published = await fetchPackagePublishDate(name, version)
  if (!published) {
    throw new Error(
      `Admin update could not date ${name}@${version}. Where: npm registry. Saw no publish date; wanted a verified date. Fix: repair registry access and retry.`,
    )
  }
  const entries = [`${name}@${version}`]
  for (const binding of await fetchNativeBindingFamily(name, version)) {
    entries.push(`${binding}@${version}`)
  }
  const datedEntries: DatedEntry[] = []
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    const separator = entry.lastIndexOf('@')
    const packageName = entry.slice(0, separator)
    const packageVersion = entry.slice(separator + 1)
    const entryPublished =
      packageName === name
        ? published
        : await fetchPackagePublishDate(packageName, packageVersion)
    if (!entryPublished) {
      throw new Error(
        `Admin update could not date ${entry}. Where: npm registry. Saw no publish date; wanted a verified date. Fix: repair registry access and retry.`,
      )
    }
    datedEntries.push({
      __proto__: null,
      entry,
      published: entryPublished,
    } as DatedEntry)
  }
  return datedEntries
}

async function datedVitestPeerEntries(version: string): Promise<DatedEntry[]> {
  const metadata = await fetchPackageManifest('vitest', version)
  const peers = selectVitestPeerPins(metadata.dependencies, version)
  const datedEntries: DatedEntry[] = []
  for (const { name, version: peerVersion } of peers) {
    const published = await fetchPackagePublishDate(name, peerVersion)
    if (!published) {
      throw new Error(`Admin update could not date ${name}@${peerVersion}.`)
    }
    datedEntries.push({
      __proto__: null,
      entry: `${name}@${peerVersion}`,
      published,
    } as DatedEntry)
  }
  return datedEntries
}

export function setCanonicalDatedSoakEntry(
  yaml: string,
  entry: string,
  published: string,
): string {
  const lines = yaml.split(/\r?\n/u)
  const header = lines.findIndex(line =>
    /^minimumReleaseAgeExclude:\s*$/.test(line),
  )
  if (header < 0) {
    throw new Error(
      `minimumReleaseAgeExclude block is missing in canonical catalog`,
    )
  }
  const escaped = escapeRegExp(entry)
  const pin = new RegExp(`^\\s*['"]?${escaped}['"]?:\\s*\\S+\\s*$`)
  for (let index = header + 1; index < lines.length; index += 1) {
    if (/^[A-Za-z_][\w-]*:\s*/.test(lines[index]!)) {
      break
    }
    if (pin.test(lines[index]!)) {
      lines[index] = `  '${entry}': ${published}`
      return lines.join('\n')
    }
  }
  lines.splice(header + 1, 0, `  '${entry}': ${published}`)
  return lines.join('\n')
}

export async function fetchNativeBindingFamily(
  name: string,
  version: string,
): Promise<string[]> {
  const scope = name.startsWith('@')
    ? name.split('/')[0]
    : ADMIN_UNSCOPED_BINDING_SCOPES[name]
  if (!scope) {
    return []
  }
  const url = `${NPM_REGISTRY_URL}/${encodeURIComponent(name).replaceAll('%40', '@')}/${version}`
  const manifest = await httpJson<{
    optionalDependencies?: Record<string, string> | undefined
  }>(url, { headers: { accept: 'application/json' }, timeout: 15_000 })
  return selectNativeFamilyEntries(
    name,
    version,
    manifest?.optionalDependencies ?? {},
  )
}

export function selectNativeFamilyEntries(
  name: string,
  version: string,
  dependencies: Readonly<Record<string, string>>,
): string[] {
  const scope = name.startsWith('@')
    ? name.split('/')[0]
    : ADMIN_UNSCOPED_BINDING_SCOPES[name]
  if (!scope && name !== 'typescript') {
    return []
  }
  const prefix =
    name === 'typescript'
      ? '@typescript/typescript-'
      : name === 'tsrs'
        ? `${scope}/`
        : `${scope}/binding-`
  return Object.entries(dependencies)
    .filter(([dependency, pinned]) =>
      isSelectedNativeDependency(name, dependency, pinned, prefix, version),
    )
    .map(([dependency]) => dependency)
    .toSorted()
}

function isSelectedNativeDependency(
  name: string,
  dependency: string,
  pinned: string,
  prefix: string,
  version: string,
): boolean {
  if (!dependency.startsWith(prefix) || pinned !== version) {
    return false
  }
  if (name === 'tsrs') {
    return isTsrsNativeDependency(dependency)
  }
  return true
}


function isTsrsNativeDependency(dependency: string): boolean {
  // Accept the seven published native targets; reject future packages until
  // their ABI is reviewed.
  return /^@tsrs\/(?:darwin-(?:arm64|x64)|linux-(?:arm64|x64)-(?:gnu|musl)|win32-x64)$/.test(
    dependency,
  )
}

export async function fetchPackageManifest(
  name: string,
  version: string,
): Promise<{ dependencies?: Record<string, string> | undefined }> {
  const url = `${NPM_REGISTRY_URL}/${encodeURIComponent(name).replaceAll('%40', '@')}/${version}`
  return await httpJson<{ dependencies?: Record<string, string> | undefined }>(
    url,
    { headers: { accept: 'application/json' }, timeout: 15_000 },
  )
}

export function selectVitestPeerPins(
  dependencies: Readonly<Record<string, string>> | undefined,
  version: string,
): Array<{ name: string; version: string }> {
  return Object.entries(dependencies ?? {})
    .filter(([name]) => name.startsWith('@vitest/'))
    .flatMap(([name, specifier]) => {
      if (!satisfiesVersion(version, specifier)) {
        throw new Error(
          `Vitest ${version} does not satisfy ${name} dependency ${specifier}.`,
        )
      }
      return { __proto__: null, name, version } as {
        name: string
        version: string
      }
    })
}

export function readSelectedPin(
  yaml: string,
  name: string,
): string | undefined {
  const escaped = escapeRegExp(name)
  return new RegExp(`- ['"]${escaped}@([^'"]+)['"]`).exec(yaml)?.[1]
}

export function setDatedSoakEntry(
  yaml: string,
  entry: string,
  published: string,
  removable: string,
): string {
  const lines = yaml.split(/\r?\n/u)
  const escaped = escapeRegExp(entry)
  const pinLine = new RegExp(`^\\s*-\\s*['"]${escaped}['"]\\s*(?:#.*)?$`)
  const header = lines.findIndex(line =>
    /^minimumReleaseAgeExclude:\s*$/.test(line),
  )
  if (header < 0) {
    throw new Error(
      `minimumReleaseAgeExclude block is missing in ${PNPM_WORKSPACE_YAML}`,
    )
  }
  for (let index = header + 1; index < lines.length; index += 1) {
    if (/^[A-Za-z_][\w-]*:\s*/.test(lines[index]!)) {
      break
    }
    if (pinLine.test(lines[index]!)) {
      lines[index] = `  - '${entry}'`
      if (lines[index - 1]?.startsWith('  # published:')) {
        lines[index - 1] =
          `  # published: ${published} | removable: ${removable}`
      } else {
        lines.splice(
          index,
          0,
          `  # published: ${published} | removable: ${removable}`,
        )
      }
      return lines.join('\n')
    }
  }
  lines.splice(
    header + 1,
    0,
    `  # published: ${published} | removable: ${removable}`,
    `  - '${entry}'`,
  )
  return lines.join('\n')
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function addDays(isoDate: string, days: number): string {
  return new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10)
}
