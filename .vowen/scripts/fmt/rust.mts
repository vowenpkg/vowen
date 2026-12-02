/**
 * @file Owning formatter for a repo's first-party Rust: run `cargo fmt` for
 *   every `cargo workspace` in the tree, skipping vendored/generated code. The
 *   root rustfmt.toml (vowen Rust style) governs every run. Modes:
 *   node .vowen/scripts/fmt/rust.mts           # rewrite
 *   node .vowen/scripts/fmt/rust.mts --check   # verify only (CI / pre-push)
 *   A Cargo.toml nested under another discovered manifest's directory is a
 *   workspace member — `cargo fmt --all` at the outer root already covers it,
 *   so only the outermost manifests run. Its lint twin is `lint-rust.mts`.
 *   Runs under the `fmt:` family umbrella (`pnpm run "/^fmt:/"`), which
 *   forwards its own argv to every matched `fmt:*` script, so an unrecognized
 *   flag like `--all` or `--quiet` is ignored here by design, never a crash.
 */

// prefer-async-spawn: sync-required — sequential CLI gates, exit-code
// aggregation.
import { scriptStdio } from '../process/script-output.mts'
import { spawnSync } from '../process/child-process.mts'
import path from 'node:path'
import process from 'node:process'

import { getScriptLogger } from '../process/script-output.mts'

import {
  buildPinnedSpawn,
  buildPinnedToolchainEnvironment,
} from '../lint/rust.mts'
import { findWorkspaceManifests } from '../eco/cargo-workspaces.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'

const logger = getScriptLogger()

const check = process.argv.includes('--check')

// The `cargo fmt` argv for one workspace manifest. Pure + exported so a test
// asserts the `--check` toggle without spawning cargo.
export function buildCargoFmtArgs(
  manifest: string,
  options?: { check?: boolean | undefined } | undefined,
): string[] {
  const opts = { __proto__: null, ...options } as {
    check?: boolean | undefined
  }
  return [
    'fmt',
    '--all',
    '--manifest-path',
    manifest,
    ...(opts.check ? ['--check'] : []),
  ]
}

export function buildCargoFmtSpawnPlan(
  manifest: string,
  options?:
    | {
        check?: boolean | undefined
        stopDir?: string | undefined
      }
    | undefined,
): ReturnType<typeof buildPinnedSpawn> {
  const opts = { __proto__: null, ...options }
  const manifestDir = path.dirname(manifest)
  return buildPinnedSpawn(
    manifestDir,
    buildCargoFmtArgs(manifest, { check: opts.check }),
    opts.stopDir,
  )
}

export function main(): void {
  const repoRoot = REPO_ROOT
  const manifests = findWorkspaceManifests(repoRoot)
  if (!manifests.length) {
    logger.info('fmt-rust: no Cargo.toml found; nothing to format.')
    return
  }
  let failed = false
  for (let i = 0, { length } = manifests; i < length; i += 1) {
    const manifest = manifests[i]!
    const manifestDir = path.dirname(manifest)
    const spawnPlan = buildCargoFmtSpawnPlan(manifest, {
      check,
      stopDir: repoRoot,
    })
    const env = buildPinnedToolchainEnvironment(manifestDir, {
      stopDir: repoRoot,
    })
    logger.info(
      `fmt-rust: cargo fmt --all (${path.relative(repoRoot, manifest)})`,
    )
    const result = spawnSync(spawnPlan.command, spawnPlan.args, {
      // Cargo/rustup discover rust-toolchain.toml and .cargo/config.toml from
      // cwd, not from --manifest-path. Run at the workspace so a nested pin or
      // target config is honored consistently.
      cwd: manifestDir,
      env,
      stdio: scriptStdio('inherit'),
    })
    if (result.status !== 0) {
      failed = true
    }
  }
  if (failed) {
    logger.fail(
      check
        ? 'fmt-rust: formatting drift found. Fix: node .vowen/scripts/fmt/rust.mts'
        : 'fmt-rust: cargo fmt failed.',
    )
    process.exitCode = 1
    return
  }
  logger.info('fmt-rust: clean.')
}

const SCRIPT_META: ScriptMeta = {
  describe:
    "run cargo fmt over every cargo workspace in the tree under the vowen's rustfmt style",
  help: `Usage: node .vowen/scripts/fmt/rust.mts [flags]
  --check  verify only; exit non-zero on formatting drift`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
