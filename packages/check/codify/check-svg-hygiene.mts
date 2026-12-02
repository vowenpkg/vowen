#!/usr/bin/env node
/**
 * @file Enforce SVG asset security across `docs/` and `assets/`: block inline
 *   `<script>` tags, `javascript:` URIs, and `on<event>=` handlers (SVG XSS).
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import { openCleanBlobScope } from './blob-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { collectFiles, getActiveRepoFileIndex, toPosix } from './shared.mts'

export interface SvgHygieneViolation {
  file: string
  rule: 'svg-script-tag' | 'svg-javascript-uri' | 'svg-inline-event-handler'
  message: string
}

export interface SvgHygieneSummary {
  ok: boolean
  scannedFiles: number
  violations: SvgHygieneViolation[]
}

const MAX_SVG_BYTES = 2 * 1024 * 1024
const SVG_SCRIPT_RE = /<script\b/iu
const SVG_JS_URI_RE = /\bjavascript\s*:/iu
const SVG_EVENT_HANDLER_RE = /\son[a-z]+\s*=/iu

export function checkSvgContent(
  relPath: string,
  text: string,
): SvgHygieneViolation[] {
  const violations: SvgHygieneViolation[] = []
  if (SVG_SCRIPT_RE.test(text)) {
    violations.push({
      file: relPath,
      rule: 'svg-script-tag',
      message: `SVG "${relPath}" contains a <script> tag.`,
    })
  }
  if (SVG_JS_URI_RE.test(text)) {
    violations.push({
      file: relPath,
      rule: 'svg-javascript-uri',
      message: `SVG "${relPath}" contains a javascript: URI.`,
    })
  }
  if (SVG_EVENT_HANDLER_RE.test(text)) {
    violations.push({
      file: relPath,
      rule: 'svg-inline-event-handler',
      message: `SVG "${relPath}" contains an inline on<event>= handler.`,
    })
  }
  return violations
}

export function checkSvgHygiene(
  rootDir = REPO_ROOT,
  relRoots: readonly string[] = ['docs', 'assets'],
  maxBytes = MAX_SVG_BYTES,
): SvgHygieneSummary {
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
      rel => rel.toLowerCase().endsWith('.svg'),
      files,
      true,
    )
  }

  const unique = [...new Set(files.map(toPosix))].toSorted()
  const cleanScope =
    maxBytes === MAX_SVG_BYTES
      ? openCleanBlobScope(rootDir, index, 'svg-hygiene')
      : undefined
  const violations: SvgHygieneViolation[] = []
  let scannedFiles = 0
  for (const relFile of unique) {
    const absFile = path.resolve(rootDir, relFile)
    if (statSync(absFile).size > maxBytes) {
      continue
    }
    scannedFiles += 1
    if (cleanScope?.isClean(relFile)) {
      continue
    }
    const fileViolations = checkSvgContent(
      relFile,
      readFileSync(absFile, 'utf8'),
    )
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

export function runCheckSvgHygieneCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkSvgHygiene(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `SVG hygiene check passed (${summary.scannedFiles} SVG file(s) verified).`,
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
    'Scan docs/ and assets/ SVGs for XSS vectors (<script>, javascript: URIs, inline event handlers)',
  help: 'Usage: node check-svg-hygiene.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckSvgHygieneCli, meta)
}
