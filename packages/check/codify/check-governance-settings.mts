#!/usr/bin/env node
/**
 * @file Enforce `settings/examples/*.json` governance profile integrity when
 *   present: valid JSON objects, positive integer `schemaVersion`, existing
 *   local `$schema` reference, and no plaintext `http://` URLs.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { readRepoDirFiles, readTextCached } from './shared.mts'

export interface GovernanceSettingsViolation {
  file: string
  rule:
    | 'gov-invalid-json'
    | 'gov-invalid-schema-version'
    | 'gov-missing-schema-file'
    | 'gov-plaintext-url'
  message: string
}

export interface GovernanceSettingsSummary {
  ok: boolean
  checkedFiles: number
  violations: GovernanceSettingsViolation[]
}

const PLAINTEXT_URL_RE = /"http:\/\/(?!(?:localhost|127\.0\.0\.1))/iu

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function checkGovernanceProfileText(
  relPath: string,
  rawText: string,
  fileDir: string,
): GovernanceSettingsViolation[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return [
      {
        file: relPath,
        rule: 'gov-invalid-json',
        message: `Invalid JSON in "${relPath}": ${String(error)}`,
      },
    ]
  }
  if (!isRecord(parsed)) {
    return [
      {
        file: relPath,
        rule: 'gov-invalid-json',
        message: `"${relPath}" root must be a JSON object.`,
      },
    ]
  }
  const violations: GovernanceSettingsViolation[] = []
  const sv = parsed['schemaVersion']
  if (typeof sv !== 'number' || !Number.isInteger(sv) || sv < 1) {
    violations.push({
      file: relPath,
      rule: 'gov-invalid-schema-version',
      message: `"${relPath}" must declare a positive integer schemaVersion.`,
    })
  }
  const schemaRef =
    typeof parsed['$schema'] === 'string' ? parsed['$schema'].trim() : ''
  if (
    schemaRef &&
    !schemaRef.startsWith('https://') &&
    !existsSync(path.resolve(fileDir, schemaRef))
  ) {
    violations.push({
      file: relPath,
      rule: 'gov-missing-schema-file',
      message: `"${relPath}" references missing local $schema "${schemaRef}".`,
    })
  }
  if (PLAINTEXT_URL_RE.test(rawText)) {
    violations.push({
      file: relPath,
      rule: 'gov-plaintext-url',
      message: `"${relPath}" contains a plaintext http:// URL; use https://.`,
    })
  }
  return violations
}

export function checkGovernanceSettings(
  rootDir = REPO_ROOT,
  relDir = 'settings/examples',
): GovernanceSettingsSummary {
  const names = readRepoDirFiles(rootDir, relDir)
  if (!names) {
    return { ok: true, checkedFiles: 0, violations: [] }
  }
  const absDir = path.resolve(rootDir, relDir)
  const violations: GovernanceSettingsViolation[] = []
  let checkedFiles = 0
  for (const name of [...names].toSorted()) {
    if (!name.endsWith('.json')) {
      continue
    }
    checkedFiles += 1
    const relPath = `${relDir}/${name}`
    violations.push(
      ...checkGovernanceProfileText(
        relPath,
        readTextCached(rootDir, relPath),
        absDir,
      ),
    )
  }
  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckGovernanceSettingsCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkGovernanceSettings(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Governance settings check passed (${summary.checkedFiles} profile(s) verified).`,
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
    'Validate settings/examples/*.json governance profiles have valid JSON, schemaVersion, local $schema, and HTTPS URLs',
  help: 'Usage: node check-governance-settings.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckGovernanceSettingsCli, meta)
}
