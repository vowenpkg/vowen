#!/usr/bin/env node
/**
 * @file Enforce runtime engine constraint hygiene in root `package.json`:
 *   reject wildcard `engines` ranges (`*` / `latest`), validate `devEngines`
 *   entries have non-empty name & version, and forbid `onFail: "ignore"`.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { readJsonCached } from './json-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { getActiveRepoFileIndex } from './shared.mts'

export interface EnginesViolation {
  rule:
    | 'wildcard-engine-range'
    | 'invalid-dev-engine-entry'
    | 'dev-engine-onfail-ignore'
  target: string
  message: string
}

export interface EnginesCheckSummary {
  ok: boolean
  checkedEngines: number
  violations: EnginesViolation[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function checkEnginesManifest(
  manifest: Record<string, unknown>,
): EnginesCheckSummary {
  const violations: EnginesViolation[] = []
  let checkedEngines = 0

  if (isRecord(manifest['engines'])) {
    for (const [engineName, rawRange] of Object.entries(manifest['engines'])) {
      checkedEngines += 1
      const range = typeof rawRange === 'string' ? rawRange.trim() : ''
      if (!range || range === '*' || range === 'latest') {
        violations.push({
          rule: 'wildcard-engine-range',
          target: `engines.${engineName}`,
          message: `Engine "${engineName}" has empty or wildcard range "${range}"; specify a concrete minimum version.`,
        })
      }
    }
  }

  if (isRecord(manifest['devEngines'])) {
    for (const [group, rawEntries] of Object.entries(manifest['devEngines'])) {
      const entries = Array.isArray(rawEntries) ? rawEntries : [rawEntries]
      for (const entry of entries) {
        checkedEngines += 1
        if (!isRecord(entry)) {
          violations.push({
            rule: 'invalid-dev-engine-entry',
            target: `devEngines.${group}`,
            message: `Entry in devEngines.${group} must be an object with name and version.`,
          })
          continue
        }
        const name = typeof entry['name'] === 'string' ? entry['name'].trim() : ''
        const version =
          typeof entry['version'] === 'string' ? entry['version'].trim() : ''
        if (!name || !version || version === '*') {
          violations.push({
            rule: 'invalid-dev-engine-entry',
            target: `devEngines.${group}.${name || 'unknown'}`,
            message: `devEngines.${group} entry must define a non-empty name and pinned version range.`,
          })
        }
        if (entry['onFail'] === 'ignore') {
          violations.push({
            rule: 'dev-engine-onfail-ignore',
            target: `devEngines.${group}.${name || 'unknown'}`,
            message: `devEngines.${group} entry "${name}" sets onFail: "ignore"; use "error" or "warn".`,
          })
        }
      }
    }
  }

  return {
    ok: violations.length === 0,
    checkedEngines,
    violations,
  }
}

export function checkEngines(rootDir = REPO_ROOT): EnginesCheckSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const exists = index
    ? index.fileSet.has('package.json')
    : existsSync(path.resolve(rootDir, 'package.json'))
  if (!exists) {
    return { ok: true, checkedEngines: 0, violations: [] }
  }
  const manifest = readJsonCached(rootDir, 'package.json') as Record<
    string,
    unknown
  >
  return checkEnginesManifest(manifest)
}

export function runCheckEnginesCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkEngines(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Engines check passed (${summary.checkedEngines} constraint(s) verified).`,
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
    'Validate root package.json engines and devEngines constraints (no wildcards or onFail: ignore)',
  help: 'Usage: node check-engines.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckEnginesCli, meta)
}
