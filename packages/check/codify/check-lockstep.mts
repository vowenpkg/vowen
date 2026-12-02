#!/usr/bin/env node
/**
 * @file Enforce machine-readable lock-step integrity under `.vowen/lockstep.json`
 *   and `.vowen/lockstep/*.json`: valid JSON structure, valid row statuses, and
 *   rejection of reintroduced `category: "rejected"` entries (must stay
 *   `status: "opt-out"`).
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export interface LockstepViolation {
  file: string
  rule:
    | 'invalid-lockstep-json'
    | 'invalid-lockstep-status'
    | 'rejected-row-reintroduced'
    | 'lockstep-mirror-drift'
    | 'lockstep-mirror-missing'
  target?: string
  message: string
}

export interface LockstepMirrorPair {
  readonly source: string
  readonly target: string
}

export const BUILTIN_LOCKSTEP_MIRRORS: readonly LockstepMirrorPair[] = [
  {
    source: '.github/workflows/node-security-bot.yml',
    target: 'packages/ship/github/workflows/node-security-bot.yml',
  },
]

export interface LockstepCheckSummary {
  ok: boolean
  checkedFiles: number
  checkedRows: number
  violations: LockstepViolation[]
}

const VALID_LOCKSTEP_STATUSES = new Set([
  'implemented',
  'planned',
  'in-progress',
  'partial',
  'opt-out',
  'deferred',
  'not-applicable',
  'gap',
  'diverged',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function extractRows(parsed: unknown): unknown[] | null {
  if (Array.isArray(parsed)) {
    return parsed
  }
  if (!isRecord(parsed)) {
    return null
  }
  for (const key of ['entries', 'rows', 'items', 'features']) {
    if (Array.isArray(parsed[key])) {
      return parsed[key] as unknown[]
    }
  }
  return []
}

export function validateLockstepText(
  relPath: string,
  rawText: string,
): { checkedRows: number; violations: LockstepViolation[] } {
  const violations: LockstepViolation[] = []
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    violations.push({
      file: relPath,
      rule: 'invalid-lockstep-json',
      message: `Invalid JSON in "${relPath}": ${String(error)}`,
    })
    return { checkedRows: 0, violations }
  }

  const rows = extractRows(parsed)
  if (rows === null) {
    violations.push({
      file: relPath,
      rule: 'invalid-lockstep-json',
      message: `Lockstep file "${relPath}" must be a JSON object or array of entries.`,
    })
    return { checkedRows: 0, violations }
  }

  let checkedRows = 0
  for (let index = 0, { length } = rows; index < length; index += 1) {
    const row = rows[index]
    if (!isRecord(row)) {
      continue
    }
    checkedRows += 1
    const id =
      typeof row['id'] === 'string'
        ? row['id']
        : typeof row['name'] === 'string'
          ? row['name']
          : `row[${index}]`
    const status = typeof row['status'] === 'string' ? row['status'] : ''
    const category = typeof row['category'] === 'string' ? row['category'] : ''

    if (status && !VALID_LOCKSTEP_STATUSES.has(status)) {
      violations.push({
        file: relPath,
        rule: 'invalid-lockstep-status',
        target: id,
        message: `Lockstep entry "${id}" has unknown status "${status}".`,
      })
    }
    if (category === 'rejected' && status !== 'opt-out') {
      violations.push({
        file: relPath,
        rule: 'rejected-row-reintroduced',
        target: id,
        message: `Rejected lockstep entry "${id}" must keep status "opt-out" (saw "${status || '(missing)'}").`,
      })
    }
  }

  return { checkedRows, violations }
}

export function checkLockstep(rootDir = REPO_ROOT): LockstepCheckSummary {
  const candidates: string[] = []
  if (existsSync(path.resolve(rootDir, '.vowen/lockstep.json'))) {
    candidates.push('.vowen/lockstep.json')
  }
  const lockstepDir = path.resolve(rootDir, '.vowen/lockstep')
  if (existsSync(lockstepDir)) {
    for (const entry of readdirSync(lockstepDir).toSorted()) {
      if (entry.endsWith('.json')) {
        candidates.push(`.vowen/lockstep/${entry}`)
      }
    }
  }

  const violations: LockstepViolation[] = []
  let checkedRows = 0
  const mirrorPairs: LockstepMirrorPair[] = [...BUILTIN_LOCKSTEP_MIRRORS]
  for (const relPath of candidates) {
    const rawText = readFileSync(path.resolve(rootDir, relPath), 'utf8')
    const res = validateLockstepText(relPath, rawText)
    checkedRows += res.checkedRows
    violations.push(...res.violations)
    try {
      const parsed = JSON.parse(rawText) as { mirrors?: unknown }
      if (Array.isArray(parsed?.mirrors)) {
        for (const entry of parsed.mirrors) {
          if (
            isRecord(entry) &&
            typeof entry['source'] === 'string' &&
            typeof entry['target'] === 'string'
          ) {
            mirrorPairs.push({
              source: entry['source'],
              target: entry['target'],
            })
          }
        }
      }
    } catch {
      // Invalid JSON already reported by validateLockstepText.
    }
  }

  let checkedMirrors = 0
  for (const pair of mirrorPairs) {
    const srcAbs = path.resolve(rootDir, pair.source)
    const dstAbs = path.resolve(rootDir, pair.target)
    const srcExists = existsSync(srcAbs)
    const dstExists = existsSync(dstAbs)
    if (!srcExists && !dstExists) {
      continue
    }
    checkedMirrors += 1
    if (!srcExists || !dstExists) {
      violations.push({
        file: pair.target,
        rule: 'lockstep-mirror-missing',
        target: pair.source,
        message: `Lockstep mirror pair incomplete: "${pair.source}" (${srcExists ? 'present' : 'missing'}) vs "${pair.target}" (${dstExists ? 'present' : 'missing'}).`,
      })
      continue
    }
    const srcText = readFileSync(srcAbs, 'utf8')
    const dstText = readFileSync(dstAbs, 'utf8')
    if (srcText !== dstText) {
      violations.push({
        file: pair.target,
        rule: 'lockstep-mirror-drift',
        target: pair.source,
        message: `Lockstep mirror drift between "${pair.source}" and "${pair.target}"; sync both files to be byte-identical.`,
      })
    }
  }

  return {
    ok: violations.length === 0,
    checkedFiles: candidates.length + checkedMirrors,
    checkedRows,
    violations: violations.map(v => ({
      fixCommand: 'node .vowen/scripts/lockstep.mts',
      ...v,
    })),
  }
}

export function runCheckLockstepCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkLockstep(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Lockstep check passed (${summary.checkedFiles} file(s), ${summary.checkedRows} row(s) verified).`,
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
    'Validate .vowen/lockstep.json and .vowen/lockstep/*.json schema, statuses, and rejected opt-out invariants',
  help: 'Usage: node check-lockstep.mts [--json]',
  json: 'native',
  intents: ['check lockstep', 'validate lockstep'],
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckLockstepCli, meta)
}
