import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'
import { sharedLocalSharePath } from '../../paths/util.mts'
import {
  getCurrentPlatform,
  installTool,
  pickPlatformEntry,
} from '../../external-tools/manager.mts'
import { resolveSetupToolsManifest } from '../../external-tools/_shared.mts'
import {
  isGhAssetOrigin,
  parseToolsConfig,
} from '../../lib/external-tools-schema.mts'
import { resolveEcosystemOptions } from '../ecosystems.mts'

import type { EcosystemStepOptions } from '../ecosystems.mts'

export interface SetupBlazeBundleOptions extends EcosystemStepOptions {
  env?: NodeJS.ProcessEnv | undefined
}
import { errorMessage } from '@fleet/lib-stable/errors/message'

export interface BlazeBundlePaths {
  root: string
  toolchain: string
  rustc: string
  rustdoc: string
  cargo: string
  mbx: string
  rustSrc: string
  rustcIdentity: string
}

export function mbxCargoShimPath(
  home: string,
  platform: NodeJS.Platform,
  dataHome?: string | undefined,
): string | undefined {
  if (platform === 'darwin') {
    return path.join(
      home,
      'Library',
      'Application Support',
      'mbx',
      'bin',
      'cargo',
    )
  }
  if (platform === 'linux') {
    return path.join(
      dataHome || sharedLocalSharePath(home),
      'mbx',
      'bin',
      'cargo',
    )
  }
  return undefined
}

function requireBundleFile(root: string, relative: string): string {
  const file = realpathSync(path.join(root, relative))
  const rel = path.relative(root, file)
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`Blaze bundle file escapes its root: ${relative}`)
  }
  if (!statSync(file).isFile()) {
    throw new Error(`Blaze bundle file is not regular: ${relative}`)
  }
  return file
}

export function resolveBlazeBundlePaths(blazeBin: string): BlazeBundlePaths {
  const root = realpathSync(path.dirname(blazeBin))
  const binary = requireBundleFile(root, 'blaze')
  if (binary !== realpathSync(blazeBin)) {
    throw new Error('Installed Blaze binary does not match the bundle root.')
  }
  for (const name of [
    'cargo-blaze',
    'ra-jit',
    'ra-jit-rustc',
    'ra-jit-rustc-first',
    'cargo-ra-jit',
    'mbx',
    ...(process.platform === 'linux' ? ['blaze-proc-macro-srv'] : []),
  ]) {
    requireBundleFile(root, name)
  }
  const toolchain = realpathSync(path.join(root, 'toolchain'))
  const toolchainRel = path.relative(root, toolchain)
  if (
    toolchainRel === '..' ||
    toolchainRel.startsWith(`..${path.sep}`) ||
    path.isAbsolute(toolchainRel)
  ) {
    throw new Error('Blaze toolchain escapes its bundle root.')
  }
  const rustSrc = realpathSync(
    path.join(toolchain, 'lib', 'rustlib', 'src', 'rust', 'library'),
  )
  const rustSrcRel = path.relative(root, rustSrc)
  if (
    !statSync(rustSrc).isDirectory() ||
    rustSrcRel === '..' ||
    rustSrcRel.startsWith(`..${path.sep}`) ||
    path.isAbsolute(rustSrcRel)
  ) {
    throw new Error('Bundled rust-src escapes its bundle root or is missing.')
  }
  return {
    root,
    toolchain,
    rustc: requireBundleFile(root, path.join('toolchain', 'bin', 'rustc')),
    rustdoc: requireBundleFile(root, path.join('toolchain', 'bin', 'rustdoc')),
    cargo: requireBundleFile(root, path.join('toolchain', 'bin', 'cargo')),
    mbx: requireBundleFile(root, 'mbx'),
    rustSrc,
    rustcIdentity: readFileSync(
      requireBundleFile(root, 'rustc-version.txt'),
      'utf8',
    ).trim(),
  }
}

export function blazeRuntimeEnvironment(config: {
  bundle: BlazeBundlePaths
  cargoShim: string
  mbxBin: string
  env: NodeJS.ProcessEnv
}): NodeJS.ProcessEnv {
  const { bundle, cargoShim, mbxBin, env } = config
  return {
    ...env,
    MBX_BLAZE: '1',
    RUSTUP_TOOLCHAIN: bundle.toolchain,
    RUSTC: bundle.rustc,
    RUSTDOC: bundle.rustdoc,
    RUST_SRC_PATH: bundle.rustSrc,
    CARGO: bundle.cargo,
    PATH: [
      path.dirname(cargoShim),
      bundle.root,
      path.join(bundle.toolchain, 'bin'),
      path.dirname(mbxBin),
      env['PATH'],
    ]
      .filter(Boolean)
      .join(path.delimiter),
  }
}

