#!/usr/bin/env node
/**
 * @file `setup:rust` — provision the Rust toolchain and fetch crates through
 *   the locked path, so a dev machine gets exactly what CI gets.
 *   Self-detecting: skips with a clear line unless the repo has a first-party
 *   `Cargo.toml`. Requires `rustup` (it never `curl | sh` — it fails loud with
 *   the install instruction), requires and installs the nearest
 *   `rust-toolchain.toml` pin (including components + targets), then runs
 *   `cargo fetch --locked` per manifest dir so the
 *   dependency set is exactly the soaked `Cargo.lock`.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { findOwnCargoManifests } from '../../update/cargo.mts'
import { CARGO_FIXIT_VERSION } from '../../eco/rust/tool-pins.mts'
import { resolveEcosystemOptions, skipResult } from '../ecosystems.mts'
import { setupBlazeBundle } from './blaze.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'

import type {
  EcosystemStepOptions,
  EcosystemStepResult,
} from '../ecosystems.mts'
import type { ScriptMeta } from '../../process/main/run.mts'

/**
 * Extract the pinned toolchain channel from a `rust-toolchain.toml` body — the
 * `channel = "…"` key under the `[toolchain]` table. Also tolerates a legacy
 * bare-channel file (the whole trimmed body is the channel, e.g. `1.96.1`).
 * Returns undefined when no channel is declared.
 */
export function parseRustToolchainPin(tomlText: string): string | undefined {
  let inToolchain = false
  const lines = tomlText.split(/\r?\n/)
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const rawLine = lines[index]!
    const line = (rawLine.split('#')[0] ?? '').trim()
    if (line === '') {
      continue
    }
    const section = /^\[([^\]]+)\]$/.exec(line)
    if (section) {
      inToolchain = section[1]!.trim() === 'toolchain'
      continue
    }
    if (inToolchain) {
      const match = /^channel\s*=\s*["']([^"']+)["']/.exec(line)
      if (match) {
        return match[1]!
      }
    }
  }
  const bare = tomlText.trim()
  if (bare !== '' && !bare.includes('[') && !bare.includes('=')) {
    return bare.split(/\s+/)[0]
  }
  return undefined
}

function parseToolchainArray(
  tomlText: string,
  key: 'components' | 'targets',
): string[] {
  const match = new RegExp(`^${key}\\s*=\\s*\\[([^\\]]*)\\]`, 'm').exec(
    tomlText,
  )
  return match
    ? [...match[1]!.matchAll(/["']([^"']+)["']/g)].map(item => item[1]!)
    : []
}

/**
 * Build the complete `rustup install` command from rust-toolchain.toml. Keeping
 * components and targets in the pin means setup installs what format, lint,
 * and cross-build commands need instead of only installing rustc + Cargo.
 */
export function rustupToolchainInstallArgs(tomlText: string): string[] {
  const channel = parseRustToolchainPin(tomlText)
  if (!channel) {
    return []
  }
  const profile = /^profile\s*=\s*["']([^"']+)["']/m.exec(tomlText)?.[1]
  const args = ['toolchain', 'install', channel]
  if (profile) {
    args.push('--profile', profile)
  }
  for (const component of parseToolchainArray(tomlText, 'components')) {
    args.push('--component', component)
  }
  for (const target of parseToolchainArray(tomlText, 'targets')) {
    args.push('--target', target)
  }
  return args
}

/**
 * Resolve the nearest toolchain pin for a Cargo manifest, stopping at the repo
 * root. A mixed-language monorepo may carry a root default plus a more specific
 * pin inside one Rust workspace.
 */
export function findRustToolchainFile(
  manifest: string,
  repoRoot: string,
): string | undefined {
  // File scanners return portable `/`-separated paths. Resolve both inputs
  // through the host path implementation before walking so Windows does not
  // compare `C:/repo` with `C:\\repo` and incorrectly miss the root pin.
  let dir = path.dirname(path.resolve(manifest))
  const root = path.resolve(repoRoot)
  while (dir === root || dir.startsWith(`${root}${path.sep}`)) {
    const candidate = rustToolchainPath(dir)
    if (existsSync(candidate)) {
      return candidate
    }
    if (dir === root) {
      break
    }
    dir = path.dirname(dir)
  }
  return undefined
}

