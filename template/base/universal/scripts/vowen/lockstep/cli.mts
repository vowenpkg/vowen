/*
 * @file Lockstep harness CLI entry — dispatcher + `main()`. Reads
 *   `lockstep.json` (+ any `includes[]` sub-manifests) and validates each row
 *   against its upstream or sibling ports. Every supported `kind` has a
 *   checker; a repo populates its manifest only with the kinds it needs. Kinds:
 *   file-fork vendored upstream file with local deviations; drift = upstream
 *   moved since our fork SHA. version-pin submodule pinned to a specific
 *   SHA/tag; drift = upstream cut a new release, on default ref.
 *   feature-parity local impl should match an upstream behavior; three-pillar
 *   score: code + test + fixture snapshot. spec-conformance local impl of an
 *   external spec at a known version. lang-parity N sibling language ports of
 *   one spec; drift = port diverged, or rejected anti-pattern reintroduced on
 *   any port. Exit codes: 0 — manifest valid, no drift. 1 — schema violation,
 *   missing file, unreachable baseline, unknown kind. 2 — drift (upstream
 *   moved, parity below floor, rejected anti-pattern). Output: Default —
 *   human-readable, compact per-area summary + detailed rows. `--format=json`
 *   or `--json` — single JSON object for CI tooling. Sources and learnings:
 *
 *   - file-fork and version-pin semantics: stuie, this repo.
 *   - feature-parity three-pillar scoring: sdxgen lock-step-features.json
 *     (snapshots replace the 20% tolerance).
 *   - lang-parity ports, rejected anti-pattern, per-area summaries, exit code 2
 *     semantics: ultrathink/acorn/scripts/xlang-harness.mts.
 */

import process from 'node:process'

import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '@fleet/lib-stable/json/format'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'

import { REPO_ROOT } from '../paths.mts'
import {
  checkCrossRowConsistency,
  checkFeatureParity,
  checkFileFork,
  checkLangParity,
  checkSpecConformance,
  checkVersionPin,
} from './checks.mts'
import { loadManifestTree, resolveManifestRoot } from './manifest.mts'
import { parseLockstepSelection, selectLockstepRows } from './selection.mts'
import { runLockstepCandidateFlow } from './candidate/cli.mts'
import { emitHuman, summarize } from './report.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import type { Row } from './schema.mts'
import type { Manifest, Report } from './types.mts'

const logger = getDefaultLogger()

const rootDir = REPO_ROOT

// ---------------------------------------------------------------------------
// Dispatcher.
// ---------------------------------------------------------------------------

function evaluate(
  rowsWithArea: Array<{ row: Row; area: string }>,
  merged: Manifest,
): Report[] {
  const reports: Report[] = []
  for (const { row, area } of rowsWithArea) {
    switch (row.kind) {
      case 'file-fork':
        reports.push(checkFileFork(row, merged, area, rootDir))
        break
      case 'version-pin':
        reports.push(checkVersionPin(row, merged, area, rootDir))
        break
      case 'feature-parity':
        reports.push(checkFeatureParity(row, merged, area, rootDir))
        break
      case 'spec-conformance':
        reports.push(checkSpecConformance(row, merged, area, rootDir))
        break
      case 'lang-parity':
        reports.push(checkLangParity(row, merged, area))
        break
      default: {
        const anyRow = row as { kind: string; id: string }
        reports.push({
          kind: 'file-fork',
          area,
          id: anyRow.id,
          severity: 'error',
          messages: [`no checker registered for kind '${anyRow.kind}'`],
          local: '',
          upstream: '',
          upstream_path: '',
          forked_at_sha: '',
          drift: [],
        })
        process.exitCode = 1
      }
    }
  }
  return reports
}

export function main({
  argv = process.argv.slice(2),
}: { argv?: readonly string[] | undefined } = {}): void | Promise<void> {
  const selection = parseLockstepSelection(argv)
  const rootManifestPath = resolveManifestRoot(rootDir)
  // Pass rootDir so version-pin rows without a stored pinned_sha get it derived
  // from `<rootDir>/.gitmodules`, single source of truth.
  const { areas, merged } = loadManifestTree(rootManifestPath, rootDir)

  const rowsWithArea: Array<{ row: Row; area: string }> = []
  for (const { area, manifest } of areas) {
    for (const row of manifest.rows) {
      rowsWithArea.push({ row, area })
    }
  }

  const crossRowErrors = checkCrossRowConsistency(rowsWithArea, merged)
  if (crossRowErrors.length > 0) {
    for (let i = 0, { length } = crossRowErrors; i < length; i += 1) {
      const err = crossRowErrors[i]!
      logger.fail(err)
    }
    logger.error(
      `lockstep: ${crossRowErrors.length} cross-row error(s) — fix before running drift checks`,
    )
    process.exit(1)
  }

  const selected = selectLockstepRows(rowsWithArea, selection.id)
  if (selection.mode !== 'check') {
    return runLockstepCandidateFlow(rootDir, selected, merged, selection, {
      json: argv.includes('--json') || argv.includes('--format=json'),
    })
  }
  const reports = evaluate(selected, merged)
  const summaries = summarize(reports)

  const jsonMode = argv.includes('--json') || argv.includes('--format=json')

  if (jsonMode) {
    logger.write(
      stringifyWithFormatting({ reports, summaries }, getDefaultFormatting()),
    )
    const anyError = reports.some(r => r.severity === 'error')
    const anyDrift = reports.some(r => r.severity === 'drift')
    if (anyError) {
      process.exitCode = 1
    } else if (anyDrift) {
      process.exitCode = 2
    }
    return
  }

  const code = emitHuman(reports, summaries)
  if (code !== 0) {
    process.exitCode = code
  }
}

// Shared with the lockstep.mts entry shim, which fronts the same main().
export const SCRIPT_META: ScriptMeta = {
  describe:
    'validates every lockstep.json row against its upstream or sibling ports',
  help: `Usage: pnpm run lockstep [flags]

  --id <id>             select an exact row ID or upstream alias
  --plan                report the newest stable tagged candidate
  --verify              run declared candidate adapters without acceptance
  --offline             use materialized refs and cached release metadata
  --json, --format=json  emit a single JSON object for CI tooling`,
  json: 'native',
}

// Direct execution (`node scripts/vowen/lockstep/cli.mts`) still runs the CLI;
// importing this module no longer does — the lockstep.mts shim calls main()
// explicitly under its own guard.
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
