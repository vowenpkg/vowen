#!/usr/bin/env node
/*
 * @file `check --all` gate: package.json's `devEngines.packageManager` +
 *   `engines.pnpm` + `engines.npm` derive from the versions authored in
 *   external-tools.json (the single source of truth for the package-manager
 *   pins). Corepack is disabled keel-wide — there is no `packageManager` field;
 *   the check also flags a legacy `packageManager` still present as drift.
 *
 *   Drift is DIRECTIONAL. A pin that TRAILS the source (external-tools.json is
 *   newer — a keel package-manager bump that has not cascaded into this
 *   repo yet) WARNS and passes: the install pulls the newer source version and
 *   a cascade reconciles the pin, so failing would block unrelated member PRs
 *   during a rollout window. A pin AHEAD of the source (or otherwise
 *   inconsistent — a hand-edit, or a version the install cannot provide) FAILS.
 *   Fix manifest drift with `node scripts/vowen/sync-package-manager-pins.mts`.
 *   A present pnpm manager lock must select the exact canonical tool version.
 *   Repair that selection with `pnpm run update:pnpm`.
 *
 *   Usage: node scripts/vowen/check/package-manager-pins-are-synced.mts [--quiet]
 */

import { getScriptLogger } from '../process/script-output.mts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'

import { REPO_ROOT, resolvePnpmLockPath } from '../paths.mts'
import { resolveSetupToolsManifest } from '../external-tools/_shared.mts'
import { readPnpmManagerLock } from '../update/pnpm/lock.mts'
import {
  applyPins,
  classifyPinDrift,
  derivePins,
  formatDrift,
  readToolVersions,
} from '../sync-package-manager-pins.mts'
import type { PinDrift } from '../sync-package-manager-pins.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

/**
 * The package.json pin fields that disagree with external-tools.json (empty =
 * in sync). Pure: re-derives the expected pins and diffs against package.json.
 * The pnpm floor is read from `package.json`'s own `engines.pnpm` (the `>=`
 * floor) rather than derived from the exact pnpm version — decoupled so a pnpm
 * bump doesn't re-pin the floor.
 */
export function findPinDrift(repoRoot: string): PinDrift[] {
  const { npmVersion, pnpmVersion } = readPinVersions(repoRoot)
  const pkg = JSON.parse(
    readFileSync(path.join(repoRoot, 'package.json'), 'utf8'),
  ) as Record<string, unknown>
  const engines = pkg['engines']
  const pnpmFloorRaw =
    engines !== null && typeof engines === 'object'
      ? (engines as Record<string, unknown>)['pnpm']
      : undefined
  const pnpmFloor =
    typeof pnpmFloorRaw === 'string'
      ? /^>=(?<floor>[0-9.]+)$/.exec(pnpmFloorRaw)?.groups?.['floor']
      : undefined
  // applyPins mutates the throwaway parsed object; we only want its drift list.
  return applyPins(pkg, derivePins(pnpmVersion, npmVersion, { pnpmFloor }))
}

function readPinVersions(repoRoot: string) {
  const ext = JSON.parse(
    readFileSync(resolveSetupToolsManifest(repoRoot), 'utf8'),
  ) as Record<string, unknown>
  return readToolVersions(ext)
}

export function findManagerLockDrift(repoRoot: string):
  | {
      actual: string
      expected: string
    }
  | undefined {
  const manager = readPnpmManagerLock(resolvePnpmLockPath(repoRoot))
  if (!manager) {
    return undefined
  }
  const { pnpmVersion } = readPinVersions(repoRoot)
  return manager.version === pnpmVersion
    ? undefined
    : {
        actual: manager.version,
        expected: pnpmVersion,
      }
}

export function main(): number {
  const managerDrift = findManagerLockDrift(REPO_ROOT)
  if (managerDrift) {
    logger.fail(
      `[package-manager-pins-are-synced] pnpm manager lock selected ${managerDrift.actual}; external-tools.json requires ${managerDrift.expected}.`,
    )
    logger.error(
      'Fix: pnpm run update:pnpm (reconciles the selected manager with the canonical tool pin).',
    )
    process.exitCode = 1
    return 1
  }
  const drift = findPinDrift(REPO_ROOT)
  const driftClass = classifyPinDrift(drift)
  if (driftClass === 'behind') {
    logger.warn(
      '[package-manager-pins-are-synced] package.json pins trail external-tools.json — the keel bumped the package manager and this repo has not cascaded yet:',
    )
    logger.group()
    for (let i = 0, { length } = drift; i < length; i += 1) {
      logger.warn(formatDrift(drift[i]!))
    }
    logger.groupEnd()
    logger.log(
      'The install uses the newer source version. Cascade the keel to sync the pin: node scripts/vowen/sync-package-manager-pins.mts (or a full cascade).',
    )
    return 0
  }
  if (driftClass === 'drifted') {
    logger.fail(
      '[package-manager-pins-are-synced] package.json drifted from external-tools.json (the single source):',
    )
    logger.group()
    for (let i = 0, { length } = drift; i < length; i += 1) {
      logger.fail(formatDrift(drift[i]!))
    }
    logger.groupEnd()
    logger.error(
      'Fix: node scripts/vowen/sync-package-manager-pins.mts (regenerates the pins).',
    )
    process.exitCode = 1
    return 1
  }
  if (!process.argv.includes('--quiet')) {
    debugNs(
      'keel:check',
      '[package-manager-pins-are-synced] package.json pins match external-tools.json.',
    )
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    "checks package.json's package-manager pins derive from external-tools.json",
  help: `Usage: node scripts/vowen/check/package-manager-pins-are-synced.mts [flags]

  --quiet  silent on clean`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
