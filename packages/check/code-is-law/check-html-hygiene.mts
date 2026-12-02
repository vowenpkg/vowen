#!/usr/bin/env node
/**
 * @file Enforce HTML asset security across `docs/` and `assets/`: block
 *   plaintext `http://` external `<script>` / `<link>` assets and personal
 *   home-directory path leaks.
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { collectFiles, getActiveRepoFileIndex, toPosix } from './shared.mts'

export interface HtmlHygieneViolation {
  file: string
  rule: 'html-plaintext-external-asset' | 'html-personal-path'
  message: string
}

export interface HtmlHygieneSummary {
  ok: boolean
  scannedFiles: number
  violations: HtmlHygieneViolation[]
}

const MAX_HTML_BYTES = 2 * 1024 * 1024
const PLAINTEXT_ASSET_RE =
  /<(?:script|link)\b[^>]*\b(?:src|href)\s*=\s*['"]http:\/\/(?!(?:localhost|127\.0\.0\.1))/iu
const PERSONAL_PATH_RE = /\/(?:Users|home)\/([a-zA-Z0-9._-]+)\//gu
const ALLOWED_PATH_USERS = new Set([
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
])

export function checkHtmlContent(
  relPath: string,
  text: string,
): HtmlHygieneViolation[] {
  const violations: HtmlHygieneViolation[] = []
  if (PLAINTEXT_ASSET_RE.test(text)) {
    violations.push({
      file: relPath,
      rule: 'html-plaintext-external-asset',
      message: `HTML "${relPath}" loads an external <script> or <link> over plaintext http://; use https://.`,
    })
  }
  PERSONAL_PATH_RE.lastIndex = 0
  let match = PERSONAL_PATH_RE.exec(text)
  while (match !== null) {
    const user = (match[1] ?? '').toLowerCase()
    if (!ALLOWED_PATH_USERS.has(user)) {
      violations.push({
        file: relPath,
        rule: 'html-personal-path',
        message: `HTML "${relPath}" leaks a personal home path "${match[0]}".`,
      })
      break
    }
    match = PERSONAL_PATH_RE.exec(text)
  }
  return violations
}

export function checkHtmlHygiene(
  rootDir = REPO_ROOT,
  relRoots: readonly string[] = ['docs', 'assets'],
  maxBytes = MAX_HTML_BYTES,
): HtmlHygieneSummary {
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
      rel => rel.toLowerCase().endsWith('.html'),
      files,
      true,
    )
  }

  const unique = [...new Set(files.map(toPosix))].toSorted()
  const violations: HtmlHygieneViolation[] = []
  let scannedFiles = 0
  for (const relFile of unique) {
    const absFile = path.resolve(rootDir, relFile)
    if (statSync(absFile).size > maxBytes) {
      continue
    }
    scannedFiles += 1
    violations.push(...checkHtmlContent(relFile, readFileSync(absFile, 'utf8')))
  }
  return {
    ok: violations.length === 0,
    scannedFiles,
    violations,
  }
}

export function runCheckHtmlHygieneCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkHtmlHygiene(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `HTML hygiene check passed (${summary.scannedFiles} HTML file(s) verified).`,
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
    'Scan docs/ and assets/ HTML files for plaintext http:// external scripts/links and personal home-path leaks',
  help: 'Usage: node check-html-hygiene.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckHtmlHygieneCli, meta)
}
