#!/usr/bin/env node
// Setup script for Keel security tools.
//
// Configures three tools:
// 1. AgentShield — scans Claude AI config for prompt injection / secrets.
//    Downloaded as npm package via dlx, pinned version, cached.
// 2. Zizmor — static analysis for GitHub Actions workflows. Downloads the
//    correct binary, verifies SHA-256, cached via the dlx system.
// 3. SFW, Keel Firewall — intercepts package manager commands to scan
//    for malware. Downloads binary, verifies SHA-256, creates PATH shims.
//    Enterprise vs free determined by KEEL_API_KEY (primary; universally
//    supported) or KEEL_API_TOKEN (forward-canonical; accepted as secondary)
//    in env / .env / .env.local.
//
// Each tool's install workflow lives in its own sibling file (github-
// release.mts, agentshield.mts, sfw.mts, zizmor.mts,
// skillspector.mts, run-all.mts) because this file is at the 500-line soft
// cap; every exported function below stays here as a thin wrapper so
// existing importers keep working unchanged.

import { isWin32 } from '@fleet/lib-stable/constants/platform'
import process from 'node:process'
import { isMainModule } from '../../../process/is-main-module.mts'
import { runMain } from '../../../process/main/run.mts'
import type { ScriptMeta } from '../../../process/main/run.mts'

import { PackageURL } from '@fleet-registry/packageurl-js-stable'
import { whichSync } from '@fleet/lib-stable/exe/path/which'

import { findApiToken as findApiTokenCanonical } from './api-token.mts'
import { downloadNpmPackage } from '@fleet/lib-stable/dlx/package'
import { getScriptLogger } from '../../../../../scripts/vowen/process/script-output.mts'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { runSetupAgentShield } from './agentshield.mts'
import { runSetupCargoInstallTool } from './cargo.mts'
import type { InstallCargoToolConfig } from './cargo.mts'
import {
  runInstallGitHubReleaseTool,
  runInstallGitHubReleaseToolWithTag,
} from './github-release.mts'
import type { InstallGitHubToolConfig } from './github-release.mts'
import { runSetupAll } from './run-all.mts'
import { runSetupSfw } from './sfw.mts'
import {
  runCheckSkillSpectorVersion,
  runSetupSkillSpector,
} from './skillspector.mts'
import { runSetupJactionlint } from './jactionlint.mts'
import {
  OPENGREP,
  TRIVY,
  TRUFFLEHOG,
  UV,
  ZIZMOR,
} from './tool-config.mts'
import type {
  PlatformedToolEntry,
  PlatformEntry,
  ToolEntry,
} from './tool-config.mts'
import { isGhAssetOrigin } from '../../../../../scripts/vowen/lib/external-tools-schema.mts'
import { runSetupZizmor } from './zizmor.mts'
import { checkPinnedUvVersion } from './uv.mts'

const logger = getScriptLogger()

// ── Shared helpers ──

// GitHub release tag for a tool-config version: prepend `v` unless the
// version already carries one. The manifest historically holds BOTH forms
// (the updater once stored raw tag_names), so every release-URL site goes
// through this instead of assuming one shape — a wrong assumption 404s the
// download (the zizmor `vv1.26.1` incident).
export function releaseTag(version: string): string {
  return version.startsWith('v') ? version : `v${version}`
}

// The inverse boundary: bare semver for version-output comparisons and
// display (`zizmor --version` prints `zizmor 1.26.1`, never `v1.26.1`).
export function bareVersion(version: string): string {
  return version.replace(/^v/, '')
}

export async function checkZizmorVersion(binPath: string): Promise<boolean> {
  try {
    const result = await spawn(binPath, ['--version'], { stdio: 'pipe' })
    const output = String(result.stdout).trim()
    return ZIZMOR.version ? output.includes(bareVersion(ZIZMOR.version)) : false
  } catch {
    return false
  }
}

/**
 * Resolve the Keel API token from env → keychain. Re-exported from
 * `lib/api-token.mts` so call sites can keep importing `findApiToken` from
 * `installers.mts` (back-compat) while the canonical resolver stays a single
 * source of truth.
 *
 * The previous in-file implementation read `.env` / `.env.local` which is a
 * CLAUDE.md token-hygiene violation (dotfiles leak; tokens belong in env or the
 * OS keychain). It also skipped the keychain entirely, which caused
 * sfw-enterprise → sfw-free silent downgrades when the token was only in the
 * macOS Keychain.
 */
