#!/usr/bin/env node
/**
 * @file Enforce Vowen's file-size caps under code-is-law: soft cap 500 lines
 *   (requires splitting or a justified `max-file-lines: <category>: <reason>`
 *   marker), hard cap 1000 lines (never exempted).
 */

import { existsSync, readdirSync } from 'node:fs'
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

export const DEFAULT_SOFT_LINE_CAP = 500
export const DEFAULT_HARD_LINE_CAP = 1000

export interface FileSizeViolation {
  file: string
  lines: number
  rule: 'exceeds-soft-line-cap' | 'exceeds-hard-line-cap'
  message: string
}

export interface FileSizeSummary {
  ok: boolean
  scannedFiles: number
  violations: FileSizeViolation[]
}

const HARD_CAP_MARKER_RE = /max-file-lines:\s*[a-z][a-z0-9-]*\s*:\s*\S+/u

function countTextLines(text: string): number {
  if (text.length === 0) {
    return 0
  }
  let lines = 0
  let pos = text.indexOf('\n')
  while (pos !== -1) {
    lines += 1
    pos = text.indexOf('\n', pos + 1)
  }
  if (text.charCodeAt(text.length - 1) !== 10) {
    lines += 1
  }
  return lines
}

export function checkFileSizeText(
  relPath: string,
  text: string,
  softCap = DEFAULT_SOFT_LINE_CAP,
  hardCap = DEFAULT_HARD_LINE_CAP,
): FileSizeViolation | undefined {
  const lines = countTextLines(text)
  if (lines > hardCap) {
    return {
      file: relPath,
      lines,
      rule: 'exceeds-hard-line-cap',
      message: `File "${relPath}" has ${lines} lines (hard cap ${hardCap}); split into smaller modules.`,
    }
  }
  if (lines > softCap && !HARD_CAP_MARKER_RE.test(text)) {
    return {
      file: relPath,
      lines,
      rule: 'exceeds-soft-line-cap',
      message: `File "${relPath}" has ${lines} lines (soft cap ${softCap}); split or document \`max-file-lines: <category>: <reason>\`.`,
    }
  }
  return undefined
}

export function resolveDefaultFileSizeRoots(rootDir: string): string[] {
  const roots = ['packages/check/codify', 'scripts']
  const packagesDir = path.resolve(rootDir, 'packages')
  if (existsSync(packagesDir)) {
    try {
      for (const entry of readdirSync(packagesDir, {
        withFileTypes: true,
      }).toSorted((a, b) => a.name.localeCompare(b.name))) {
        if (!entry.isDirectory()) {
          continue
        }
        const scriptsDir = path.join(packagesDir, entry.name, 'scripts')
        if (existsSync(scriptsDir)) {
          roots.push(`packages/${entry.name}/scripts`)
        }
      }
    } catch {
      // Ignore unreadable packages directory.
    }
  }
  return roots
}

export function checkFileSizes(
  rootDir = REPO_ROOT,
  options: {
    roots?: readonly string[]
    softCap?: number
    hardCap?: number
  } = {},
): FileSizeSummary {
  const roots = options.roots ?? resolveDefaultFileSizeRoots(rootDir)
  const softCap = options.softCap ?? DEFAULT_SOFT_LINE_CAP
  const hardCap = options.hardCap ?? DEFAULT_HARD_LINE_CAP
  const index = getActiveRepoFileIndex(rootDir)
  const files: string[] = []
  for (const relRoot of roots) {
    collectFiles(
      rootDir,
      path.resolve(rootDir, relRoot),
      rel =>
        rel.endsWith('.mts') &&
        !rel.endsWith('.test.mts') &&
        !rel.endsWith('.generated.mts'),
      files,
      true,
    )
  }
  const unique = [...new Set(files.map(toPosix))]
    .filter(rel => !rel.includes('/vendor/'))
    .toSorted()
  const defaultCaps =
    softCap === DEFAULT_SOFT_LINE_CAP && hardCap === DEFAULT_HARD_LINE_CAP
  const cleanScope = defaultCaps
    ? openCleanBlobScope(rootDir, index, 'file-size')
    : undefined
  const violations: FileSizeViolation[] = []
  for (const relFile of unique) {
    if (cleanScope?.isClean(relFile)) {
      continue
    }
    const hit = checkFileSizeText(
      relFile,
      readTextCached(rootDir, relFile),
      softCap,
      hardCap,
    )
    if (hit) {
      violations.push(hit)
    } else {
      cleanScope?.markClean(relFile)
    }
  }
  cleanScope?.flush()
  return {
    ok: violations.length === 0,
    scannedFiles: unique.length,
    violations: violations.map(v => ({
      fixCommand: 'node packages/check/codify/check-file-size.mts --json',
      ...v,
    })),
  }
}

export function runCheckFileSizeCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkFileSizes(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `File size check passed (${summary.scannedFiles} file(s) within ${DEFAULT_SOFT_LINE_CAP}-line soft cap).`,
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
    'Enforce 500-line soft cap and 1000-line hard cap on code-is-law TypeScript modules',
  help: 'Usage: node check-file-size.mts [--json]',
  json: 'native',
  intents: ['check file size'],
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckFileSizeCli, meta)
}
