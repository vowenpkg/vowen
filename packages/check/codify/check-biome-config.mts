#!/usr/bin/env node
/**
 * @file Enforce Biome configuration hygiene (`biome.json` / `biome.jsonc`):
 *   valid JSONC, keep linter/formatter/recommended rules enabled, forbid
 *   turning off `noExplicitAny` or `noDangerouslySetInnerHtml`, and forbid
 *   catch-all `files.ignore` wildcards.
 */

import { stripJsoncComments } from './check-tsconfig.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface BiomeConfigViolation {
  file: string
  rule:
    | 'invalid-biome-config'
    | 'biome-linter-disabled'
    | 'biome-formatter-disabled'
    | 'biome-recommended-disabled'
    | 'biome-relaxed-safety-rule'
    | 'biome-catch-all-ignore'
  message: string
}

export interface BiomeConfigSummary {
  ok: boolean
  checkedFiles: number
  violations: BiomeConfigViolation[]
}

const CANDIDATES = ['biome.json', 'biome.jsonc']
const CATCH_ALL = new Set(['*', '**', '**/*'])

function asObj(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function checkBiomeConfigText(
  relFile: string,
  rawText: string,
): BiomeConfigViolation[] {
  const violations: BiomeConfigViolation[] = []
  let parsed: unknown
  try {
    const cleaned = stripJsoncComments(rawText).replace(/,\s*([}\]])/gu, '$1')
    parsed = JSON.parse(cleaned)
  } catch (error) {
    return [
      {
        file: relFile,
        rule: 'invalid-biome-config',
        message: `Invalid JSON/JSONC in ${relFile}: ${String(error)}`,
      },
    ]
  }
  const doc = asObj(parsed)
  if (!doc) {
    return [
      {
        file: relFile,
        rule: 'invalid-biome-config',
        message: `${relFile} must be a JSON object.`,
      },
    ]
  }

  const linter = asObj(doc['linter'])
  if (linter?.['enabled'] === false) {
    violations.push({
      file: relFile,
      rule: 'biome-linter-disabled',
      message: `${relFile} disables Biome linter (linter.enabled: false).`,
    })
  }
  const rules = asObj(linter?.['rules'])
  if (rules?.['recommended'] === false) {
    violations.push({
      file: relFile,
      rule: 'biome-recommended-disabled',
      message: `${relFile} disables Biome recommended rules.`,
    })
  }
  const suspicious = asObj(rules?.['suspicious'])
  if (suspicious?.['noExplicitAny'] === 'off') {
    violations.push({
      file: relFile,
      rule: 'biome-relaxed-safety-rule',
      message: `${relFile} disables suspicious.noExplicitAny.`,
    })
  }
  const security = asObj(rules?.['security'])
  if (security?.['noDangerouslySetInnerHtml'] === 'off') {
    violations.push({
      file: relFile,
      rule: 'biome-relaxed-safety-rule',
      message: `${relFile} disables security.noDangerouslySetInnerHtml.`,
    })
  }

  const formatter = asObj(doc['formatter'])
  if (formatter?.['enabled'] === false) {
    violations.push({
      file: relFile,
      rule: 'biome-formatter-disabled',
      message: `${relFile} disables Biome formatter (formatter.enabled: false).`,
    })
  }

  const files = asObj(doc['files'])
  if (Array.isArray(files?.['ignore'])) {
    for (const pat of files['ignore']) {
      if (typeof pat === 'string' && CATCH_ALL.has(pat.trim())) {
        violations.push({
          file: relFile,
          rule: 'biome-catch-all-ignore',
          message: `${relFile} has catch-all ignore pattern "${pat}".`,
        })
      }
    }
  }
  return violations
}

export function checkBiomeConfig(rootDir = REPO_ROOT): BiomeConfigSummary {
  const violations: BiomeConfigViolation[] = []
  let checkedFiles = 0
  for (const rel of CANDIDATES) {
    if (!hasRepoFile(rootDir, rel)) {
      continue
    }
    checkedFiles += 1
    violations.push(...checkBiomeConfigText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles, violations }
}

export function runCheckBiomeConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkBiomeConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Biome config check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce Biome config hygiene (linter/formatter/recommended enabled, safety rules, no catch-all ignores)',
  help: 'Usage: node check-biome-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckBiomeConfigCli, meta)
}
