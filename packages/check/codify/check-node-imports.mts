#!/usr/bin/env node
/**
 * @file Enforce explicit `node:` protocol prefix on all Node.js built-in
 *   imports across `src/`, `scripts/`, and `packages/check/` `.mts` files.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { openCleanBlobScope } from './blob-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  readTextCached,
  toPosix,
} from './shared.mts'

export interface NodeImportViolation {
  file: string
  line: number
  rule: 'unprefixed-node-builtin'
  specifier: string
  message: string
}

export interface NodeImportsSummary {
  ok: boolean
  scannedFiles: number
  violations: NodeImportViolation[]
}

const UNPREFIXED_NODE_IMPORT_RE =
  /^\s*import\s+[^\n]+from\s+['"](assert|buffer|child_process|crypto|dns|events|fs(?:\/promises)?|http|http2|https|module|net|os|path|perf_hooks|process|readline|stream|test|timers|tls|url|util|v8|vm|worker_threads|zlib)['"]/u

const UNPREFIXED_NODE_IMPORT_PREFILTER_RE =
  /from\s+['"](?:assert|buffer|child_process|crypto|dns|events|fs(?:\/promises)?|http|http2|https|module|net|os|path|perf_hooks|process|readline|stream|test|timers|tls|url|util|v8|vm|worker_threads|zlib)['"]/u

export function checkNodeImportsText(
  relPath: string,
  text: string,
): NodeImportViolation[] {
  if (!UNPREFIXED_NODE_IMPORT_PREFILTER_RE.test(text)) {
    return []
  }
  const violations: NodeImportViolation[] = []
  const lines = text.split('\n')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const match = UNPREFIXED_NODE_IMPORT_RE.exec(lines[index]!)
    if (match?.[1]) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'unprefixed-node-builtin',
        specifier: match[1],
        message: `Import Node built-in "${match[1]}" with the explicit "node:${match[1]}" prefix.`,
      })
    }
  }
  return violations
}

export function checkNodeImports(
  rootDir = REPO_ROOT,
  relRoots: readonly string[] = ['src', 'scripts', 'packages/check'],
): NodeImportsSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const files: string[] = []
  for (const relRoot of relRoots) {
    const absRoot = path.resolve(rootDir, relRoot)
    if (!index && !existsSync(absRoot)) {
      continue
    }
    collectFiles(
      rootDir,
      absRoot,
      rel => rel.endsWith('.mts') && !rel.endsWith('.test.mts'),
      files,
      true,
    )
  }
  const unique = [...new Set(index ? files : files.map(toPosix))].toSorted()
  const cleanScope = openCleanBlobScope(rootDir, index, 'node-imports')
  const violations: NodeImportViolation[] = []
  for (const relFile of unique) {
    if (cleanScope?.isClean(relFile)) {
      continue
    }
    const hits = checkNodeImportsText(relFile, readTextCached(rootDir, relFile))
    if (hits.length === 0) {
      cleanScope?.markClean(relFile)
    } else {
      violations.push(...hits)
    }
  }
  cleanScope?.flush()
  return {
    ok: violations.length === 0,
    scannedFiles: unique.length,
    violations,
  }
}

export function runCheckNodeImportsCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkNodeImports(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Node builtin imports check passed (${summary.scannedFiles} .mts file(s) scanned).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file}:${v.line}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Enforce explicit node: protocol prefix on Node.js built-in module imports across .mts files',
  help: 'Usage: node check-node-imports.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckNodeImportsCli, meta)
}
