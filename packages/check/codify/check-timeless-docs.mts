#!/usr/bin/env node
/**
 * @file Enforce timeless documentation across `docs/`, `agents/`, and template
 *   docs: block dated entries, implementation-stage phase/wave/tier labels,
 *   rollout `vN` labels, and `shipped` phrasing, with deterministic `--fix`
 *   cleanup for mechanical cases.
 */

import { existsSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import {
  TIMELESS_DOCS_ALLOW_MARKER,
  checkTimelessDocsText,
  cleanTimelessDocsText,
  isTimelessDocPath,
} from '../../ai/catalog/hooks/vowen/shared/timeless-docs.mts'
import type {
  TimelessDocFixResult,
  TimelessDocRule,
  TimelessDocViolation,
} from '../../ai/catalog/hooks/vowen/shared/timeless-docs.mts'
import { openCleanBlobScope } from './blob-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  readFlagValue,
  readTextCached,
  toPosix,
} from './shared.mts'

export {
  TIMELESS_DOCS_ALLOW_MARKER,
  checkTimelessDocsText,
  cleanTimelessDocsText,
  isTimelessDocPath,
}
export type { TimelessDocFixResult, TimelessDocRule, TimelessDocViolation }

export interface TimelessDocSummary {
  ok: boolean
  scannedFiles: number
  violations: TimelessDocViolation[]
}

export interface TimelessDocOptions {
  roots?: readonly string[]
}

export const DEFAULT_TIMELESS_DOC_ROOTS: readonly string[] = [
  'docs',
  'agents',
  'template/base/conditional',
  'template/base/universal/docs',
]

function isScannableDocPath(rel: string): boolean {
  if (path.basename(rel) === 'CHANGELOG.md') {
    return false
  }
  if (rel.startsWith('docs/audit/')) {
    return false
  }
  if (rel.startsWith('template/base/conditional/')) {
    return rel.includes('/docs/')
  }
  return true
}

export function discoverTimelessDocFiles(
  rootDir = REPO_ROOT,
  relRoots: readonly string[] = DEFAULT_TIMELESS_DOC_ROOTS,
): string[] {
  const index = getActiveRepoFileIndex(rootDir)
  const files: string[] = []
  for (const relRoot of relRoots) {
    const absRoot = path.resolve(rootDir, relRoot)
    if (relRoot.endsWith('.md')) {
      if (existsSync(absRoot)) {
        const rel = toPosix(path.relative(rootDir, absRoot))
        if (isScannableDocPath(rel)) {
          files.push(rel)
        }
      }
      continue
    }
    if (!index && !existsSync(absRoot)) {
      continue
    }
    collectFiles(rootDir, absRoot, name => name.endsWith('.md'), files, true)
  }
  return [...new Set(files.map(toPosix).filter(isScannableDocPath))].toSorted()
}

export function checkTimelessDocs(
  rootDir = REPO_ROOT,
  options: TimelessDocOptions = {},
): TimelessDocSummary {
  const relRoots = options.roots ?? DEFAULT_TIMELESS_DOC_ROOTS
  const index = getActiveRepoFileIndex(rootDir)
  const unique = discoverTimelessDocFiles(rootDir, relRoots)
  const useCache = options.roots === undefined
  const cleanScope = useCache
    ? openCleanBlobScope(rootDir, index, 'timeless-docs')
    : undefined
  const violations: TimelessDocViolation[] = []

  for (const relFile of unique) {
    if (cleanScope?.isClean(relFile)) {
      continue
    }
    const hits = checkTimelessDocsText(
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

export function fixTimelessDocs(
  rootDir = REPO_ROOT,
  options: TimelessDocOptions & { dryRun?: boolean } = {},
): {
  changedFiles: string[]
  fixesApplied: number
  remaining: TimelessDocViolation[]
} {
  const relRoots = options.roots ?? DEFAULT_TIMELESS_DOC_ROOTS
  const dryRun = options.dryRun ?? false
  const unique = discoverTimelessDocFiles(rootDir, relRoots)
  const changedFiles: string[] = []
  let fixesApplied = 0
  const remaining: TimelessDocViolation[] = []

  for (const relFile of unique) {
    const before = readTextCached(rootDir, relFile)
    const result = cleanTimelessDocsText(before)
    const afterText = result.changed ? result.text : before
    if (result.changed) {
      changedFiles.push(relFile)
      fixesApplied += result.fixesApplied
      if (!dryRun) {
        writeFileSync(path.resolve(rootDir, relFile), afterText, 'utf8')
      }
    }
    remaining.push(...checkTimelessDocsText(relFile, afterText))
  }

  return { changedFiles, fixesApplied, remaining }
}

export function runCheckTimelessDocsCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const pathsRaw = readFlagValue(args, '--paths')
  const roots = pathsRaw
    ? pathsRaw
        .split(',')
        .map(entry => entry.trim())
        .filter(Boolean)
    : undefined
  const json = args.includes('--json')

  if (args.includes('--fix') || args.includes('--dry-run')) {
    const dryRun = args.includes('--dry-run')
    const result = fixTimelessDocs(rootDir, {
      ...(roots ? { roots } : {}),
      dryRun,
    })
    const ok = result.remaining.length === 0
    if (json) {
      console.log(JSON.stringify({ ok, dryRun, ...result }, null, 2))
    } else {
      const verb = dryRun ? 'Would update' : 'Updated'
      console.log(
        `${verb} ${result.changedFiles.length} file(s) (${result.fixesApplied} mechanical fix(es)); ${result.remaining.length} remaining finding(s).`,
      )
      for (const v of result.remaining) {
        console.error(`FAIL [${v.rule}] ${v.file}:${v.line}: ${v.message}`)
      }
    }
    return ok ? 0 : 1
  }

  const summary = checkTimelessDocs(rootDir, roots ? { roots } : {})
  if (json) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Timeless docs check passed (${summary.scannedFiles} file(s) scanned).`,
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
    'Block dated entries, implementation-stage phase/wave/tier labels, rollout vN tags, and shipped phrasing in docs (supports --fix)',
  help: 'Usage: node check-timeless-docs.mts [--paths a,b] [--fix] [--dry-run] [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckTimelessDocsCli, meta)
}
