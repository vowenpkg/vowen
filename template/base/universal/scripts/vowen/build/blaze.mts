import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { spawn } from '@fleet/lib-stable/process/spawn/child'
import {
  getCurrentPlatform,
  installTool,
  pickPlatformEntry,
} from '../external-tools/manager.mts'
import type { Platform } from '../external-tools/manager.mts'
import { resolveSetupToolsManifest } from '../external-tools/_shared.mts'
import {
  isGhAssetOrigin,
  parseToolsConfig,
} from '../lib/external-tools-schema.mts'
import { readRustToolchainChannel } from '../setup/rust.mts'
import {
  blazeRuntimeEnvironment,
  mbxCargoShimPath,
  resolveBlazeBundlePaths,
  validateBlazeRustcIdentity,
  validateMbxCargoShimTarget,
} from '../setup/rust/blaze.mts'

export interface CargoBlazeConfig {
  repoRoot: string
  env: NodeJS.ProcessEnv
  mode: 'dev' | 'prod'
}

export interface CargoBlazeInvocation {
  bin: string
  args: string[]
  env: NodeJS.ProcessEnv
  engine: 'blaze'
}

export function cargoBlazeEligible(
  args: readonly string[],
  config: CargoBlazeConfig,
  platform: Platform,
): boolean {
  if (
    config.mode !== 'dev' ||
    config.env['CI'] ||
    config.env['GITHUB_ACTIONS']
  ) {
    return false
  }
  if (!['darwin-arm64', 'linux-x64', 'linux-arm64'].includes(platform)) {
    return false
  }
  const cargoArgs = args[0]?.startsWith('+') ? args.slice(1) : args
  if (args[0]?.startsWith('+') || cargoArgs[0] !== 'build') {
    return false
  }
  return !cargoArgs.some(
    arg =>
      arg === '--release' ||
      arg === '-r' ||
      arg === '--target' ||
      arg.startsWith('--target=') ||
      arg === '--profile' ||
      arg.startsWith('--profile='),
  )
}

function verifiedBlazeTool(repoRoot: string, platform: Platform) {
  const raw: unknown = JSON.parse(
    readFileSync(resolveSetupToolsManifest(repoRoot), 'utf8'),
  )
  const tool = parseToolsConfig(raw).tools['blaze']
  if (
    !tool ||
    !isGhAssetOrigin(tool) ||
    !tool.version ||
    !pickPlatformEntry(tool.platforms, platform) ||
    !tool.tag.startsWith('blaze-bundle-')
  ) {
    return undefined
  }
  return tool
}

function validateCompilerWrappers(
  env: NodeJS.ProcessEnv,
  bundleRustc: string,
): void {
  const wrappers = [
    'RUSTC_WRAPPER',
    'CARGO_BUILD_RUSTC_WRAPPER',
    'RUSTC_WORKSPACE_WRAPPER',
  ]
  const conflicts = wrappers.filter(name => env[name])
  if (conflicts.length > 0) {
    throw new Error(
      `Blaze wrapper conflict. Where: ${conflicts.join(', ')}. Saw a compiler override; wanted Blaze to own compiler routing. Fix: unset the conflicting variable for this development build.`,
    )
  }
  const configuredRustc = env['RUSTC']
  if (configuredRustc) {
    let matchesBundle = false
    try {
      matchesBundle = realpathSync(configuredRustc) === bundleRustc
    } catch {
      matchesBundle = false
    }
    if (!matchesBundle) {
      throw new Error(
        `Blaze compiler conflict. Where: RUSTC. Saw ${configuredRustc}; wanted the verified bundle compiler ${bundleRustc}. Fix: use the MBX path or select the bundled compiler.`,
      )
    }
  }
}

export async function resolveCargoBlazeInvocation(
  args: readonly string[],
  config: CargoBlazeConfig,
  mbxBin: string,
): Promise<CargoBlazeInvocation | undefined> {
  const platform = getCurrentPlatform()
  if (!cargoBlazeEligible(args, config, platform)) {
    return undefined
  }
  const tool = verifiedBlazeTool(config.repoRoot, platform)
  if (!tool) return undefined
  const channel = readRustToolchainChannel(config.repoRoot)
  if (channel !== 'nightly-2026-10-25') {
    throw new Error(
      `Blaze compiler mismatch. Where: rust-toolchain.toml. Saw ${channel}; wanted nightly-2026-10-25. Fix: install the repository's pinned toolchain or use a non-native build target.`,
    )
  }
  const installed = await installTool('blaze', tool)
  if (!installed.success || !installed.binPath) {
    throw new Error(
      `Blaze installation failed. Where: ${platform}. Saw ${installed.error ?? 'no executable path'}; wanted the pinned Blaze executable. Fix: repair the Blaze tool installation.`,
    )
  }
  let bundle
  try {
    bundle = resolveBlazeBundlePaths(installed.binPath)
  } catch (error) {
    throw new Error(
      `Blaze bundle is incomplete. Where: ${installed.binPath}. Saw ${error instanceof Error ? error.message : String(error)}; wanted the verified binaries and toolchain. Fix: reinstall the immutable bundle.`,
    )
  }
  validateCompilerWrappers(config.env, bundle.rustc)
  const compiler = await spawn(bundle.rustc, ['-Vv'], {
    cwd: config.repoRoot,
    env: { PATH: config.env['PATH'] },
    stdio: 'pipe',
    stdioString: true,
    throws: false,
    timeout: 10_000,
  })
  if (compiler.code !== 0) {
    throw new Error(
      `Blaze compiler failed. Where: ${bundle.rustc}. Saw exit ${compiler.code}; wanted version output. Fix: reinstall the bundle.`,
    )
  }
  try {
    validateBlazeRustcIdentity(compiler.stdout, bundle.rustcIdentity)
  } catch {
    throw new Error(
      `Blaze compiler identity mismatch. Where: ${bundle.rustc}. Saw a compiler different from rustc-version.txt; wanted the recorded bundle identity. Fix: reinstall the immutable bundle.`,
    )
  }
  const home = config.env['HOME']
  const cargoShim = home
    ? mbxCargoShimPath(home, process.platform, config.env['XDG_DATA_HOME'])
    : undefined
  if (!cargoShim || !existsSync(cargoShim)) {
    throw new Error(
      'Blaze MBX shim is missing. Where: the user MBX setup. Saw no cargo shim; wanted the official MBX Cargo shim. Fix: run pnpm run setup:rust.',
    )
  }
  try {
    validateMbxCargoShimTarget(cargoShim, bundle.mbx)
  } catch {
    throw new Error(
      'Blaze MBX shim target mismatch. Where: the MBX Cargo shim. Saw a missing or different MBX target; wanted the bundled executable. Fix: run pnpm run setup:rust.',
    )
  }
  const env = blazeRuntimeEnvironment({
    bundle,
    cargoShim,
    mbxBin,
    env: config.env,
  })
  return {
    bin: cargoShim,
    args: [...args],
    env,
    engine: 'blaze',
  }
}
