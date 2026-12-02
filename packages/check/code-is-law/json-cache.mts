/**
 * @file Shared parsed-JSON cache and workspace `package.json` discovery helpers
 *   backed by the active `RepoFileIndex`, avoiding redundant `JSON.parse()` and
 *   `readdirSync()`/`statSync()` calls across the package-manifest checker family.
 */

import { existsSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

import { getActiveRepoFileIndex, readTextCached } from './shared.mts'

export function readJsonCached(rootDir: string, relFile: string): unknown {
  const index = getActiveRepoFileIndex(rootDir)
  if (index) {
    if (index.jsonCache.has(relFile)) {
      return index.jsonCache.get(relFile)
    }
    const parsed: unknown = JSON.parse(readTextCached(rootDir, relFile))
    index.jsonCache.set(relFile, parsed)
    return parsed
  }
  return JSON.parse(readTextCached(rootDir, relFile))
}

export function listWorkspacePackageJsons(
  rootDir: string,
  includeRoot = true,
): string[] {
  const index = getActiveRepoFileIndex(rootDir)
  if (index) {
    const out: string[] = []
    if (includeRoot && index.fileSet.has('package.json')) {
      out.push('package.json')
    }
    const pkgJsons = index.byBase.get('package.json')
    if (pkgJsons) {
      const workspacePkgs: string[] = []
      for (const rel of pkgJsons) {
        if (
          rel.startsWith('packages/') &&
          rel.indexOf('/', 9) === rel.length - 13
        ) {
          workspacePkgs.push(rel)
        }
      }
      workspacePkgs.sort()
      out.push(...workspacePkgs)
    }
    return out
  }
  const out: string[] = []
  if (includeRoot && existsSync(path.join(rootDir, 'package.json'))) {
    out.push('package.json')
  }
  const packagesDir = path.join(rootDir, 'packages')
  if (existsSync(packagesDir) && statSync(packagesDir).isDirectory()) {
    for (const entry of readdirSync(packagesDir).toSorted()) {
      const dir = path.join(packagesDir, entry)
      const rel = `packages/${entry}/package.json`
      if (statSync(dir).isDirectory() && existsSync(path.join(rootDir, rel))) {
        out.push(rel)
      }
    }
  }
  return out
}
