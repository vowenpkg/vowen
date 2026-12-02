#!/usr/bin/env node
/**
 * @file Enforce Renovate configuration safety across `renovate.json` and
 *   `.github/renovate.json` when present: valid JSON object, no plaintext
 *   `http://` registry URLs, and no `ignoreTests: true`.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface RenovateConfigViolation {
  file: string
  rule:
    | 'renovate-invalid-json'
    | 'renovate-plaintext-url'
    | 'renovate-ignore-tests'
  message: string
}

export interface RenovateConfigSummary {
  ok: boolean
  checkedFiles: number
  violations: RenovateConfigViolation[]
}

const PLAINTEXT_URL_RE = /"http:\/\/(?!(?:localhost|127\.0\.0\.1))/iu

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasIgnoreTests(node: unknown): boolean {
  if (Array.isArray(node)) {
    return node.some(hasIgnoreTests)
  }
  if (!isRecord(node)) {
    return false
  }
  if (node['ignoreTests'] === true) {
    return true
  }
  return Object.values(node).some(hasIgnoreTests)
}

export function checkRenovateConfigText(
  relPath: string,
  rawText: string,
): RenovateConfigViolation[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return [
      {
        file: relPath,
        rule: 'renovate-invalid-json',
        message: `Invalid JSON in "${relPath}": ${String(error)}`,
      },
    ]
  }
  if (!isRecord(parsed)) {
    return [
      {
        file: relPath,
        rule: 'renovate-invalid-json',
        message: `"${relPath}" root must be a JSON object.`,
      },
    ]
  }
  const violations: RenovateConfigViolation[] = []
  if (PLAINTEXT_URL_RE.test(rawText)) {
    violations.push({
      file: relPath,
      rule: 'renovate-plaintext-url',
      message: `"${relPath}" references a plaintext http:// URL; use https://.`,
    })
  }
  if (hasIgnoreTests(parsed)) {
    violations.push({
      file: relPath,
      rule: 'renovate-ignore-tests',
      message: `"${relPath}" sets "ignoreTests": true; never automerge dependency updates bypassing CI tests.`,
    })
  }
  return violations
}

export function checkRenovateConfig(
  rootDir = REPO_ROOT,
  candidates: readonly string[] = ['renovate.json', '.github/renovate.json'],
): RenovateConfigSummary {
  const violations: RenovateConfigViolation[] = []
  let checkedFiles = 0
  for (const relPath of candidates) {
    if (!hasRepoFile(rootDir, relPath)) {
      continue
    }
    checkedFiles += 1
    violations.push(
      ...checkRenovateConfigText(relPath, readTextCached(rootDir, relPath)),
    )
  }
  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckRenovateConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkRenovateConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Renovate config check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Validate renovate.json disallows plaintext http:// URLs and ignoreTests: true',
  help: 'Usage: node check-renovate-config.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckRenovateConfigCli, meta)
}
