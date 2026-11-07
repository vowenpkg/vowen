#!/usr/bin/env node
/*
 * @file Build-integrity gate: assert the keel `keel/` oxlint plugin actually
 *   LOADS at runtime and registers every rule. If `oxlint-plugin/index.mts`
 *   throws on import (a bad transitive import, a syntax error in a `lib/`
 *   helper, a renamed export), every `keel/` rule is disabled. oxlint
 *   surfaces this only as a `Failed to load JS plugin` warning on stderr —
 *   whether that warning gates the run depends on oxlint's exit behavior, which
 *   has varied by version + invocation mode (the originating incident saw a
 *   green lint with the plugin silently not loaded). Relying on that incidental
 *   exit code is fragile; this gate asserts load EXPLICITLY and fails closed
 *   with a clear "every keel/ rule is disabled" message. The static surfaces
 *   don't help: `sync-oxlint-rules` and the `oxlint-rule-activations` check
 *   only verify a rule is imported in `index.mts` and activated in
 *   `oxlintrc.json` — a statically-present import that throws at runtime passes
 *   both. Checks (the second is something oxlint NEVER does):
 *
 *   1. `await import(index.mts)` does not throw, and the default export has a
 *      non-empty `rules` object.
 *   2. The registered rule count matches the number of rule DIRS under `keel/`
 *      (each holds an index.mts) — catches a rule that silently dropped out of
 *      the `index.mts` registry, dir present, never wired. oxlint loads such a
 *      plugin happily and lints green; this is the only gate that notices. No
 *      magic number — the expected count is derived from the file listing.
 *      Pairs with the edit-time
 *      `.claude/hooks/vowen/oxlint-plugin-load-nudge/`, defense in depth.
 *      Exit codes: 0 — plugin loads + count matches; 1 — load threw, empty
 *      rules, or count mismatch. **Why:** memory
 *      `project_oxlint_plugin_load_silent_fail` — a bad import in any rule
 *      disables ALL socket rules; green lint ≠ plugin loaded. Promoted to a
 *      gate after verifying plugin load by hand one too many times
 *      (2026-06-03).
 */

import { getScriptLogger } from '../process/script-output.mts'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'

import { assertPluginLoads } from '../lib/oxlint-plugin-loads.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export async function main(): Promise<void> {
  const quiet = process.argv.includes('--quiet')
  const result = await assertPluginLoads(REPO_ROOT)
  if (result.status === 'no-plugin') {
    // No plugin in this repo (scaffolding-only) — nothing to verify.
    if (!quiet) {
      debugNs(
        'keel:check',
        'No oxlint-plugin rules to verify (scaffolding-only repo).',
      )
    }
    return
  }
  if (result.status === 'load-threw') {
    logger.error(
      'socket oxlint plugin FAILED TO LOAD — every keel/ rule is silently disabled. Fix the import/syntax error (or run `pnpm i` for a missing rule dep) in .config/vowen/oxlint-plugin/ and re-run.',
    )
    logger.error(`  ${result.error}`)
    process.exitCode = 1
    return
  }
  if (result.status === 'empty') {
    logger.error(
      'socket oxlint plugin loaded but registered 0 rules — the `rules` map is empty or missing. Every keel/ rule is disabled.',
    )
    process.exitCode = 1
    return
  }
  if (result.status === 'count-mismatch') {
    logger.error(
      `socket oxlint plugin rule-count mismatch: ${result.expected} rule dir(s) under keel/, but ${result.registered} registered in index.mts. A rule is unwired (dir present, not in the registry) — run \`pnpm run sync-oxlint-rules\`.`,
    )
    process.exitCode = 1
    return
  }
  if (!quiet) {
    debugNs(
      'keel:check',
      `socket oxlint plugin loads — ${result.registered} rules registered (matches keel/).`,
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks the keel keel/ oxlint plugin loads at runtime and registers every rule dir',
  help: `Usage: node scripts/vowen/check/oxlint-plugin-loads.mts [flags]

  --quiet  silent on clean`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
