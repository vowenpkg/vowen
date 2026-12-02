#!/usr/bin/env node
/**
 * @file Enforce taze update configuration hygiene: forbid root-level
 *   auto-discovered `taze.config.*` (whose `exclude` silently overrides CLI
 *   `--include`), keep `interactive: false`, enforce non-zero `maturityPeriod`,
 *   and keep `requestTimeout` positive.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface TazeConfigViolation {
  file: string
  rule:
    | 'root-taze-config-forbidden'
    | 'taze-interactive-enabled'
    | 'taze-zero-maturity-period'
    | 'taze-disabled-timeout'
  message: string
}

export interface TazeConfigSummary {
  ok: boolean
  checkedFiles: number
  violations: TazeConfigViolation[]
}

const ROOT_TAZE_FILES = [
  'taze.config.ts',
  'taze.config.mts',
  'taze.config.js',
  'taze.config.mjs',
  'taze.config.cjs',
  'taze.config.json',
  '.tazerc',
  '.tazerc.json',
]

const CONFIG_TAZE_FILES = [
  '.config/taze.config.mts',
  '.config/taze.config.ts',
  '.config/taze.config.mjs',
  '.config/taze.config.js',
]

export function checkTazeConfigText(
  relFile: string,
  text: string,
): TazeConfigViolation[] {
  const violations: TazeConfigViolation[] = []
  if (/\binteractive\s*:\s*true\b/u.test(text)) {
    violations.push({
      file: relFile,
      rule: 'taze-interactive-enabled',
      message: `${relFile} sets interactive: true; keep taze non-interactive for automation.`,
    })
  }
  if (/\bmaturityPeriod\s*:\s*0(?:\b|[^\d])/u.test(text)) {
    violations.push({
      file: relFile,
      rule: 'taze-zero-maturity-period',
      message: `${relFile} sets maturityPeriod: 0; preserve dependency soak cooldown.`,
    })
  }
  if (/\brequestTimeout\s*:\s*0(?:\b|[^\d])/u.test(text)) {
    violations.push({
      file: relFile,
      rule: 'taze-disabled-timeout',
      message: `${relFile} disables requestTimeout (0); set a positive timeout.`,
    })
  }
  return violations
}

export function checkTazeConfig(rootDir = REPO_ROOT): TazeConfigSummary {
  const violations: TazeConfigViolation[] = []
  let checkedFiles = 0

  for (const rel of ROOT_TAZE_FILES) {
    if (hasRepoFile(rootDir, rel)) {
      checkedFiles += 1
      violations.push({
        file: rel,
        rule: 'root-taze-config-forbidden',
        message: `Root-level ${rel} is auto-discovered by taze and overrides CLI --include; move it under .config/.`,
      })
    }
  }

  for (const rel of CONFIG_TAZE_FILES) {
    if (!hasRepoFile(rootDir, rel)) {
      continue
    }
    checkedFiles += 1
    violations.push(...checkTazeConfigText(rel, readTextCached(rootDir, rel)))
  }

  return { ok: violations.length === 0, checkedFiles, violations }
}

export function runCheckTazeConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkTazeConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Taze config check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce taze config hygiene (no root auto-discovered config, non-interactive, positive maturityPeriod/timeout)',
  help: 'Usage: node check-taze-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckTazeConfigCli, meta)
}
