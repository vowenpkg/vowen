#!/usr/bin/env node
/**
 * @file Enforce `.npmignore` publish hygiene: forbid catch-all wildcards that
 *   empty the tarball, forbid un-ignoring `.env` or `.git` secrets, forbid
 *   duplicate entries, Windows backslashes, and CRLF line endings.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  readTextCached,
} from './shared.mts'

export interface NpmignoreViolation {
  file: string
  line: number
  rule:
    | 'npmignore-crlf'
    | 'npmignore-catch-all'
    | 'npmignore-backslash-separator'
    | 'npmignore-duplicate-pattern'
    | 'npmignore-exposes-sensitive'
  message: string
}

export interface NpmignoreSummary {
  ok: boolean
  checkedFiles: number
  violations: NpmignoreViolation[]
}

const CATCH_ALL = new Set(['*', '**', '**/*', '/*', '/**'])
const UNIGNORE_SENSITIVE_RE = /^!(?:\*\*\/)?(?:\.git|\.env(?:\..*)?|\.npmrc)\b/u

export function checkNpmignoreText(
  relFile: string,
  text: string,
): NpmignoreViolation[] {
  const violations: NpmignoreViolation[] = []
  if (text.includes('\r\n')) {
    violations.push({
      file: relFile,
      line: 1,
      rule: 'npmignore-crlf',
      message: `${relFile} contains CRLF line endings; normalize to LF.`,
    })
  }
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
        rule: 'npmignore-backslash-separator',
        message: `Use POSIX forward slashes in "${trimmed}".`,
      })
    }
    if (CATCH_ALL.has(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'npmignore-catch-all',
        message: `Catch-all pattern "${trimmed}" in ${relFile} drops package contents; prefer package.json "files".`,
      })
    }
    if (seen.has(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'npmignore-duplicate-pattern',
        message: `Duplicate pattern "${trimmed}" in ${relFile}.`,
      })
    }
    seen.add(trimmed)
    if (UNIGNORE_SENSITIVE_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'npmignore-exposes-sensitive',
        message: `Do not re-include sensitive file "${trimmed}" in published tarballs.`,
      })
    }
  }
  return violations
}

export function checkNpmignore(rootDir = REPO_ROOT): NpmignoreSummary {
  const index = getActiveRepoFileIndex(rootDir)
  let files: string[]
  if (index) {
    const hits = index.byBase.get('.npmignore')
    files = hits ? [...hits].toSorted() : []
  } else {
    files = []
    collectFiles(rootDir, rootDir, name => name === '.npmignore', files)
  }
  const sortedFiles = files.toSorted()
  const violations: NpmignoreViolation[] = []
  for (const rel of sortedFiles) {
    violations.push(...checkNpmignoreText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles: files.length, violations }
}

export function runCheckNpmignoreCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkNpmignore(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Npmignore check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce .npmignore publish hygiene (no catch-alls, sensitive un-ignores, duplicates, backslashes, or CRLF)',
  help: 'Usage: node check-npmignore.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckNpmignoreCli, meta)
}
