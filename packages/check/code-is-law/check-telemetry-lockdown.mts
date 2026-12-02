#!/usr/bin/env node
/**
 * @file Enforce Vowen telemetry-lockdown policy: block unapproved telemetry
 *   and analytics SDKs across root and workspace `package.json` manifests.
 */

import { listWorkspacePackageJsons, readJsonCached } from './json-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export interface TelemetryViolation {
  file: string
  rule: 'unapproved-telemetry-sdk'
  dependency: string
  field: string
  message: string
}

export interface TelemetryLockdownSummary {
  ok: boolean
  checkedManifests: number
  violations: TelemetryViolation[]
}

const TELEMETRY_SDK_RE =
  /^(?:posthog-(?:js|node)|@sentry\/|mixpanel|amplitude-js|@amplitude\/|@segment\/analytics|applicationinsights|dd-trace|newrelic|@opentelemetry\/sdk-node|@vercel\/analytics|plausible-tracker)/u

const DEP_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
] as const

export function isTelemetrySdk(packageName: string): boolean {
  return TELEMETRY_SDK_RE.test(packageName.trim())
}

export function checkTelemetryLockdown(
  rootDir = REPO_ROOT,
  allowlist: ReadonlySet<string> = new Set(),
): TelemetryLockdownSummary {
  const manifests = listWorkspacePackageJsons(rootDir, true)
  const violations: TelemetryViolation[] = []

  for (const relFile of manifests) {
    const manifest = readJsonCached(rootDir, relFile) as Record<string, unknown>
    for (const field of DEP_FIELDS) {
      const deps = manifest[field]
      if (!deps || typeof deps !== 'object') {
        continue
      }
      for (const depName of Object.keys(deps as Record<string, unknown>)) {
        if (isTelemetrySdk(depName) && !allowlist.has(depName)) {
          violations.push({
            file: relFile,
            rule: 'unapproved-telemetry-sdk',
            dependency: depName,
            field,
            message: `Unapproved telemetry/analytics SDK "${depName}" in ${field}; Vowen defaults to telemetry-OFF, fail-closed.`,
          })
        }
      }
    }
  }

  return {
    ok: violations.length === 0,
    checkedManifests: manifests.length,
    violations,
  }
}

export function runCheckTelemetryLockdownCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkTelemetryLockdown(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Telemetry lockdown check passed (${summary.checkedManifests} manifest(s) verified).`,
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
    'Block unapproved telemetry and analytics SDK dependencies across package.json manifests',
  help: 'Usage: node check-telemetry-lockdown.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckTelemetryLockdownCli, meta)
}
