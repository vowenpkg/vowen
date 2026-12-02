#!/usr/bin/env node
/**
 * @file Enforce package-manager consistency at the repository root:
 *
 *   - Reject multiple competing lockfiles (`pnpm-lock.yaml` alongside
 *     `package-lock.json` or `yarn.lock`).
 *   - When `package.json` declares `packageManager`, require an exact pinned
 *     semver (`pnpm@12.30.1`, optional `+sha...` integrity suffix).
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { readJsonCached } from './json-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { getActiveRepoFileIndex } from './shared.mts'

export interface PackageManagerViolation {
  rule: 'pkg-manager-unpinned' | 'pkg-manager-competing-lockfiles'
  target: string
  message: string
}

export interface PackageManagerSummary {
  ok: boolean
  lockfiles: string[]
  violations: PackageManagerViolation[]
}

const PINNED_PKG_MANAGER_RE =
  /^(?:pnpm|npm|yarn|bun)@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+sha(?:256|512)\.[a-f0-9]+)?$/u
const KNOWN_LOCKFILES = [
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'bun.lockb',
] as const

export function checkPackageManagerSpec(
  spec: unknown,
): PackageManagerViolation | undefined {
  if (spec === undefined) {
    return undefined
  }
  if (typeof spec !== 'string' || !PINNED_PKG_MANAGER_RE.test(spec.trim())) {
    return {
      rule: 'pkg-manager-unpinned',
      target: 'package.json#packageManager',
      message: `packageManager "${String(spec)}" must be pinned to an exact semver (e.g., "pnpm@12.30.1").`,
    }
  }
  return undefined
}

export function checkPackageManager(
  rootDir = REPO_ROOT,
): PackageManagerSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const lockfiles = KNOWN_LOCKFILES.filter(name =>
    index ? index.fileSet.has(name) : existsSync(path.resolve(rootDir, name)),
  )
  const violations: PackageManagerViolation[] = []
  if (lockfiles.length > 1) {
    violations.push({
      rule: 'pkg-manager-competing-lockfiles',
      target: lockfiles.join(', '),
      message: `Multiple competing lockfiles detected (${lockfiles.join(', ')}); keep a single package manager lockfile.`,
    })
  }
  const hasPkg = index
    ? index.fileSet.has('package.json')
    : existsSync(path.resolve(rootDir, 'package.json'))
  if (hasPkg) {
    try {
      const parsed = readJsonCached(rootDir, 'package.json') as Record<
        string,
        unknown
      >
      const specHit = checkPackageManagerSpec(parsed['packageManager'])
      if (specHit) {
        violations.push(specHit)
      }
    } catch {
      // Malformed package.json is reported by check-json-integrity.
    }
  }
  return {
    ok: violations.length === 0,
    lockfiles,
    violations,
  }
}

export function runCheckPackageManagerCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkPackageManager(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Package manager check passed (${summary.lockfiles.length} lockfile(s) detected).`,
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
    'Validate single lockfile consistency and exact semver pinning on package.json packageManager',
  help: 'Usage: node check-package-manager.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckPackageManagerCli, meta)
}
