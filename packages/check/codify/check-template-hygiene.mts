#!/usr/bin/env node
/**
 * @file Enforce `template/` repository template hygiene:
 *
 *   - Every `.json` file under `template/` must parse as valid JSON.
 *   - Template text files must contain no Git merge conflict markers and no
 *     personal home-directory paths (`/Users/<real>/` or `/home/<real>/`).
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import { openCleanBlobScope } from './blob-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  getGitTrackedFileSet,
  gitGrepFixedFiles,
  toPosix,
} from './shared.mts'

export interface TemplateHygieneViolation {
  file: string
  rule:
    | 'template-invalid-json'
    | 'template-conflict-marker'
    | 'template-personal-path'
  message: string
}

export interface TemplateHygieneSummary {
  ok: boolean
  scannedFiles: number
  violations: TemplateHygieneViolation[]
}

const MAX_TEMPLATE_BYTES = 2 * 1024 * 1024
const CONFLICT_RE = /^(?:<<<<<<< |>>>>>>> )/mu
const PERSONAL_PATH_RE = /\/(?:Users|home)\/([a-zA-Z0-9._-]+)\//gu
const ALLOWED_USERS = new Set([
  'user',
  'username',
  'runner',
  'vscode',
  'codespace',
  'developer',
  'jdoe',
  'alice',
  'bob',
  'yourname',
  'ci',
  'dev',
  'test',
  'you',
])

export function checkTemplateFileText(
  relPath: string,
  text: string,
): TemplateHygieneViolation[] {
  const violations: TemplateHygieneViolation[] = []
  if (relPath.endsWith('.json')) {
    try {
      JSON.parse(text)
    } catch (error) {
      violations.push({
        file: relPath,
        rule: 'template-invalid-json',
        message: `Invalid JSON in template "${relPath}": ${String(error)}`,
      })
    }
  }
  if (
    (text.includes('<<<<<<< ') || text.includes('>>>>>>> ')) &&
    CONFLICT_RE.test(text)
  ) {
    violations.push({
      file: relPath,
      rule: 'template-conflict-marker',
      message: `Template "${relPath}" contains unresolved Git merge conflict markers.`,
    })
  }
  if (text.includes('/Users/') || text.includes('/home/')) {
    PERSONAL_PATH_RE.lastIndex = 0
    let match = PERSONAL_PATH_RE.exec(text)
    while (match !== null) {
      const user = (match[1] ?? '').toLowerCase()
      if (!ALLOWED_USERS.has(user)) {
        violations.push({
          file: relPath,
          rule: 'template-personal-path',
          message: `Template "${relPath}" leaks personal home path "${match[0]}".`,
        })
        break
      }
      match = PERSONAL_PATH_RE.exec(text)
    }
  }
  return violations
}

export function checkTemplateHygiene(
  rootDir = REPO_ROOT,
  templateRelDir = 'template',
  maxBytes = MAX_TEMPLATE_BYTES,
): TemplateHygieneSummary {
  const absDir = path.resolve(rootDir, templateRelDir)
  if (!existsSync(absDir)) {
    return { ok: true, scannedFiles: 0, violations: [] }
  }
  const files: string[] = []
  collectFiles(
    rootDir,
    absDir,
    rel => /\.(?:mts|mjs|ts|js|json|md|sh|yml|yaml|toml)$/u.test(rel),
    files,
    true,
  )
  const unique = [...new Set(files.map(toPosix))].toSorted()
  const index = getActiveRepoFileIndex(rootDir)
  const trackedSet =
    maxBytes === MAX_TEMPLATE_BYTES ? getGitTrackedFileSet(rootDir) : undefined
  const cleanScope = trackedSet
    ? openCleanBlobScope(rootDir, index, 'template-hygiene')
    : undefined
  const uncached: string[] = []
  let uncachedTracked = 0
  let scannedFiles = 0
  for (const relFile of unique) {
    if (cleanScope?.isClean(relFile)) {
      scannedFiles += 1
      continue
    }
    uncached.push(relFile)
    if (trackedSet?.has(relFile) && !index?.textCache.has(relFile)) {
      uncachedTracked += 1
    }
  }
  const grepMatches =
    trackedSet && uncachedTracked > 200
      ? gitGrepFixedFiles(
          rootDir,
          ['<<<<<<< ', '>>>>>>> ', '/Users/', '/home/'],
          [templateRelDir],
        )
      : undefined
  const violations: TemplateHygieneViolation[] = []
  for (const relFile of uncached) {
    if (
      grepMatches &&
      !relFile.endsWith('.json') &&
      trackedSet?.has(relFile) &&
      !grepMatches.has(relFile)
    ) {
      scannedFiles += 1
      cleanScope?.markClean(relFile)
      continue
    }
    const absFile = path.resolve(rootDir, relFile)
    if (statSync(absFile).size > maxBytes) {
      continue
    }
    scannedFiles += 1
    const cached = index?.textCache.get(relFile)
    let fileViolations: TemplateHygieneViolation[]
    if (cached !== undefined) {
      fileViolations = checkTemplateFileText(relFile, cached)
    } else {
      const buf = readFileSync(absFile)
      if (
        !relFile.endsWith('.json') &&
        !buf.includes('<<<<<<< ') &&
        !buf.includes('>>>>>>> ') &&
        !buf.includes('/Users/') &&
        !buf.includes('/home/')
      ) {
        cleanScope?.markClean(relFile)
        continue
      }
      fileViolations = checkTemplateFileText(relFile, buf.toString('utf8'))
    }
    if (fileViolations.length === 0) {
      cleanScope?.markClean(relFile)
    } else {
      violations.push(...fileViolations)
    }
  }
  cleanScope?.flush()
  return {
    ok: violations.length === 0,
    scannedFiles,
    violations,
  }
}

export function runCheckTemplateHygieneCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkTemplateHygiene(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Template hygiene check passed (${summary.scannedFiles} file(s) scanned).`,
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
    'Scan template/ files for broken JSON, Git conflict markers, and personal home-path leaks',
  help: 'Usage: node check-template-hygiene.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckTemplateHygieneCli, meta)
}
