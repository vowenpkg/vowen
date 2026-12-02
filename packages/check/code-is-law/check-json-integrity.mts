#!/usr/bin/env node
/**
 * @file Validate strict JSON integrity across root JSON files, `.config/`,
 *   `data/`, and workspace `package.json` manifests (excluding JSONC
 *   `tsconfig` files): reject UTF-8 BOMs and invalid JSON syntax.
 */

import { existsSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

import { openCleanBlobScope } from './blob-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  getActiveRepoFileIndex,
  getGitTrackedFileSet,
  readTextCached,
  toPosix,
} from './shared.mts'

export interface JsonIntegrityViolation {
  file: string
  rule: 'json-bom' | 'invalid-json'
  message: string
}

export interface JsonIntegritySummary {
  ok: boolean
  checkedFiles: number
  violations: JsonIntegrityViolation[]
}

function collectTopLevelJson(rootDir: string, relDir: string): string[] {
  const absDir = path.resolve(rootDir, relDir)
  if (!existsSync(absDir)) {
    return []
  }
  const found: string[] = []
  for (const name of readdirSync(absDir).toSorted()) {
    if (!name.endsWith('.json') || name.startsWith('tsconfig')) {
      continue
    }
    const absPath = path.join(absDir, name)
    if (statSync(absPath).isFile()) {
      found.push(toPosix(path.relative(rootDir, absPath)))
    }
  }
  return found
}

function collectJsonCandidates(rootDir: string): string[] {
  const index = getActiveRepoFileIndex(rootDir)
  if (index) {
    const files: string[] = []
    for (const relDir of ['', '.config', 'data']) {
      for (const item of index.dirChildren.get(relDir) ?? []) {
        if (item.base.endsWith('.json') && !item.base.startsWith('tsconfig')) {
          files.push(item.rel)
        }
      }
    }
    for (const item of index.byTopDir.get('packages') ?? []) {
      if (
        item.base === 'package.json' &&
        item.dir.indexOf('/') === item.dir.lastIndexOf('/')
      ) {
        files.push(item.rel)
      }
    }
    return files.toSorted()
  }
  const files = [
    ...collectTopLevelJson(rootDir, '.'),
    ...collectTopLevelJson(rootDir, '.config'),
    ...collectTopLevelJson(rootDir, 'data'),
  ]
  const packagesDir = path.resolve(rootDir, 'packages')
  if (existsSync(packagesDir)) {
    for (const entry of readdirSync(packagesDir).toSorted()) {
      const pkg = path.join(packagesDir, entry, 'package.json')
      if (existsSync(pkg) && statSync(pkg).isFile()) {
        files.push(`packages/${entry}/package.json`)
      }
    }
  }
  return [...new Set(files)].toSorted()
}

export function validateJsonFileText(
  relPath: string,
  text: string,
): JsonIntegrityViolation[] {
  const violations: JsonIntegrityViolation[] = []
  const cleaned = text.startsWith('\uFEFF') ? text.slice(1) : text
  if (text.startsWith('\uFEFF')) {
    violations.push({
      file: relPath,
      rule: 'json-bom',
      message: `JSON file "${relPath}" starts with a UTF-8 BOM; save without BOM.`,
    })
  }
  try {
    JSON.parse(cleaned)
  } catch (error) {
    violations.push({
      file: relPath,
      rule: 'invalid-json',
      message: `Invalid JSON in "${relPath}": ${String(error)}`,
    })
  }
  return violations
}

export function checkJsonIntegrity(
  rootDir = REPO_ROOT,
  files?: readonly string[],
): JsonIntegritySummary {
  const candidates = files
    ? [...files].map(toPosix)
    : collectJsonCandidates(rootDir)
  const index = getActiveRepoFileIndex(rootDir)
  const cleanScope =
    index && getGitTrackedFileSet(rootDir)
      ? openCleanBlobScope(rootDir, index, 'json-integrity')
      : undefined
  const violations: JsonIntegrityViolation[] = []
  let checkedFiles = 0
  for (const relPath of candidates) {
    const exists =
      index?.fileSet.has(relPath) || existsSync(path.resolve(rootDir, relPath))
    if (!exists) {
      continue
    }
    checkedFiles += 1
    if (cleanScope?.isClean(relPath)) {
      continue
    }
    const hits = validateJsonFileText(relPath, readTextCached(rootDir, relPath))
    if (hits.length === 0) {
      cleanScope?.markClean(relPath)
    } else {
      violations.push(...hits)
    }
  }
  cleanScope?.flush()
  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckJsonIntegrityCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkJsonIntegrity(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `JSON integrity check passed (${summary.checkedFiles} file(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate strict JSON syntax and absence of UTF-8 BOMs across root, .config/, data/, and workspace package.json files',
  help: 'Usage: node check-json-integrity.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckJsonIntegrityCli, meta)
}
