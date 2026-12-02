/**
 * @file Shared reading for the checks asserting an enforcer ships tests, so
 *   the hook and lint-rule checks cannot disagree on what counts as one.
 */

import { existsSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

import { HOOK_TEST_DIRS, LINT_RULE_TEST_DIRS, REPO_ROOT } from '../paths.mts'

// The fires-case plus the does-not-fire case. Below two it is provably token.
export const MIN_HOOK_CASES = 2

export interface TestGap {
  readonly kind: 'hook' | 'rule'
  readonly name: string
  readonly reason: string
}

// Fixture tests force ownership so the scanners run outside the vowen.
export interface ScanOptions {
  readonly ownsRelocatedTests?: boolean | undefined
}

export function listEnforcerDirs(dir: string): string[] {
  try {
    return readdirSync(dir).filter(n => {
      if (n === '_shared' || n.startsWith('.')) {
        return false
      }
      try {
        return statSync(path.join(dir, n)).isDirectory()
      } catch {
        return false
      }
    })
  } catch {
    return []
  }
}

/**
 * Resolved relative to the scanned repoRoot, so a temp-dir fixture finds its
 * own test tree rather than the live vowen's.
 */
export function findHookTest(
  repoRoot: string,
  name: string,
): string | undefined {
  for (let i = 0, { length } = HOOK_TEST_DIRS; i < length; i += 1) {
    const rel = path.relative(REPO_ROOT, HOOK_TEST_DIRS[i]!)
    for (const suffix of [
      `${name}.test.mts`,
      path.join(name, 'index.test.mts'),
    ]) {
      const candidate = path.join(repoRoot, rel, suffix)
      if (existsSync(candidate)) {
        return candidate
      }
    }
  }
  return undefined
}

/**
 * Every recognized home. A rule may split pure unit coverage from a subprocess
 * RuleTester smoke, and either file may own the case table.
 */
export function findRuleTests(repoRoot: string, id: string): string[] {
  const found: string[] = []
  for (let i = 0, { length } = LINT_RULE_TEST_DIRS; i < length; i += 1) {
    const rel = path.relative(REPO_ROOT, LINT_RULE_TEST_DIRS[i]!)
    for (const suffix of [`${id}.test.mts`, path.join(id, 'index.test.mts')]) {
      const candidate = path.join(repoRoot, rel, suffix)
      if (existsSync(candidate)) {
        found.push(candidate)
      }
    }
  }
  return found
}

function skipTrivia(source: string, start: number): number {
  let cursor = start
  while (cursor < source.length) {
    if (/\s/.test(source[cursor]!)) {
      cursor += 1
      continue
    }
    if (source.startsWith('//', cursor)) {
      const newline = source.indexOf('\n', cursor + 2)
      return newline === -1 ? source.length : skipTrivia(source, newline + 1)
    }
    if (source.startsWith('/*', cursor)) {
      const close = source.indexOf('*/', cursor + 2)
      return close === -1 ? source.length : skipTrivia(source, close + 2)
    }
    break
  }
  return cursor
}

export function countTestCases(src: string): number {
  // The two vitest identifiers, an optional `.each(...)`, then the paren that
  // opens the case callback.
  const matches = src.match(/^\s*(?:it|test)\s*(?:\.each\([^)]*\))?\s*\(/gm)
  return matches ? matches.length : 0
}

function hasNonEmptyRuleArm(source: string, arm: 'invalid' | 'valid'): boolean {
  const property = new RegExp(`^\\s*${arm}\\s*:\\s*\\[`, 'gm')
  for (const match of source.matchAll(property)) {
    const open = match.index + match[0].lastIndexOf('[')
    const firstCase = skipTrivia(source, open + 1)
    if (source.charCodeAt(firstCase) !== 93 /* ']' */) {
      return true
    }
  }
  return false
}

// Comments, strings and empty arrays are not executable coverage.
export function hasBothRuleArms(src: string): boolean {
  return hasNonEmptyRuleArm(src, 'valid') && hasNonEmptyRuleArm(src, 'invalid')
}
