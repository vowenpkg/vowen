#!/usr/bin/env node
import { scriptStdio } from '../process/script-output.mts'
import { retireGeneratedOutput } from '../gen/generated-output.mts'
import { sharedNodeModulesBinRolldownPath } from '../paths/util.mts'
/**
 * @file Build the keel oxlint plugin bundle. Runs rolldown with
 *   `.config/vowen/rolldown/oxlint-plugin.config.mts` to inline the plugin
 *   entry + every `keel/*` rule into a single ESM
 *   `.config/vowen/oxlint-plugin.generated.mjs`. Members load THIS artifact via
 *   `jsPlugins` instead of the ~100 rule source dirs; the keel edits +
 *   tests the source and builds the bundle from it. Unlike the hook bundle
 *   there is no dispatch table and no capability gating — the `keel/*` rule
 *   set is keel-wide, so this is ONE artifact for every repo. Output is
 *   gitignored + shipped in the release bundle, never committed. Usage: `node
 *   scripts/vowen/build/oxlint-bundle.mts [--check]` --check exit 2 if the
 *   bundle is missing, or, source present, older than the newest plugin source
 *   file (stale); does not rebuild.
 */

// prefer-async-spawn: sync-required — top-level CLI build runner; the flow is a
// single sequential rolldown spawn followed by an output-existence assertion.
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import { existsSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { getScriptLogger } from '../process/script-output.mts'

import { isWin32 } from '@fleet/lib-stable/constants/platform'

import {
  OXLINT_PLUGIN_BUNDLE_PATH,
  OXLINT_PLUGIN_DIR,
  REPO_ROOT,
} from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export const ROLLDOWN_CONFIG = path.join(
  REPO_ROOT,
  '.config',
  'keel',
  'rolldown',
  'oxlint-plugin.config.mts',
)
export const ROLLDOWN_BIN = sharedNodeModulesBinRolldownPath(REPO_ROOT)

/**
 * The newest mtime (ms) of any file under `dir`, or 0 when the dir is absent. A
 * bundle-only member has no plugin source, so nothing can be newer than the
 * bundle and `--check` treats an existing bundle as current.
 */
export function latestSourceMtime(dir: string): number {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  let newest = 0
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const d = entries[i]!
    const full = path.join(dir, d.name)
    const m = d.isDirectory() ? latestSourceMtime(full) : statSync(full).mtimeMs
    if (m > newest) {
      newest = m
    }
  }
  return newest
}

/**
 * A bundle is stale when it's missing, or, source present, older than the
 * newest source file. Pure.
 */
export function isBundleStale(config: {
  bundleMtime: number | undefined
  sourceMtime: number
}): boolean {
  const cfg = { __proto__: null, ...config }
  if (cfg.bundleMtime === undefined) {
    return true
  }
  return cfg.sourceMtime > cfg.bundleMtime
}

export function main(): void {
  const checkOnly = process.argv.includes('--check')
  if (checkOnly) {
    const bundleMtime = existsSync(OXLINT_PLUGIN_BUNDLE_PATH)
      ? statSync(OXLINT_PLUGIN_BUNDLE_PATH).mtimeMs
      : undefined
    const sourceMtime = latestSourceMtime(OXLINT_PLUGIN_DIR)
    if (isBundleStale({ bundleMtime, sourceMtime })) {
      logger.error(
        'oxlint-plugin.generated.mjs is stale or missing. Rebuild:\n' +
          '  node scripts/vowen/build/oxlint-bundle.mts',
      )
      process.exitCode = 2
      return
    }
    logger.log('.config/vowen/oxlint-plugin.generated.mjs is current.')
    return
  }
  if (!existsSync(ROLLDOWN_BIN)) {
    logger.error(
      `rolldown binary not found at ${path.relative(REPO_ROOT, ROLLDOWN_BIN)}.\n` +
        '  Run `pnpm install` from the repo root first.',
    )
    process.exitCode = 2
    return
  }
  const result = spawnSync(ROLLDOWN_BIN, ['-c', ROLLDOWN_CONFIG], {
    cwd: REPO_ROOT,
    // Windows: node_modules/.bin/rolldown has no extension, so a direct spawn
    // ENOENTs — a shell resolves it via PATHEXT. POSIX keeps the direct spawn.
    shell: isWin32(),
    stdio: scriptStdio('inherit'),
  })
  if (result.status !== 0) {
    logger.error(`rolldown build failed (exit ${String(result.status)}).`)
    process.exitCode = result.status ?? 1
    return
  }
  if (!existsSync(OXLINT_PLUGIN_BUNDLE_PATH)) {
    logger.error(
      `rolldown finished but ${OXLINT_PLUGIN_BUNDLE_PATH} is missing.`,
    )
    process.exitCode = 1
    return
  }
  retireGeneratedOutput(OXLINT_PLUGIN_BUNDLE_PATH)
  logger.log(`Built ${path.relative(REPO_ROOT, OXLINT_PLUGIN_BUNDLE_PATH)}.`)
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'rolldown-bundle the keel oxlint plugin rules into .config/vowen/oxlint-plugin.generated.mjs',
  heavyJob: 'build',
  help: `Usage: node scripts/vowen/build/oxlint-bundle.mts [flags]

  --check  exit 2 if the bundle is missing or older than the newest plugin source; does not rebuild`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
