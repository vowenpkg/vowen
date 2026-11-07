#!/usr/bin/env node
/*
 * @file Parity gate: the default install-age window and category policy must
 *   agree across their code and data surfaces.
 *   `.config/vowen/taze.config.mts` imports `SOAK_DAYS` directly, so it can't
 *   drift. The two DATA files can't import a `.mts` constant, so this check
 *   asserts they match:
 *
 *   - `pnpm-workspace.yaml` `minimumReleaseAge` (minutes) === `SOAK_MINUTES`
 *   - `.npmrc` `min-release-age` (days) === `SOAK_DAYS` Fails loud (What / Where
 *     / Saw-vs-wanted / Fix) on any mismatch. Pure core (extract* +
 *     findSoakInconsistencies) is unit-tested; main() reads the repo's own
 *     files. Usage: node scripts/vowen/check/soak-time-is-consistent.mts
 *     [--quiet]
 */

import { getScriptLogger } from '../process/script-output.mts'
import { gitSync } from '../git/exec.mts'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'

import { SOAK_DAYS, SOAK_MINUTES } from '../constants/soak.mts'
import { findUpdateCategoryPolicyViolations } from '../update/categories.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export interface SoakSurfaces {
  npmrcDays: number | undefined
  pnpmMinutes: number | undefined
  soakDays: number
  soakMinutes: number
}

/**
 * Read `minimumReleaseAge: <n>` (minutes) from a pnpm-workspace.yaml body.
 * A trailing `#` comment (e.g. `minimumReleaseAge: 10080 # 7 days`) is legal
 * YAML and is tolerated.
 */
export function extractPnpmMinimumReleaseAge(yaml: string): number | undefined {
  const match = /^minimumReleaseAge:\s*(\d+)\s*(?:#.*)?$/m.exec(yaml)
  return match ? Number(match[1]) : undefined
}

/**
 * Read `min-release-age=<n>` (days) from an .npmrc body. npm parses `.npmrc`
 * with the `ini` package (`@npmcli/config`), whose `unsafe()` value reader
 * stops at the first unescaped `;` or `#` — so a trailing comment on the same
 * line is legal npmrc syntax and is tolerated here too.
 */
export function extractNpmrcMinReleaseAge(npmrc: string): number | undefined {
  const match = /^min-release-age=(\d+)\s*(?:[;#].*)?$/m.exec(npmrc)
  return match ? Number(match[1]) : undefined
}

/**
 * Mismatches between the data files and the canonical constant. Empty = in
 * sync.
 */
export function findSoakInconsistencies(config: SoakSurfaces): string[] {
  const cfg = { __proto__: null, ...config } as SoakSurfaces
  const out: string[] = []
  if (cfg.pnpmMinutes !== cfg.soakMinutes) {
    out.push(
      `pnpm-workspace.yaml minimumReleaseAge is ${cfg.pnpmMinutes ?? '(missing)'}, ` +
        `wanted ${cfg.soakMinutes} (SOAK_DAYS ${cfg.soakDays} × 1440 minutes).`,
    )
  }
  if (cfg.npmrcDays !== cfg.soakDays) {
    out.push(
      `.npmrc min-release-age is ${cfg.npmrcDays ?? '(missing)'}, ` +
        `wanted ${cfg.soakDays} (SOAK_DAYS).`,
    )
  }
  return out
}

export function findDuplicateSoakConstants(
  files: Readonly<Record<string, string>>,
): string[] {
  // Match a mutable or immutable declaration of either canonical soak symbol.
  const declaration = /\b(?:const|let|var)\s+SOAK_(?:DAYS|MINUTES)\s*=/u
  return Object.entries(files)
    .filter(
      ([file, source]) =>
        declaration.test(source) &&
        !file.startsWith('test/') &&
        !file.endsWith('scripts/vowen/constants/soak.mts'),
    )
    .map(([file]) => file)
    .toSorted()
}

function trackedTypeScriptSources(): Readonly<Record<string, string>> {
  const listed = gitSync(['ls-files', '*.mts'], {})
  if (listed.status !== 0) {
    throw new Error('git ls-files failed while checking soak constants')
  }
  const files: Record<string, string> = Object.create(null)
  const trackedFiles = String(listed.stdout).split(/\r?\n/u).filter(Boolean)
  for (let index = 0, { length } = trackedFiles; index < length; index += 1) {
    const file = trackedFiles[index]!
    files[file] = readFileSync(file, 'utf8')
  }
  return files
}

export function main(): void {
  const quiet = process.argv.includes('--quiet')
  const pnpmPath = path.join(REPO_ROOT, 'pnpm-workspace.yaml')
  const npmrcPath = path.join(REPO_ROOT, '.npmrc')
  const pnpmMinutes = existsSync(pnpmPath)
    ? extractPnpmMinimumReleaseAge(readFileSync(pnpmPath, 'utf8'))
    : undefined
  const npmrcDays = existsSync(npmrcPath)
    ? extractNpmrcMinReleaseAge(readFileSync(npmrcPath, 'utf8'))
    : undefined
  const issues = findSoakInconsistencies({
    npmrcDays,
    pnpmMinutes,
    soakDays: SOAK_DAYS,
    soakMinutes: SOAK_MINUTES,
  })
  const duplicateConstants = findDuplicateSoakConstants(
    trackedTypeScriptSources(),
  )
  issues.push(...findUpdateCategoryPolicyViolations())
  if (duplicateConstants.length > 0) {
    issues.push(
      `soak constants are redeclared in ${duplicateConstants.join(', ')}; wanted imports from scripts/vowen/constants/soak.mts.`,
    )
  }
  if (issues.length > 0) {
    logger.fail(
      `[soak-time-is-consistent] the soak window drifted from the canonical ` +
        `SOAK_DAYS (scripts/vowen/constants/soak.mts):\n  ` +
        `${issues.join('\n  ')}\n  ` +
        `Fix: update the data file(s) to match SOAK_DAYS (or change SOAK_DAYS, ` +
        `which re-derives every surface).`,
    )
    process.exitCode = 1
    return
  }
  if (!quiet) {
    debugNs(
      'keel:check',
      `[soak-time-is-consistent] default install-age window is ${SOAK_DAYS}d; category windows are valid.`,
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks the soak window is one value across pnpm-workspace.yaml and .npmrc',
  help: `Usage: node scripts/vowen/check/soak-time-is-consistent.mts [flags]
  --quiet  suppress the success message`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
