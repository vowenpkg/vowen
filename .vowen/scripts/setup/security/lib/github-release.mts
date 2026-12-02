import { isWin32 } from '../../../constants/platform.mts'
// GitHub-release install workflows — PATH check → download + sha256-verify →
// cache hit / extract → chmod 0o755. Lives in its own file because
// installers.mts is at the 500-line soft cap; this is the "install a tool
// shipped as a GitHub release asset" domain, used by every binary-release
// tool, opengrep, trivy, trufflehog, uv.

import { downloadBinary, errorMessage } from './local-helpers.mts'
import { safeDelete } from '../../../fs/safe.mts'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { getScriptLogger } from '../../../process/script-output.mts'
import { whichSync } from './executable.mts'
import { spawn } from './child-process.mts'

import { releaseTag, resolvePlatformEntry } from './installers.mts'
import { integrityValue } from '../../../external-tools/integrity.mts'
import type { ToolEntry } from './tool-config.mts'

import { isGhAssetOrigin } from '../../../lib/external-tools-schema.mts'

const logger = getScriptLogger()

export interface InstallGitHubToolConfig {
  /**
   * Logical tool name (used for log banner + cache key).
   */
  name: string
  /**
   * Display name for human-readable logs.
   */
  displayName: string
  /**
   * Tool config entry from external-tools.json.
   */
  tool: ToolEntry
  /**
   * Name of the binary inside the archive, without extension. For bare-binary
   * assets, no archive, pass the same string used as the asset name — the
   * helper detects and skips extraction.
   */
  binaryNameInArchive: string
  /**
   * Final binary name on disk, without extension. Usually same as
   * `binaryNameInArchive`.
   */
  finalBinaryName: string
  /**
   * Optional path within the archive where the binary lives. Defaults to the
   * archive root.
   */
  pathInArchive?: string | undefined
  /**
   * Optional absolute directory to install the final binary into. When set, the
   * binary is copied here, creating parent dirs as needed, instead of landing
   * alongside the dlx-cached archive. Use for shared cross-vowen locations
   * (e.g. `~/.vowen/_vowen/<tool>/`) so multiple consumers reuse the same
   * install.
   */
  installDir?: string | undefined
  /**
   * Ignore system PATH copies when a tool must use its vowen-pinned build.
   */
  skipSystemPathCheck?: boolean | undefined
}

/**
 * The tool's own binary if it is already on PATH (e.g. `brew install`), else
 * undefined.
 */
function systemBinaryOnPath(finalBinaryName: string): string | undefined {
  const systemBin = whichSync(finalBinaryName, { nothrow: true })
  return systemBin && typeof systemBin === 'string' ? systemBin : undefined
}

/**
 * The release-asset download URL. `tool.repository` carries an ecosystem
 * prefix (`github:owner/repo`) that the URL does not want.
 */
function releaseAssetUrl(tool: ToolEntry, tag: string, asset: string): string {
  const repo = tool.repository?.replace(/^[^:]+:/, '') ?? ''
  return `https://github.com/${repo}/releases/download/${tag}/${asset}`
}

interface ExpandArchiveConfig {
  archivePath: string
  extractDir: string
  isZip: boolean
}

/**
 * Unpack an archive into `extractDir`: PowerShell Expand-Archive on Windows,
 * `unzip` elsewhere for a `.zip`, `tar xzf` for everything else.
 */
async function expandReleaseArchive(
  config: ExpandArchiveConfig,
): Promise<void> {
  const { archivePath, extractDir, isZip } = config
  if (!isZip) {
    await spawn('tar', ['xzf', archivePath, '-C', extractDir], {
      stdio: 'pipe',
    })
    return
  }
  if (isWin32()) {
    await spawn(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        `Expand-Archive -Path '${archivePath}' -DestinationPath '${extractDir}' -Force`,
      ],
      { stdio: 'pipe' },
    )
    return
  }
  await spawn('unzip', ['-q', archivePath, '-d', extractDir], {
    stdio: 'pipe',
  })
}

