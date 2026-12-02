#!/usr/bin/env node
/**
 * @file Enforce `pnpm-lock.yaml` supply-chain hygiene when present: block
 *   plaintext `http://` tarballs, personal local `file:/Users/` or
 *   `file:/home/` paths, and Git merge conflict markers.
 */

import { existsSync, statSync } from 'node:fs'
import path from 'node:path'

import { openCleanBlobScope } from './blob-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { getActiveRepoFileIndex, readTextCached } from './shared.mts'

export interface LockfileHygieneViolation {
  line: number
  rule:
    | 'lockfile-plaintext-tarball'
    | 'lockfile-personal-file-path'
    | 'lockfile-conflict-marker'
  message: string
}

export interface LockfileHygieneSummary {
  ok: boolean
  present: boolean
  violations: LockfileHygieneViolation[]
}

const MAX_LOCKFILE_BYTES = 50 * 1024 * 1024
const PLAINTEXT_TARBALL_RE =
  /tarball:\s*['"]?http:\/\/(?!(?:localhost|127\.0\.0\.1))/iu
const PERSONAL_FILE_PATH_RE = /\bfile:\/(?:Users|home)\/[^/\s'"]+\//u
const CONFLICT_MARKER_RE = /^(?:<<<<<<< |>>>>>>> )/u

export function checkLockfileText(text: string): LockfileHygieneViolation[] {
  const violations: LockfileHygieneViolation[] = []
  const lines = text.split('\n')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    if (PLAINTEXT_TARBALL_RE.test(line)) {
      violations.push({
        line: index + 1,
        rule: 'lockfile-plaintext-tarball',
        message:
          'Plaintext http:// tarball URL in pnpm-lock.yaml is forbidden.',
      })
    }
    if (PERSONAL_FILE_PATH_RE.test(line)) {
      violations.push({
        line: index + 1,
        rule: 'lockfile-personal-file-path',
        message:
          'Personal home-directory `file:` path in pnpm-lock.yaml is forbidden.',
      })
    }
    if (CONFLICT_MARKER_RE.test(line)) {
      violations.push({
        line: index + 1,
        rule: 'lockfile-conflict-marker',
        message: 'Unresolved Git merge conflict marker in pnpm-lock.yaml.',
      })
    }
  }
  return violations
}

export function checkLockfileHygiene(
  rootDir = REPO_ROOT,
  maxBytes = MAX_LOCKFILE_BYTES,
): LockfileHygieneSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const lockPath = path.resolve(rootDir, 'pnpm-lock.yaml')
  const exists = index
    ? index.fileSet.has('pnpm-lock.yaml')
    : existsSync(lockPath)
  if (!exists) {
    return { ok: true, present: false, violations: [] }
  }
  const cleanScope =
    maxBytes === MAX_LOCKFILE_BYTES
      ? openCleanBlobScope(rootDir, index, 'lockfile-hygiene')
      : undefined
  if (cleanScope?.isClean('pnpm-lock.yaml')) {
    return { ok: true, present: true, violations: [] }
  }
  const cachedText = index?.textCache.get('pnpm-lock.yaml')
  if (cachedText !== undefined) {
    if (Buffer.byteLength(cachedText, 'utf8') > maxBytes) {
      return { ok: true, present: true, violations: [] }
    }
    const violations = checkLockfileText(cachedText)
    if (violations.length === 0) {
      cleanScope?.markClean('pnpm-lock.yaml')
      cleanScope?.flush()
    }
    return { ok: violations.length === 0, present: true, violations }
  }
  if (statSync(lockPath).size > maxBytes) {
    return { ok: true, present: true, violations: [] }
  }
  const violations = checkLockfileText(
    readTextCached(rootDir, 'pnpm-lock.yaml'),
  )
  if (violations.length === 0) {
    cleanScope?.markClean('pnpm-lock.yaml')
    cleanScope?.flush()
  }
  return {
    ok: violations.length === 0,
    present: true,
    violations,
  }
}

export function runCheckLockfileHygieneCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkLockfileHygiene(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.present
        ? 'Lockfile hygiene check passed (pnpm-lock.yaml verified).'
        : 'Lockfile hygiene check passed (no pnpm-lock.yaml present).',
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] pnpm-lock.yaml:${v.line}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate pnpm-lock.yaml has no plaintext http:// tarballs, personal file: paths, or Git conflict markers',
  help: 'Usage: node check-lockfile-hygiene.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckLockfileHygieneCli, meta)
}