export function validateBlazeRustcIdentity(
  actualOutput: string,
  expectedIdentity: string,
): void {
  if (!expectedIdentity || actualOutput.trim() !== expectedIdentity.trim()) {
    throw new Error('Bundled rustc identity does not match rustc-version.txt.')
  }
}

export function validateMbxCargoShimTarget(
  cargoShim: string,
  mbxBin: string,
): void {
  const targetFile = path.join(path.dirname(cargoShim), 'mbx-target')
  let configuredTarget: string
  try {
    configuredTarget = readFileSync(targetFile, 'utf8').trim()
  } catch {
    throw new Error('MBX Cargo shim target does not match the bundled MBX.')
  }
  if (!path.isAbsolute(configuredTarget)) {
    throw new Error('MBX Cargo shim target does not match the bundled MBX.')
  }
  let canonicalTarget: string
  try {
    canonicalTarget = realpathSync(configuredTarget)
  } catch {
    throw new Error('MBX Cargo shim target does not match the bundled MBX.')
  }
  if (canonicalTarget !== realpathSync(mbxBin)) {
    throw new Error('MBX Cargo shim target does not match the bundled MBX.')
  }
}

export async function setupBlazeBundle(
  options?: SetupBlazeBundleOptions | undefined,
): Promise<{ ok: boolean; skipped: boolean; reason?: string | undefined }> {
  const { logger, repoRoot, runCommand } = resolveEcosystemOptions(options)
  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    return {
      ok: true,
      skipped: true,
      reason: 'no Blaze bundle for this platform',
    }
  }
  const manifestPath = resolveSetupToolsManifest(repoRoot)
  const parsed = parseToolsConfig(
    JSON.parse(readFileSync(manifestPath, 'utf8')),
  )
  const blaze = parsed.tools['blaze']
  if (
    !blaze ||
    !isGhAssetOrigin(blaze) ||
    !blaze.tag.startsWith('blaze-bundle-')
  ) {
    return { ok: true, skipped: true }
  }
  if (!pickPlatformEntry(blaze.platforms, getCurrentPlatform())) {
    return {
      ok: true,
      skipped: true,
      reason: 'no Blaze bundle for this platform',
    }
  }
  const blazeInstall = await installTool('blaze', blaze)
  if (!blazeInstall.success || !blazeInstall.binPath) {
    const reason = blazeInstall.error ?? 'no installed bundle path'
    logger.fail(`setup:rust: Blaze bundle installation failed: ${reason}`)
    return { ok: false, skipped: false, reason }
  }
  let bundle: BlazeBundlePaths
  try {
    bundle = resolveBlazeBundlePaths(blazeInstall.binPath)
  } catch (error) {
    const reason = errorMessage(error)
    logger.fail(`setup:rust: Blaze bundle is incomplete: ${reason}`)
    return { ok: false, skipped: false, reason }
  }
  const env = options?.env ?? safeProcessEnv() ?? {}
  const rustc = await runCommand(bundle.rustc, ['-Vv'], {
    cwd: repoRoot,
    env: { PATH: env['PATH'] },
    silent: true,
  })
  if (rustc.exitCode !== 0 || rustc.stdout.trim() !== bundle.rustcIdentity) {
    const reason = 'bundled rustc version does not match the bundle manifest'
    logger.fail(
      `setup:rust: ${reason}. Fix: reinstall the immutable Blaze bundle.`,
    )
    return { ok: false, skipped: false, reason }
  }
  const home = env['HOME'] ?? os.homedir()
  const shim = mbxCargoShimPath(home, process.platform, env['XDG_DATA_HOME'])
  if (!shim) {
    return {
      ok: true,
      skipped: true,
      reason: 'no MBX Cargo shim for this platform',
    }
  }
  const setupEnv = { ...env }
  for (const key of Object.keys(setupEnv)) {
    if (key.startsWith('MISE_')) {
      delete setupEnv[key]
    }
  }
  const result = await runCommand(bundle.mbx, ['setup', '--yes'], {
    cwd: repoRoot,
    env: setupEnv,
  })
  if (result.exitCode !== 0 || !existsSync(shim)) {
    const reason = `MBX Cargo shim setup failed with exit ${result.exitCode}`
    logger.fail(`setup:rust: ${reason}. Fix: run mbx setup --yes and retry.`)
    return { ok: false, skipped: false, reason }
  }
  try {
    validateMbxCargoShimTarget(shim, bundle.mbx)
  } catch (error) {
    const reason = errorMessage(error)
    logger.fail(`setup:rust: ${reason}. Fix: run pnpm run setup:rust again.`)
    return { ok: false, skipped: false, reason }
  }
  logger.log(`setup:rust — configured the MBX Cargo shim for Blaze.`)
  return { ok: true, skipped: false }
}
