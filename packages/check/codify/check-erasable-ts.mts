#!/usr/bin/env node
/**
 * @file Enforce Node 26 native TypeScript erasable-syntax discipline across
 *   `src/`, `scripts/`, and `packages/check/` `.mts` files: forbid
 *   non-erasable `enum`, `const enum`, and `namespace` declarations that break
 *   direct Node type-stripping.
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

export interface ErasableTsViolation {
  file: string
  line: number
  rule: 'non-erasable-enum' | 'non-erasable-namespace'
  message: string
}

export interface ErasableTsSummary {
  ok: boolean
  scannedFiles: number
  violations: ErasableTsViolation[]
}

const ENUM_DECL_RE = /^\s*(?:export\s+)?(?:const\s+)?enum\s+\w+/u
const NAMESPACE_DECL_RE = /^\s*(?:export\s+)?namespace\s+\w+/u

const ERASABLE_KW_RE = /\b(?:enum|namespace)\s+\w+/u
const ERASABLE_PREFILTER_RE =
  /^\s*(?:export\s+)?(?:(?:const\s+)?enum|namespace)\s+\w+/mu

export function checkErasableTsText(
  relPath: string,
  text: string,
): ErasableTsViolation[] {
  if (!ERASABLE_KW_RE.test(text) || !ERASABLE_PREFILTER_RE.test(text)) {
    return []
  }
  const violations: ErasableTsViolation[] = []
  const lines = text.split('\n')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    if (ENUM_DECL_RE.test(line)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'non-erasable-enum',
        message:
          'TypeScript `enum`/`const enum` breaks Node native type stripping; use `as const` objects or union types.',
      })
    }
    if (NAMESPACE_DECL_RE.test(line)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'non-erasable-namespace',
        message:
          'TypeScript `namespace` breaks Node native type stripping; use ES module exports instead.',
      })
    }
  }
  return violations
}

export function checkErasableTs(
  rootDir = REPO_ROOT,
  relRoots: readonly string[] = ['src', 'scripts', 'packages/check'],
): ErasableTsSummary {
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
  const cleanScope = openCleanBlobScope(rootDir, index, 'erasable-ts')
  const violations: ErasableTsViolation[] = []
  for (const relFile of unique) {
    if (cleanScope?.isClean(relFile)) {
      continue
    }
    const hits = checkErasableTsText(relFile, readTextCached(rootDir, relFile))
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

export function runCheckErasableTsCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkErasableTs(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Erasable TS check passed (${summary.scannedFiles} .mts file(s) scanned).`,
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
    'Enforce Node 26 erasable TypeScript syntax (no enum/const enum/namespace) across .mts files',
  help: 'Usage: node check-erasable-ts.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckErasableTsCli, meta)
}
