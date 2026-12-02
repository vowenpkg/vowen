#!/usr/bin/env node
/**
 * @file Enforce text-file cleanliness across `src/`, `scripts/`,
 *   `packages/check/`, and `agents/`: block Git merge conflict markers,
 *   CRLF line endings, and UTF-8 BOMs.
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

export interface TextHygieneViolation {
  file: string
  rule: 'git-conflict-marker' | 'crlf-line-ending' | 'utf8-bom'
  message: string
}

export interface TextHygieneSummary {
  ok: boolean
  scannedFiles: number
  violations: TextHygieneViolation[]
}

const CONFLICT_MARKER_RE = /^(?:<<<<<<< |>>>>>>> )/mu

export function checkTextHygieneContent(
  relPath: string,
  text: string,
): TextHygieneViolation[] {
  const violations: TextHygieneViolation[] = []
  if (text.startsWith('\uFEFF')) {
    violations.push({
      file: relPath,
      rule: 'utf8-bom',
      message: `File "${relPath}" starts with a UTF-8 BOM; save as plain UTF-8.`,
    })
  }
  if (text.includes('\r\n')) {
    violations.push({
      file: relPath,
      rule: 'crlf-line-ending',
      message: `File "${relPath}" contains CRLF line endings; normalize to LF.`,
    })
  }
  if (
    (text.includes('<<<<<<< ') || text.includes('>>>>>>> ')) &&
    CONFLICT_MARKER_RE.test(text)
  ) {
    violations.push({
      file: relPath,
      rule: 'git-conflict-marker',
      message: `File "${relPath}" contains unresolved Git merge conflict markers.`,
    })
  }
  return violations
}

export function checkTextHygiene(
  rootDir = REPO_ROOT,
  relRoots: readonly string[] = [
    'src',
    'scripts',
    'packages/check',
    'agents',
  ],
): TextHygieneSummary {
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
      rel =>
        /\.(?:mts|mjs|ts|js|md|json)$/u.test(rel) && !rel.endsWith('.test.mts'),
      files,
      true,
    )
  }
  const unique = [...new Set(index ? files : files.map(toPosix))].toSorted()
  const cleanScope = openCleanBlobScope(rootDir, index, 'text-hygiene')
  const violations: TextHygieneViolation[] = []
  for (const relFile of unique) {
    if (cleanScope?.isClean(relFile)) {
      continue
    }
    const hits = checkTextHygieneContent(
      relFile,
      readTextCached(rootDir, relFile),
    )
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

export function runCheckTextHygieneCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkTextHygiene(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Text hygiene check passed (${summary.scannedFiles} file(s) scanned).`,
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
    'Scan source and agent docs for Git merge conflict markers, CRLF line endings, and UTF-8 BOMs',
  help: 'Usage: node check-text-hygiene.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckTextHygieneCli, meta)
}
