#!/usr/bin/env node
/**
 * @file Enforce `.prettierignore` / `.config/.prettierignore` hygiene: forbid
 *   catch-all wildcards, duplicate patterns, Windows backslash separators,
 *   CRLF line endings, and unanchored slashed globs inside
 *   `.config/.prettierignore` (which oxfmt roots at `.config/`).
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface PrettierIgnoreViolation {
  file: string
  line: number
  rule:
    | 'prettierignore-catch-all'
    | 'prettierignore-duplicate-pattern'
    | 'prettierignore-backslash-separator'
    | 'prettierignore-unanchored-config-glob'
    | 'prettierignore-crlf'
  message: string
}

export interface PrettierIgnoreSummary {
  ok: boolean
  checkedFiles: number
  violations: PrettierIgnoreViolation[]
}

const CANDIDATES = ['.prettierignore', '.config/.prettierignore']
const CATCH_ALL_PATTERNS = new Set(['*', '**', '**/*', '/*', '/**', '/**/*'])

export function checkPrettierIgnoreText(
  relFile: string,
  text: string,
): PrettierIgnoreViolation[] {
  const violations: PrettierIgnoreViolation[] = []
  if (text.includes('\r\n')) {
    violations.push({
      file: relFile,
      line: 1,
      rule: 'prettierignore-crlf',
      message: `${relFile} contains CRLF line endings; normalize to LF.`,
    })
  }
  const inSubdir = relFile.includes('/')
  const seen = new Set<string>()
  const lines = text.replace(/\r\n/gu, '\n').split('\n')

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    const lineNo = index + 1
    if (trimmed.includes('\\')) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'prettierignore-backslash-separator',
        message: `Use POSIX forward slashes instead of backslashes in "${trimmed}".`,
      })
    }
    if (CATCH_ALL_PATTERNS.has(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'prettierignore-catch-all',
        message: `Catch-all pattern "${trimmed}" disables formatting across the entire repository.`,
      })
    }
    if (seen.has(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'prettierignore-duplicate-pattern',
        message: `Duplicate ignore pattern "${trimmed}" in ${relFile}.`,
      })
    }
    seen.add(trimmed)

    const body = trimmed.startsWith('!') ? trimmed.slice(1) : trimmed
    if (inSubdir && body.includes('/') && !body.startsWith('**/')) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'prettierignore-unanchored-config-glob',
        message: `Pattern "${trimmed}" in ${relFile} must start with "**/" so subdir-rooted matchers match repo-wide.`,
      })
    }
  }
  return violations
}

export function checkPrettierIgnore(
  rootDir = REPO_ROOT,
): PrettierIgnoreSummary {
  const violations: PrettierIgnoreViolation[] = []
  let checkedFiles = 0
  for (const rel of CANDIDATES) {
    if (!hasRepoFile(rootDir, rel)) {
      continue
    }
    checkedFiles += 1
    violations.push(
      ...checkPrettierIgnoreText(rel, readTextCached(rootDir, rel)),
    )
  }
  return { ok: violations.length === 0, checkedFiles, violations }
}

export function runCheckPrettierIgnoreCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkPrettierIgnore(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Prettier ignore check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce .prettierignore hygiene (no catch-all globs, duplicates, backslashes, CRLF, or unanchored .config/ globs)',
  help: 'Usage: node check-prettier-ignore.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckPrettierIgnoreCli, meta)
}
