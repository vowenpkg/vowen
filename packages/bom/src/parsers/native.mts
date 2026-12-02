/**
 * @file Zero-dependency native & multi-ecosystem lockfile/manifest parsers
 *   (Cargo, Go, PyPI, Maven, Gradle, RubyGems, Composer, NuGet, Swift, Hex,
 *   CocoaPods) emitting `@vowen/purl`-backed components.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { PackageURL, PURL_TYPE } from '../../../purl/index.mts'
import type {
  BomComponent,
  BomDependency,
  BomHash,
  ParsedEcosystemResult,
} from '../types.mts'

function makeComponent(
  purl: PackageURL,
  opts: {
    type?: 'application' | 'library'
    sha256?: string
  } = {},
): BomComponent {
  const purlStr = purl.toString()
  const hashes: readonly BomHash[] | undefined = opts.sha256
    ? [{ alg: 'SHA-256', content: opts.sha256 }]
    : undefined
  return {
    type: opts.type ?? 'library',
    'bom-ref': purlStr,
    ...(purl.namespace !== undefined ? { group: purl.namespace } : {}),
    name: purl.name,
    ...(purl.version !== undefined ? { version: purl.version } : {}),
    purl: purlStr,
    scope: 'required',
    ...(hashes ? { hashes } : {}),
  }
}

interface CargoEntry {
  name?: string
  version?: string
  checksum?: string
  deps: string[]
}

function scanCargoLockEntries(text: string): CargoEntry[] {
  const entries: CargoEntry[] = []
  let cur: CargoEntry | undefined
  let inDeps = false
  for (const rawLine of text.split(/\r?\n/u)) {
    const trimmed = rawLine.trim()
    if (trimmed === '[[package]]') {
      if (cur) {
        entries.push(cur)
      }
      cur = { deps: [] }
      inDeps = false
      continue
    }
    if (!cur) {
      continue
    }
    if (inDeps) {
      if (trimmed.startsWith(']')) {
        inDeps = false
      } else {
        const m = /^"([^"\s]+)/u.exec(trimmed)
        if (m?.[1]) {
          cur.deps.push(m[1])
        }
      }
      continue
    }
    const kv = /^(name|version|checksum)\s*=\s*"([^"]*)"/u.exec(trimmed)
    if (kv?.[1] && kv[2] !== undefined) {
      cur[kv[1] as 'name' | 'version' | 'checksum'] = kv[2]
    } else if (trimmed.startsWith('dependencies = [')) {
      inDeps = !trimmed.endsWith(']')
    }
  }
  if (cur) {
    entries.push(cur)
  }
  return entries
}

export function parseCargoLock(dir: string): ParsedEcosystemResult | undefined {
  const lockPath = path.join(dir, 'Cargo.lock')
  if (!existsSync(lockPath)) {
    return undefined
  }
  const components: BomComponent[] = []
  const byName = new Map<string, string>()
  const rawDeps = new Map<string, string[]>()

  for (const entry of scanCargoLockEntries(readFileSync(lockPath, 'utf8'))) {
    if (!entry.name || !entry.version) {
      continue
    }
    const comp = makeComponent(
      PackageURL.fromCargo(entry.name, entry.version),
      {
        sha256: entry.checksum,
      },
    )
    components.push(comp)
    if (!byName.has(entry.name)) {
      byName.set(entry.name, comp['bom-ref'])
    }
    if (entry.deps.length > 0) {
      rawDeps.set(comp['bom-ref'], entry.deps)
    }
  }

  const dependencies: BomDependency[] = []
  for (const [ref, depNames] of rawDeps.entries()) {
    const targets = depNames
      .map(n => byName.get(n))
      .filter((t): t is string => t !== undefined)
    if (targets.length > 0) {
      dependencies.push({ ref, dependsOn: targets })
    }
  }
  return {
    ecosystem: 'cargo',
    inputKind: 'lockfile',
    sourceFile: 'Cargo.lock',
    components,
    dependencies,
  }
}

export function parseGoMod(dir: string): ParsedEcosystemResult | undefined {
  const modPath = path.join(dir, 'go.mod')
  if (!existsSync(modPath)) {
    return undefined
  }
  const text = readFileSync(modPath, 'utf8')
  const components: BomComponent[] = []
  let rootComponent: BomComponent | undefined
  let inRequire = false

  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.replace(/\/\/.*$/u, '').trim()
    if (!line) {
      continue
    }
    if (line.startsWith('module ')) {
      const modName = line.slice(7).trim()
      if (modName) {
        rootComponent = makeComponent(PackageURL.fromGolang(modName), {
          type: 'application',
        })
      }
      continue
    }
    if (line === 'require (') {
      inRequire = true
      continue
    }
    if (inRequire && line === ')') {
      inRequire = false
      continue
    }
    const reqLine = line.startsWith('require ')
      ? line.slice(8).trim()
      : inRequire
        ? line
        : ''
    if (reqLine) {
      const parts = reqLine.split(/\s+/u)
      if (parts[0] && parts[1]) {
        components.push(
          makeComponent(PackageURL.fromGolang(parts[0], parts[1])),
        )
      }
    }
  }

  return {
    ecosystem: 'go',
    inputKind: 'manifest',
    sourceFile: 'go.mod',
    rootComponent,
    components,
    dependencies: rootComponent
      ? [
          {
            ref: rootComponent['bom-ref'],
            dependsOn: components.map(c => c['bom-ref']),
          },
        ]
      : [],
  }
}

function parsePythonTomlLock(
  lockPath: string,
  lockName: 'uv.lock' | 'poetry.lock',
): ParsedEcosystemResult {
  const components: BomComponent[] = []
  let name: string | undefined
  let version: string | undefined
  const flush = (): void => {
    if (name && version) {
      components.push(makeComponent(PackageURL.fromPypi(name, version)))
    }
    name = undefined
    version = undefined
  }
  for (const rawLine of readFileSync(lockPath, 'utf8').split(/\r?\n/u)) {
    const trimmed = rawLine.trim()
    if (trimmed === '[[package]]') {
      flush()
      continue
    }
    const kv = /^(name|version)\s*=\s*"([^"]+)"/u.exec(trimmed)
    if (kv?.[1] === 'name') {
      name = kv[2]
    } else if (kv?.[1] === 'version') {
      version = kv[2]
    }
  }
  flush()
  return {
    ecosystem: 'pypi',
    inputKind: 'lockfile',
    sourceFile: lockName,
    components,
    dependencies: [],
  }
}

export function parsePythonInputs(
  dir: string,
): ParsedEcosystemResult | undefined {
  for (const lockName of ['uv.lock', 'poetry.lock'] as const) {
    const lockPath = path.join(dir, lockName)
    if (existsSync(lockPath)) {
      return parsePythonTomlLock(lockPath, lockName)
    }
  }

  const reqPath = path.join(dir, 'requirements.txt')
  if (!existsSync(reqPath)) {
    return undefined
  }
  const components: BomComponent[] = []
  for (const rawLine of readFileSync(reqPath, 'utf8').split(/\r?\n/u)) {
    const line = rawLine.replace(/#.*$/u, '').trim()
    if (!line || line.startsWith('-')) {
      continue
    }
    const m = /^([A-Za-z0-9._-]+)(?:\[[^\]]*\])?\s*==\s*([^\s;]+)/u.exec(line)
    if (m?.[1] && m[2]) {
      components.push(makeComponent(PackageURL.fromPypi(m[1], m[2])))
    }
  }
  return {
    ecosystem: 'pypi',
    inputKind: 'manifest',
    sourceFile: 'requirements.txt',
    components,
    dependencies: [],
  }
}

export function parseMavenPom(dir: string): ParsedEcosystemResult | undefined {
  const pomPath = path.join(dir, 'pom.xml')
  if (!existsSync(pomPath)) {
    return undefined
  }
  const xml = readFileSync(pomPath, 'utf8')
  const components: BomComponent[] = []
  const depBlockRe = /<dependency>([\s\S]*?)<\/dependency>/gu
  for (const match of xml.matchAll(depBlockRe)) {
    const body = match[1] ?? ''
    const groupId = /<groupId>([^<]+)<\/groupId>/u.exec(body)?.[1]?.trim()
    const artifactId = /<artifactId>([^<]+)<\/artifactId>/u
      .exec(body)?.[1]
      ?.trim()
    const version = /<version>([^<]+)<\/version>/u.exec(body)?.[1]?.trim()
    if (groupId && artifactId) {
      const resolvedVer =
        version && !version.startsWith('${') ? version : undefined
      components.push(
        makeComponent(PackageURL.fromMaven(groupId, artifactId, resolvedVer)),
      )
    }
  }
  return {
    ecosystem: 'maven',
    inputKind: 'manifest',
    sourceFile: 'pom.xml',
    components,
    dependencies: [],
  }
}

export function parseGradleLock(
  dir: string,
): ParsedEcosystemResult | undefined {
  const lockPath = path.join(dir, 'gradle.lockfile')
  if (!existsSync(lockPath)) {
    return undefined
  }
  const components: BomComponent[] = []
  for (const rawLine of readFileSync(lockPath, 'utf8').split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith('empty=')) {
      continue
    }
    const coord = line.split('=')[0] ?? ''
    const [groupId, artifactId, version] = coord.split(':')
    if (groupId && artifactId && version) {
      components.push(
        makeComponent(PackageURL.fromMaven(groupId, artifactId, version)),
      )
    }
  }
  return {
    ecosystem: 'gradle',
    inputKind: 'lockfile',
    sourceFile: 'gradle.lockfile',
    components,
    dependencies: [],
  }
}

export function parseGemfileLock(
  dir: string,
): ParsedEcosystemResult | undefined {
  const lockPath = path.join(dir, 'Gemfile.lock')
  if (!existsSync(lockPath)) {
    return undefined
  }
  const components: BomComponent[] = []
  let inSpecs = false
  for (const rawLine of readFileSync(lockPath, 'utf8').split(/\r?\n/u)) {
    if (rawLine === '  specs:') {
      inSpecs = true
      continue
    }
    if (inSpecs && !rawLine.startsWith('    ')) {
      inSpecs = false
      continue
    }
    if (inSpecs) {
      const m = /^ {4}([A-Za-z0-9._-]+)\s+\(([^)]+)\)/u.exec(rawLine)
      if (m?.[1] && m[2]) {
        components.push(makeComponent(PackageURL.fromGem(m[1], m[2])))
      }
    }
  }
  return {
    ecosystem: 'rubygems',
    inputKind: 'lockfile',
    sourceFile: 'Gemfile.lock',
    components,
    dependencies: [],
  }
}

export function parseComposerLock(
  dir: string,
  includeDev: boolean,
): ParsedEcosystemResult | undefined {
  const lockPath = path.join(dir, 'composer.lock')
  if (!existsSync(lockPath)) {
    return undefined
  }
  const parsed = JSON.parse(readFileSync(lockPath, 'utf8')) as {
    packages?: Array<{ name?: string; version?: string }>
    'packages-dev'?: Array<{ name?: string; version?: string }>
  }
  const all = [
    ...(parsed.packages ?? []),
    ...(includeDev ? (parsed['packages-dev'] ?? []) : []),
  ]
  const components: BomComponent[] = []
  for (const pkg of all) {
    if (typeof pkg.name !== 'string' || !pkg.name.includes('/')) {
      continue
    }
    const [vendor, name] = pkg.name.split('/')
    if (vendor && name) {
      components.push(
        makeComponent(PackageURL.fromComposer(vendor, name, pkg.version)),
      )
    }
  }
  return {
    ecosystem: 'composer',
    inputKind: 'lockfile',
    sourceFile: 'composer.lock',
    components,
    dependencies: [],
  }
}

export function parseNugetLock(dir: string): ParsedEcosystemResult | undefined {
  const lockPath = path.join(dir, 'packages.lock.json')
  if (!existsSync(lockPath)) {
    return undefined
  }
  const parsed = JSON.parse(readFileSync(lockPath, 'utf8')) as {
    dependencies?: Record<
      string,
      Record<string, { resolved?: string; contentHash?: string }>
    >
  }
  const components: BomComponent[] = []
  const seen = new Set<string>()
  for (const tfmDeps of Object.values(parsed.dependencies ?? {})) {
    for (const [name, info] of Object.entries(tfmDeps)) {
      if (!info.resolved) {
        continue
      }
      const comp = makeComponent(PackageURL.fromNuget(name, info.resolved))
      if (!seen.has(comp['bom-ref'])) {
        seen.add(comp['bom-ref'])
        components.push(comp)
      }
    }
  }
  return {
    ecosystem: 'nuget',
    inputKind: 'lockfile',
    sourceFile: 'packages.lock.json',
    components,
    dependencies: [],
  }
}

export function parseSwiftResolved(
  dir: string,
): ParsedEcosystemResult | undefined {
  const lockPath = path.join(dir, 'Package.resolved')
  if (!existsSync(lockPath)) {
    return undefined
  }
  const parsed = JSON.parse(readFileSync(lockPath, 'utf8')) as {
    pins?: Array<{
      identity?: string
      location?: string
      state?: { version?: string; revision?: string }
    }>
  }
  const components: BomComponent[] = []
  for (const pin of parsed.pins ?? []) {
    const loc = (pin.location ?? '')
      .replace(/^https?:\/\//u, '')
      .replace(/\.git$/u, '')
    const lastSlash = loc.lastIndexOf('/')
    const namespace = lastSlash > 0 ? loc.slice(0, lastSlash) : 'swift'
    const name =
      pin.identity || (lastSlash > 0 ? loc.slice(lastSlash + 1) : loc)
    const version = pin.state?.version ?? pin.state?.revision
    if (name) {
      components.push(
        makeComponent(
          new PackageURL(PURL_TYPE.SWIFT, namespace, name, version),
        ),
      )
    }
  }
  return {
    ecosystem: 'swift',
    inputKind: 'lockfile',
    sourceFile: 'Package.resolved',
    components,
    dependencies: [],
  }
}

export function parseMixLock(dir: string): ParsedEcosystemResult | undefined {
  const lockPath = path.join(dir, 'mix.lock')
  if (!existsSync(lockPath)) {
    return undefined
  }
  const components: BomComponent[] = []
  const hexRe = /"([a-z0-9_]+)":\s*\{:hex,\s*:[a-z0-9_]+,\s*"([^"]+)"/gu
  for (const m of readFileSync(lockPath, 'utf8').matchAll(hexRe)) {
    if (m[1] && m[2]) {
      components.push(
        makeComponent(new PackageURL(PURL_TYPE.HEX, undefined, m[1], m[2])),
      )
    }
  }
  return {
    ecosystem: 'hex',
    inputKind: 'lockfile',
    sourceFile: 'mix.lock',
    components,
    dependencies: [],
  }
}

export function parsePodfileLock(
  dir: string,
): ParsedEcosystemResult | undefined {
  const lockPath = path.join(dir, 'Podfile.lock')
  if (!existsSync(lockPath)) {
    return undefined
  }
  const components: BomComponent[] = []
  let inPods = false
  for (const rawLine of readFileSync(lockPath, 'utf8').split(/\r?\n/u)) {
    if (rawLine === 'PODS:') {
      inPods = true
      continue
    }
    if (inPods && !rawLine.startsWith(' ')) {
      inPods = false
      continue
    }
    if (inPods) {
      const m = /^ {2}-\s+([A-Za-z0-9._/-]+)\s+\(([^)]+)\)/u.exec(rawLine)
      if (m?.[1] && m[2]) {
        const podName = m[1].split('/')[0]!
        components.push(
          makeComponent(
            new PackageURL(PURL_TYPE.COCOAPODS, undefined, podName, m[2]),
          ),
        )
      }
    }
  }
  return {
    ecosystem: 'cocoapods',
    inputKind: 'lockfile',
    sourceFile: 'Podfile.lock',
    components,
    dependencies: [],
  }
}