interface ExtractReleaseBinaryConfig {
  archivePath: string
  binaryNameInArchive: string
  ext: string
  finalBinPath: string
  isZip: boolean
  name: string
  pathInArchive?: string | undefined
}

/**
 * Unpack the archive in a scratch dir, place the binary at `finalBinPath`, and
 * make it executable. The scratch dir is always removed, and a cleanup failure
 * only warns — the install itself already succeeded.
 */
async function extractReleaseBinary(
  config: ExtractReleaseBinaryConfig,
): Promise<void> {
  const {
    archivePath,
    binaryNameInArchive,
    ext,
    finalBinPath,
    isZip,
    name,
    pathInArchive,
  } = { __proto__: null, ...config } as ExtractReleaseBinaryConfig
  const extractDir = await fs.mkdtemp(
    path.join(os.tmpdir(), `${name}-extract-`),
  )
  try {
    await expandReleaseArchive({ archivePath, extractDir, isZip })
    const extractedRel = pathInArchive
      ? path.join(pathInArchive, `${binaryNameInArchive}${ext}`)
      : `${binaryNameInArchive}${ext}`
    const extractedBin = path.join(extractDir, extractedRel)
    if (!existsSync(extractedBin)) {
      throw new Error(`Binary not found after extraction: ${extractedBin}`)
    }
    await fs.copyFile(extractedBin, finalBinPath)
    await fs.chmod(finalBinPath, 0o755)
  } finally {
    await safeDelete(extractDir).catch(e => {
      logger.warn(
        `cleanup of extract dir failed (${extractDir}): ${errorMessage(e)}`,
      )
    })
  }
}

/**
 * Common path for tools downloaded from GitHub Releases: PATH check → download.
 *
 * - Sha256-verify → cache hit / extract → chmod 0o755.
 *
 * Handles three archive shapes: - `.tar.gz` / `.tgz` → tar xzf - `.zip` →
 * PowerShell Expand-Archive (Windows) or unzip - bare binary → copy as-is (used
 * by opengrep manylinux/osx assets)
 */
export async function runInstallGitHubReleaseTool(
  // Required config param name matches the module-level tool-manifest `config`
  // by convention.
  // oxlint-disable-next-line no-shadow -- required config param name matches
  config: InstallGitHubToolConfig,
): Promise<boolean> {
  const cfg = { __proto__: null, ...config } as InstallGitHubToolConfig
  const { binaryNameInArchive, displayName, finalBinaryName, name, tool } = cfg
  logger.log(`=== ${displayName} ===`)

  if (!isGhAssetOrigin(tool)) {
    logger.error(
      `${displayName}: expected gh-asset origin in external-tools.json`,
    )
    return false
  }

  // Check PATH first (e.g. brew install).
  const systemBin = cfg.skipSystemPathCheck
    ? undefined
    : systemBinaryOnPath(finalBinaryName)
  if (systemBin) {
    logger.log(`Found on PATH: ${systemBin}`)
    return true
  }

  const { entry: platformEntry, platformKey } = resolvePlatformEntry(
    tool.platforms,
  )
  if (!platformEntry) {
    logger.warn(`${displayName}: unsupported platform ${platformKey}`)
    return false
  }
  const { asset, integrity: expectedIntegrity } = platformEntry
  // Most GitHub release URLs use a `v` prefix on the tag (`v1.2.3`); a
  // few projects don't (`uv` uses `0.10.11`). The tool config's
  // `version` field is the bare semver — prepend `v` unless it already
  // starts with one. astral-sh/uv is the lone exception and is handled
  // by setupUv() passing the literal tag.
  const url = releaseAssetUrl(tool, releaseTag(tool.version ?? ''), asset)

  logger.log(`Downloading ${displayName} v${tool.version} (${asset})...`)
  const { binaryPath: downloadPath, downloaded } = await downloadBinary({
    url,
    name: `${name}-${tool.version}-${asset}`,
    integrity: integrityValue(expectedIntegrity),
  })
  logger.log(
    downloaded
      ? 'Download complete, checksum verified.'
      : `Using cached: ${downloadPath}`,
  )

  const ext = isWin32() ? '.exe' : ''
  const finalDir = cfg.installDir ?? path.dirname(downloadPath)
  await fs.mkdir(finalDir, { recursive: true })
  const finalBinPath = path.join(finalDir, `${finalBinaryName}${ext}`)
  if (existsSync(finalBinPath)) {
    logger.log(`Cached: ${finalBinPath}`)
    return true
  }

  const isTar = asset.endsWith('.tar.gz') || asset.endsWith('.tgz')
  const isZip = asset.endsWith('.zip')
  // Bare-binary assets (opengrep's manylinux/osx variants) — the asset
  // IS the binary, no extraction needed. Copy + chmod and exit.
  if (!isTar && !isZip) {
    await fs.copyFile(downloadPath, finalBinPath)
    await fs.chmod(finalBinPath, 0o755)
    logger.log(`Installed to ${finalBinPath}`)
    return true
  }

  await extractReleaseBinary({
    archivePath: downloadPath,
    binaryNameInArchive,
    ext,
    finalBinPath,
    isZip,
    name,
    pathInArchive: cfg.pathInArchive,
  })

  logger.log(`Installed to ${finalBinPath}`)
  return true
}

