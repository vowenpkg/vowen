#!/usr/bin/env node
import { getScriptLogger } from '../process/script-output.mts'
import {
  sharedTemplateBaseConfigKeelPnpmWorkspaceKeelYamlPath,
  sharedTemplateBasePnpmWorkspaceYamlPath,
} from '../paths/util.mts'
/**
 * @file Enforce that every `-stable` catalog alias tracks its base version. A
 *   Keel package carries a floating base entry (`@fleet/lib:
 *   6.0.10`) and a pinned alias (`@fleet/lib-stable:
 *   'npm:@fleet/lib@6.0.10'`) that code imports for a version-locked
 *   surface. "Update <socket-pkg> = its -stable alias too" (CLAUDE.md
 *   vocabulary) — when a dep bump moves the base and leaves the alias behind,
 *   every `import … from '@fleet/lib-stable'` resolves an OLDER build
 *   than the catalog ships, a silent version skew across the keel. Scans both
 *   catalog surfaces: the live `pnpm-workspace.yaml`, what pnpm resolves, and
 *   the keel catalog source `.config/vowen/pnpm-workspace.vowen.yaml` (the
 *   cascade-canonical source members inherit). Fail loud on any desync; `pnpm
 *   run fix` (reconcileStableAliases) auto-syncs. Exit 0 = in sync, exit 1 =
 *   desync. CI gate via scripts/vowen/check.mts.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import {
  KEEL_CATALOG_YAML,
  PNPM_WORKSPACE_YAML,
  REPO_ROOT,
} from '../paths.mts'
import { findStableAliasDesyncs } from '../lib/stable-alias.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// The cascade-source catalogs under `template/base/universal/` (keel-only). A
// desync HERE re-seeds the live files on the next cascade, so the source must
// be caught too — absent in a member repo, where the loop simply skips them.
const TEMPLATE_WORKSPACE_YAML =
  sharedTemplateBasePnpmWorkspaceYamlPath(REPO_ROOT)
const TEMPLATE_KEEL_CATALOG_YAML =
  sharedTemplateBaseConfigKeelPnpmWorkspaceKeelYamlPath(REPO_ROOT)

export function runCheck(): number {
  const findings: string[] = []
  for (const file of [
    PNPM_WORKSPACE_YAML,
    KEEL_CATALOG_YAML,
    TEMPLATE_WORKSPACE_YAML,
    TEMPLATE_KEEL_CATALOG_YAML,
  ]) {
    if (!existsSync(file)) {
      continue
    }
    const rel = path.relative(REPO_ROOT, file)
    for (const d of findStableAliasDesyncs(readFileSync(file, 'utf8'))) {
      findings.push(
        `    - ${rel}: '${d.alias}' pins ${d.aliasVersion}, base '${d.base}' is ${d.baseVersion}`,
      )
    }
  }
  if (findings.length === 0) {
    return 0
  }
  logger.fail(
    [
      '[check-stable-aliases-match-base] `-stable` alias(es) out of sync with their base:',
      ...findings,
      '  Fix: `pnpm run fix` (reconcileStableAliases syncs each alias to its base), then re-cascade.',
    ].join('\n'),
  )
  return 1
}

export function main(): void {
  process.exitCode = runCheck()
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks every -stable catalog alias tracks its base package version',
  help: 'Usage: node scripts/vowen/check/stable-aliases-match-base.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
