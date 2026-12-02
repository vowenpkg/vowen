/**
 * @file Sibling Vowen-adopted repository discovery helpers for
 *   `scripts/vowen/adopted.mts`.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import {
  parseCatalogBlock,
  parseNamedCatalogs,
} from '../../.vowen/scripts/lib/workspace-yaml.mts'
import { REPO_ROOT } from '../../.vowen/scripts/paths.mts'
import { collectPatchedPackages } from './pin-policy.mts'
import { resolveWorkspacePackageJsonPaths } from './workspace-packages.mts'

const ADOPTION_MARKER_PATHS = [
  '.vowen',
  'vowen.config.json',
  '.config/vowen.json',
  '.vowen.json',
  '.config/vowen-snippets.lock.json',
] as const

const DEP_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
] as const

const EXACT_VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u

export interface AdoptedRepoInfo {
  readonly name: string
  readonly dir: string
  readonly markers: readonly string[]
  readonly hasPackageJson: boolean
  readonly hasWorkspaceYaml: boolean
  readonly workspacePackages: readonly string[]
  readonly catalogPins: Readonly<Record<string, string>>
  readonly overridePins: Readonly<Record<string, string>>
  readonly directPins: Readonly<Record<string, string>>
  readonly workspacePackagePins: Readonly<
    Record<string, Readonly<Record<string, string>>>
  >
  readonly patchedPackages: Readonly<Record<string, readonly string[]>>
}

function readJsonSafe(filePath: string): Record<string, unknown> | undefined {
  if (!existsSync(filePath)) {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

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

function collectDirectPins(
  pkgJson: Readonly<Record<string, unknown>> | undefined,
): Record<string, string> {
  const pins: Record<string, string> = {}
  if (!pkgJson) {
    return pins
  }
  for (const field of DEP_FIELDS) {
    const block = pkgJson[field]
    if (!block || typeof block !== 'object' || Array.isArray(block)) {
      continue
    }
    for (const [dep, raw] of Object.entries(block as Record<string, unknown>)) {
      if (typeof raw === 'string' && !isProtocolSpec(raw)) {
        pins[dep] = raw
      }
    }
  }
  return pins
}

function detectVowenMarkers(
  repoDir: string,
  pkgJson: Readonly<Record<string, unknown>> | undefined,
): string[] {
  const markers: string[] = []
  for (const rel of ADOPTION_MARKER_PATHS) {
    if (existsSync(path.join(repoDir, rel))) {
      markers.push(rel)
    }
  }
  if (pkgJson) {
    for (const field of DEP_FIELDS) {
      const block = pkgJson[field]
      if (
        block &&
        typeof block === 'object' &&
        !Array.isArray(block) &&
        Object.keys(block as Record<string, unknown>).some(key =>
          key.startsWith('@vowen/'),
        )
      ) {
        markers.push(`package.json:${field}:@vowen/*`)
        break
      }
    }
  }
  return markers
}

function isPlainOverridePackageKey(key: string): boolean {
  if (!key || key.includes('>') || key.includes(':')) {
    return false
  }
  // Scoped package names start with '@', but any '@' after index 0 is a versioned selector.
  return !key.slice(1).includes('@')
}

function collectExactOverridePins(wsText: string): Record<string, string> {
  const pins: Record<string, string> = {}
  const rawOverrides = parseCatalogBlock(wsText, { blockKey: 'overrides' })
  for (const [key, value] of Object.entries(rawOverrides)) {
    if (
      isPlainOverridePackageKey(key) &&
      !isProtocolSpec(value) &&
      EXACT_VERSION_RE.test(value)
    ) {
      pins[key] = value
    }
  }
  return pins
}

function readRepoWorkspaceInfo(
  dir: string,
  wsPath: string,
): {
  readonly hasWorkspaceYaml: boolean
  readonly wsText?: string | undefined
  readonly workspacePackages: string[]
  readonly catalogPins: Record<string, string>
  readonly overridePins: Record<string, string>
  readonly workspacePackagePins: Record<string, Record<string, string>>
} {
  const catalogPins: Record<string, string> = {}
  const overridePins: Record<string, string> = {}
  const workspacePackagePins: Record<string, Record<string, string>> = {}
  if (!existsSync(wsPath)) {
    return {
      hasWorkspaceYaml: false,
      workspacePackages: [],
      catalogPins,
      overridePins,
      workspacePackagePins,
    }
  }
  const wsText = readFileSync(wsPath, 'utf8')
  for (const namedPins of Object.values(parseNamedCatalogs(wsText))) {
    Object.assign(catalogPins, namedPins)
  }
  Object.assign(catalogPins, parseCatalogBlock(wsText))
  Object.assign(overridePins, collectExactOverridePins(wsText))
  const workspacePackages = resolveWorkspacePackageJsonPaths(dir, wsText)
  for (const relPkgPath of workspacePackages) {
    const memberPins = collectDirectPins(
      readJsonSafe(path.join(dir, relPkgPath)),
    )
    if (Object.keys(memberPins).length > 0) {
      workspacePackagePins[relPkgPath] = memberPins
    }
  }
  return {
    hasWorkspaceYaml: true,
    wsText,
    workspacePackages,
    catalogPins,
    overridePins,
    workspacePackagePins,
  }
}

export function discoverAdoptedRepos(options?: {
  readonly baseDir?: string | undefined
  readonly excludeDir?: string | undefined
}): AdoptedRepoInfo[] {
  const excludeResolved = path.resolve(options?.excludeDir ?? REPO_ROOT)
  const baseDir = path.resolve(
    options?.baseDir ?? path.dirname(excludeResolved),
  )
  if (!existsSync(baseDir)) {
    return []
  }

  let entries
  try {
    entries = readdirSync(baseDir, { withFileTypes: true })
  } catch {
    return []
  }

  const repos: AdoptedRepoInfo[] = []
  for (const entry of entries.toSorted((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (
      !entry.isDirectory() ||
      entry.name.startsWith('.') ||
      entry.name === 'node_modules'
    ) {
      continue
    }
    const dir = path.join(baseDir, entry.name)
    if (path.resolve(dir) === excludeResolved) {
      continue
    }
    const pkgJson = readJsonSafe(path.join(dir, 'package.json'))
    const markers = detectVowenMarkers(dir, pkgJson)
    if (markers.length === 0) {
      continue
    }
    const { wsText, ...wsFields } = readRepoWorkspaceInfo(
      dir,
      path.join(dir, 'pnpm-workspace.yaml'),
    )
    repos.push({
      name: entry.name,
      dir,
      markers,
      hasPackageJson: pkgJson !== undefined,
      ...wsFields,
      directPins: collectDirectPins(pkgJson),
      patchedPackages: collectPatchedPackages(wsText, pkgJson),
    })
  }
  return repos
}
