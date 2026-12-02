/**
 * @file Single-sourced npm & pnpm packlist rules, always-included root files,
 *   default-ignored patterns, and bogus-file classifiers for prepack/publish
 *   tarball hygiene.
 *   Upstream source references:
 *
 *   - npm/npm-packlist@v11.3.2:
 *   - Default ignore rules:
 *     https://github.com/npm/npm-packlist/blob/v11.3.2/lib/index.js#L18-L46
 *   - Manifest required paths (`main`, `browser`, `bin`):
 *     https://github.com/npm/npm-packlist/blob/v11.3.2/lib/index.js#L130-L195
 *   - Always-included root files & strict ignores:
 *     https://github.com/npm/npm-packlist/blob/v11.3.2/lib/index.js#L313-L331
 *   - pnpm/pnpm@v12.28.0 (Rust `fs-packlist` crate):
 *   - Required manifest field paths (`main`, `browser`, `bin`,
 *     `bundledDependencies`):
 *     https://github.com/pnpm/pnpm/blob/v12.28.0/pnpm/crates/fs-packlist/src/ignore_walk.rs#L116-L129
 *   - Pruned root lockfiles / package-manager files:
 *     https://github.com/pnpm/pnpm/blob/v12.28.0/pnpm/crates/fs-packlist/src/ignore_walk.rs#L279-L287
 *   - Always-included root files:
 *     https://github.com/pnpm/pnpm/blob/v12.28.0/pnpm/crates/fs-packlist/src/ignore_walk.rs#L482-L492
 *   - Default ignore rules:
 *     https://github.com/pnpm/pnpm/blob/v12.28.0/pnpm/crates/fs-packlist/src/ignore_walk/default_rules.rs#L16-L30
 */

import { isCoveredByFiles } from './files.mts'
import { normalizePath } from '../paths/normalize.mts'

export const NPM_PACKLIST_VERSION = 'v11.3.2'
export const PNPM_PACKLIST_VERSION = 'v12.28.0'

/**
 * Root-level files always included by `npm-packlist@v11.3.2`
 * (`lib/index.js#L313-L331`) and `pnpm@v12.28.0` (`ignore_walk.rs#L482-L492`):
 *
 * - `!/package.json`
 * - `!/readme{,.*[^~$]}`
 * - `!/copying{,.*[^~$]}`
 * - `!/license{,.*[^~$]}`
 * - `!/licence{,.*[^~$]}` Note: `CHANGELOG` is NOT always-included; `COPYING` IS;
 *   trailing `~` and `$` editor backup files are excluded.
 */
export const ALWAYS_INCLUDED_ROOT_RE =
  /^(?:package\.json|(?:readme|copying|licen[cs]e)(?:\..*[^~$])?)$/i

export const SCAFFOLDING_PREFIXES: readonly string[] = [
  '.agents/',
  '.claude/',
  '.config/',
  '.git-hooks/',
  '.github/',
  '.vscode/',
  '.vowen/',
  'bootstrap/',
  'scripts/repo/bootstrap/',
  'template/',
]

export const DEFAULT_IGNORED_PATTERNS: readonly RegExp[] = [
  // npm-packlist@v11.3.2 lib/index.js#L18-L46 & #L320-L330
  // pnpm@v12.28.0 default_rules.rs#L16-L30 & ignore_walk.rs#L279-L287
  /(?:^|\/)\.(?:git|svn|hg|DS_Store|npmignore|gitignore|npmrc|lock-wscript)$/u,
  /(?:^|\/)CVS$/u,
  /(?:^|\/)\.wafpickle-[^/]+$/u,
  /(?:^|\/)build\/config\.gypi$/u,
  /(?:^|\/)npm-debug\.log$/u,
  /(?:^|\/)\.[^/]+\.swp$/u,
  /(?:^|\/)\._[^/]+$/u,
  /\.orig$/u,
  /^archived-packages\//u,
  /(?:^|\/)node_modules(?:\/|$)/u,
  /^(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb|bun\.lock|\.npm-extension\.mjs|\.npm-extension\.cjs)$/u,
  // Common editor backup, log, env, and build-cache artifacts.
  /~$/u,
  /\.log$/u,
  /\.tsbuildinfo$/u,
  /(?:^|\/)Thumbs\.db$/u,
  /(?:^|\/)\.env(?:\.[^/]+)?$/u,
]

export type BogusPackCategory =
  | 'scaffolding'
  | 'default_ignored'
  | 'hidden'
  | 'dev_or_test'
  | 'outside_files'

export interface BogusPackFinding {
  readonly path: string
  readonly category: BogusPackCategory
  readonly reason: string
}

export interface PackManifestLike {
  readonly name?: string | undefined
  readonly private?: boolean | undefined
  readonly files?: readonly unknown[] | undefined
  readonly main?: string | undefined
  readonly browser?: unknown
  readonly bin?: unknown
  readonly types?: string | undefined
  readonly exports?: unknown
}

