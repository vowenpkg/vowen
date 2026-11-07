/*
 * @file CI gate: the per-repo keel config, when present, validates
 *   against the keel TypeBox schema (scripts/vowen/vowen-schema.mts)
 *   — the same source the emitted .config/repo/keel-schema.json
 *   derives from, so editor `$schema` hints and this gate can never disagree.
 *   The loader (loadKeelConfig) is deliberately fail-open for
 *   robustness in hooks; this check is where drift fails LOUD.
 *
 *   Fail-open (exit 0) when no config exists — a repo without one is legal.
 *   Exit codes: 0 — valid / absent; 1 — the config drifts from the schema
 *   (every violation printed with its JSON path).
 */

import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'
import process from 'node:process'

import { Value } from 'typebox/value'

import { debugNs } from '@fleet/lib-stable/debug/output'

import { loadKeelConfig, REPO_ROOT } from '../paths.mts'
import { KeelConfigSchema } from '../vowen-schema.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export function collectSchemaErrors(value: unknown): readonly string[] {
  if (Value.Check(KeelConfigSchema, value)) {
    return []
  }
  const errors: string[] = []
  for (const error of Value.Errors(KeelConfigSchema, value)) {
    // `instancePath` is the JSON Pointer to the offending value; it is empty
    // for a violation on the root object, which reads better as `/`.
    errors.push(`${error.instancePath || '/'}: ${error.message}`)
  }
  return errors
}

export interface RunCheckResult {
  readonly errors: readonly string[]
  readonly location: string | undefined
}

export function runCheck(rootDir: string): RunCheckResult {
  const loaded = loadKeelConfig(rootDir)
  if (!loaded) {
    return { errors: [], location: undefined }
  }
  return {
    errors: collectSchemaErrors(loaded.value),
    location: loaded.location.path,
  }
}

export function main(): void {
  // --root <dir> overrides the repo root for tests spawning against fixture
  // dirs.
  const argv = getScriptArgs()
  const rootFlagIndex = argv.indexOf('--root')
  const rootOverride =
    rootFlagIndex !== -1 ? argv[rootFlagIndex + 1] : undefined
  const { errors, location } = runCheck(rootOverride ?? REPO_ROOT)
  if (!location) {
    debugNs(
      'keel:check',
      'no keel config present; nothing to validate',
    )
    return
  }
  if (!errors.length) {
    debugNs(
      'keel:check',
      `keel config matches the schema (${location})`,
    )
    return
  }
  logger.fail('keel config drifts from the keel schema.')
  logger.group()
  logger.error(`Where: ${location}`)
  logger.error(
    `Saw ${errors.length} violation(s); wanted a schema-valid config:`,
  )
  for (const e of errors) {
    logger.error(`  ${e}`)
  }
  logger.error(
    'Fix: correct the flagged fields against scripts/vowen/vowen-schema.mts ' +
      '(the emitted .config/repo/keel-schema.json documents every field).',
  )
  logger.groupEnd()
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'validates the per-repo keel config against the keel schema',
  help: `Usage: node scripts/vowen/check/vowen-config-matches-schema.mts [flags]
  --root <dir>  repo root to validate instead of this repo`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
