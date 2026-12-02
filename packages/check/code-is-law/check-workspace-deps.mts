#!/usr/bin/env node
/**
 * @file Enforce dependency specifier hygiene across root and workspace
 *   `packages/<pkg>/package.json` manifests: block plaintext `http://`,
 *   local `link:` / absolute `file:/`, and floating `*` / `latest` ranges.
 */

import { listWorkspacePackageJsons, readJsonCached } from './json-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export interface WorkspaceDepViolation {
  file: string
  rule:
    | 'dep-plaintext-http'
    | 'dep-local-link-or-abs-file'
    | 'dep-wildcard-or-latest'
  target: string
  message: string
}

export interface WorkspaceDepsSummary {
  ok: boolean
  checkedManifests: number
  violations: WorkspaceDepViolation[]
}

const DEP_SECTIONS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function checkWorkspaceDepsManifest(
  relPath: string,
  pkg: Record<string, unknown>,
): WorkspaceDepViolation[] {
  const violations: WorkspaceDepViolation[] = []
  for (const section of DEP_SECTIONS) {
    const deps = pkg[section]
    if (!isRecord(deps)) {
      continue
    }
    for (const [depName, rawSpec] of Object.entries(deps)) {
      const spec = typeof rawSpec === 'string' ? rawSpec.trim() : ''
      if (/^http:\/\//iu.test(spec)) {
        violations.push({
          file: relPath,
          rule: 'dep-plaintext-http',
          target: `${section}.${depName}`,
          message: `Dependency "${depName}" uses plaintext http:// specifier "${spec}".`,
        })
      } else if (/^(?:link:|file:\/)/iu.test(spec)) {
        violations.push({
          file: relPath,
          rule: 'dep-local-link-or-abs-file',
          target: `${section}.${depName}`,
          message: `Dependency "${depName}" uses non-portable "${spec}"; use workspace:* or a version range.`,
        })
      } else if (spec === '*' || spec.toLowerCase() === 'latest') {
        violations.push({
          file: relPath,
          rule: 'dep-wildcard-or-latest',
          target: `${section}.${depName}`,
          message: `Dependency "${depName}" uses unpinned "${spec}" specifier.`,
        })
      }
    }
  }
  return violations
}

export function checkWorkspaceDeps(
  rootDir = REPO_ROOT,
): WorkspaceDepsSummary {
  const violations: WorkspaceDepViolation[] = []
  let checkedManifests = 0
  for (const relPath of listWorkspacePackageJsons(rootDir, true)) {
    let parsed: unknown
    try {
      parsed = readJsonCached(rootDir, relPath)
    } catch {
      continue
    }
    if (!isRecord(parsed)) {
      continue
    }
    checkedManifests += 1
    violations.push(...checkWorkspaceDepsManifest(relPath, parsed))
  }
  return {
    ok: violations.length === 0,
    checkedManifests,
    violations,
  }
}

export function runCheckWorkspaceDepsCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkWorkspaceDeps(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Workspace deps check passed (${summary.checkedManifests} manifest(s) verified).`,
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
    'Validate root and workspace package.json dependencies disallow http://, link:, absolute file:/, and */latest ranges',
  help: 'Usage: node check-workspace-deps.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckWorkspaceDepsCli, meta)
}
