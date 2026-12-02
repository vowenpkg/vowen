#!/usr/bin/env node
/**
 * @file Enforce cross-platform case-insensitive path uniqueness across `src/`,
 *   `scripts/`, `packages/check/`, `agents/`, and `docs/`: detect files whose
 *   paths differ only in letter casing (breaks macOS/Windows checkouts).
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { collectFiles, getActiveRepoFileIndex, toPosix } from './shared.mts'

export interface CaseCollisionViolation {
  rule: 'case-collision-path'
  paths: [string, string]
  message: string
}

export interface CaseCollisionsSummary {
  ok: boolean
  scannedFiles: number
  violations: CaseCollisionViolation[]
}

export function findCaseCollisions(
  relPaths: readonly string[],
): CaseCollisionViolation[] {
  const seen = new Map<string, string>()
  const violations: CaseCollisionViolation[] = []
  for (const relPath of [...relPaths].toSorted()) {
    const key = relPath.toLowerCase()
    const existing = seen.get(key)
    if (existing && existing !== relPath) {
      violations.push({
        rule: 'case-collision-path',
        paths: [existing, relPath],
        message: `Case-insensitive filename collision between "${existing}" and "${relPath}".`,
      })
    } else {
      seen.set(key, relPath)
    }
  }
  return violations
}

export function checkCaseCollisions(
  rootDir = REPO_ROOT,
  relRoots: readonly string[] = [
    'src',
    'scripts',
    'packages/check',
    'agents',
    'docs',
  ],
): CaseCollisionsSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const files: string[] = []
  for (const relRoot of relRoots) {
    const absRoot = path.resolve(rootDir, relRoot)
    if (!index && !existsSync(absRoot)) {
      continue
    }
    collectFiles(rootDir, absRoot, () => true, files, true)
  }
  const unique = [...new Set(index ? files : files.map(toPosix))]
  const violations = findCaseCollisions(unique)
  return {
    ok: violations.length === 0,
    scannedFiles: unique.length,
    violations,
  }
}

export function runCheckCaseCollisionsCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
  overridePaths?: readonly string[],
): number {
  const summary = overridePaths
    ? {
        ok: findCaseCollisions(overridePaths).length === 0,
        scannedFiles: overridePaths.length,
        violations: findCaseCollisions(overridePaths),
      }
    : checkCaseCollisions(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Case collisions check passed (${summary.scannedFiles} path(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Detect case-insensitive path collisions across source and docs trees that break macOS/Windows checkouts',
  help: 'Usage: node check-case-collisions.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckCaseCollisionsCli, meta)
}
