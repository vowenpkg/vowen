#!/usr/bin/env node
/**
 * @file Enforce `.config/git-authors.json` denylist integrity when present:
 *
 *   - Valid JSON object with non-empty `denylist.emails` and `denylist.names`.
 *   - No empty strings or duplicate entries within `denylist.emails` or
 *     `denylist.names`.
 *   - Core sentinel entries (`*@example.com` and `claude code`) remain intact.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface GitAuthorsViolation {
  rule:
    | 'git-authors-invalid-json'
    | 'git-authors-empty-denylist'
    | 'git-authors-invalid-entry'
    | 'git-authors-duplicate-entry'
    | 'git-authors-missing-sentinel'
  target: string
  message: string
}

export interface GitAuthorsSummary {
  ok: boolean
  present: boolean
  violations: GitAuthorsViolation[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function checkStringArray(
  raw: unknown,
  label: string,
  violations: GitAuthorsViolation[],
): Set<string> {
  const seen = new Set<string>()
  if (!Array.isArray(raw) || raw.length === 0) {
    violations.push({
      rule: 'git-authors-empty-denylist',
      target: label,
      message: `${label} must be a non-empty array of strings.`,
    })
    return seen
  }
  for (const item of raw) {
    const val = typeof item === 'string' ? item.trim() : ''
    if (!val) {
      violations.push({
        rule: 'git-authors-invalid-entry',
        target: label,
        message: `${label} contains an empty or non-string entry.`,
      })
      continue
    }
    const norm = val.toLowerCase()
    if (seen.has(norm)) {
      violations.push({
        rule: 'git-authors-duplicate-entry',
        target: `${label}:${val}`,
        message: `Duplicate entry "${val}" in ${label}.`,
      })
    } else {
      seen.add(norm)
    }
  }
  return seen
}

export function checkGitAuthorsText(rawText: string): GitAuthorsViolation[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return [
      {
        rule: 'git-authors-invalid-json',
        target: '.config/git-authors.json',
        message: `Invalid JSON: ${String(error)}`,
      },
    ]
  }
  if (!isRecord(parsed) || !isRecord(parsed['denylist'])) {
    return [
      {
        rule: 'git-authors-invalid-json',
        target: '.config/git-authors.json',
        message:
          '.config/git-authors.json must be a JSON object with a "denylist" object.',
      },
    ]
  }
  const violations: GitAuthorsViolation[] = []
  const emails = checkStringArray(
    parsed['denylist']['emails'],
    'denylist.emails',
    violations,
  )
  const names = checkStringArray(
    parsed['denylist']['names'],
    'denylist.names',
    violations,
  )
  if (emails.size > 0 && !emails.has('*@example.com')) {
    violations.push({
      rule: 'git-authors-missing-sentinel',
      target: 'denylist.emails',
      message:
        'denylist.emails must retain core placeholder sentinel "*@example.com".',
    })
  }
  if (names.size > 0 && !names.has('claude code')) {
    violations.push({
      rule: 'git-authors-missing-sentinel',
      target: 'denylist.names',
      message: 'denylist.names must retain core AI sentinel "claude code".',
    })
  }
  return violations
}

export function checkGitAuthors(rootDir = REPO_ROOT): GitAuthorsSummary {
  if (!hasRepoFile(rootDir, '.config/git-authors.json')) {
    return { ok: true, present: false, violations: [] }
  }
  const violations = checkGitAuthorsText(
    readTextCached(rootDir, '.config/git-authors.json'),
  )
  return {
    ok: violations.length === 0,
    present: true,
    violations,
  }
}

export function runCheckGitAuthorsCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkGitAuthors(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.present
        ? 'Git authors policy check passed.'
        : 'Git authors policy check passed (no .config/git-authors.json present).',
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.target}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate .config/git-authors.json denylist integrity, deduplication, and core placeholder/AI sentinels',
  help: 'Usage: node check-git-authors.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckGitAuthorsCli, meta)
}
