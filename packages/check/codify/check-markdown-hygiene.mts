#!/usr/bin/env node
/**
 * @file Enforce markdown syntax and link-text hygiene across `docs/` and
 *   `agents/`: detect unclosed fenced code blocks and bare `[here]` /
 *   `[click here]` links.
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

export interface MarkdownHygieneViolation {
  file: string
  line: number
  rule:
    | 'unclosed-code-fence'
    | 'bare-here-link'
    | 'markdown-javascript-link'
    | 'markdown-data-html-uri'
    | 'invalid-gfm-alert'
    | 'malformed-task-list'
  message: string
}

export interface MarkdownHygieneSummary {
  ok: boolean
  scannedFiles: number
  violations: MarkdownHygieneViolation[]
}

const BARE_HERE_RE = /\[(?:click\s+here|here)\]\(/iu
const MD_JS_LINK_RE = /\]\(\s*javascript\s*:/iu
const MD_DATA_HTML_RE = /\]\(\s*data:text\/html\b/iu
const GFM_ALERT_RE = /^\s*>\s*\[!([A-Za-z]+)\]/u
const VALID_GFM_ALERTS = new Set([
  'NOTE',
  'TIP',
  'IMPORTANT',
  'WARNING',
  'CAUTION',
])
const MALFORMED_TASK_RE = /^\s*[-*]\s+\[(?:X|\s{2,}|)\]\s/u
const FENCE_OPEN_RE = /^\s*(`{3,}|~{3,})/u

export function checkMarkdownHygieneText(
  relPath: string,
  text: string,
): MarkdownHygieneViolation[] {
  const violations: MarkdownHygieneViolation[] = []
  const lines = text.split('\n')
  let activeFenceChar = ''
  let activeFenceLen = 0
  let activeFenceLine = 0

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    const fenceMatch = FENCE_OPEN_RE.exec(line)
    if (fenceMatch?.[1]) {
      const marker = fenceMatch[1]
      const char = marker[0]!
      if (!activeFenceChar) {
        activeFenceChar = char
        activeFenceLen = marker.length
        activeFenceLine = index + 1
        continue
      }
      if (
        char === activeFenceChar &&
        marker.length >= activeFenceLen &&
        line.trim().length === marker.length
      ) {
        activeFenceChar = ''
        activeFenceLen = 0
        activeFenceLine = 0
        continue
      }
    }
    if (!activeFenceChar && BARE_HERE_RE.test(line)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'bare-here-link',
        message:
          'Avoid bare `[here]` or `[click here]` link text; write descriptive link text.',
      })
    }
    if (!activeFenceChar && MD_JS_LINK_RE.test(line)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'markdown-javascript-link',
        message: 'Markdown `javascript:` link URI is forbidden.',
      })
    }
    if (!activeFenceChar && MD_DATA_HTML_RE.test(line)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'markdown-data-html-uri',
        message: 'Markdown `data:text/html` link URI is forbidden.',
      })
    }
    if (!activeFenceChar) {
      const alertMatch = GFM_ALERT_RE.exec(line)
      if (alertMatch?.[1] && !VALID_GFM_ALERTS.has(alertMatch[1])) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'invalid-gfm-alert',
          message: `Invalid GFM alert "[!${alertMatch[1]}]"; use NOTE, TIP, IMPORTANT, WARNING, or CAUTION.`,
        })
      }
      if (MALFORMED_TASK_RE.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'malformed-task-list',
          message:
            'Use `- [ ]` or `- [x]` (lowercase x, single space) for Markdown task lists.',
        })
      }
    }
  }

  if (activeFenceChar) {
    violations.push({
      file: relPath,
      line: activeFenceLine,
      rule: 'unclosed-code-fence',
      message: `Fenced code block opened at line ${activeFenceLine} is never closed.`,
    })
  }
  return violations
}

export function checkMarkdownHygiene(
  rootDir = REPO_ROOT,
  relRoots: readonly string[] = ['docs', 'agents'],
): MarkdownHygieneSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const files: string[] = []
  for (const relRoot of relRoots) {
    const absRoot = path.resolve(rootDir, relRoot)
    if (!index && !existsSync(absRoot)) {
      continue
    }
    collectFiles(rootDir, absRoot, rel => rel.endsWith('.md'), files, true)
  }
  const unique = [...new Set(files.map(toPosix))].toSorted()
  const cleanScope = openCleanBlobScope(rootDir, index, 'markdown-hygiene')
  const violations: MarkdownHygieneViolation[] = []
  for (const relFile of unique) {
    if (cleanScope?.isClean(relFile)) {
      continue
    }
    const hits = checkMarkdownHygieneText(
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

export function runCheckMarkdownHygieneCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkMarkdownHygiene(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Markdown hygiene check passed (${summary.scannedFiles} file(s) scanned).`,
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
    'Scan docs/ and agents/ markdown for unclosed code fences and bare [here] links',
  help: 'Usage: node check-markdown-hygiene.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckMarkdownHygieneCli, meta)
}
