#!/usr/bin/env node
/**
 * @file Enforce `.vowen/snippets.lock.json` integrity when present:
 *
 *   - Valid JSON object with positive integer `schemaVersion`.
 *   - Every `files[path].sha256` and `sources[group][path]` entry must be a valid
 *     64-character lowercase hex SHA-256 digest.
 *   - Every target path listed under `files` must exist on disk.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export interface SnippetsLockViolation {
  rule:
    | 'snippets-lock-invalid-json'
    | 'snippets-lock-invalid-version'
    | 'snippets-lock-invalid-sha256'
    | 'snippets-lock-missing-file'
  target: string
  message: string
}

export interface SnippetsLockSummary {
  ok: boolean
  present: boolean
  checkedFiles: number
  violations: SnippetsLockViolation[]
}

const SHA256_RE = /^[a-f0-9]{64}$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function checkSnippetsLockText(
  rawText: string,
  rootDir: string,
): { checkedFiles: number; violations: SnippetsLockViolation[] } {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return {
      checkedFiles: 0,
      violations: [
        {
          rule: 'snippets-lock-invalid-json',
          target: '.vowen/snippets.lock.json',
          message: `Invalid JSON: ${String(error)}`,
        },
      ],
    }
  }
  if (!isRecord(parsed)) {
    return {
      checkedFiles: 0,
      violations: [
        {
          rule: 'snippets-lock-invalid-json',
          target: '.vowen/snippets.lock.json',
          message: '.vowen/snippets.lock.json root must be a JSON object.',
        },
      ],
    }
  }

  const violations: SnippetsLockViolation[] = []
  const sv = parsed['schemaVersion']
  if (typeof sv !== 'number' || !Number.isInteger(sv) || sv < 1) {
    violations.push({
      rule: 'snippets-lock-invalid-version',
      target: 'schemaVersion',
      message:
        '.vowen/snippets.lock.json must declare a positive integer schemaVersion.',
    })
  }

  if (isRecord(parsed['sources'])) {
    for (const [group, entries] of Object.entries(parsed['sources'])) {
      if (!isRecord(entries)) {
        continue
      }
      for (const [srcPath, digest] of Object.entries(entries)) {
        if (typeof digest !== 'string' || !SHA256_RE.test(digest)) {
          violations.push({
            rule: 'snippets-lock-invalid-sha256',
            target: `sources.${group}.${srcPath}`,
            message: `Invalid SHA-256 digest for source "${srcPath}".`,
          })
        }
      }
    }
  }

  let checkedFiles = 0
  if (isRecord(parsed['files'])) {
    for (const [relTarget, meta] of Object.entries(parsed['files'])) {
      checkedFiles += 1
      const sha = isRecord(meta) ? meta['sha256'] : undefined
      if (typeof sha !== 'string' || !SHA256_RE.test(sha)) {
        violations.push({
          rule: 'snippets-lock-invalid-sha256',
          target: relTarget,
          message: `Invalid SHA-256 digest for locked file "${relTarget}".`,
        })
      }
      if (!existsSync(path.resolve(rootDir, relTarget))) {
        violations.push({
          rule: 'snippets-lock-missing-file',
          target: relTarget,
          message: `Locked snippet target "${relTarget}" does not exist on disk.`,
        })
      }
    }
  }
  return { checkedFiles, violations }
}

export function checkSnippetsLock(rootDir = REPO_ROOT): SnippetsLockSummary {
  const lockPath = path.resolve(rootDir, '.vowen/snippets.lock.json')
  if (!existsSync(lockPath)) {
    return { ok: true, present: false, checkedFiles: 0, violations: [] }
  }
  const { checkedFiles, violations } = checkSnippetsLockText(
    readFileSync(lockPath, 'utf8'),
    rootDir,
  )
  return {
    ok: violations.length === 0,
    present: true,
    checkedFiles,
    violations,
  }
}

export function runCheckSnippetsLockCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkSnippetsLock(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.present
        ? `Snippets lock check passed (${summary.checkedFiles} file(s) verified).`
        : 'Snippets lock check passed (no .vowen/snippets.lock.json present).',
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
    'Validate .vowen/snippets.lock.json SHA-256 digests and target file existence',
  help: 'Usage: node check-snippets-lock.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckSnippetsLockCli, meta)
}