export function rustToolchainPath(directory: string): string {
  return path.join(directory, 'rust-toolchain.toml')
}

export function readRustToolchainChannel(repoRoot: string): string {
  const pinFile = rustToolchainPath(repoRoot)
  const channel = existsSync(pinFile)
    ? parseRustToolchainPin(readFileSync(pinFile, 'utf8'))
    : undefined
  if (!channel) {
    throw new Error(
      `Rust toolchain channel unavailable. Where: ${pinFile}. Saw: no channel; wanted the repository toolchain pin. Fix: declare [toolchain] channel in rust-toolchain.toml.`,
    )
  }
  return channel
}

export interface RustSetupOptions extends EcosystemStepOptions {
  readonly toolchainOnly?: boolean | undefined
}

export async function runRustSetup(
  argv: readonly string[],
  options?: RustSetupOptions | undefined,
): Promise<number> {
  if (argv.includes('--print-channel')) {
    const { repoRoot } = resolveEcosystemOptions(options)
    process.stdout.write(`${readRustToolchainChannel(repoRoot)}\n`)
    return 0
  }
  return (
    await setupRust({
      ...options,
      toolchainOnly: argv.includes('--toolchain-only'),
    })
  ).ok
    ? 0
    : 1
}

/**
 * The skip reason for `setup:rust`, or undefined when the step should run. Pure
 * over the manifest count so the decision is unit-testable without a
 * filesystem.
 */
export function rustSkipReason(config: {
  readonly manifestCount: number
}): string | undefined {
  const cfg = { __proto__: null, ...config } as typeof config
  return cfg.manifestCount > 0
    ? undefined
    : 'no first-party Cargo.toml (repo has no Rust crates)'
}

/**
 * Ensure the pinned Rust toolchain is installed and every first-party crate's
 * dependencies are fetched from the committed `Cargo.lock`.
 */
export async function setupRust(
  options?: RustSetupOptions | undefined,
): Promise<EcosystemStepResult> {
  const configOptions = { __proto__: null, ...options } as RustSetupOptions
  const { commandExists, logger, repoRoot, runCommand } =
    resolveEcosystemOptions(configOptions)
  const manifests = findOwnCargoManifests(repoRoot)
  const skip = rustSkipReason({ manifestCount: manifests.length })
  if (skip) {
    return skipResult(logger, 'setup:rust', skip)
  }
  if (!(await commandExists('rustup'))) {
    logger.fail(
      'setup:rust: rustup is not installed.\n' +
        '  Where: this dev machine (a first-party Cargo.toml is present).\n' +
        '  Saw: no rustup on PATH; wanted the Rust toolchain manager.\n' +
        '  Fix: install rustup from https://rustup.rs, then re-run pnpm run setup:rust.',
    )
    return { ok: false, reason: 'rustup not installed', skipped: false }
  }
  const installed = await installPinnedRustToolchains({
    manifests,
    logger,
    repoRoot,
    runCommand,
  })
  if (!installed.ok) {
    return installed
  }
  const blazeSetup = await setupBlazeBundle({
    logger,
    repoRoot,
    runCommand,
  })
  if (!blazeSetup.ok) {
    return {
      ok: false,
      reason: blazeSetup.reason ?? 'Blaze bundle setup failed',
      skipped: false,
    }
  }
  if (configOptions.toolchainOnly) {
    return { ok: true, skipped: false }
  }
  // cargo-fixit, the pinned clippy-fix accelerator lint-rust.mts prefers.
  // Idempotent: skip when the pinned version already answers. No release
  // binaries exist upstream, so this is the one cargo-install tool; the
  // exact-version `--locked` install is the supply-chain control (pin
  // rationale: eco/rust/tool-pins.mts).
  const fixitProbe = await runCommand('cargo', ['fixit', '--version'], {
    silent: true,
  })
  if (
    fixitProbe.exitCode !== 0 ||
    !fixitProbe.stdout.includes(CARGO_FIXIT_VERSION)
  ) {
    logger.log(`setup:rust — cargo install cargo-fixit@${CARGO_FIXIT_VERSION}`)
    const fixitInstall = await runCommand('cargo', [
      'install',
      `cargo-fixit@${CARGO_FIXIT_VERSION}`,
      '--locked',
      '--force',
    ])
    if (fixitInstall.exitCode !== 0) {
      logger.warn(
        `setup:rust: cargo-fixit@${CARGO_FIXIT_VERSION} did not install (exit ${fixitInstall.exitCode}); lint-rust --fix falls back to clippy --fix.`,
      )
    }
  }
  for (const manifest of manifests) {
    const dir = path.dirname(manifest)
    logger.log(
      `setup:rust — cargo fetch --locked (${path.relative(repoRoot, dir) || '.'})`,
    )
    const fetched = await runCommand('cargo', ['fetch', '--locked'], {
      cwd: dir,
    })
    if (fetched.exitCode !== 0) {
      logger.fail(
        `setup:rust: cargo fetch --locked failed in ${dir}.\n` +
          `  Where: cargo fetch --locked (cwd ${dir}).\n` +
          `  Saw: exit ${fetched.exitCode}; wanted every crate resolved from the committed Cargo.lock.\n` +
          '  Fix: run pnpm run update (or cargo generate-lockfile) to refresh the lock, then re-run.',
      )
      return { ok: false, reason: 'cargo fetch failed', skipped: false }
    }
  }
  logger.log(`setup:rust — fetched crates for ${manifests.length} manifest(s).`)
  return { ok: true, skipped: false }
}

