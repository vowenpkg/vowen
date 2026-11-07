#!/usr/bin/env node
/*
 * @file Checks the hydrated catalog against its lockfile. Catalog text comes
 *   from disk. A committed lockfile uses committed workspace membership and
 *   manifests; working files are used only when the lockfile falls back to the
 *   working tree.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { globSync } from '@fleet/lib-stable/globs/match'

import { gitSync } from '../git/exec.mts'
import {
  parseCatalogBlock,
  parseListBlock,
  parseNamedCatalogs,
} from '../lib/workspace-yaml.mts'
import { PNPM_LOCK, PNPM_WORKSPACE_YAML, REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { parsePnpmLockfileText } from '../eco/pnpm-lockfile.mts'
import { runMain } from '../process/main/run.mts'

import type { PnpmLockfileCatalogEntry } from '../eco/pnpm-lockfile.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

const DEFAULT_CATALOG = 'default'

export type CatalogLockFindingKind = 'specifier-drift' | 'unresolved-version'

export interface CatalogLockFinding {
  readonly catalog: string
  readonly kind: CatalogLockFindingKind
  readonly locked: string
  readonly name: string
  readonly wanted: string
}

export function catalogEntryDepPath(entry: PnpmLockfileCatalogEntry): string {
  if (entry.specifier.startsWith('npm:')) {
    const target = entry.specifier.slice('npm:'.length)
    const at = target.lastIndexOf('@')
    if (at > 0) {
      return `${target.slice(0, at)}@${entry.version}`
    }
    return `${target}@${entry.version}`
  }
  return `${entry.name}@${entry.version}`
}

export function auditCatalogAgainstLockfile(config: {
  lockfileYaml: string
  workspaceYaml: string
  workspaceLinkedCatalogEntries?: ReadonlySet<string> | undefined
}): CatalogLockFinding[] {
  const cfg = Object.assign(Object.create(null), config) as typeof config
  const graph = parsePnpmLockfileText(cfg.lockfileYaml)
  const findings: CatalogLockFinding[] = []

  const workspaceCatalogs = new Map<string, Record<string, string>>([
    [DEFAULT_CATALOG, parseCatalogBlock(cfg.workspaceYaml)],
  ])
  const named = parseNamedCatalogs(cfg.workspaceYaml)
  const namedKeys = Object.keys(named)
  for (let i = 0, { length } = namedKeys; i < length; i += 1) {
    workspaceCatalogs.set(namedKeys[i]!, named[namedKeys[i]!]!)
  }

  const { catalogEntries } = graph
  for (let i = 0, { length } = catalogEntries; i < length; i += 1) {
    const entry = catalogEntries[i]!
    const wanted = workspaceCatalogs.get(entry.catalog)?.[entry.name]
    if (wanted !== undefined && !wanted.startsWith('catalog:')) {
      if (wanted !== entry.specifier) {
        findings.push({
          catalog: entry.catalog,
          kind: 'specifier-drift',
          locked: entry.specifier,
          name: entry.name,
          wanted,
        })
        continue
      }
    }
    const depPath = catalogEntryDepPath(entry)
    const at = depPath.lastIndexOf('@')
    const resolvedName = depPath.slice(0, at)
    const resolvedVersion = depPath.slice(at + 1)
    if (
      !graph.versionsByName.get(resolvedName)?.has(resolvedVersion) &&
      !config.workspaceLinkedCatalogEntries?.has(
        catalogWorkspaceEvidenceKey(entry.catalog, entry.name),
      )
    ) {
      findings.push({
        catalog: entry.catalog,
        kind: 'unresolved-version',
        locked: depPath,
        name: entry.name,
        wanted: '',
      })
    }
  }

  return findings.toSorted(
    (a, b) =>
      a.catalog.localeCompare(b.catalog) || a.name.localeCompare(b.name),
  )
}

export interface LockfileSource {
  readonly origin: 'committed' | 'working-tree'
  readonly text: string
}

/**
 * The COMMITTED lockfile text, or the working copy when git cannot answer —
 * no repository, no HEAD because the repo carries no commits yet, or the path
 * not tracked at HEAD. The origin rides along so the failure text can name
 * which generation
 * it audited; a working-tree read is weaker, and saying so beats implying a
 * committed-state verdict the check did not make.
 */
export function readCommittedLockfile(
  lockfilePath: string,
  repoRoot: string,
): LockfileSource | undefined {
  const res = gitSync(['show', 'HEAD:pnpm-lock.yaml'], {
    cwd: repoRoot,
  })
  if (res.status === 0 && typeof res.stdout === 'string' && res.stdout) {
    return { origin: 'committed', text: res.stdout }
  }
  if (!existsSync(lockfilePath)) {
    return undefined
  }
  return { origin: 'working-tree', text: readFileSync(lockfilePath, 'utf8') }
}

function catalogWorkspaceEvidenceKey(catalog: string, name: string): string {
  return JSON.stringify([catalog, name])
}

