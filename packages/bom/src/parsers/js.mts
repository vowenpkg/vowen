/**
 * @file Zero-dependency JavaScript/TypeScript lockfile and manifest parsers
 *   (npm, pnpm, Yarn, Bun) emitting `@vowen/purl`-backed components and edges.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import {
  isResolvableVersion,
  PackageURL,
  parseNpmSpecifier,
} from '../../../purl/index.mts'
import type { BomComponent, BomHash, ParsedEcosystemResult } from '../types.mts'

export interface JsParseOptions {
  readonly includeDev: boolean
}

function parseIntegrityHash(raw: unknown): readonly BomHash[] | undefined {
  if (typeof raw !== 'string') {
    return undefined
  }
  const idx = raw.indexOf('-')
  if (idx === -1) {
    return undefined
  }
  const prefix = raw.slice(0, idx).toLowerCase()
  const digest = raw.slice(idx + 1)
  if (!digest) {
    return undefined
  }
  const hex = Buffer.from(digest, 'base64').toString('hex')
  if (prefix === 'sha512') {
    return [{ alg: 'SHA-512', content: hex }]
  }
  if (prefix === 'sha256') {
    return [{ alg: 'SHA-256', content: hex }]
  }
  if (prefix === 'sha1') {
    return [{ alg: 'SHA-1', content: hex }]
  }
  return undefined
}

function makeNpmComponent(
  fullName: string,
  version: string | undefined,
  opts: {
    type?: 'application' | 'library'
    dev?: boolean
    optional?: boolean
    integrity?: unknown
    license?: unknown
  } = {},
): BomComponent {
  const purl = PackageURL.fromNpm(fullName, version)
  const purlStr = purl.toString()
  const hashes = parseIntegrityHash(opts.integrity)
  const licenseId =
    typeof opts.license === 'string' && opts.license.trim()
      ? opts.license.trim()
      : undefined
  const scope: BomComponent['scope'] = opts.optional
    ? 'optional'
    : opts.dev
      ? 'excluded'
      : 'required'
  return {
    type: opts.type ?? 'library',
    'bom-ref': purlStr,
    ...(purl.namespace !== undefined ? { group: purl.namespace } : {}),
    name: purl.name,
    ...(purl.version !== undefined ? { version: purl.version } : {}),
    purl: purlStr,
    scope,
    ...(hashes ? { hashes } : {}),
    ...(licenseId ? { licenses: [{ license: { id: licenseId } }] } : {}),
  }
}

function readPackageJson(dir: string): Record<string, unknown> | undefined {
  const pkgPath = path.join(dir, 'package.json')
  if (!existsSync(pkgPath)) {
    return undefined
  }
  return JSON.parse(readFileSync(pkgPath, 'utf8')) as Record<string, unknown>
}

function rootComponentFromPackageJson(
  dir: string,
  pkg: Record<string, unknown> | undefined,
): BomComponent {
  const rawName =
    typeof pkg?.['name'] === 'string' && pkg['name'].trim()
      ? pkg['name'].trim()
      : path.basename(dir)
  const rawVersion =
    typeof pkg?.['version'] === 'string' && pkg['version'].trim()
      ? pkg['version'].trim()
      : undefined
  return makeNpmComponent(rawName, rawVersion, {
    type: 'application',
    license: pkg?.['license'],
  })
}

function pkgNameFromNodeModulesKey(key: string): string | undefined {
  const marker = 'node_modules/'
  const idx = key.lastIndexOf(marker)
  if (idx === -1) {
    return undefined
  }
  return key.slice(idx + marker.length) || undefined
}

function collectNpmLockPackages(
  packages: Record<string, Record<string, unknown>>,
  options: JsParseOptions,
): { components: BomComponent[]; byName: Map<string, string> } {
  const components: BomComponent[] = []
  const byName = new Map<string, string>()
  for (const [key, entry] of Object.entries(packages)) {
    if (key === '') {
      continue
    }
    const isDev = entry['dev'] === true
    if (isDev && !options.includeDev) {
      continue
    }
    const name =
      typeof entry['name'] === 'string'
        ? entry['name']
        : pkgNameFromNodeModulesKey(key)
    const version =
      typeof entry['version'] === 'string' ? entry['version'] : undefined
    if (!name || !version) {
      continue
    }
    const comp = makeNpmComponent(name, version, {
      dev: isDev,
      optional: entry['optional'] === true,
      integrity: entry['integrity'],
      license: entry['license'],
    })
    components.push(comp)
    if (!byName.has(name)) {
      byName.set(name, comp['bom-ref'])
    }
  }
  return { components, byName }
}

export function parseNpmLockfile(
  dir: string,
  options: JsParseOptions,
): ParsedEcosystemResult | undefined {
  const lockPath = path.join(dir, 'package-lock.json')
  if (!existsSync(lockPath)) {
    return undefined
  }
  const parsed = JSON.parse(readFileSync(lockPath, 'utf8')) as Record<
    string,
    unknown
  >
  const rootComponent = rootComponentFromPackageJson(dir, readPackageJson(dir))
  const packages = parsed['packages'] as
    | Record<string, Record<string, unknown>>
    | undefined
  if (!packages || typeof packages !== 'object') {
    return {
      ecosystem: 'npm',
      inputKind: 'lockfile',
      sourceFile: 'package-lock.json',
      rootComponent,
      components: [],
      dependencies: [],
    }
  }
  const { components, byName } = collectNpmLockPackages(packages, options)
  const rootEntry = packages['']
  const rootDepNames = [
    ...Object.keys(
      (rootEntry?.['dependencies'] as Record<string, unknown>) ?? {},
    ),
    ...(options.includeDev
      ? Object.keys(
          (rootEntry?.['devDependencies'] as Record<string, unknown>) ?? {},
        )
      : []),
  ]
  const rootTargets = rootDepNames
    .map(n => byName.get(n))
    .filter((ref): ref is string => ref !== undefined)
  return {
    ecosystem: 'npm',
    inputKind: 'lockfile',
    sourceFile: 'package-lock.json',
    rootComponent,
    components,
    dependencies: [{ ref: rootComponent['bom-ref'], dependsOn: rootTargets }],
  }
}

function parsePnpmPackageKey(
  rawKey: string,
): { name: string; version: string } | undefined {
  let key = rawKey.trim().replace(/^['"]|['"]$/gu, '')
  if (key.startsWith('/')) {
    key = key.slice(1)
  }
  const parenIdx = key.indexOf('(')
  if (parenIdx !== -1) {
    key = key.slice(0, parenIdx)
  }
  if (!key || key.startsWith('file:') || key.startsWith('link:')) {
    return undefined
  }
  const spec = parseNpmSpecifier(key)
  if (!spec.name || !spec.version) {
    return undefined
  }
  const fullName = spec.namespace ? `${spec.namespace}/${spec.name}` : spec.name
  return { name: fullName, version: spec.version }
}

interface PnpmEntry {
  name: string
  version: string
  integrity?: string
  dev: boolean
  optional: boolean
}

function scanPnpmPackageEntries(text: string): PnpmEntry[] {
  const entries: PnpmEntry[] = []
  let inPackages = false
  let current: PnpmEntry | undefined
  for (const rawLine of text.split(/\r?\n/u)) {
    if (/^[a-zA-Z0-9_-]+:/u.test(rawLine)) {
      if (current) {
        entries.push(current)
        current = undefined
      }
      inPackages = rawLine.startsWith('packages:')
      continue
    }
    if (!inPackages) {
      continue
    }
    const pkgHeader = /^ {2}([^:\s].*?):\s*$/u.exec(rawLine)
    if (pkgHeader?.[1]) {
      if (current) {
        entries.push(current)
      }
      const key = parsePnpmPackageKey(pkgHeader[1])
      current = key
        ? { name: key.name, version: key.version, dev: false, optional: false }
        : undefined
      continue
    }
    if (!current) {
      continue
    }
    const integrityMatch = /integrity:\s*['"]?([^\s'"]+)['"]?/u.exec(rawLine)
    if (integrityMatch?.[1]) {
      current.integrity = integrityMatch[1]
    }
    if (/^\s+dev:\s*true\b/u.test(rawLine)) {
      current.dev = true
    }
    if (/^\s+optional:\s*true\b/u.test(rawLine)) {
      current.optional = true
    }
  }
  if (current) {
    entries.push(current)
  }
  return entries
}

export function parsePnpmLockfile(
  dir: string,
  options: JsParseOptions,
): ParsedEcosystemResult | undefined {
  const lockPath = path.join(dir, 'pnpm-lock.yaml')
  if (!existsSync(lockPath)) {
    return undefined
  }
  const pkgJson = readPackageJson(dir)
  const rootComponent = rootComponentFromPackageJson(dir, pkgJson)
  const components: BomComponent[] = []
  const seen = new Set<string>()
  const byName = new Map<string, string>()

  for (const entry of scanPnpmPackageEntries(readFileSync(lockPath, 'utf8'))) {
    if (entry.dev && !options.includeDev) {
      continue
    }
    const comp = makeNpmComponent(entry.name, entry.version, {
      dev: entry.dev,
      optional: entry.optional,
      integrity: entry.integrity,
    })
    if (!seen.has(comp['bom-ref'])) {
      seen.add(comp['bom-ref'])
      components.push(comp)
      if (!byName.has(entry.name)) {
        byName.set(entry.name, comp['bom-ref'])
      }
    }
  }

  const rootDeps = Object.keys(
    (pkgJson?.['dependencies'] as Record<string, unknown>) ?? {},
  )
  const rootDevDeps = options.includeDev
    ? Object.keys(
        (pkgJson?.['devDependencies'] as Record<string, unknown>) ?? {},
      )
    : []
  const targets = [...new Set([...rootDeps, ...rootDevDeps])]
    .map(n => byName.get(n))
    .filter((ref): ref is string => ref !== undefined)

  return {
    ecosystem: 'pnpm',
    inputKind: 'lockfile',
    sourceFile: 'pnpm-lock.yaml',
    rootComponent,
    components,
    dependencies: [{ ref: rootComponent['bom-ref'], dependsOn: targets }],
  }
}

export function parseYarnLockfile(
  dir: string,
): ParsedEcosystemResult | undefined {
  const lockPath = path.join(dir, 'yarn.lock')
  if (!existsSync(lockPath)) {
    return undefined
  }
  const text = readFileSync(lockPath, 'utf8')
  const pkgJson = readPackageJson(dir)
  const rootComponent = rootComponentFromPackageJson(dir, pkgJson)
  const components: BomComponent[] = []
  const seen = new Set<string>()

  let currentName: string | undefined
  let currentVersion: string | undefined
  let currentIntegrity: string | undefined

  const flush = (): void => {
    if (currentName && currentVersion) {
      const comp = makeNpmComponent(currentName, currentVersion, {
        integrity: currentIntegrity,
      })
      if (!seen.has(comp['bom-ref'])) {
        seen.add(comp['bom-ref'])
        components.push(comp)
      }
    }
    currentName = undefined
    currentVersion = undefined
    currentIntegrity = undefined
  }

  for (const rawLine of text.split(/\r?\n/u)) {
    const trimmed = rawLine.trim()
    if (
      !trimmed ||
      trimmed.startsWith('#') ||
      trimmed.startsWith('__metadata:')
    ) {
      continue
    }
    if (!rawLine.startsWith(' ') && trimmed.endsWith(':')) {
      flush()
      const firstSpec = trimmed
        .slice(0, -1)
        .split(',')[0]!
        .trim()
        .replace(/^['"]|['"]$/gu, '')
      const cleaned = firstSpec.replace(/@npm:/u, '@')
      const spec = parseNpmSpecifier(cleaned)
      if (spec.name) {
        currentName = spec.namespace
          ? `${spec.namespace}/${spec.name}`
          : spec.name
      }
      continue
    }
    const verMatch = /^\s+version[:\s]+['"]?([^\s'"]+)['"]?/u.exec(rawLine)
    if (verMatch?.[1]) {
      currentVersion = verMatch[1]
    }
    const intMatch =
      /^\s+(?:integrity|checksum)[:\s]+['"]?([^\s'"]+)['"]?/u.exec(rawLine)
    if (intMatch?.[1]) {
      currentIntegrity = intMatch[1]
    }
  }
  flush()

  return {
    ecosystem: 'yarn',
    inputKind: 'lockfile',
    sourceFile: 'yarn.lock',
    rootComponent,
    components,
    dependencies: [
      {
        ref: rootComponent['bom-ref'],
        dependsOn: components.map(c => c['bom-ref']),
      },
    ],
  }
}

function stripJsonc(text: string): string {
  return text.replace(/^\s*\/\/.*$/gmu, '').replace(/,\s*([}\]])/gu, '$1')
}

export function parseBunLockfile(
  dir: string,
): ParsedEcosystemResult | undefined {
  const lockPath = path.join(dir, 'bun.lock')
  if (!existsSync(lockPath)) {
    return undefined
  }
  const parsed = JSON.parse(
    stripJsonc(readFileSync(lockPath, 'utf8')),
  ) as Record<string, unknown>
  const pkgJson = readPackageJson(dir)
  const rootComponent = rootComponentFromPackageJson(dir, pkgJson)
  const components: BomComponent[] = []
  const seen = new Set<string>()
  const packages = parsed['packages'] as Record<string, unknown[]> | undefined
  if (packages && typeof packages === 'object') {
    for (const tuple of Object.values(packages)) {
      if (!Array.isArray(tuple) || typeof tuple[0] !== 'string') {
        continue
      }
      const spec = parseNpmSpecifier(tuple[0])
      if (!spec.name || !spec.version) {
        continue
      }
      const fullName = spec.namespace
        ? `${spec.namespace}/${spec.name}`
        : spec.name
      const integrity = typeof tuple[3] === 'string' ? tuple[3] : undefined
      const comp = makeNpmComponent(fullName, spec.version, { integrity })
      if (!seen.has(comp['bom-ref'])) {
        seen.add(comp['bom-ref'])
        components.push(comp)
      }
    }
  }
  return {
    ecosystem: 'bun',
    inputKind: 'lockfile',
    sourceFile: 'bun.lock',
    rootComponent,
    components,
    dependencies: [
      {
        ref: rootComponent['bom-ref'],
        dependsOn: components.map(c => c['bom-ref']),
      },
    ],
  }
}

export function parsePackageJsonManifest(
  dir: string,
  options: JsParseOptions,
): ParsedEcosystemResult | undefined {
  const pkgJson = readPackageJson(dir)
  if (!pkgJson) {
    return undefined
  }
  const rootComponent = rootComponentFromPackageJson(dir, pkgJson)
  const components: BomComponent[] = []
  const addDeps = (
    bag: Record<string, unknown> | undefined,
    dev: boolean,
  ): void => {
    if (!bag || typeof bag !== 'object') {
      return
    }
    for (const [name, rawRange] of Object.entries(bag)) {
      if (typeof rawRange !== 'string') {
        continue
      }
      const cleaned = rawRange.replace(/^[\^~>=<\s]+/u, '').trim()
      const version = isResolvableVersion(cleaned) ? cleaned : undefined
      components.push(makeNpmComponent(name, version, { dev }))
    }
  }
  addDeps(pkgJson['dependencies'] as Record<string, unknown> | undefined, false)
  if (options.includeDev) {
    addDeps(
      pkgJson['devDependencies'] as Record<string, unknown> | undefined,
      true,
    )
  }
  return {
    ecosystem: 'npm',
    inputKind: 'manifest',
    sourceFile: 'package.json',
    rootComponent,
    components,
    dependencies: [
      {
        ref: rootComponent['bom-ref'],
        dependsOn: components.map(c => c['bom-ref']),
      },
    ],
  }
}
