/*
 * @file Release-gate: the keel bundle must build → install → verify
 *   round-trip cleanly before it ships. Keel-only — keel repos don't
 *   produce bundles; when `scripts/repo/validate-publish-bundle.mts` is absent
 *   every cascaded member, this check is a vacuous pass.
 *
 *   Delegates to `validate-publish-bundle.mts` which:
 *     1. Calls `makeBundle({ tar: true })` into a temp dir.
 *     2. Installs the tarball into a clean temp dest via `installKeel`
 *        (local-bundle mode — no network, no `gh`).
 *     3. Asserts every manifest.files entry lands with the correct SHA-256,
 *        every segment file contains BEGIN/END keel-canonical markers, and
 *        every workspace keel key is present in the merged yaml.
 *   Fail LOUD on any mismatch.
 *
 *   Usage: node scripts/vowen/check/bundle-is-installable.mts
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// `validate-publish-bundle.mts` lives under `scripts/repo/` — keel-only.
// Keel member repos don't ship it; when absent this check is a vacuous pass.
const VALIDATOR = path.join(
  REPO_ROOT,
  'scripts/repo/validate-publish-bundle.mts',
)

export interface BundleFinding {
  detail: string
  fix: string
  kind: string
  path: string
}

/**
 * Render the fail-loud finding block: one `[kind] path` line per finding, each
 * followed by its detail + fix.
 */
export function formatBundleFindings(findings: BundleFinding[]): string {
  return findings
    .map(f => `  [${f.kind}] ${f.path}\n    ${f.detail}\n    Fix: ${f.fix}`)
    .join('\n')
}

export async function main(): Promise<void> {
  if (!existsSync(VALIDATOR)) {
    return
  }
  const { validateBundle } = await import(VALIDATOR)
  const findings = (await validateBundle()) as BundleFinding[]
  if (findings.length === 0) {
    debugNs('keel:check', 'bundle-round-trips: all checks passed')
    return
  }
  logger.fail(
    `bundle-round-trips: ${findings.length} problem(s) found:\n` +
      formatBundleFindings(findings),
  )
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks that the keel release bundle builds, installs, and verifies round-trip',
  help: 'Usage: node scripts/vowen/check/bundle-is-installable.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