function isAbsoluteWorkspacePath(value: string): boolean {
  return (
    path.isAbsolute(value) ||
    path.win32.isAbsolute(value) ||
    /^[A-Za-z]:/.test(value)
  )
}

function isPathInside(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  return (
    relative === '' ||
    (relative !== '..' &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  )
}

function readCommittedText(
  repoRoot: string,
  relativePath: string,
): string | undefined {
  const result = gitSync(['show', `HEAD:${relativePath}`], { cwd: repoRoot })
  return result.status === 0 && typeof result.stdout === 'string'
    ? result.stdout
    : undefined
}

function selectedWorkspaceDirectories(
  repoRoot: string,
  workspaceYaml: string,
): Set<string> {
  const patterns = parseListBlock(workspaceYaml, { blockKey: 'packages' })
  const includes = patterns.filter(pattern => !pattern.startsWith('!'))
  const excludes = patterns
    .filter(pattern => pattern.startsWith('!'))
    .map(pattern => pattern.slice(1))
  const root = realpathSync(repoRoot)
  const directories = new Set<string>()
  if (existsSync(path.join(root, 'package.json'))) {
    directories.add(root)
  }
  if (includes.length === 0) {
    return directories
  }
  const found = globSync(includes, {
    cwd: root,
    dot: true,
    onlyDirectories: true,
    ignore: ['**/node_modules/**', ...excludes],
  })
  for (let i = 0, { length } = found; i < length; i += 1) {
    const directory = path.resolve(root, found[i]!)
    if (!existsSync(path.join(directory, 'package.json'))) {
      continue
    }
    try {
      const resolved = realpathSync(directory)
      if (isPathInside(root, resolved)) {
        directories.add(directory)
      }
    } catch {}
  }
  return directories
}

function readLinkTargetManifest(config: {
  lockfileOrigin: LockfileSource['origin']
  repoRoot: string
  rootRealPath: string
  workspaceDirectories: ReadonlySet<string>
  importer: string
  version: string | undefined
}): Record<string, unknown> | undefined {
  if (!config.version?.startsWith('link:')) {
    return undefined
  }
  const targetPath = resolveWorkspaceLinkTarget(config)
  if (targetPath === undefined) {
    return undefined
  }
  const text = readWorkspaceManifestText({ ...config, targetPath })
  if (text === undefined) {
    return undefined
  }
  return parseWorkspaceManifest(text)
}

function resolveWorkspaceLinkTarget(config: {
  rootRealPath: string
  workspaceDirectories: ReadonlySet<string>
  importer: string
  version: string | undefined
}): string | undefined {
  if (
    !config.importer ||
    isAbsoluteWorkspacePath(config.importer) ||
    !config.version?.startsWith('link:')
  ) {
    return undefined
  }
  const importerPath = path.resolve(config.rootRealPath, config.importer)
  if (!isPathInside(config.rootRealPath, importerPath)) {
    return undefined
  }
  const linkPath = config.version.slice('link:'.length)
  if (!linkPath || isAbsoluteWorkspacePath(linkPath)) {
    return undefined
  }
  const targetPath = path.resolve(importerPath, linkPath)
  if (!isPathInside(config.rootRealPath, targetPath)) {
    return undefined
  }
  try {
    return isPathInside(config.rootRealPath, realpathSync(importerPath)) &&
      isPathInside(config.rootRealPath, realpathSync(targetPath)) &&
      config.workspaceDirectories.has(targetPath)
      ? targetPath
      : undefined
  } catch {
    return undefined
  }
}

function readWorkspaceManifestText(config: {
  lockfileOrigin: LockfileSource['origin']
  repoRoot: string
  rootRealPath: string
  targetPath: string
}): string | undefined {
  const relative = path.relative(config.rootRealPath, config.targetPath)
  const manifestPath = `${relative.split(path.sep).join('/')}${relative ? '/' : ''}package.json`
  if (config.lockfileOrigin === 'committed') {
    return readCommittedText(config.repoRoot, manifestPath)
  }
  const file = path.join(config.targetPath, 'package.json')
  if (!existsSync(file)) {
    return undefined
  }
  try {
    const manifest = realpathSync(file)
    return isPathInside(config.rootRealPath, manifest)
      ? readFileSync(manifest, 'utf8')
      : undefined
  } catch {
    return undefined
  }
}

function parseWorkspaceManifest(
  text: string,
): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text)
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

function catalogReferenceMatches(
  entry: PnpmLockfileCatalogEntry,
  specifier: string | undefined,
): boolean {
  return entry.catalog === 'default'
    ? specifier === 'catalog:' || specifier === 'catalog:default'
    : specifier === `catalog:${entry.catalog}`
}

