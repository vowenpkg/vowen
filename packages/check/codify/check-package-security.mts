#!/usr/bin/env node
/**
 * @file Enforce package.json supply-chain hygiene across root and workspace
 *   `packages/<pkg>/package.json` manifests: block suspicious install lifecycle
 *   hooks, plaintext `http://` metadata URLs, and non-empty bundled deps.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { listWorkspacePackageJsons, readJsonCached } from './json-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { getActiveRepoFileIndex } from './shared.mts'

export interface PackageSecurityViolation {
  file: string
  rule:
    | 'pkg-suspicious-lifecycle-script'
    | 'pkg-plaintext-metadata-url'
    | 'pkg-bundled-deps'
  target: string
  message: string
}

export interface PackageSecuritySummary {
  ok: boolean
  checkedFiles: number
  violations: PackageSecurityViolation[]
}

const LIFECYCLE_KEYS = ['preinstall', 'install', 'postinstall'] as const
const SUSPICIOUS_INSTALL_RE =
  /\b(?:curl|wget)\b|\b(?:bash|sh)\s+-c\b|\bnode\s+-e\b/iu
const PLAINTEXT_URL_RE = /^http:\/\/(?!(?:localhost|127\.0\.0\.1))/iu

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function extractMetadataUrl(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value.trim()
  }
  if (isRecord(value) && typeof value['url'] === 'string') {
    return value['url'].trim()
  }
  return undefined
}

export function checkPackageSecurityManifest(
  relPath: string,
  pkg: Record<string, unknown>,
): PackageSecurityViolation[] {
  const violations: PackageSecurityViolation[] = []

  if (isRecord(pkg['scripts'])) {
    for (const key of LIFECYCLE_KEYS) {
      const cmd = pkg['scripts'][key]
      if (typeof cmd === 'string' && SUSPICIOUS_INSTALL_RE.test(cmd)) {
        violations.push({
          file: relPath,
          rule: 'pkg-suspicious-lifecycle-script',
          target: `scripts.${key}`,
          message: `Lifecycle hook "${key}" executes a suspicious shell/network command.`,
        })
      }
    }
  }

  for (const field of ['repository', 'homepage', 'bugs'] as const) {
    const url = extractMetadataUrl(pkg[field])
    if (url && PLAINTEXT_URL_RE.test(url)) {
      violations.push({
        file: relPath,
        rule: 'pkg-plaintext-metadata-url',
        target: field,
        message: `Metadata field "${field}" uses plaintext http:// URL "${url}"; use https://.`,
      })
    }
  }

  for (const field of ['bundledDependencies', 'bundleDependencies'] as const) {
    const bundled = pkg[field]
    if (Array.isArray(bundled) && bundled.length > 0) {
      violations.push({
        file: relPath,
        rule: 'pkg-bundled-deps',
        target: field,
        message: `Non-empty "${field}" (${bundled.length} entry/entries) bypasses normal dependency auditing.`,
      })
    }
  }

  return violations
}

export function checkPackageSecurity(
  rootDir = REPO_ROOT,
  relFiles?: readonly string[],
): PackageSecuritySummary {
  const targets = relFiles
    ? [...relFiles]
    : listWorkspacePackageJsons(rootDir, true)
  const index = getActiveRepoFileIndex(rootDir)
  const violations: PackageSecurityViolation[] = []
  let checkedFiles = 0

  for (const relPath of targets) {
    const exists = index
      ? index.fileSet.has(relPath)
      : existsSync(path.resolve(rootDir, relPath))
    if (!exists) {
      continue
    }
    let parsed: unknown
    try {
      parsed = readJsonCached(rootDir, relPath)
    } catch {
      continue
    }
    if (!isRecord(parsed)) {
      continue
    }
    checkedFiles += 1
    violations.push(...checkPackageSecurityManifest(relPath, parsed))
  }

  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckPackageSecurityCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkPackageSecurity(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Package security check passed (${summary.checkedFiles} manifest(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file} (${v.target}): ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Audit package.json manifests for suspicious install hooks, plaintext metadata URLs, and bundledDependencies',
  help: 'Usage: node check-package-security.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckPackageSecurityCli, meta)
}
