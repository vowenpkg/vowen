#!/usr/bin/env node
/**
 * @file Enforce `.vowen/` JSON configuration integrity when present:
 *
 *   - `.vowen/config.json`, `.vowen/advisor-policy.json`, and
 *     `.vowen/npm-workspace.json` must be valid JSON objects with a positive
 *     integer `schemaVersion`.
 *   - `.vowen/advisor-policy.json` must declare non-empty `mode`,
 *     `advisor.model`, and `triggers` list.
 *   - `.vowen/npm-workspace.json` must declare non-empty `mainPackage`.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface VowenConfigViolation {
  file: string
  rule:
    | 'vowen-invalid-json'
    | 'vowen-invalid-schema-version'
    | 'vowen-invalid-advisor-policy'
    | 'vowen-invalid-npm-workspace'
  message: string
}

export interface VowenConfigSummary {
  ok: boolean
  checkedFiles: number
  violations: VowenConfigViolation[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function checkVowenConfigText(
  relPath: string,
  rawText: string,
): VowenConfigViolation[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return [
      {
        file: relPath,
        rule: 'vowen-invalid-json',
        message: `Invalid JSON in "${relPath}": ${String(error)}`,
      },
    ]
  }
  if (!isRecord(parsed)) {
    return [
      {
        file: relPath,
        rule: 'vowen-invalid-json',
        message: `"${relPath}" root must be a JSON object.`,
      },
    ]
  }
  const violations: VowenConfigViolation[] = []
  const sv = parsed['schemaVersion']
  if (typeof sv !== 'number' || !Number.isInteger(sv) || sv < 1) {
    violations.push({
      file: relPath,
      rule: 'vowen-invalid-schema-version',
      message: `"${relPath}" must declare a positive integer schemaVersion.`,
    })
  }
  if (relPath.endsWith('advisor-policy.json')) {
    const mode = typeof parsed['mode'] === 'string' ? parsed['mode'].trim() : ''
    const advisor = isRecord(parsed['advisor']) ? parsed['advisor'] : {}
    const model =
      typeof advisor['model'] === 'string' ? advisor['model'].trim() : ''
    const triggers = Array.isArray(parsed['triggers']) ? parsed['triggers'] : []
    if (!mode || !model || triggers.length === 0) {
      violations.push({
        file: relPath,
        rule: 'vowen-invalid-advisor-policy',
        message: `"${relPath}" must declare non-empty mode, advisor.model, and triggers.`,
      })
    }
  }
  if (relPath.endsWith('npm-workspace.json')) {
    const mainPkg =
      typeof parsed['mainPackage'] === 'string'
        ? parsed['mainPackage'].trim()
        : ''
    if (!mainPkg) {
      violations.push({
        file: relPath,
        rule: 'vowen-invalid-npm-workspace',
        message: `"${relPath}" must declare a non-empty mainPackage.`,
      })
    }
  }
  return violations
}

export function checkVowenConfig(rootDir = REPO_ROOT): VowenConfigSummary {
  const candidates = [
    '.vowen/config.json',
    '.vowen/advisor-policy.json',
    '.vowen/npm-workspace.json',
  ]
  const violations: VowenConfigViolation[] = []
  let checkedFiles = 0
  for (const relPath of candidates) {
    if (!hasRepoFile(rootDir, relPath)) {
      continue
    }
    checkedFiles += 1
    violations.push(
      ...checkVowenConfigText(relPath, readTextCached(rootDir, relPath)),
    )
  }
  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckVowenConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkVowenConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Vowen config check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Validate .vowen/config.json, advisor-policy.json, and npm-workspace.json schema integrity',
  help: 'Usage: node check-vowen-config.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckVowenConfigCli, meta)
}
