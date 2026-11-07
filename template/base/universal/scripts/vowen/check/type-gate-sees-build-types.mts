#!/usr/bin/env node
/**
 * @file The type gate must know the same ambient types the build does.
 *   A member's build tsconfig names the type packages its source is written
 *   against — `chrome` for a browser extension, `vscode` for an editor plugin,
 *   `dom-chromium-ai` for on-device AI. The keel type gate carries its own
 *   `types` list, and when the two disagree the gate compiles that source with
 *   the domain's globals missing and reports every API call as
 *   `Cannot find name`.
 *   Observed live: a browser extension's gate ran with `["node", "vitest"]` and
 *   produced 105 `Cannot find name 'chrome'` errors — a gate measuring a
 *   language the source is not written in. Two more members carried the same
 *   disagreement latently, waiting for their gate scope to widen.
 *   The fix is always member-owned: `.config/repo/tsconfig.check.json` is
 *   extended last, so declaring `types` there wins without forking the keel
 *   config.
 */

import { getScriptLogger } from '../process/script-output.mts'
import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '@fleet/lib-stable/json/format'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

const BUILD_TSCONFIG = path.join(REPO_ROOT, 'tsconfig.json')
const GATE_BASE = path.join(
  REPO_ROOT,
  '.config',
  'keel',
  'tsconfig.check.base.json',
)
const REPO_GATE = path.join(REPO_ROOT, '.config', 'repo', 'tsconfig.check.json')

/**
 * Parse a tsconfig, tolerating the `//` line comments these files carry.
 * Returns undefined for an absent or unreadable file, which is never a failure:
 * a member with no build tsconfig has nothing to disagree with.
 */
export function readTsconfig(file: string): unknown {
  if (!existsSync(file)) {
    return undefined
  }
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\s*\/\/.*$/gm, ''))
  } catch {
    return undefined
  }
}

function typesOf(config: unknown): string[] | undefined {
  if (typeof config !== 'object' || config === null) {
    return undefined
  }
  const options = (config as { compilerOptions?: unknown | undefined })
    .compilerOptions
  if (typeof options !== 'object' || options === null) {
    return undefined
  }
  const types = (options as { types?: unknown | undefined }).types
  return Array.isArray(types)
    ? types.filter((t): t is string => typeof t === 'string')
    : undefined
}

/**
 * The build types the gate cannot see. Pure, so the comparison is testable
 * without a checkout.
 */
export function missingFromGate(config: {
  buildTypes: readonly string[] | undefined
  gateTypes: readonly string[] | undefined
}): string[] {
  const cfg = { __proto__: null, ...config } as typeof config
  if (!cfg.buildTypes?.length) {
    return []
  }
  const seen = new Set(cfg.gateTypes ?? [])
  return cfg.buildTypes.filter(t => !seen.has(t))
}

/**
 * The gate's effective types: the member's own list when it declares one,
 * otherwise the keel default it inherits.
 */
export function effectiveGateTypes(
  repoGate: unknown,
  gateBase: unknown,
): string[] | undefined {
  return typesOf(repoGate) ?? typesOf(gateBase)
}

export function main(): number {
  const fix = process.argv.includes('--fix')
  const buildTypes = typesOf(readTsconfig(BUILD_TSCONFIG))
  if (!buildTypes?.length) {
    logger.log(
      '[type-gate-sees-build-types] OK — the build declares no `types`, so ' +
        'there is nothing for the gate to miss.',
    )
    return 0
  }
  const repoGate = readTsconfig(REPO_GATE)
  const gateTypes = effectiveGateTypes(repoGate, readTsconfig(GATE_BASE))
  const missing = missingFromGate({ buildTypes, gateTypes })
  if (missing.length === 0) {
    logger.log(
      `[type-gate-sees-build-types] OK — the gate sees all ${buildTypes.length} ` +
        'build type(s).',
    )
    return 0
  }
  if (fix) {
    const merged = [
      ...new Set([...(gateTypes ?? []), ...buildTypes]),
    ].toSorted()
    const next =
      typeof repoGate === 'object' && repoGate !== null
        ? { ...(repoGate as Record<string, unknown>) }
        : {}
    const options =
      typeof next['compilerOptions'] === 'object' &&
      next['compilerOptions'] !== null
        ? { ...(next['compilerOptions'] as Record<string, unknown>) }
        : {}
    options['types'] = merged
    next['compilerOptions'] = options
    writeFileSync(
      REPO_GATE,
      stringifyWithFormatting(next, getDefaultFormatting()),
      'utf8',
    )
    logger.log(
      `[type-gate-sees-build-types] added ${missing.join(', ')} to ${REPO_GATE}.`,
    )
    return 0
  }
  logger.error('[type-gate-sees-build-types] FAILED:')
  logger.fail(
    `  What:  the type gate cannot see ${missing.length} type(s) the build relies on: ${missing.join(', ')}.`,
  )
  logger.fail(`  Where: ${REPO_GATE} (member-owned, extended last).`)
  logger.fail(
    `  Saw:   gate types ${JSON.stringify(gateTypes ?? [])}; wanted them to include the build's ${JSON.stringify(buildTypes)}.`,
  )
  logger.fail(
    '  Fix:   node scripts/vowen/check/type-gate-sees-build-types.mts --fix',
  )
  return 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks the type gate declares every ambient type package the build tsconfig relies on',
  help: `Usage: node scripts/vowen/check/type-gate-sees-build-types.mts [--fix]

  --fix   merge the build's types into .config/repo/tsconfig.check.json`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
