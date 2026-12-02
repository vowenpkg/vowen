#!/usr/bin/env node
/**
 * @file Enforce workspace package identity under code-is-law:
 *
 *   - Private workspace packages (`"private": true` under `packages/*`) must be
 *     unscoped, named after their directory, and pinned to version `0.0.0`.
 *   - Publishable workspace packages must declare non-empty `license`,
 *     `description`, and a non-`0.0.0` semver `version`.
 */

import { listWorkspacePackageJsons, readJsonCached } from './json-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export interface PackageIdentityViolation {
  pkgDir: string
  rule:
    | 'private-package-scoped'
    | 'private-package-dir-mismatch'
    | 'private-package-version'
    | 'public-package-missing-metadata'
  message: string
}

export interface PackageIdentitySummary {
  ok: boolean
  checkedPackages: number
  violations: PackageIdentityViolation[]
}

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u

export function checkPackageIdentityManifest(
  pkgDir: string,
  dirName: string,
  manifest: Record<string, unknown>,
): PackageIdentityViolation[] {
  const violations: PackageIdentityViolation[] = []
  const name =
    typeof manifest['name'] === 'string' ? manifest['name'].trim() : ''
  const version =
    typeof manifest['version'] === 'string' ? manifest['version'].trim() : ''
  const isPrivate = manifest['private'] === true

  if (isPrivate) {
    if (name.startsWith('@')) {
      violations.push({
        pkgDir,
        rule: 'private-package-scoped',
        message: `Private workspace package "${name}" must be unscoped (named "${dirName}").`,
      })
    } else if (name && name !== dirName) {
      violations.push({
        pkgDir,
        rule: 'private-package-dir-mismatch',
        message: `Private workspace package "${name}" must match its directory name "${dirName}".`,
      })
    }
    if (version !== '0.0.0') {
      violations.push({
        pkgDir,
        rule: 'private-package-version',
        message: `Private workspace package "${name || dirName}" has version "${version || '(missing)'}"; private packages must stay at "0.0.0".`,
      })
    }
    return violations
  }

  const license =
    typeof manifest['license'] === 'string' ? manifest['license'].trim() : ''
  const description =
    typeof manifest['description'] === 'string'
      ? manifest['description'].trim()
      : ''
  if (
    !license ||
    !description ||
    !SEMVER_RE.test(version) ||
    version === '0.0.0'
  ) {
    violations.push({
      pkgDir,
      rule: 'public-package-missing-metadata',
      message: `Publishable package "${name || dirName}" must declare non-empty license, description, and a non-0.0.0 semver version.`,
    })
  }
  return violations
}

export function checkPackageIdentity(
  rootDir = REPO_ROOT,
): PackageIdentitySummary {
  const manifests = listWorkspacePackageJsons(rootDir, false)
  const violations: PackageIdentityViolation[] = []
  for (const relPkg of manifests) {
    const pkgDir = relPkg.slice(0, -'/package.json'.length)
    const dirName = pkgDir.slice('packages/'.length)
    const manifest = readJsonCached(rootDir, relPkg) as Record<string, unknown>
    violations.push(...checkPackageIdentityManifest(pkgDir, dirName, manifest))
  }
  return {
    ok: violations.length === 0,
    checkedPackages: manifests.length,
    violations,
  }
}

export function runCheckPackageIdentityCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkPackageIdentity(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Package identity check passed (${summary.checkedPackages} package(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.pkgDir}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Enforce private workspace package identity (unscoped, dir-named, 0.0.0) and publishable package metadata',
  help: 'Usage: node check-package-identity.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckPackageIdentityCli, meta)
}