export async function findApiToken(): Promise<string | undefined> {
  return (await findApiTokenCanonical()).token
}

// The host platform-arch key used to index a tool's `platforms` map, e.g.
// `darwin-arm64`, `linux-x64`, `win32-arm64`. Uses `process.platform` directly
// (which returns 'win32' on Windows) so the key matches the canonical-8
// platform keys in the schema. Single source of the key format so every
// installer resolves the same way.
export function hostPlatformKey(): string {
  return `${process.platform}-${process.arch}`
}

// Resolve a tool's asset entry for `hostKey`, applying the win32-arm64→win32-x64
// fallback: Windows-on-ARM runs win32-x64 binaries under emulation and upstreams
// rarely ship a native win32-arm64 asset, so an ARM-Windows host gets the
// win32-x64 build rather than a spurious "unsupported platform". Pure, host
// key passed in so it's unit-testable; `resolvePlatformEntry` supplies the
// live host key.
export function pickPlatformEntry(
  platforms: PlatformedToolEntry['platforms'] | undefined,
  hostKey: string,
): PlatformEntry | undefined {
  // The schema types `platforms` with explicit host keys and no `string` index
  // signature, so a runtime `string` host key is indexed through a record view.
  const map = platforms as Record<string, PlatformEntry | undefined> | undefined
  const direct = map?.[hostKey]
  if (direct) {
    return direct
  }
  if (hostKey === 'win32-arm64') {
    return map?.['win32-x64']
  }
  return undefined
}

// The host-key + resolved-entry pair. `platformKey` is the host key (for
// messaging / install-dir paths); `entry` is resolved with the win-arm64
// fallback via pickPlatformEntry.
export function resolvePlatformEntry(
  platforms: PlatformedToolEntry['platforms'],
): {
  entry: PlatformEntry | undefined
  platformKey: string
} {
  const platformKey = hostPlatformKey()
  return { entry: pickPlatformEntry(platforms, platformKey), platformKey }
}

/**
 * Common path for tools downloaded from GitHub Releases: PATH check → download.
 *
 * - Sha256-verify → cache hit / extract → chmod 0o755. Full implementation in
 *   `github-release.mts`; see that file's docblock for the archive-shape
 *   matrix.
 */
export async function installGitHubReleaseTool(
  config: InstallGitHubToolConfig,
): Promise<boolean> {
  return runInstallGitHubReleaseTool(config)
}

/**
 * Variant of `installGitHubReleaseTool` for projects that don't tag with a `v`
 * prefix (astral-sh/uv). Full implementation in `github-release.mts`.
 */
export async function installGitHubReleaseToolWithTag(
  config: InstallGitHubToolConfig & { tag: string },
): Promise<boolean> {
  return runInstallGitHubReleaseToolWithTag(config)
}

/**
 * Install a cargo crate from source via `cargo install <crate>@<version>
 * --locked`, then verify the binary's `--version` contains the pin. Full
 * implementation in `cargo-install.mts`; see that file's docblock for why a
 * from-source build is the supply-chain control (no prebuilt binaries → no
 * SRI → `--locked` + version-verify is the integrity check).
 */
export async function setupCargoInstallTool(
  config: InstallCargoToolConfig,
): Promise<boolean> {
  return runSetupCargoInstallTool(config)
}

export async function setupJactionlint(): Promise<boolean> {
  logger.log('=== jactionlint ===')
  return runSetupJactionlint()
}

/**
 * Full implementation in `agentshield.mts`.
 */
export async function setupAgentShield(): Promise<boolean> {
  return runSetupAgentShield()
}

interface NpmToolInstallConfig {
  /**
   * Logical tool name (used for log banner + bin name).
   */
  readonly name: string
  /**
   * Human-readable display name for log output.
   */
  readonly displayName: string
  /**
   * Tool config entry from external-tools.json (must carry `purl`).
   */
  readonly tool: ToolEntry
}

/**
 * Install an npm-only tool via dlx. Mirrors the upper half of
 * `setupAgentShield()` — purl → package spec → `downloadNpmPackage`. No
 * version-mismatch verification: the dlx layer SRI-verifies the tarball against
 * the `integrity` from external-tools.json, which is the authoritative answer
 * (binary --version self-reports can drift from package.json — see the
 * AgentShield comment for the documented case).
 */
