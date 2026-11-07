import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { PackageURL } from '@fleet-registry/packageurl-js-stable'
import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { generateCacheKey } from '@fleet/lib-stable/dlx/cache'
import { findBinaryPath } from '@fleet/lib-stable/dlx/package'
import {
  getFleetDlxDir as getKeelDlxDir,
  getFleetRackToolDir as getKeelRackToolDir,
} from '@fleet/lib-stable/paths/socket'

import { isGhAssetOrigin } from '../../../../../scripts/vowen/lib/external-tools-schema.mts'
import { AGENTSHIELD, SKILLSPECTOR, UV, ZIZMOR } from './tool-config.mts'
import {
  managedSkillSpectorBinary,
  runCheckSkillSpectorVersion,
} from './skillspector.mts'

function executableName(name: string): string {
  return isWin32() ? `${name}.exe` : name
}

export function agentShieldPackageSpec(): string {
  const purl = PackageURL.fromString(AGENTSHIELD.purl!)
  const packageName = purl.namespace
    ? `${purl.namespace}/${purl.name}`
    : purl.name!
  const version = AGENTSHIELD.version ?? purl.version
  return version ? `${packageName}@${version}` : packageName
}

export interface ManagedScannerInvocation {
  readonly argsPrefix: readonly string[]
  readonly command: string
}

function agentShieldPackageName(): string {
  const purl = PackageURL.fromString(AGENTSHIELD.purl!)
  return purl.namespace ? `${purl.namespace}/${purl.name}` : purl.name!
}

export function isPinnedAgentShieldPackage(packageDir: string): boolean {
  try {
    const packageJson = JSON.parse(
      readFileSync(
        path.join(
          packageDir,
          'node_modules',
          agentShieldPackageName(),
          'package.json',
        ),
        'utf8',
      ),
    ) as { version?: unknown | undefined }
    const expected =
      AGENTSHIELD.version ?? PackageURL.fromString(AGENTSHIELD.purl!).version
    return typeof expected === 'string' && packageJson.version === expected
  } catch {
    return false
  }
}

export function resolveManagedAgentShield():
  | ManagedScannerInvocation
  | undefined {
  const packageSpec = agentShieldPackageSpec()
  const packageName = agentShieldPackageName()
  const packageDir = path.join(getKeelDlxDir(), generateCacheKey(packageSpec))
  if (!isPinnedAgentShieldPackage(packageDir)) {
    return undefined
  }
  try {
    const binary = findBinaryPath(packageDir, packageName, 'agentshield')
    return existsSync(binary)
      ? { argsPrefix: [binary], command: process.execPath }
      : undefined
  } catch {
    return undefined
  }
}

export function resolveManagedZizmor(): ManagedScannerInvocation | undefined {
  const binary = managedZizmorPath()
  return existsSync(binary) ? { argsPrefix: [], command: binary } : undefined
}

export function managedZizmorPath(): string {
  return path.join(
    getKeelRackToolDir({ tool: 'zizmor', version: ZIZMOR.version! }),
    executableName('zizmor'),
  )
}

export function managedUvPath(): string | undefined {
  if (!isGhAssetOrigin(UV) || !('platforms' in UV)) {
    return undefined
  }
  const version = UV.version
  const platforms = UV.platforms as Record<
    string,
    { asset: string } | undefined
  >
  const platformKey = `${process.platform}-${process.arch}`
  const entry =
    platforms?.[platformKey] ??
    (platformKey === 'win32-arm64' ? platforms?.['win32-x64'] : undefined)
  if (!version || !entry) {
    return undefined
  }
  const archiveDir = entry.asset.replace(/\.(?:tar\.gz|tgz|zip)$/u, '')
  const binary = path.join(
    getKeelRackToolDir({ tool: 'uv', version }),
    archiveDir,
    executableName('uv'),
  )
  return existsSync(binary) ? binary : undefined
}

export async function resolveManagedSkillSpector(): Promise<
  ManagedScannerInvocation | undefined
> {
  if (!SKILLSPECTOR.version) {
    return undefined
  }
  const binary = managedSkillSpectorBinary()
  return existsSync(binary) && (await runCheckSkillSpectorVersion(binary))
    ? { argsPrefix: [], command: binary }
    : undefined
}
