// AgentShield installer — scans Claude AI config for prompt injection /
// secrets. Downloaded as an npm package via dlx, pinned version, cached.
// Lives in its own file because installers.mts is at the 500-line soft cap.

import { mkdirSync } from 'node:fs'
import path from 'node:path'

import { downloadNpmPackage } from './npm-dlx.mts'
import { getScriptLogger } from '../../../process/script-output.mts'
import { integrityValue } from '../../../external-tools/integrity.mts'
import { spawn } from './child-process.mts'
import { restoreSnapshotArchive } from './ghcr-snapshots.mts'
import { generateCacheKey, getVowenDlxDir } from './local-helpers.mts'

import { AGENTSHIELD } from './tool-config.mts'
import {
  agentShieldPackageSpec,
  isPinnedAgentShieldPackage,
  resolveManagedAgentShield,
} from './managed-scanners.mts'

const logger = getScriptLogger()

export async function runSetupAgentShield(): Promise<boolean> {
  logger.log('=== AgentShield ===')
  const version = AGENTSHIELD.version
  const packageSpec = agentShieldPackageSpec()
  const integrity = integrityValue(AGENTSHIELD.integrity)

  const snapshot = await restoreSnapshotArchive({
    expectedIntegrity: integrity,
    expectedVersion: version ?? '',
    tool: 'agentshield',
  })
  if (snapshot.state === 'corrupt') {
    logger.error(
      `AgentShield snapshot SHA-256 mismatch: expected ${snapshot.expected}, got ${snapshot.actual}`,
    )
    return false
  }
  if (snapshot.state === 'restored') {
    const packageDir = path.join(
      getVowenDlxDir(),
      generateCacheKey(packageSpec),
    )
    mkdirSync(packageDir, { recursive: true })
    await spawn('tar', ['xzf', snapshot.archivePath, '-C', packageDir], {
      stdio: 'pipe',
    })
    if (isPinnedAgentShieldPackage(packageDir)) {
      const resolved = resolveManagedAgentShield()
      logger.log(
        `Restored AgentShield snapshot: ${resolved?.argsPrefix[0] ?? packageDir} (${version})`,
      )
      return true
    }
    logger.warn(
      'AgentShield snapshot did not match pinned version; falling back to npm.',
    )
  }

  logger.log(`Installing ${packageSpec} via dlx…`)
  const { binaryPath, installed, packageDir } = await downloadNpmPackage({
    spec: packageSpec,
    binaryName: 'agentshield',
    hash: integrity,
  })

  if (!isPinnedAgentShieldPackage(packageDir)) {
    logger.warn(`AgentShield package does not match pinned version ${version}`)
    return false
  }
  logger.log(
    installed
      ? `Installed: ${binaryPath} (${version})`
      : `Cached: ${binaryPath} (${version})`,
  )
  return true
}
