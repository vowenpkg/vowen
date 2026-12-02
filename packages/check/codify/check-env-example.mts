#!/usr/bin/env node
/**
 * @file Enforce `.env.example` / `.env.sample` / `.env.template` hygiene when
 *   present: LF line endings, valid `KEY=VALUE` syntax, no duplicate keys, and
 *   no real leaked credentials.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface EnvExampleViolation {
  file: string
  line: number
  rule:
    | 'env-example-crlf'
    | 'env-example-invalid-line'
    | 'env-example-duplicate-key'
    | 'env-example-real-secret'
  message: string
}

export interface EnvExampleSummary {
  ok: boolean
  checkedFiles: number
  violations: EnvExampleViolation[]
}

const ENV_ASSIGN_RE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/u
const REAL_SECRET_RE =
  /(?:\bghp_[A-Za-z0-9]{36}\b|\bAKIA[0-9A-Z]{16}\b|\bsk_live_[A-Za-z0-9]{20,}\b|\bsk-ant-api03-[A-Za-z0-9_-]{20,}\b|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)/u

export function checkEnvExampleText(
  relPath: string,
  text: string,
): EnvExampleViolation[] {
  const violations: EnvExampleViolation[] = []
  if (text.includes('\r\n')) {
    violations.push({
      file: relPath,
      line: 1,
      rule: 'env-example-crlf',
      message: `"${relPath}" contains CRLF line endings; normalize to LF.`,
    })
  }
  const seen = new Set<string>()
  const lines = text.replaceAll('\r\n', '\n').split('\n')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    const match = ENV_ASSIGN_RE.exec(trimmed)
    if (!match?.[1]) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'env-example-invalid-line',
        message: `Invalid assignment "${trimmed}" in ${relPath}; expected KEY=VALUE.`,
      })
      continue
    }
    const key = match[1]
    const value = (match[2] ?? '').trim()
    if (seen.has(key)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'env-example-duplicate-key',
        message: `Duplicate key "${key}" in ${relPath}.`,
      })
    } else {
      seen.add(key)
    }
    if (REAL_SECRET_RE.test(value)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'env-example-real-secret',
        message: `Key "${key}" in ${relPath} appears to contain a real secret token; use a placeholder.`,
      })
    }
  }
  return violations
}

export function checkEnvExample(
  rootDir = REPO_ROOT,
  relFiles: readonly string[] = [
    '.env.example',
    '.env.sample',
    '.env.template',
  ],
): EnvExampleSummary {
  const violations: EnvExampleViolation[] = []
  let checkedFiles = 0
  for (const relPath of relFiles) {
    if (!hasRepoFile(rootDir, relPath)) {
      continue
    }
    checkedFiles += 1
    violations.push(
      ...checkEnvExampleText(relPath, readTextCached(rootDir, relPath)),
    )
  }
  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckEnvExampleCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkEnvExample(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Env example check passed (${summary.checkedFiles} template(s) verified).`,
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
    'Validate .env.example/.env.sample/.env.template files have LF endings, unique KEY=VALUE entries, and no real secrets',
  help: 'Usage: node check-env-example.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckEnvExampleCli, meta)
}
