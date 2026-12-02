#!/usr/bin/env node
/**
 * @file Enforce test and source runtime hygiene under code-is-law:
 *
 *   - Block focused `.only(` calls (`test.only`, `it.only`, `describe.only`) in
 *     `test/`.
 *   - Block stray `debugger` statements across `src/`, `scripts/`,
 *     `packages/check/`, and `test/`.
 */

import { existsSync, readFileSync } from 'node:fs'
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

export interface TestHygieneViolation {
  file: string
  line: number
  rule: 'focused-test-only' | 'debugger-statement'
  message: string
}

export interface TestHygieneSummary {
  ok: boolean
  scannedFiles: number
  violations: TestHygieneViolation[]
}

const FOCUSED_TEST_RE = /^\s*(?:await\s+)?(?:test|it|describe)\.only\s*\(/u
const DEBUGGER_STMT_RE = /^\s*debugger\s*;?\s*(?:\/\/.*)?$/u

export function scanTestHygieneText(
  relPath: string,
  text: string,
  isTestFile: boolean,
): TestHygieneViolation[] {
  if (!text.includes('debugger') && (!isTestFile || !text.includes('.only'))) {
    return []
  }
  const lines = text.split('\n')
  const violations: TestHygieneViolation[] = []
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    const trimmed = line.trimStart()
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) {
      continue
    }
    if (isTestFile && FOCUSED_TEST_RE.test(line)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'focused-test-only',
        message:
          'Focused `.only()` call skips sibling tests; remove `.only` before committing.',
      })
    }
    if (DEBUGGER_STMT_RE.test(line)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'debugger-statement',
        message: 'Stray `debugger` statement must not be committed.',
      })
    }
  }
  return violations
}

function isTestSourceName(name: string): boolean {
  return (
    (name.endsWith('.mts') && !name.endsWith('.generated.mts')) ||
    name.endsWith('.ts') ||
    name.endsWith('.mjs') ||
    name.endsWith('.js')
  )
}

export function checkTestHygiene(
  rootDir = REPO_ROOT,
  roots: readonly string[] = ['test', 'src', 'scripts', 'packages/check'],
): TestHygieneSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const trackedSet = getGitTrackedFileSet(rootDir)
  const cleanScope = trackedSet
    ? openCleanBlobScope(rootDir, index, 'test-hygiene')
    : undefined
  const uncached: string[] = []
  let uncachedTracked = 0
  let scannedFiles = 0

  if (index) {
    for (const relRoot of roots) {
      const normalized = toPosix(relRoot).replace(/\/+$/u, '')
      const slash = normalized.indexOf('/')
      const secondSlash = slash === -1 ? -1 : normalized.indexOf('/', slash + 1)
      const bucket =
        slash === -1
          ? index.byTopDir.get(normalized)
          : secondSlash === -1
            ? index.bySubDir.get(normalized)
            : index.bySubDir.get(normalized.slice(0, secondSlash))
      if (!bucket) {
        continue
      }
      const prefix = secondSlash === -1 ? '' : `${normalized}/`
      for (const item of bucket) {
        if (
          (prefix && !item.rel.startsWith(prefix)) ||
          !isTestSourceName(item.base)
        ) {
          continue
        }
        scannedFiles += 1
        if (cleanScope?.isClean(item.rel)) {
          continue
        }
        uncached.push(item.rel)
        if (trackedSet?.has(item.rel) && !index.textCache.has(item.rel)) {
          uncachedTracked += 1
        }
      }
    }
  } else {
    const files: string[] = []
    for (const relRoot of roots) {
      const absRoot = path.resolve(rootDir, relRoot)
      if (!existsSync(absRoot)) {
        continue
      }
      collectFiles(rootDir, absRoot, isTestSourceName, files, true)
    }
    const unique = new Set<string>()
    for (const rel of files) {
      unique.add(rel.includes('\\') ? toPosix(rel) : rel)
    }
    scannedFiles = unique.size
    for (const relFile of unique) {
      uncached.push(relFile)
      if (trackedSet?.has(relFile)) {
        uncachedTracked += 1
      }
    }
  }
  const grepMatches =
    trackedSet && uncachedTracked > 250
      ? gitGrepFixedFiles(rootDir, ['debugger', '.only'], roots)
      : undefined
  const candidates: string[] = []
  for (const relFile of uncached) {
    if (grepMatches && trackedSet?.has(relFile) && !grepMatches.has(relFile)) {
      cleanScope?.markClean(relFile)
      continue
    }
    candidates.push(relFile)
  }
  const violations: TestHygieneViolation[] = []
  const orderedCandidates =
    candidates.length > 1 ? candidates.toSorted() : candidates
  for (const relFile of orderedCandidates) {
    const isTestFile =
      relFile.startsWith('test/') && /\.test\.[cm]?[jt]s$/u.test(relFile)
    const cached = index?.textCache.get(relFile)
    let fileViolations: TestHygieneViolation[]
    if (cached !== undefined) {
      fileViolations = scanTestHygieneText(relFile, cached, isTestFile)
    } else {
      const buf = readFileSync(path.resolve(rootDir, relFile))
      if (
        !buf.includes('debugger') &&
        (!isTestFile || !buf.includes('.only'))
      ) {
        cleanScope?.markClean(relFile)
        continue
      }
      fileViolations = scanTestHygieneText(
        relFile,
        buf.toString('utf8'),
        isTestFile,
      )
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

export function runCheckTestHygieneCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkTestHygiene(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Test hygiene check passed (${summary.scannedFiles} file(s) scanned).`,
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
    'Block focused test.only/it.only/describe.only calls and stray debugger statements',
  help: 'Usage: node check-test-hygiene.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckTestHygieneCli, meta)
}
