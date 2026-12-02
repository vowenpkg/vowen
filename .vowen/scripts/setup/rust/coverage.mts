#!/usr/bin/env node

import { CARGO_LLVM_COV_VERSION } from '../../eco/rust/tool-pins.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import { findOwnCargoManifests } from '../../update/cargo.mts'
import { resolveEcosystemOptions, skipResult } from '../ecosystems.mts'

import type { ScriptMeta } from '../../process/main/run.mts'
import type {
  EcosystemStepOptions,
  EcosystemStepResult,
} from '../ecosystems.mts'

export function cargoLlvmCovVersionMatches(output: string): boolean {
  return output.trim().split(/\s+/u).at(-1) === CARGO_LLVM_COV_VERSION
}

export function rustCoverageSkipReason(
  manifestCount: number,
): string | undefined {
  return manifestCount === 0
    ? 'no first-party Cargo.toml (repo has no Rust coverage lane)'
    : undefined
}

export async function setupRustCoverage(
  options?: EcosystemStepOptions | undefined,
): Promise<EcosystemStepResult> {
  const { commandExists, logger, repoRoot, runCommand } =
    resolveEcosystemOptions(options)
  const skip = rustCoverageSkipReason(findOwnCargoManifests(repoRoot).length)
  if (skip) {
    return skipResult(logger, 'setup:rust-coverage', skip)
  }
  if (!(await commandExists('cargo'))) {
    logger.fail(
      'Rust coverage setup failed. Where: cargo. Saw: no executable on PATH; wanted the pinned Rust package installer. Fix: run pnpm run setup:rust, then retry.',
    )
    return { ok: false, reason: 'cargo not installed', skipped: false }
  }
  const probe = await runCommand('cargo', ['llvm-cov', '--version'], {
    silent: true,
  })
  if (probe.exitCode === 0 && cargoLlvmCovVersionMatches(probe.stdout)) {
    logger.log(`cargo-llvm-cov ${CARGO_LLVM_COV_VERSION} already present`)
    return { ok: true, skipped: false }
  }
  const installed = await runCommand('cargo', [
    'install',
    `cargo-llvm-cov@${CARGO_LLVM_COV_VERSION}`,
    '--locked',
    '--force',
  ])
  if (installed.exitCode !== 0) {
    logger.fail(
      `Rust coverage setup failed. Where: cargo-llvm-cov@${CARGO_LLVM_COV_VERSION}. Saw: cargo install exited ${installed.exitCode}; wanted the pinned coverage command. Fix: inspect the Cargo registry error, then retry pnpm run setup:rust-coverage.`,
    )
    return {
      ok: false,
      reason: 'cargo-llvm-cov install failed',
      skipped: false,
    }
  }
  return { ok: true, skipped: false }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'installs the pinned cargo-llvm-cov command for Rust coverage',
  help: 'Usage: pnpm run setup:rust-coverage',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(async () => ((await setupRustCoverage()).ok ? 0 : 1), SCRIPT_META)
}
