/**
 * @file Project & workspace SBOM generator (`generateSbom`, `detectWorkspaces`,
 *   `getSbomCapabilities`) for `@vowen/bom`.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import { enrichBomComponents } from './api/goog/deps.mts'
import {
  BOM_TOOL_NAME,
  BOM_TOOL_VERSION,
  aggregateSboms,
  buildCycloneDxDocument,
  toSpdxDocument,
} from './formats.mts'
import {
  parseBunLockfile,
  parseNpmLockfile,
  parsePackageJsonManifest,
  parsePnpmLockfile,
  parseYarnLockfile,
} from './parsers/js.mts'
import {
  parseCargoLock,
  parseComposerLock,
  parseGemfileLock,
  parseGoMod,
  parseGradleLock,
  parseMavenPom,
  parseMixLock,
  parseNugetLock,
  parsePodfileLock,
  parsePythonInputs,
  parseSwiftResolved,
} from './parsers/native.mts'
import { SbomGenerationError } from './types.mts'
import type {
  BomComponent,
  BomDependency,
  CycloneDxDocument,
  CycloneDxSbomResult,
  Ecosystem,
  GenerateSbomOptions,
  ParsedEcosystemResult,
  SbomCapabilities,
  SbomDiagnostic,
  SbomResult,
  SpdxSbomResult,
} from './types.mts'

const ALL_ECOSYSTEMS: readonly Ecosystem[] = [
  'bun',
  'cargo',
  'cocoapods',
  'composer',
  'go',
  'gradle',
  'hex',
  'maven',
  'npm',
  'nuget',
  'pnpm',
  'pypi',
  'rubygems',
  'swift',
  'yarn',
]

export function getSbomCapabilities(): SbomCapabilities {
  return {
    tool: { name: BOM_TOOL_NAME, version: BOM_TOOL_VERSION },
    formats: ['cyclonedx', 'spdx'],
    cycloneDxSpecVersions: ['1.5', '1.6'],
    ecosystems: ALL_ECOSYSTEMS,
  }
}

function expandWorkspacePattern(rootDir: string, pattern: string): string[] {
  const cleaned = pattern
    .trim()
    .replace(/^['"]|['"]$/gu, '')
    .replace(/\/+$/u, '')
  if (!cleaned || cleaned.startsWith('!')) {
    return []
  }
  if (cleaned.endsWith('/*')) {
    const base = path.resolve(rootDir, cleaned.slice(0, -2))
    if (!existsSync(base)) {
      return []
    }
    return readdirSync(base, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => path.join(base, entry.name))
      .toSorted()
  }
  const exact = path.resolve(rootDir, cleaned)
  return existsSync(exact) && statSync(exact).isDirectory() ? [exact] : []
}

function collectPnpmWorkspacePatterns(rootDir: string): string[] {
  const pnpmWs = path.join(rootDir, 'pnpm-workspace.yaml')
  if (!existsSync(pnpmWs)) {
    return []
  }
  const patterns: string[] = []
  let inPackages = false
  for (const rawLine of readFileSync(pnpmWs, 'utf8').split(/\r?\n/u)) {
    if (/^[a-zA-Z0-9_-]+:/u.test(rawLine)) {
      inPackages = rawLine.startsWith('packages:')
      continue
    }
    const m = inPackages ? /^\s*-\s+(.+)$/u.exec(rawLine) : null
    if (m?.[1]) {
      patterns.push(m[1])
    }
  }
  return patterns
}

function collectPackageJsonWorkspacePatterns(rootDir: string): string[] {
  const pkgPath = path.join(rootDir, 'package.json')
  if (!existsSync(pkgPath)) {
    return []
  }
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      workspaces?: string[] | { packages?: string[] }
    }
    if (Array.isArray(pkg.workspaces)) {
      return pkg.workspaces
    }
    return Array.isArray(pkg.workspaces?.packages)
      ? pkg.workspaces.packages
      : []
  } catch {
    return []
  }
}

function collectCargoWorkspacePatterns(rootDir: string): string[] {
  const cargoPath = path.join(rootDir, 'Cargo.toml')
  if (!existsSync(cargoPath)) {
    return []
  }
  const wsMatch = /\[workspace\][\s\S]*?members\s*=\s*\[([\s\S]*?)\]/u.exec(
    readFileSync(cargoPath, 'utf8'),
  )
  if (!wsMatch?.[1]) {
    return []
  }
  const patterns: string[] = []
  for (const m of wsMatch[1].matchAll(/"([^"]+)"/gu)) {
    if (m[1]) {
      patterns.push(m[1])
    }
  }
  return patterns
}

export function detectWorkspaces(rootDir: string): {
  readonly isWorkspace: boolean
  readonly members: readonly string[]
} {
  const allPatterns = [
    ...collectPnpmWorkspacePatterns(rootDir),
    ...collectPackageJsonWorkspacePatterns(rootDir),
    ...collectCargoWorkspacePatterns(rootDir),
  ]
  const memberDirs = new Set<string>()
  for (const pattern of allPatterns) {
    for (const dir of expandWorkspacePattern(rootDir, pattern)) {
      memberDirs.add(dir)
    }
  }
  return {
    isWorkspace: allPatterns.length > 0,
    members: [...memberDirs].toSorted(),
  }
}

function checkAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new SbomGenerationError(
      'SBOM_ABORTED',
      'SBOM generation was aborted.',
    )
  }
}

function parseProjectDirectory(
  dir: string,
  options: {
    readonly includeDev: boolean
    readonly ecosystemFilter: ReadonlySet<Ecosystem> | undefined
  },
  diagnostics: SbomDiagnostic[],
): ParsedEcosystemResult[] {
  const allow = (eco: Ecosystem): boolean =>
    !options.ecosystemFilter || options.ecosystemFilter.has(eco)
  const results: ParsedEcosystemResult[] = []

  const runSafe = (
    eco: Ecosystem,
    fn: () => ParsedEcosystemResult | undefined,
  ): void => {
    if (!allow(eco)) {
      return
    }
    try {
      const hit = fn()
      if (hit) {
        results.push(hit)
      }
    } catch (error) {
      diagnostics.push({
        severity: 'warning',
        code: 'PARSER_FAILED',
        project: dir,
        message: `Skipped ${eco} input in ${dir}: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  }

  // JS ecosystem: prefer lockfiles over raw package.json manifest
  const jsLockResults: ParsedEcosystemResult[] = []
  const runJs = (
    eco: Ecosystem,
    fn: () => ParsedEcosystemResult | undefined,
  ): void => {
    if (!allow(eco)) {
      return
    }
    try {
      const hit = fn()
      if (hit) {
        jsLockResults.push(hit)
      }
    } catch (error) {
      diagnostics.push({
        severity: 'warning',
        code: 'PARSER_FAILED',
        project: dir,
        message: `Skipped ${eco} input in ${dir}: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  }

  runJs('pnpm', () =>
    parsePnpmLockfile(dir, { includeDev: options.includeDev }),
  )
  runJs('npm', () => parseNpmLockfile(dir, { includeDev: options.includeDev }))
  runJs('yarn', () => parseYarnLockfile(dir))
  runJs('bun', () => parseBunLockfile(dir))
  if (jsLockResults.length > 0) {
    results.push(...jsLockResults)
  } else {
    runSafe('npm', () =>
      parsePackageJsonManifest(dir, { includeDev: options.includeDev }),
    )
  }

  runSafe('cargo', () => parseCargoLock(dir))
  runSafe('go', () => parseGoMod(dir))
  runSafe('pypi', () => parsePythonInputs(dir))
  runSafe('maven', () => parseMavenPom(dir))
  runSafe('gradle', () => parseGradleLock(dir))
  runSafe('rubygems', () => parseGemfileLock(dir))
  runSafe('composer', () => parseComposerLock(dir, options.includeDev))
  runSafe('nuget', () => parseNugetLock(dir))
  runSafe('swift', () => parseSwiftResolved(dir))
  runSafe('hex', () => parseMixLock(dir))
  runSafe('cocoapods', () => parsePodfileLock(dir))

  return results
}

function resolveTargetProjects(
  projectRoot: string,
  scope: 'auto' | 'project' | 'workspace',
): string[] {
  const ws = scope === 'project' ? undefined : detectWorkspaces(projectRoot)
  if (scope === 'workspace' && !ws?.isWorkspace) {
    throw new SbomGenerationError(
      'SBOM_INVALID_PROJECT',
      `No workspace declaration found at ${projectRoot}.`,
    )
  }
  return [...new Set([projectRoot, ...(ws?.isWorkspace ? ws.members : [])])]
}

function validateSbomInputs(
  directory: string,
  options: GenerateSbomOptions,
): {
  projectRoot: string
  format: 'cyclonedx' | 'spdx'
  specVersion: '1.5' | '1.6'
  projects: string[]
} {
  if (typeof directory !== 'string' || directory.trim() === '') {
    throw new SbomGenerationError(
      'SBOM_INVALID_PROJECT',
      'SBOM generation requires a non-empty project directory.',
    )
  }
  const format = options.format ?? 'cyclonedx'
  if (format !== 'cyclonedx' && format !== 'spdx') {
    throw new SbomGenerationError(
      'SBOM_INVALID_OPTIONS',
      `Unsupported SBOM format "${String(format)}".`,
    )
  }
  const specVersion = options.specVersion ?? '1.6'
  if (specVersion !== '1.5' && specVersion !== '1.6') {
    throw new SbomGenerationError(
      'SBOM_INVALID_OPTIONS',
      `Unsupported CycloneDX specVersion "${String(specVersion)}".`,
    )
  }
  const projectRoot = path.resolve(directory)
  if (!existsSync(projectRoot) || !statSync(projectRoot).isDirectory()) {
    throw new SbomGenerationError(
      'SBOM_INVALID_PROJECT',
      `SBOM target is not a directory: ${projectRoot}.`,
    )
  }
  const projects = resolveTargetProjects(projectRoot, options.scope ?? 'auto')
  return { projectRoot, format, specVersion, projects }
}

function buildProjectDocument(
  parsed: readonly ParsedEcosystemResult[],
  specVersion: '1.5' | '1.6',
  deterministic: boolean | undefined,
  ecosystems: Set<Ecosystem>,
  inputs: Set<'lockfile' | 'manifest'>,
): CycloneDxDocument {
  const components: BomComponent[] = []
  const dependencies: BomDependency[] = []
  let rootComponent: BomComponent | undefined
  for (const item of parsed) {
    ecosystems.add(item.ecosystem)
    inputs.add(item.inputKind)
    if (!rootComponent && item.rootComponent) {
      rootComponent = item.rootComponent
    }
    components.push(...item.components)
    dependencies.push(...item.dependencies)
  }
  return buildCycloneDxDocument({
    specVersion,
    rootComponent,
    components,
    dependencies,
    deterministic,
  })
}

export function generateSbom(
  directory: string,
  options?:
    | (GenerateSbomOptions & { format?: 'cyclonedx' | undefined })
    | undefined,
): Promise<CycloneDxSbomResult>
export function generateSbom(
  directory: string,
  options: GenerateSbomOptions & { format: 'spdx' },
): Promise<SpdxSbomResult>
export function generateSbom(
  directory: string,
  options?: GenerateSbomOptions,
): Promise<SbomResult>
export async function generateSbom(
  directory: string,
  options: GenerateSbomOptions = {},
): Promise<SbomResult> {
  checkAborted(options.signal)
  const { projectRoot, format, specVersion, projects } = validateSbomInputs(
    directory,
    options,
  )
  const includeDev = options.includeDev ?? true
  const ecosystemFilter = options.ecosystems
    ? new Set<Ecosystem>(options.ecosystems)
    : undefined
  const diagnostics: SbomDiagnostic[] = []
  const ecosystems = new Set<Ecosystem>()
  const inputs = new Set<'lockfile' | 'manifest'>()
  const projectDocs: CycloneDxDocument[] = []

  for (const dir of projects) {
    checkAborted(options.signal)
    const parsed = parseProjectDirectory(
      dir,
      { includeDev, ecosystemFilter },
      diagnostics,
    )
    if (parsed.length > 0) {
      projectDocs.push(
        buildProjectDocument(
          parsed,
          specVersion,
          options.deterministic,
          ecosystems,
          inputs,
        ),
      )
    }
  }

  if (projectDocs.length === 0) {
    throw new SbomGenerationError(
      'SBOM_NO_INPUT',
      `No supported manifests or lockfiles found in ${projectRoot}.`,
    )
  }

  let cdx =
    projectDocs.length === 1
      ? projectDocs[0]!
      : aggregateSboms(projectDocs, {
          specVersion,
          deterministic: options.deterministic,
        })
  if (options.enrich) {
    const enriched = await enrichBomComponents(cdx.components, {
      ...options.enrichOptions,
      signal: options.signal,
    })
    for (const warning of enriched.warnings) {
      diagnostics.push({
        severity: 'warning',
        code: 'DEPS_DEV_ENRICH_WARNING',
        message: warning,
        project: projectRoot,
      })
    }
    cdx = { ...cdx, components: enriched.components }
  }
  const summary = {
    selectedProjects: projects.length,
    ecosystems: [...ecosystems].toSorted(),
    inputs: [...inputs].toSorted(),
    components: cdx.components.length,
    edges: cdx.dependencies.reduce((s, d) => s + (d.dependsOn?.length ?? 0), 0),
  }

  if (format === 'spdx') {
    return {
      format: 'spdx',
      document: toSpdxDocument(cdx, { deterministic: options.deterministic }),
      diagnostics,
      summary,
    }
  }
  return { format: 'cyclonedx', document: cdx, diagnostics, summary }
}
