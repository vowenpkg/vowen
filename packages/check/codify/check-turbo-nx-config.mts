#!/usr/bin/env node
/**
 * @file Enforce Turborepo (`turbo.json`) and Nx (`nx.json`) monorepo runner
 *   determinism & security: valid JSON, forbid `remoteCache.signature: false`,
 *   `dangerouslyDisablePackageManagerCheck: true`, wildcard `"*"` in Turbo env
 *   lists, hardcoded `nxCloudAccessToken`, and plaintext `http://` Nx Cloud
 *   URLs.
 */

import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface TurboNxViolation {
  file: string
  rule:
    | 'invalid-monorepo-runner-json'
    | 'turbo-remote-cache-unsigned'
    | 'turbo-pm-check-disabled'
    | 'turbo-wildcard-env'
    | 'nx-hardcoded-cloud-token'
    | 'nx-plaintext-cloud-url'
  message: string
}

export interface TurboNxSummary {
  ok: boolean
  checkedFiles: number
  violations: TurboNxViolation[]
}

function asObj(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function checkTurboDoc(
  relFile: string,
  doc: Record<string, unknown>,
  violations: TurboNxViolation[],
): void {
  const remoteCache = asObj(doc['remoteCache'])
  if (remoteCache?.['signature'] === false) {
    violations.push({
      file: relFile,
      rule: 'turbo-remote-cache-unsigned',
      message: `${relFile} disables remoteCache.signature; keep remote cache artifacts signed.`,
    })
  }
  if (doc['dangerouslyDisablePackageManagerCheck'] === true) {
    violations.push({
      file: relFile,
      rule: 'turbo-pm-check-disabled',
      message: `${relFile} sets dangerouslyDisablePackageManagerCheck: true.`,
    })
  }
  for (const key of ['globalEnv', 'globalPassThroughEnv']) {
    const arr = doc[key]
    if (Array.isArray(arr) && arr.includes('*')) {
      violations.push({
        file: relFile,
        rule: 'turbo-wildcard-env',
        message: `${relFile} exposes wildcard "*" in ${key}; list explicit env vars instead.`,
      })
    }
  }
  const tasks = asObj(doc['tasks']) ?? asObj(doc['pipeline'])
  if (tasks) {
    for (const [taskName, rawTask] of Object.entries(tasks)) {
      const task = asObj(rawTask)
      for (const envKey of ['env', 'passThroughEnv']) {
        const arr = task?.[envKey]
        if (Array.isArray(arr) && arr.includes('*')) {
          violations.push({
            file: relFile,
            rule: 'turbo-wildcard-env',
            message: `${relFile} task "${taskName}" uses wildcard "*" in ${envKey}.`,
          })
        }
      }
    }
  }
}

function checkNxDoc(
  relFile: string,
  doc: Record<string, unknown>,
  violations: TurboNxViolation[],
): void {
  if (
    typeof doc['nxCloudAccessToken'] === 'string' &&
    doc['nxCloudAccessToken'].trim()
  ) {
    violations.push({
      file: relFile,
      rule: 'nx-hardcoded-cloud-token',
      message: `Do not commit nxCloudAccessToken in ${relFile}; use NX_CLOUD_ACCESS_TOKEN env var.`,
    })
  }
  if (
    typeof doc['nxCloudUrl'] === 'string' &&
    /^http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu.test(doc['nxCloudUrl'])
  ) {
    violations.push({
      file: relFile,
      rule: 'nx-plaintext-cloud-url',
      message: `${relFile} nxCloudUrl must use https://.`,
    })
  }
}

export function checkTurboNxText(
  relFile: string,
  rawText: string,
): TurboNxViolation[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return [
      {
        file: relFile,
        rule: 'invalid-monorepo-runner-json',
        message: `Invalid JSON in ${relFile}: ${String(error)}`,
      },
    ]
  }
  const doc = asObj(parsed)
  if (!doc) {
    return [
      {
        file: relFile,
        rule: 'invalid-monorepo-runner-json',
        message: `${relFile} must be a JSON object.`,
      },
    ]
  }
  const violations: TurboNxViolation[] = []
  if (path.posix.basename(relFile) === 'turbo.json') {
    checkTurboDoc(relFile, doc, violations)
  } else {
    checkNxDoc(relFile, doc, violations)
  }
  return violations
}

export function checkTurboNxConfig(rootDir = REPO_ROOT): TurboNxSummary {
  const violations: TurboNxViolation[] = []
  let checkedFiles = 0
  for (const rel of ['turbo.json', 'nx.json']) {
    if (!hasRepoFile(rootDir, rel)) {
      continue
    }
    checkedFiles += 1
    violations.push(...checkTurboNxText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles, violations }
}

export function runCheckTurboNxConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkTurboNxConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Turbo/Nx config check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce Turborepo/Nx runner hygiene (signed remote cache, no wildcard env passthrough, no committed Nx Cloud tokens)',
  help: 'Usage: node check-turbo-nx-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckTurboNxConfigCli, meta)
}