export function normalizePackRelPath(rawPath: string): string {
  return normalizePath(rawPath)
    .replace(/^package\//u, '')
    .replace(/^\.\//u, '')
    .replace(/^\/+/u, '')
}

export function isAlwaysIncludedRootFile(relPath: string): boolean {
  const norm = normalizePackRelPath(relPath)
  return !norm.includes('/') && ALWAYS_INCLUDED_ROOT_RE.test(norm)
}

export function isScaffoldingPath(relPath: string): boolean {
  const norm = normalizePackRelPath(relPath)
  for (let i = 0; i < SCAFFOLDING_PREFIXES.length; i += 1) {
    if (norm.startsWith(SCAFFOLDING_PREFIXES[i]!)) {
      return true
    }
  }
  return false
}

export function isDefaultIgnoredPath(relPath: string): boolean {
  const norm = normalizePackRelPath(relPath)
  for (let i = 0; i < DEFAULT_IGNORED_PATTERNS.length; i += 1) {
    if (DEFAULT_IGNORED_PATTERNS[i]!.test(norm)) {
      return true
    }
  }
  return false
}

export function isExplicitlyAllowedDotEntry(
  relPath: string,
  filesField: readonly string[] | undefined,
): boolean {
  const norm = normalizePackRelPath(relPath)
  if (isScaffoldingPath(norm) || isDefaultIgnoredPath(norm)) {
    return false
  }
  if (!filesField || filesField.length === 0) {
    return false
  }
  for (let i = 0; i < filesField.length; i += 1) {
    const raw = filesField[i]
    if (typeof raw !== 'string' || raw.startsWith('!')) {
      continue
    }
    const clean = normalizePackRelPath(raw).replace(/\/+$/u, '')
    if (!clean.startsWith('.')) {
      continue
    }
    if (norm === clean || norm.startsWith(`${clean}/`)) {
      return true
    }
  }
  return false
}

export function isSkillCatalogAsset(relPath: string): boolean {
  const norm = normalizePackRelPath(relPath)
  return /^(?:dist\/packages\/ai\/)?catalog\/skills\/[^/]+\/[^/]+\/(?:references|scripts)\//u.test(
    norm,
  )
}

export function isShipCatalogScript(
  relPath: string,
  pkgName?: string,
): boolean {
  const norm = normalizePackRelPath(relPath)
  if (/\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(norm)) {
    return false
  }
  if (
    /^dist\/packages\/ship\/scripts\/(?:[^/]+\.mts|bot\/[^/]+\.(?:mts|json))$/u.test(
      norm,
    )
  ) {
    return true
  }
  if (
    pkgName === '@vowen/ship' &&
    /^scripts\/(?:[^/]+\.mts|bot\/[^/]+\.(?:mts|json))$/u.test(norm)
  ) {
    return true
  }
  return false
}

export function isRolldownCatalogTestAsset(
  relPath: string,
  pkgName?: string,
): boolean {
  const norm = normalizePackRelPath(relPath)
  if (/^dist\/packages\/pasta\/rolldown\/tests\/[^/]+\.mts$/u.test(norm)) {
    return true
  }
  if (
    pkgName === '@vowen/pasta' &&
    /^rolldown\/tests\/[^/]+\.mts$/u.test(norm)
  ) {
    return true
  }
  return false
}

export function isExplicitlyAllowedRootHooksEntry(
  relPath: string,
  filesField: readonly string[] | undefined,
): boolean {
  const norm = normalizePackRelPath(relPath)
  if (!norm.startsWith('hooks/') || !filesField) {
    return false
  }
  for (let i = 0; i < filesField.length; i += 1) {
    const raw = filesField[i]
    if (typeof raw !== 'string' || raw.startsWith('!')) {
      continue
    }
    const clean = normalizePackRelPath(raw).replace(/\/+$/u, '')
    if (clean === 'hooks') {
      return true
    }
  }
  return false
}

export function collectManifestRequiredPaths(
  manifest: PackManifestLike | undefined,
): Set<string> {
  const required = new Set<string>(['package.json'])
  if (!manifest) {
    return required
  }
  const addPath = (val: unknown): void => {
    if (typeof val === 'string' && val.trim() !== '') {
      required.add(normalizePackRelPath(val))
    }
  }
  addPath(manifest.main)
  addPath(manifest.types)
  if (typeof manifest.browser === 'string') {
    addPath(manifest.browser)
  } else if (manifest.browser && typeof manifest.browser === 'object') {
    for (const v of Object.values(
      manifest.browser as Record<string, unknown>,
    )) {
      addPath(v)
    }
  }
  if (typeof manifest.bin === 'string') {
    addPath(manifest.bin)
  } else if (manifest.bin && typeof manifest.bin === 'object') {
    for (const v of Object.values(manifest.bin as Record<string, unknown>)) {
      addPath(v)
    }
  }
  const walkExports = (val: unknown): void => {
    if (typeof val === 'string') {
      if (val.startsWith('./') && !val.includes('*')) {
        addPath(val)
      }
      return
    }
    if (val && typeof val === 'object') {
      for (const child of Object.values(val as Record<string, unknown>)) {
        walkExports(child)
      }
    }
  }
  walkExports(manifest.exports)
  return required
}

export function isDevOrTestPath(
  relPath: string,
  filesField: readonly string[] | undefined,
  pkgName?: string,
): boolean {
  const norm = normalizePackRelPath(relPath)
  if (isSkillCatalogAsset(norm) || isRolldownCatalogTestAsset(norm, pkgName)) {
    return false
  }
  if (
    /(?:^|\/)tests?\//u.test(norm) ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(norm) ||
    /(?:^|\/)pnpm-workspace\.yaml$/u.test(norm)
  ) {
    return true
  }
  if (
    /(?:^|\/)scripts\//u.test(norm) &&
    !norm.startsWith('dist/scripts/') &&
    !isShipCatalogScript(norm, pkgName)
  ) {
    return true
  }
  if (
    norm.startsWith('hooks/') &&
    !isExplicitlyAllowedRootHooksEntry(norm, filesField)
  ) {
    return true
  }
  return false
}

export function findGlobFilesEntries(
  filesField: readonly unknown[] | undefined,
): string[] {
  if (!Array.isArray(filesField)) {
    return []
  }
  const globs: string[] = []
  for (let i = 0; i < filesField.length; i += 1) {
    const entry = filesField[i]
    if (
      typeof entry === 'string' &&
      (entry.startsWith('!') || /[*?[]/u.test(entry))
    ) {
      globs.push(entry)
    }
  }
  return globs
}

export function hasRequiredFilesField(
  manifest:
    | { readonly private?: boolean | undefined; readonly files?: unknown }
    | undefined,
): boolean {
  if (!manifest) {
    return false
  }
  if (manifest.private === true) {
    return true
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    return false
  }
  for (let i = 0; i < manifest.files.length; i += 1) {
    const item = manifest.files[i]
    if (
      typeof item === 'string' &&
      item.trim() !== '' &&
      !item.startsWith('!')
    ) {
      return true
    }
  }
  return false
}

export function findMissingEssentialRootFiles(
  entries: readonly string[],
): string[] {
  let hasReadme = false
  let hasLicense = false
  for (let i = 0; i < entries.length; i += 1) {
    const norm = normalizePackRelPath(entries[i]!)
    if (norm.includes('/')) {
      continue
    }
    if (/^readme(?:\..*[^~$])?$/iu.test(norm)) {
      hasReadme = true
    }
    if (/^(?:copying|licen[cs]e)(?:\..*[^~$])?$/iu.test(norm)) {
      hasLicense = true
    }
  }
  const missing: string[] = []
  if (!hasReadme) {
    missing.push('README')
  }
  if (!hasLicense) {
    missing.push('LICENSE')
  }
  return missing
}

export function findBogusPackEntries(
  entries: readonly string[],
  filesField: readonly string[] | undefined,
  manifest?: PackManifestLike,
): BogusPackFinding[] {
  const findings: BogusPackFinding[] = []
  const requiredPaths = collectManifestRequiredPaths(manifest)
  for (let i = 0; i < entries.length; i += 1) {
    const norm = normalizePackRelPath(entries[i]!)
    if (norm === '' || norm.endsWith('/')) {
      continue
    }
    if (isScaffoldingPath(norm)) {
      findings.push({
        path: norm,
        category: 'scaffolding',
        reason: 'Matches repo/agent scaffolding prefix',
      })
      continue
    }
    if (isDefaultIgnoredPath(norm)) {
      findings.push({
        path: norm,
        category: 'default_ignored',
        reason:
          'Matches npm-packlist/pnpm default-ignored or lockfile/log pattern',
      })
      continue
    }
    const hasDotSegment = norm.split('/').some(seg => seg.startsWith('.'))
    if (hasDotSegment && !isExplicitlyAllowedDotEntry(norm, filesField)) {
      findings.push({
        path: norm,
        category: 'hidden',
        reason:
          'Hidden dotfile/dotdir not explicitly allowlisted in package.json files',
      })
      continue
    }
    if (isDevOrTestPath(norm, filesField, manifest?.name)) {
      findings.push({
        path: norm,
        category: 'dev_or_test',
        reason: 'Looks like dev/test/scripts/hooks content',
      })
      continue
    }
    if (
      !isAlwaysIncludedRootFile(norm) &&
      !requiredPaths.has(norm) &&
      !isCoveredByFiles(norm, filesField)
    ) {
      findings.push({
        path: norm,
        category: 'outside_files',
        reason:
          'Not covered by package.json files, manifest entrypoints, or always-included root files',
      })
    }
  }
  return findings
}
