#!/usr/bin/env node
/**
 * @file Enforce Vowen supply-chain manifest policy: require positive
 *   minimumReleaseAge in pnpm-workspace.yaml, reject Corepack packageManager
 *   fields alongside devEngines, and ban unpinned/unsafe dependency specs
 *   (*, latest, next, http://, git+, github:).
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { listWorkspacePackageJsons, readJsonCached } from './json-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { getActiveRepoFileIndex, readTextCached } from './shared.mts'

export const MIN_RELEASE_AGE_MINUTES = 10_080

export interface SupplyChainViolation {
  file: string
  rule:
    | 'missing-minimum-release-age'
    | 'minimum-release-age-below-7d'
    | 'corepack-package-manager-field'
    | 'unsafe-dependency-spec'
    | 'forbidden-npm-run-all-dep'
  target?: string
  message: string
}

export interface SupplyChainConfigSummary {
  ok: boolean
  checkedManifests: number
  violations: SupplyChainViolation[]
}

const DEP_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
] as const

const UNSAFE_SPEC_RE = /^(?:\*|latest|next|http:\/\/|git\+|github:)/u
const FORBIDDEN_DEPS = new Set(['npm-run-all', 'npm-run-all2'])

function checkPackageDeps(
  relFile: string,
  manifest: Record<string, unknown>,
): SupplyChainViolation[] {
  const violations: SupplyChainViolation[] = []
  if (typeof manifest['packageManager'] === 'string') {
    violations.push({
      file: relFile,
      rule: 'corepack-package-manager-field',
      target: manifest['packageManager'],
      message:
        'Do not add a Corepack "packageManager" string field; use devEngines.packageManager and external-tools.json.',
    })
  }
  for (const field of DEP_FIELDS) {
    const deps = manifest[field]
    if (!deps || typeof deps !== 'object') {
      continue
    }
    for (const [depName, rawSpec] of Object.entries(
      deps as Record<string, unknown>,
    )) {
      if (FORBIDDEN_DEPS.has(depName)) {
        violations.push({
          file: relFile,
          rule: 'forbidden-npm-run-all-dep',
          target: depName,
          message: `Forbidden dependency "${depName}" in ${field}; use pnpm regexp script groups instead.`,
        })
      }
      if (typeof rawSpec !== 'string') {
        continue
      }
      const spec = rawSpec.trim()
      if (UNSAFE_SPEC_RE.test(spec)) {
        violations.push({
          file: relFile,
          rule: 'unsafe-dependency-spec',
          target: `${depName}@${spec}`,
          message: `Dependency "${depName}" uses unpinned or unsafe specifier "${spec}" in ${field}.`,
        })
      }
    }
  }
  return violations
}

export function checkSupplyChainConfig(
  rootDir = REPO_ROOT,
  minReleaseAgeMinutes = MIN_RELEASE_AGE_MINUTES,
): SupplyChainConfigSummary {
  const violations: SupplyChainViolation[] = []
  const index = getActiveRepoFileIndex(rootDir)
  const hasWorkspace = index
    ? index.fileSet.has('pnpm-workspace.yaml')
    : existsSync(path.resolve(rootDir, 'pnpm-workspace.yaml'))
  if (hasWorkspace) {
    const yamlText = readTextCached(rootDir, 'pnpm-workspace.yaml')
    const match = /^minimumReleaseAge\s*:\s*(\d+)/mu.exec(yamlText)
    const minutes = match?.[1] ? Number.parseInt(match[1], 10) : 0
    if (!Number.isFinite(minutes) || minutes <= 0) {
      violations.push({
        file: 'pnpm-workspace.yaml',
        rule: 'missing-minimum-release-age',
        message:
          'pnpm-workspace.yaml must declare a positive minimumReleaseAge (in minutes).',
      })
    } else if (minutes < minReleaseAgeMinutes) {
      violations.push({
        file: 'pnpm-workspace.yaml',
        rule: 'minimum-release-age-below-7d',
        target: String(minutes),
        message: `minimumReleaseAge is ${minutes} minute(s); Vowen requires at least ${minReleaseAgeMinutes} minutes (7-day soak).`,
      })
    }
  }

  const manifests = listWorkspacePackageJsons(rootDir, true)
  for (const relFile of manifests) {
    const parsed = readJsonCached(rootDir, relFile) as Record<string, unknown>
    violations.push(...checkPackageDeps(relFile, parsed))
  }

  return {
    ok: violations.length === 0,
    checkedManifests: manifests.length,
    violations,
  }
}

export function runCheckSupplyChainConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkSupplyChainConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Supply-chain config check passed (${summary.checkedManifests} manifest(s) verified).`,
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
    'Verify minimumReleaseAge, no Corepack packageManager field, and no unpinned/unsafe dependency specifiers',
  help: 'Usage: node check-supply-chain-config.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckSupplyChainConfigCli, meta)
}