function catalogWorkspaceLinkEvidence(config: {
  catalogWorkspaceYaml: string
  lockfile: LockfileSource
  repoRoot: string
}): ReadonlySet<string> {
  let workspaceYaml = config.catalogWorkspaceYaml
  if (config.lockfile.origin === 'committed') {
    const committedWorkspace = readCommittedText(
      config.repoRoot,
      'pnpm-workspace.yaml',
    )
    if (committedWorkspace === undefined) {
      return new Set()
    }
    workspaceYaml = committedWorkspace
  }
  let rootRealPath: string
  let workspaceDirectories: Set<string>
  try {
    rootRealPath = realpathSync(config.repoRoot)
    workspaceDirectories = selectedWorkspaceDirectories(
      rootRealPath,
      workspaceYaml,
    )
  } catch {
    return new Set()
  }
  const graph = parsePnpmLockfileText(config.lockfile.text)
  const evidence = new Set<string>()
  for (let i = 0, { length } = graph.catalogEntries; i < length; i += 1) {
    const entry = graph.catalogEntries[i]!
    const depPath = catalogEntryDepPath(entry)
    const at = depPath.lastIndexOf('@')
    const resolvedName = depPath.slice(0, at)
    const resolvedVersion = depPath.slice(at + 1)
    if (graph.versionsByName.get(resolvedName)?.has(resolvedVersion)) {
      continue
    }
    const matches = graph.importerDeclarations.filter(
      declaration =>
        declaration.name === entry.name &&
        catalogReferenceMatches(entry, declaration.specifier),
    )
    if (matches.length === 0) {
      continue
    }
    let valid = true
    for (let d = 0, { length: count } = matches; d < count; d += 1) {
      const declaration = matches[d]!
      const manifest = readLinkTargetManifest({
        lockfileOrigin: config.lockfile.origin,
        repoRoot: config.repoRoot,
        rootRealPath,
        workspaceDirectories,
        importer: declaration.importer,
        version: declaration.version,
      })
      if (
        manifest === undefined ||
        manifest['name'] !== resolvedName ||
        manifest['version'] !== resolvedVersion
      ) {
        valid = false
        break
      }
    }
    if (valid) {
      evidence.add(catalogWorkspaceEvidenceKey(entry.catalog, entry.name))
    }
  }
  return evidence
}

export async function main(): Promise<void> {
  const quiet = process.argv.includes('--quiet')
  if (!existsSync(PNPM_WORKSPACE_YAML)) {
    if (!quiet) {
      logger.log(
        'bundle-catalog-pins-are-locked: no pnpm-workspace.yaml — vacuous pass.',
      )
    }
    process.exitCode = 0
    return
  }
  const lockfile = readCommittedLockfile(PNPM_LOCK, REPO_ROOT)
  if (lockfile === undefined) {
    if (!quiet) {
      logger.log(
        'bundle-catalog-pins-are-locked: no pnpm-lock.yaml — vacuous pass.',
      )
    }
    process.exitCode = 0
    return
  }

  const workspaceYaml = readFileSync(PNPM_WORKSPACE_YAML, 'utf8')
  const findings = auditCatalogAgainstLockfile({
    lockfileYaml: lockfile.text,
    workspaceYaml,
    workspaceLinkedCatalogEntries: catalogWorkspaceLinkEvidence({
      catalogWorkspaceYaml: workspaceYaml,
      lockfile,
      repoRoot: REPO_ROOT,
    }),
  })

  if (findings.length === 0) {
    if (!quiet) {
      logger.log(
        `bundle-catalog-pins-are-locked: the ${lockfile.origin} pnpm-lock.yaml satisfies the on-disk catalog.`,
      )
    }
    process.exitCode = 0
    return
  }

  logger.fail(
    `bundle-catalog-pins-are-locked: ${findings.length} catalog pin(s) the ${lockfile.origin} pnpm-lock.yaml does not satisfy:`,
  )
  for (let i = 0, { length } = findings; i < length; i += 1) {
    const finding = findings[i]!
    const where =
      finding.catalog === DEFAULT_CATALOG
        ? finding.name
        : `${finding.catalog}.${finding.name}`
    logger.fail(
      finding.kind === 'specifier-drift'
        ? `  ${where}: catalog pins ${finding.wanted}, lockfile resolved ${finding.locked}`
        : `  ${where}: lockfile resolves ${finding.locked} with no resolution entry for it`,
    )
  }
  logger.fail(
    '  What:   the catalog on disk (pnpm-workspace.yaml) moved past what the committed pnpm-lock.yaml records.\n' +
      '  Saw:    `pnpm install --frozen-lockfile` dies with ERR_PNPM_LOCKFILE_CONFIG_MISMATCH or `no integrity for <pkg>@<ver>`.\n' +
      '  Fix:    run `pnpm install` and commit the regenerated pnpm-lock.yaml.',
  )
  process.exitCode = 1
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
const SCRIPT_META: ScriptMeta = {
  describe:
    'checks the committed pnpm-lock.yaml satisfies the catalog the bundle hydrates onto disk',
  help: `Usage: node scripts/vowen/check/bundle-catalog-pins-are-locked.mts [flags]
  --quiet  suppress the success message`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
