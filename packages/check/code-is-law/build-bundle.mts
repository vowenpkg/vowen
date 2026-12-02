#!/usr/bin/env node
/**
 * @file Build the unified code-is-law ESM bundle using Rolldown
 *   (`.config/rolldown/code-is-law.config.mts`) into
 *   `packages/check/code-is-law/_dist/code-is-law.generated.mjs`.
 *   Mirrors `.vowen/scripts/build/oxlint-bundle.mts` with `--check` staleness
 *   verification.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { isGeneratedFilename } from './shared.mts'

export const CODE_IS_LAW_SOURCE_DIR_REL = 'packages/check/code-is-law'
export const CODE_IS_LAW_BUNDLE_REL =
  'packages/check/code-is-law/_dist/code-is-law.generated.mjs'
export const CODE_IS_LAW_SCOPED_BUNDLE_REL =
  'packages/check/code-is-law/_dist/code-is-law-scoped.generated.mjs'
export const CODE_IS_LAW_HOOK_BUNDLE_REL =
  'packages/check/code-is-law/_dist/code-is-law-hook.generated.mjs'
export const CODE_IS_LAW_BUNDLE_RELS = [
  CODE_IS_LAW_BUNDLE_REL,
  CODE_IS_LAW_SCOPED_BUNDLE_REL,
  CODE_IS_LAW_HOOK_BUNDLE_REL,
] as const
export const CODE_IS_LAW_ROLLDOWN_CONFIG_REL =
  '.config/rolldown/code-is-law.config.mts'

export type RolldownRunner = (
  binPath: string,
  args: readonly string[],
  cwd: string,
) => { status: number | null; stderr?: string }

export interface BundleBuildResult {
  ok: boolean
  mode: 'build' | 'check'
  stale?: boolean
  bundlePath: string
  reason?: string
}

export function latestSourceMtime(dir: string): number {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  let newest = 0
  for (const entry of entries) {
    if (entry.name === '_dist' || isGeneratedFilename(entry.name)) {
      continue
    }
    const full = path.join(dir, entry.name)
    const mtime = entry.isDirectory()
      ? latestSourceMtime(full)
      : statSync(full).mtimeMs
    if (mtime > newest) {
      newest = mtime
    }
  }
  return newest
}

export function isBundleStale(config: {
  bundleMtime: number | undefined
  sourceMtime: number
}): boolean {
  if (config.bundleMtime === undefined) {
    return true
  }
  return config.sourceMtime > config.bundleMtime
}

function defaultRunner(
  binPath: string,
  args: readonly string[],
  cwd: string,
): { status: number | null; stderr?: string } {
  const isScript = binPath.endsWith('.mjs') || binPath.endsWith('.js')
  const cmd = isScript ? process.execPath : binPath
  const cmdArgs = isScript ? [binPath, ...args] : [...args]
  const res = spawnSync(cmd, cmdArgs, {
    cwd,
    encoding: 'utf8',
    shell: !isScript && process.platform === 'win32',
  })
  return { status: res.status, stderr: res.stderr }
}

export function resolveRolldownBin(rootDir: string): string | undefined {
  const envBin = process.env.VOWEN_ROLLDOWN_BIN
  if (envBin && existsSync(envBin)) {
    return envBin
  }
  const primary = path.resolve(rootDir, 'node_modules/.bin/rolldown')
  if (existsSync(primary)) {
    return primary
  }
  const directCli = path.resolve(rootDir, 'node_modules/rolldown/bin/cli.mjs')
  if (existsSync(directCli)) {
    return directCli
  }
  return undefined
}

export function buildCodeIsLawBundle(
  rootDir = REPO_ROOT,
  options: {
    checkOnly?: boolean
    runner?: RolldownRunner
  } = {},
): BundleBuildResult {
  const sourceAbs = path.resolve(rootDir, CODE_IS_LAW_SOURCE_DIR_REL)
  const configAbs = path.resolve(rootDir, CODE_IS_LAW_ROLLDOWN_CONFIG_REL)
  const rolldownBin = resolveRolldownBin(rootDir)

  if (options.checkOnly) {
    const sourceMtime = latestSourceMtime(sourceAbs)
    for (const bundleRel of CODE_IS_LAW_BUNDLE_RELS) {
      const bundleAbs = path.resolve(rootDir, bundleRel)
      const bundleMtime = existsSync(bundleAbs)
        ? statSync(bundleAbs).mtimeMs
        : undefined
      if (isBundleStale({ bundleMtime, sourceMtime })) {
        return {
          ok: false,
          mode: 'check',
          stale: true,
          bundlePath: bundleRel,
          reason: `${bundleRel} is stale or missing. Rebuild with: pnpm run build:code-is-law`,
        }
      }
    }
    return {
      ok: true,
      mode: 'check',
      stale: false,
      bundlePath: CODE_IS_LAW_BUNDLE_REL,
    }
  }

  if (!existsSync(configAbs)) {
    return {
      ok: false,
      mode: 'build',
      bundlePath: CODE_IS_LAW_BUNDLE_REL,
      reason: `Rolldown config missing: ${CODE_IS_LAW_ROLLDOWN_CONFIG_REL}`,
    }
  }
  if (!rolldownBin && !options.runner) {
    return {
      ok: false,
      mode: 'build',
      bundlePath: CODE_IS_LAW_BUNDLE_REL,
      reason: 'Rolldown binary not found at node_modules/.bin/rolldown.',
    }
  }
  const run = options.runner ?? defaultRunner
  const result = run(
    rolldownBin ?? 'rolldown',
    ['-c', configAbs],
    rootDir,
  )
  if (result.status !== 0) {
    return {
      ok: false,
      mode: 'build',
      bundlePath: CODE_IS_LAW_BUNDLE_REL,
      reason:
        result.stderr?.trim() ||
        `Rolldown exited with status ${String(result.status)}.`,
    }
  }
  for (const bundleRel of CODE_IS_LAW_BUNDLE_RELS) {
    if (!existsSync(path.resolve(rootDir, bundleRel))) {
      return {
        ok: false,
        mode: 'build',
        bundlePath: bundleRel,
        reason: `Rolldown completed without emitting ${bundleRel}.`,
      }
    }
  }
  return {
    ok: true,
    mode: 'build',
    stale: false,
    bundlePath: CODE_IS_LAW_BUNDLE_REL,
  }
}

export function runBuildBundleCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const checkOnly = args.includes('--check')
  const result = buildCodeIsLawBundle(rootDir, { checkOnly })
  if (args.includes('--json')) {
    console.log(JSON.stringify(result, null, 2))
  } else if (result.ok) {
    console.log(
      checkOnly
        ? `${result.bundlePath} is current.`
        : `Built ${result.bundlePath}.`,
    )
  } else {
    console.error(result.reason)
  }
  return result.ok ? 0 : checkOnly ? 2 : 1
}

const meta: ScriptMeta = {
  describe:
    'Bundle all code-is-law checkers and 90 declarative rule packs into a single ESM artifact via Rolldown',
  help: 'Usage: node build-bundle.mts [--check] [--json]',
}

if (isMainModule(import.meta.url)) {
  runMain(runBuildBundleCli, meta)
}