/**
 * Variant of `runInstallGitHubReleaseTool` for projects that don't tag with a
 * `v` prefix (astral-sh/uv). Takes an explicit `tag` field instead of
 * synthesizing one from `tool.version`.
 */
export async function runInstallGitHubReleaseToolWithTag(
  // Required config param name matches the module-level tool-manifest `config`
  // by convention.
  // oxlint-disable-next-line no-shadow -- required config param name matches
  config: InstallGitHubToolConfig & { tag: string },
): Promise<boolean> {
  const cfg = { __proto__: null, ...config } as InstallGitHubToolConfig & {
    tag: string
  }
  const { binaryNameInArchive, displayName, finalBinaryName, name, tag, tool } =
    cfg
  logger.log(`=== ${displayName} ===`)

  if (!isGhAssetOrigin(tool)) {
    logger.error(
      `${displayName}: expected gh-asset origin in external-tools.json`,
    )
    return false
  }

  const systemBin = systemBinaryOnPath(finalBinaryName)
  if (systemBin) {
    logger.log(`Found on PATH: ${systemBin}`)
    return true
  }

  const { entry: platformEntry, platformKey } = resolvePlatformEntry(
    tool.platforms,
  )
  if (!platformEntry) {
    logger.warn(`${displayName}: unsupported platform ${platformKey}`)
    return false
  }
  const { asset, integrity: expectedIntegrity } = platformEntry
  const url = releaseAssetUrl(tool, tag, asset)

  logger.log(`Downloading ${displayName} ${tag} (${asset})...`)
  const { binaryPath: downloadPath, downloaded } = await downloadBinary({
    url,
    name: `${name}-${tag}-${asset}`,
    integrity: integrityValue(expectedIntegrity),
  })
  logger.log(
    downloaded
      ? 'Download complete, checksum verified.'
      : `Using cached: ${downloadPath}`,
  )

  const ext = isWin32() ? '.exe' : ''
  const finalBinPath = path.join(
    path.dirname(downloadPath),
    `${finalBinaryName}${ext}`,
  )
  if (existsSync(finalBinPath)) {
    logger.log(`Cached: ${finalBinPath}`)
    return true
  }

  await extractReleaseBinary({
    archivePath: downloadPath,
    binaryNameInArchive,
    ext,
    finalBinPath,
    isZip: asset.endsWith('.zip'),
    name,
    pathInArchive: cfg.pathInArchive,
  })

  logger.log(`Installed to ${finalBinPath}`)
  return true
}
