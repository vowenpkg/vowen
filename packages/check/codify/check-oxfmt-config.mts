#!/usr/bin/env node
/**
 * @file Enforce `.oxfmtrc.json` / `.config/oxfmtrc.json` formatting law when
 *   present: valid JSON object, spaces (not tabs), 2-space indent, no
 *   semicolons, and single quotes.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface OxfmtConfigViolation {
  file: string
  rule: 'oxfmt-invalid-json' | 'oxfmt-style-drift'
  message: string
}

export interface OxfmtConfigSummary {
  ok: boolean
  checkedFiles: number
  violations: OxfmtConfigViolation[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function checkOxfmtConfigText(
  relPath: string,
  rawText: string,
): OxfmtConfigViolation[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return [
      {
        file: relPath,
        rule: 'oxfmt-invalid-json',
        message: `Invalid JSON in "${relPath}": ${String(error)}`,
      },
    ]
  }
  if (!isRecord(parsed)) {
    return [
      {
        file: relPath,
        rule: 'oxfmt-invalid-json',
        message: `"${relPath}" root must be a JSON object.`,
      },
    ]
  }
  const violations: OxfmtConfigViolation[] = []
  if (parsed['useTabs'] === true) {
    violations.push({
      file: relPath,
      rule: 'oxfmt-style-drift',
      message: `"${relPath}" sets useTabs: true; Vowen uses spaces.`,
    })
  }
  if (parsed['tabWidth'] !== undefined && parsed['tabWidth'] !== 2) {
    violations.push({
      file: relPath,
      rule: 'oxfmt-style-drift',
      message: `"${relPath}" sets tabWidth: ${String(parsed['tabWidth'])}; Vowen uses 2-space indentation.`,
    })
  }
  if (parsed['semi'] === true) {
    violations.push({
      file: relPath,
      rule: 'oxfmt-style-drift',
      message: `"${relPath}" sets semi: true; Vowen uses semi: false.`,
    })
  }
  if (parsed['singleQuote'] === false) {
    violations.push({
      file: relPath,
      rule: 'oxfmt-style-drift',
      message: `"${relPath}" sets singleQuote: false; Vowen uses single quotes.`,
    })
  }
  return violations
}

export function checkOxfmtConfig(
  rootDir = REPO_ROOT,
  relFiles: readonly string[] = ['.oxfmtrc.json', '.config/oxfmtrc.json'],
): OxfmtConfigSummary {
  const violations: OxfmtConfigViolation[] = []
  let checkedFiles = 0
  for (const relPath of relFiles) {
    if (!hasRepoFile(rootDir, relPath)) {
      continue
    }
    checkedFiles += 1
    violations.push(
      ...checkOxfmtConfigText(relPath, readTextCached(rootDir, relPath)),
    )
  }
  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckOxfmtConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkOxfmtConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `oxfmt config check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Validate .oxfmtrc.json and .config/oxfmtrc.json uphold Vowen formatting invariants',
  help: 'Usage: node check-oxfmt-config.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckOxfmtConfigCli, meta)
}
