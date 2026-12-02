#!/usr/bin/env node
/**
 * @file Enforce `.dockerignore` hygiene: require excluding `.git` and `.env`,
 *   forbid un-negating `.env` or `.git`, forbid duplicate patterns, Windows
 *   backslash separators, and CRLF line endings.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface DockerignoreViolation {
  file: string
  line: number
  rule:
    | 'dockerignore-crlf'
    | 'dockerignore-backslash-separator'
    | 'dockerignore-duplicate-pattern'
    | 'dockerignore-exposes-sensitive'
    | 'dockerignore-missing-sensitive-exclude'
  message: string
}

export interface DockerignoreSummary {
  ok: boolean
  present: boolean
  violations: DockerignoreViolation[]
}

const UNIGNORE_SENSITIVE_RE = /^!(?:\*\*\/)?(?:\.git|\.env(?:\..*)?)\b/u

export function checkDockerignoreText(
  relFile: string,
  text: string,
): DockerignoreViolation[] {
  const violations: DockerignoreViolation[] = []
  if (text.includes('\r\n')) {
    violations.push({
      file: relFile,
      line: 1,
      rule: 'dockerignore-crlf',
      message: `${relFile} contains CRLF line endings; normalize to LF.`,
    })
  }
  const seen = new Set<string>()
  let ignoresAll = false
  let ignoresGit = false
  let ignoresEnv = false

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
        rule: 'dockerignore-backslash-separator',
        message: `Use POSIX forward slashes in "${trimmed}".`,
      })
    }
    if (seen.has(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'dockerignore-duplicate-pattern',
        message: `Duplicate pattern "${trimmed}" in ${relFile}.`,
      })
    }
    seen.add(trimmed)

    if (UNIGNORE_SENSITIVE_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'dockerignore-exposes-sensitive',
        message: `Do not un-ignore sensitive path "${trimmed}" in ${relFile}.`,
      })
    }
    if (trimmed === '*' || trimmed === '**') {
      ignoresAll = true
    }
    if (/^(?:\*\*\/)?\.git(?:\/|$)/u.test(trimmed)) {
      ignoresGit = true
    }
    if (/^(?:\*\*\/)?\.env(?:\*|$)/u.test(trimmed)) {
      ignoresEnv = true
    }
  }

  if (!ignoresAll && !ignoresGit) {
    violations.push({
      file: relFile,
      line: 1,
      rule: 'dockerignore-missing-sensitive-exclude',
      message: `${relFile} should exclude ".git" from Docker build contexts.`,
    })
  }
  if (!ignoresAll && !ignoresEnv) {
    violations.push({
      file: relFile,
      line: 1,
      rule: 'dockerignore-missing-sensitive-exclude',
      message: `${relFile} should exclude ".env" files from Docker build contexts.`,
    })
  }
  return violations
}

export function checkDockerignore(rootDir = REPO_ROOT): DockerignoreSummary {
  if (!hasRepoFile(rootDir, '.dockerignore')) {
    return { ok: true, present: false, violations: [] }
  }
  const violations = checkDockerignoreText(
    '.dockerignore',
    readTextCached(rootDir, '.dockerignore'),
  )
  return { ok: violations.length === 0, present: true, violations }
}

export function runCheckDockerignoreCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkDockerignore(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.present
        ? 'Dockerignore check passed (.dockerignore verified).'
        : 'Dockerignore check passed (no .dockerignore present).',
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
    'Enforce .dockerignore hygiene (exclude .git/.env, no duplicates, backslashes, or CRLF)',
  help: 'Usage: node check-dockerignore.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckDockerignoreCli, meta)
}
