#!/usr/bin/env node
/**
 * @file Enforce `mise.lock` supply-chain hygiene when present:
 *
 *   - Must declare a valid `lockfile_version`.
 *   - Every download `url` must use `https://` (no plaintext `http://`).
 *   - Every `checksum` must use a strong digest (`sha256:`/`sha512:`, no
 *     `md5:`/`sha1:`).
 *   - Must contain no Git merge conflict markers.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface MiseLockViolation {
  line: number
  rule:
    | 'mise-lock-missing-version'
    | 'mise-lock-plaintext-url'
    | 'mise-lock-weak-checksum'
    | 'mise-lock-conflict-marker'
  message: string
}

export interface MiseLockSummary {
  ok: boolean
  present: boolean
  violations: MiseLockViolation[]
}

const LOCKFILE_VERSION_RE = /^lockfile_version\s*=\s*\d+\b/u
const PLAINTEXT_URL_RE =
  /^url\s*=\s*['"]http:\/\/(?!(?:localhost|127\.0\.0\.1))/iu
const WEAK_CHECKSUM_RE = /^checksum\s*=\s*['"](?:md5|sha1):/iu
const CONFLICT_RE = /^(?:<<<<<<< |>>>>>>> )/u

export function checkMiseLockText(text: string): MiseLockViolation[] {
  const violations: MiseLockViolation[] = []
  const lines = text.split('\n')
  let hasVersion = false

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    if (CONFLICT_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'mise-lock-conflict-marker',
        message: 'Unresolved Git merge conflict marker in mise.lock.',
      })
      continue
    }
    if (LOCKFILE_VERSION_RE.test(trimmed)) {
      hasVersion = true
    }
    if (PLAINTEXT_URL_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'mise-lock-plaintext-url',
        message:
          'Plaintext http:// download URL in mise.lock is forbidden; use https://.',
      })
    }
    if (WEAK_CHECKSUM_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'mise-lock-weak-checksum',
        message:
          'Weak md5/sha1 checksum in mise.lock is forbidden; use sha256/sha512.',
      })
    }
  }
  if (!hasVersion) {
    violations.push({
      line: 1,
      rule: 'mise-lock-missing-version',
      message: 'mise.lock is missing a `lockfile_version` header.',
    })
  }
  return violations
}

export function checkMiseLock(rootDir = REPO_ROOT): MiseLockSummary {
  if (!hasRepoFile(rootDir, 'mise.lock')) {
    return { ok: true, present: false, violations: [] }
  }
  const violations = checkMiseLockText(readTextCached(rootDir, 'mise.lock'))
  return {
    ok: violations.length === 0,
    present: true,
    violations,
  }
}

export function runCheckMiseLockCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkMiseLock(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.present
        ? 'mise.lock check passed.'
        : 'mise.lock check passed (no mise.lock present).',
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] mise.lock:${v.line}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate mise.lock declares lockfile_version, uses HTTPS URLs, strong checksums, and has no conflict markers',
  help: 'Usage: node check-mise-lock.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckMiseLockCli, meta)
}
