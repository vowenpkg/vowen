#!/usr/bin/env node
/**
 * @file Enforce SQL migration and query safety hygiene: flag unguarded
 *   `DELETE`/`UPDATE` statements without `WHERE`, destructive `DROP DATABASE` /
 *   `DROP SCHEMA ... CASCADE`, overly broad `GRANT ALL` to `PUBLIC` / `'%'`,
 *   and hardcoded SQL passwords.
 */

import { discoverTargetFiles } from './rule-engine.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { readTextCached } from './shared.mts'

export interface SqlHygieneViolation {
  file: string
  line: number
  rule:
    | 'sql-unbounded-delete'
    | 'sql-unbounded-update'
    | 'sql-destructive-drop'
    | 'sql-broad-grant'
    | 'sql-hardcoded-password'
  message: string
}

export interface SqlHygieneSummary {
  ok: boolean
  checkedFiles: number
  violations: SqlHygieneViolation[]
}

const DESTRUCTIVE_DROP_RE = /\bDROP\s+(?:DATABASE|SCHEMA\s+\S+\s+CASCADE)\b/iu
const BROAD_GRANT_RE =
  /\bGRANT\s+ALL\b[^;]*\bTO\s+(?:PUBLIC|['"]?%['"]?|['"][^'"]+['"]@['"]%['"])/iu
const HARDCODED_PW_RE =
  /\b(?:IDENTIFIED\s+BY|WITH\s+(?:ENCRYPTED\s+)?PASSWORD)\s+'[^'$][^']*'/iu

function lineAtOffset(text: string, offset: number): number {
  let line = 1
  for (let i = 0; i < offset; i += 1) {
    if (text[i] === '\n') {
      line += 1
    }
  }
  return line
}

export function checkSqlText(
  relFile: string,
  text: string,
): SqlHygieneViolation[] {
  const violations: SqlHygieneViolation[] = []
  const stripped = text
    .replace(/--[^\n]*/gu, match => ' '.repeat(match.length))
    .replace(/\/\*[\s\S]*?\*\//gu, match => match.replace(/[^\n]/gu, ' '))

  let offset = 0
  for (const part of stripped.split(';')) {
    const stmt = part.trim()
    if (stmt.length > 0) {
      const startOffset = offset + part.indexOf(stmt)
      const line = lineAtOffset(stripped, startOffset)
      if (/^DELETE\s+FROM\b/iu.test(stmt) && !/\bWHERE\b/iu.test(stmt)) {
        violations.push({
          file: relFile,
          line,
          rule: 'sql-unbounded-delete',
          message: 'DELETE FROM statement without a WHERE clause.',
        })
      }
      if (/^UPDATE\s+\S+\s+SET\b/iu.test(stmt) && !/\bWHERE\b/iu.test(stmt)) {
        violations.push({
          file: relFile,
          line,
          rule: 'sql-unbounded-update',
          message: 'UPDATE ... SET statement without a WHERE clause.',
        })
      }
      if (DESTRUCTIVE_DROP_RE.test(stmt)) {
        violations.push({
          file: relFile,
          line,
          rule: 'sql-destructive-drop',
          message:
            'Avoid destructive DROP DATABASE or DROP SCHEMA CASCADE in committed SQL.',
        })
      }
      if (BROAD_GRANT_RE.test(stmt)) {
        violations.push({
          file: relFile,
          line,
          rule: 'sql-broad-grant',
          message: 'Avoid GRANT ALL to PUBLIC or wildcard "%" host.',
        })
      }
      if (HARDCODED_PW_RE.test(stmt)) {
        violations.push({
          file: relFile,
          line,
          rule: 'sql-hardcoded-password',
          message: 'Avoid hardcoded literal passwords in SQL statements.',
        })
      }
    }
    offset += part.length + 1
  }
  return violations
}

export function checkSqlHygiene(rootDir = REPO_ROOT): SqlHygieneSummary {
  const files = discoverTargetFiles(rootDir, { kind: 'exts', exts: ['.sql'] })
  const violations: SqlHygieneViolation[] = []
  for (const rel of files) {
    violations.push(...checkSqlText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles: files.length, violations }
}

export function runCheckSqlHygieneCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkSqlHygiene(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `SQL hygiene check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce SQL hygiene (guarded DELETE/UPDATE, no DROP DATABASE/CASCADE, no GRANT ALL PUBLIC, no hardcoded passwords)',
  help: 'Usage: node check-sql-hygiene.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckSqlHygieneCli, meta)
}
