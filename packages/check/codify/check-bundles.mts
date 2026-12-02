#!/usr/bin/env node
/**
 * @file Enforce `bundles/<id>/bundle.json` manifest integrity when present:
 *
 *   - Valid JSON object with positive integer `schemaVersion`.
 *   - `id` must match the bundle's relative directory path under `bundles/`.
 *   - `version` must be an exact semver string.
 *   - Must contain no plaintext `http://` URLs.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { openCleanBlobScope } from './blob-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  readTextCached,
  toPosix,
} from './shared.mts'

export interface BundleViolation {
  file: string
  rule:
    | 'bundle-invalid-json'
    | 'bundle-invalid-schema-version'
    | 'bundle-id-mismatch'
    | 'bundle-invalid-version'
    | 'bundle-plaintext-url'
  message: string
}

export interface BundlesSummary {
  ok: boolean
  checkedBundles: number
  violations: BundleViolation[]
}

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u
const PLAINTEXT_URL_RE = /"http:\/\/(?!(?:localhost|127\.0\.0\.1))/iu

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function checkBundleManifestText(
  relPath: string,
  expectedId: string,
  rawText: string,
): BundleViolation[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return [
      {
        file: relPath,
        rule: 'bundle-invalid-json',
        message: `Invalid JSON in "${relPath}": ${String(error)}`,
      },
    ]
  }
  if (!isRecord(parsed)) {
    return [
      {
        file: relPath,
        rule: 'bundle-invalid-json',
        message: `"${relPath}" root must be a JSON object.`,
      },
    ]
  }
  const violations: BundleViolation[] = []
  const sv = parsed['schemaVersion']
  if (typeof sv !== 'number' || !Number.isInteger(sv) || sv < 1) {
    violations.push({
      file: relPath,
      rule: 'bundle-invalid-schema-version',
      message: `"${relPath}" must declare a positive integer schemaVersion.`,
    })
  }
  const id = typeof parsed['id'] === 'string' ? parsed['id'].trim() : ''
  if (id !== expectedId) {
    violations.push({
      file: relPath,
      rule: 'bundle-id-mismatch',
      message: `Bundle "${relPath}" id "${id}" must match directory path "${expectedId}".`,
    })
  }
  const version =
    typeof parsed['version'] === 'string' ? parsed['version'].trim() : ''
  if (!SEMVER_RE.test(version)) {
    violations.push({
      file: relPath,
      rule: 'bundle-invalid-version',
      message: `Bundle "${relPath}" version "${version}" must be exact semver.`,
    })
  }
  if (PLAINTEXT_URL_RE.test(rawText)) {
    violations.push({
      file: relPath,
      rule: 'bundle-plaintext-url',
      message: `Bundle "${relPath}" contains a plaintext http:// URL; use https://.`,
    })
  }
  return violations
}

export function checkBundles(
  rootDir = REPO_ROOT,
  bundlesRelDir = 'bundles',
): BundlesSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const absDir = path.resolve(rootDir, bundlesRelDir)
  if (!index && !existsSync(absDir)) {
    return { ok: true, checkedBundles: 0, violations: [] }
  }
  const files: string[] = []
  collectFiles(rootDir, absDir, rel => rel === 'bundle.json', files, true)
  const unique = [...new Set(index ? files : files.map(toPosix))].toSorted()
  const cleanScope = openCleanBlobScope(rootDir, index, 'bundles')
  const violations: BundleViolation[] = []
  const prefix = `${bundlesRelDir}/`
  for (const relFile of unique) {
    if (cleanScope?.isClean(relFile)) {
      continue
    }
    const expectedId = relFile
      .slice(prefix.length)
      .replace(/\/bundle\.json$/u, '')
    const hits = checkBundleManifestText(
      relFile,
      expectedId,
      readTextCached(rootDir, relFile),
    )
    if (hits.length === 0) {
      cleanScope?.markClean(relFile)
    } else {
      violations.push(...hits)
    }
  }
  cleanScope?.flush()
  return {
    ok: violations.length === 0,
    checkedBundles: unique.length,
    violations,
  }
}

export function runCheckBundlesCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkBundles(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Bundles check passed (${summary.checkedBundles} bundle(s) verified).`,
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
    'Validate bundles/**/bundle.json manifests for schemaVersion, path-matching id, semver version, and HTTPS URLs',
  help: 'Usage: node check-bundles.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckBundlesCli, meta)
}
