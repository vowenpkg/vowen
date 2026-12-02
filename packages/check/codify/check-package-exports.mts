#!/usr/bin/env node
/**
 * @file Enforce package.json shipping integrity across workspace packages:
 *   every `files` entry and `exports` target must exist on disk, every export
 *   target must be covered by `files`, and publishable packages must not leave
 *   top-level `.mts` directories unshipped outside `files`.
 */

import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'

import { listWorkspacePackageJsons, readJsonCached } from './json-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { getActiveRepoFileIndex, toPosix } from './shared.mts'

export interface PackageExportViolation {
  package: string
  rule:
    | 'missing-files-field'
    | 'files-uses-glob'
    | 'missing-files-entry'
    | 'missing-export-target'
    | 'unshipped-export-target'
    | 'unshipped-code-dir'
    | 'export-key-missing-dot'
    | 'export-key-has-hyphen'
    | 'export-types-not-first'
  path: string
  message: string
}

export interface PackageExportsSummary {
  ok: boolean
  checkedPackages: number
  violations: PackageExportViolation[]
}

const IGNORED_CODE_DIRS = new Set([
  'dist',
  'fixtures',
  'node_modules',
  'target',
  'test',
  'tests',
])

const ALWAYS_SHIPPED_FILES = new Set(['package.json'])

function collectExportTargets(
  value: unknown,
  out: Array<{ target: string; devOnly: boolean }>,
  devOnly = false,
): void {
  if (typeof value === 'string') {
    if (value.startsWith('./') && !value.includes('*')) {
      out.push({ target: value.slice(2), devOnly })
    }
    return
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(
      value as Record<string, unknown>,
    )) {
      collectExportTargets(child, out, devOnly || key === 'source')
    }
  }
}

function isCoveredByFiles(
  relTarget: string,
  filesList: readonly string[],
): boolean {
  const normalized = relTarget.replace(/^\.\//u, '')
  if (ALWAYS_SHIPPED_FILES.has(normalized)) {
    return true
  }
  for (const rawEntry of filesList) {
    if (rawEntry.startsWith('!')) {
      continue
    }
    const entry = rawEntry
      .replace(/^\.\//u, '')
      .replace(/^\/+/u, '')
      .replace(/\/+$/u, '')
    if (
      normalized === entry ||
      normalized.startsWith(`${entry}/`) ||
      entry === '*'
    ) {
      return true
    }
  }
  return false
}

function dirHasMtsFiles(absDir: string): boolean {
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.mts')) {
      return true
    }
    if (entry.isDirectory() && !IGNORED_CODE_DIRS.has(entry.name)) {
      if (dirHasMtsFiles(path.join(absDir, entry.name))) {
        return true
      }
    }
  }
  return false
}

function pathExistsInPkg(
  pkgDir: string,
  relPkgDir: string,
  relEntry: string,
  rootDir: string,
): boolean {
  const index = getActiveRepoFileIndex(rootDir)
  if (index) {
    const fullRel = relPkgDir ? `${relPkgDir}/${relEntry}` : relEntry
    if (index.fileSet.has(fullRel) || index.dirChildren.has(fullRel)) {
      return true
    }
  }
  return existsSync(path.join(pkgDir, relEntry))
}