async function installPinnedRustToolchains(config: {
  readonly manifests: readonly string[]
  readonly logger: NonNullable<EcosystemStepOptions['logger']>
  readonly repoRoot: string
  readonly runCommand: NonNullable<EcosystemStepOptions['runCommand']>
}): Promise<EcosystemStepResult> {
  const pinFiles = new Set<string>()
  for (const manifest of config.manifests) {
    const pinFile = findRustToolchainFile(manifest, config.repoRoot)
    if (!pinFile) {
      config.logger.fail(
        `setup:rust: no rust-toolchain.toml covers ${manifest}.\n` +
          '  Where: the Cargo workspace or one of its parent directories up to the repo root.\n' +
          '  Saw: no exact toolchain pin; wanted reproducible local + CI compiler selection.\n' +
          '  Fix: add rust-toolchain.toml at the workspace or repo root, then re-run.',
      )
      return { ok: false, reason: 'toolchain pin missing', skipped: false }
    }
    pinFiles.add(pinFile)
  }
  for (const pinFile of pinFiles) {
    const tomlText = readFileSync(pinFile, 'utf8')
    const installArgs = rustupToolchainInstallArgs(tomlText)
    const channel = parseRustToolchainPin(tomlText)
    if (!channel || installArgs.length === 0) {
      config.logger.fail(
        `setup:rust: ${pinFile} has no toolchain channel.\n` +
          '  Fix: declare [toolchain] channel = "<exact-version>".',
      )
      return { ok: false, reason: 'toolchain channel missing', skipped: false }
    }
    config.logger.log(`setup:rust — ensuring toolchain ${channel}`)
    const installed = await config.runCommand('rustup', installArgs)
    if (installed.exitCode !== 0) {
      config.logger.fail(
        `setup:rust: rustup could not install toolchain ${channel}.\n` +
          `  Where: rustup ${installArgs.join(' ')}.\n` +
          `  Saw: exit ${installed.exitCode}; wanted the pinned toolchain present.\n` +
          '  Fix: check network + the rust-toolchain.toml channel, then re-run.',
      )
      return {
        ok: false,
        reason: `toolchain ${channel} install failed`,
        skipped: false,
      }
    }
  }
  return { ok: true, skipped: false }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'provisions the pinned Rust toolchain and fetches crates against the committed Cargo.lock',
  help: 'Usage: pnpm run setup:rust [--print-channel] [--toolchain-only]\n--print-channel reads the repository pin without installing tools and writes only its channel to stdout.\n--toolchain-only installs every pinned toolchain, then skips cargo-fixit and cargo fetch.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => runRustSetup(process.argv.slice(2)), SCRIPT_META)
}