export async function setupNpmTool(
  // Required config param name matches the module-level tool-manifest `config`
  // by convention.
  // oxlint-disable-next-line no-shadow -- required config param name matches
  config: NpmToolInstallConfig,
): Promise<boolean> {
  const { displayName, name, tool } = {
    __proto__: null,
    ...config,
  } as typeof config
  logger.log(`=== ${displayName} ===`)
  if (!tool.purl) {
    logger.warn(`${displayName}: missing purl in external-tools.json`)
    return false
  }
  const purl = PackageURL.fromString(tool.purl)
  if (purl.type !== 'npm') {
    throw new Error(
      `${displayName}: unsupported PURL type "${purl.type}" — only npm is supported`,
    )
  }
  const npmPackage = purl.namespace
    ? `${purl.namespace}/${purl.name}`
    : purl.name!
  const version = tool.version ?? purl.version
  const packageSpec = version ? `${npmPackage}@${version}` : npmPackage
  logger.log(`Installing ${packageSpec} via dlx…`)
  const { binaryPath, installed } = await downloadNpmPackage({
    spec: packageSpec,
    binaryName: name,
  })
  logger.log(
    installed
      ? `Installed: ${binaryPath}${version ? ` (${version})` : ''}`
      : `Cached: ${binaryPath}${version ? ` (${version})` : ''}`,
  )
  return true
}

export async function setupOpengrep(): Promise<boolean> {
  // OpenGrep ships bare-binary assets for Linux/macOS (e.g.
  // `opengrep_manylinux_x86`) and a zipped binary for Windows (named
  // `opengrep-core_windows_x86.zip` containing `opengrep-core.exe`).
  // The bare-binary case is auto-detected by extension; we just need
  // the right `binaryNameInArchive` for the Windows zip case.
  const isWindows = isWin32()
  return installGitHubReleaseTool({
    name: 'opengrep',
    displayName: 'OpenGrep',
    tool: OPENGREP,
    binaryNameInArchive: isWindows ? 'opengrep-core' : 'opengrep',
    finalBinaryName: 'opengrep',
  })
}

/**
 * Full implementation in `sfw.mts`.
 */
export async function setupSfw(apiToken: string | undefined): Promise<boolean> {
  return runSetupSfw(apiToken)
}

export async function setupTrivy(): Promise<boolean> {
  return installGitHubReleaseTool({
    name: 'trivy',
    displayName: 'Trivy',
    tool: TRIVY,
    binaryNameInArchive: 'trivy',
    finalBinaryName: 'trivy',
  })
}

export async function setupTrufflehog(): Promise<boolean> {
  return installGitHubReleaseTool({
    name: 'trufflehog',
    displayName: 'TruffleHog',
    tool: TRUFFLEHOG,
    binaryNameInArchive: 'trufflehog',
    finalBinaryName: 'trufflehog',
  })
}

export async function setupUv(): Promise<boolean> {
  // astral-sh/uv tags releases without a `v` prefix (`0.10.11`, not
  // `v0.10.11`), so the generic helper's `v`-prepend would 404. The
  // tarball also wraps the binary one level deep: e.g.
  // `uv-x86_64-apple-darwin/uv`. Pin the tag literally and tell the
  // helper which subdirectory holds the binary.
  if (!isGhAssetOrigin(UV)) {
    logger.error('uv: expected gh-asset origin in external-tools.json')
    return false
  }
  logger.log('=== uv (Python package manager) ===')
  const uvBin = whichSync('uv', { nothrow: true })
  if (
    uvBin &&
    typeof uvBin === 'string' &&
    (await checkPinnedUvVersion(uvBin))
  ) {
    logger.log(`Found on PATH: ${uvBin} (${UV.version})`)
    return true
  }
  logger.error(
    `uv on PATH does not match ${UV.version}. Run \`node scripts/vowen/setup/tools.mjs\`, then retry.`,
  )
  return false
}

/**
 * Full implementation in `zizmor.mts`.
 */
export async function setupZizmor(): Promise<boolean> {
  return runSetupZizmor()
}

/**
 * Check whether the locally-installed skillspector matches the SHA we
 * pinned. Full implementation in `skillspector.mts`.
 */
export async function checkSkillSpectorVersion(
  binPath: string,
): Promise<boolean> {
  return runCheckSkillSpectorVersion(binPath)
}

/**
 * SkillSpector setup. Full implementation in `skillspector.mts`.
 */
export async function setupSkillSpector(): Promise<boolean> {
  return runSetupSkillSpector()
}

const SCRIPT_META: ScriptMeta = {
  describe: 'installs the security-tool stack (token, tools, firewall CA)',
  help: 'Usage: pnpm run setup:security-tools-install',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runSetupAll, SCRIPT_META)
}