function checkFilesEntries(
  pkgDir: string,
  relPkgDir: string,
  pkgLabel: string,
  filesList: readonly string[],
  rootDir: string,
): PackageExportViolation[] {
  const violations: PackageExportViolation[] = []
  for (const entry of filesList) {
    if (entry.startsWith('!') || /[*?[]/u.test(entry)) {
      violations.push({
        package: pkgLabel,
        rule: 'files-uses-glob',
        path: entry,
        message: `package.json files entry "${entry}" uses a glob or negation; list explicit files/directories instead.`,
      })
      continue
    }
    const cleaned = entry
      .replace(/^\.\//u, '')
      .replace(/^\/+/u, '')
      .replace(/\/+$/u, '')
    if (
      !cleaned.includes('*') &&
      !pathExistsInPkg(pkgDir, relPkgDir, cleaned, rootDir)
    ) {
      violations.push({
        package: pkgLabel,
        rule: 'missing-files-entry',
        path: cleaned,
        message: `"${cleaned}" in package.json files does not exist.`,
      })
    }
  }
  return violations
}

function checkExportKey(
  pkgLabel: string,
  key: string,
  isSubpathMap: boolean,
): PackageExportViolation | undefined {
  if (isSubpathMap && !key.startsWith('.')) {
    return {
      package: pkgLabel,
      rule: 'export-key-missing-dot',
      path: key,
      message: `Export subpath key "${key}" must start with ".".`,
    }
  }
  if (
    isSubpathMap &&
    key.startsWith('./') &&
    key !== './package.json' &&
    key.includes('-')
  ) {
    return {
      package: pkgLabel,
      rule: 'export-key-has-hyphen',
      path: key,
      message: `Export subpath "${key}" must not contain hyphens; use a single word or subdirectory (for example, "./metadata" or "./package/metadata").`,
    }
  }
  return undefined
}

function checkExportStructure(
  pkgLabel: string,
  exportsField: unknown,
): PackageExportViolation[] {
  if (
    !exportsField ||
    typeof exportsField !== 'object' ||
    Array.isArray(exportsField)
  ) {
    return []
  }
  const violations: PackageExportViolation[] = []
  const entries = Object.entries(exportsField as Record<string, unknown>)
  const isSubpathMap = entries.some(([key]) => key.startsWith('.'))
  for (const [key, value] of entries) {
    const keyViolation = checkExportKey(pkgLabel, key, isSubpathMap)
    if (keyViolation) {
      violations.push(keyViolation)
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const condKeys = Object.keys(value as Record<string, unknown>)
      if (condKeys.includes('types') && condKeys[0] !== 'types') {
        violations.push({
          package: pkgLabel,
          rule: 'export-types-not-first',
          path: key,
          message: `Conditional export "${key}" must place "types" first for TypeScript resolution.`,
        })
      }
    }
  }
  return violations
}

function checkExportTargets(
  pkgDir: string,
  relPkgDir: string,
  pkgLabel: string,
  exportsField: unknown,
  filesList: readonly string[],
  rootDir: string,
): PackageExportViolation[] {
  const violations: PackageExportViolation[] = checkExportStructure(
    pkgLabel,
    exportsField,
  )
  const collected: Array<{ target: string; devOnly: boolean }> = []
  collectExportTargets(exportsField, collected)
  const targetShipped = new Map<string, boolean>()
  for (const { target, devOnly } of collected) {
    targetShipped.set(target, (targetShipped.get(target) ?? false) || !devOnly)
  }
  for (const target of [...targetShipped.keys()].toSorted()) {
    const mustShip = targetShipped.get(target) === true
    if (!pathExistsInPkg(pkgDir, relPkgDir, target, rootDir)) {
      violations.push({
        package: pkgLabel,
        rule: 'missing-export-target',
        path: target,
        message: `Export target "./${target}" does not exist on disk.`,
      })
    } else if (mustShip && !isCoveredByFiles(target, filesList)) {
      violations.push({
        package: pkgLabel,
        rule: 'unshipped-export-target',
        path: target,
        message: `Export target "./${target}" is not covered by package.json files.`,
      })
    }
  }
  return violations
}

function checkUnshippedCodeDirs(
  pkgDir: string,
  relPkgDir: string,
  pkgLabel: string,
  filesList: readonly string[],
  rootDir: string,
): PackageExportViolation[] {
  const shipsDistOnly =
    filesList.includes('dist') &&
    !filesList.some(entry => entry.endsWith('.mts'))
  if (shipsDistOnly) {
    return []
  }
  const index = getActiveRepoFileIndex(rootDir)
  if (index && relPkgDir) {
    const subBucket = index.bySubDir.get(relPkgDir)
    if (subBucket) {
      const prefixLen = relPkgDir.length + 1
      const mtsSubdirs = new Set<string>()
      for (const item of subBucket) {
        if (!item.base.endsWith('.mts')) {
          continue
        }
        const slash = item.rel.indexOf('/', prefixLen)
        if (slash === -1) {
          continue
        }
        const sub = item.rel.slice(prefixLen, slash)
        if (
          !mtsSubdirs.has(sub) &&
          sub.charCodeAt(0) !== 46 &&
          !IGNORED_CODE_DIRS.has(sub)
        ) {
          mtsSubdirs.add(sub)
        }
      }
      const violations: PackageExportViolation[] = []
      for (const sub of [...mtsSubdirs].toSorted()) {
        if (!isCoveredByFiles(sub, filesList)) {
          violations.push({
            package: pkgLabel,
            rule: 'unshipped-code-dir',
            path: sub,
            message: `Directory "${sub}/" contains .mts modules but is omitted from package.json files.`,
          })
        }
      }
      return violations
    }
  }
  const violations: PackageExportViolation[] = []
  for (const entry of readdirSync(pkgDir, { withFileTypes: true })) {
    if (
      !entry.isDirectory() ||
      entry.name.startsWith('.') ||
      IGNORED_CODE_DIRS.has(entry.name)
    ) {
      continue
    }
    if (
      !isCoveredByFiles(entry.name, filesList) &&
      dirHasMtsFiles(path.join(pkgDir, entry.name))
    ) {
      violations.push({
        package: pkgLabel,
        rule: 'unshipped-code-dir',
        path: entry.name,
        message: `Directory "${entry.name}/" contains .mts modules but is omitted from package.json files.`,
      })
    }
  }
  return violations
}

export function checkPackageManifest(
  pkgDir: string,
  rootDir = REPO_ROOT,
): PackageExportViolation[] {
  const manifestPath = path.join(pkgDir, 'package.json')
  const index = getActiveRepoFileIndex(rootDir)
  const relManifest = toPosix(path.relative(rootDir, manifestPath))
  const exists = index
    ? index.fileSet.has(relManifest)
    : existsSync(manifestPath)
  if (!exists) {
    return []
  }
  const manifest = readJsonCached(rootDir, relManifest) as {
    name?: string
    private?: boolean
    files?: unknown
    exports?: unknown
  }
  if (manifest.private === true) {
    return []
  }
  const relPkgDir = toPosix(path.relative(rootDir, pkgDir))
  const pkgLabel = manifest.name ?? (relPkgDir || '.')
  const filesList = Array.isArray(manifest.files)
    ? manifest.files.filter(
        (item): item is string =>
          typeof item === 'string' && item.trim() !== '',
      )
    : []
  if (
    !Array.isArray(manifest.files) ||
    !filesList.some(item => !item.startsWith('!'))
  ) {
    return [
      {
        package: pkgLabel,
        rule: 'missing-files-field',
        path: 'package.json',
        message:
          'Publishable package.json must declare a non-empty `files` array.',
      },
    ]
  }
  return [
    ...checkFilesEntries(pkgDir, relPkgDir, pkgLabel, filesList, rootDir),
    ...checkExportTargets(
      pkgDir,
      relPkgDir,
      pkgLabel,
      manifest.exports,
      filesList,
      rootDir,
    ),
    ...checkUnshippedCodeDirs(pkgDir, relPkgDir, pkgLabel, filesList, rootDir),
  ]
}

export function checkWorkspacePackageExports(
  rootDir = REPO_ROOT,
): PackageExportsSummary {
  const pkgRelPaths = listWorkspacePackageJsons(rootDir, false)
  const violations: PackageExportViolation[] = []
  for (const relPkg of pkgRelPaths) {
    const pkgDir = path.dirname(path.resolve(rootDir, relPkg))
    violations.push(...checkPackageManifest(pkgDir, rootDir))
  }
  return {
    ok: violations.length === 0,
    checkedPackages: pkgRelPaths.length,
    violations: violations.map(v => ({
      fixCommand: 'node packages/check/codify/check-package-exports.mts --json',
      ...v,
    })),
  }
}

export function runCheckPackageExportsCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkWorkspacePackageExports(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Package exports check passed (${summary.checkedPackages} package(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.package} (${v.path}): ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Verify publishable workspace package.json files and exports cover all shipped code',
  help: 'Usage: node check-package-exports.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckPackageExportsCli, meta)
}
