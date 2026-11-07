// AgentShield installer — scans Claude AI config for prompt injection /
// secrets. Downloaded as an npm package via dlx, pinned version, cached.
// Lives in its own file because installers.mts is at the 500-line soft cap.

import { downloadNpmPackage } from '@fleet/lib-stable/dlx/package'
import { getScriptLogger } from '../../../../../scripts/vowen/process/script-output.mts'
import { integrityValue } from '../../../../../scripts/vowen/external-tools/integrity.mts'

import { AGENTSHIELD } from './tool-config.mts'
import {
  agentShieldPackageSpec,
  isPinnedAgentShieldPackage,
} from './managed-scanners.mts'

const logger = getScriptLogger()

export async function runSetupAgentShield(): Promise<boolean> {
  logger.log('=== AgentShield ===')
  const version = AGENTSHIELD.version
  const packageSpec = agentShieldPackageSpec()

  logger.log(`Installing ${packageSpec} via dlx…`)
  const { binaryPath, installed, packageDir } = await downloadNpmPackage({
    spec: packageSpec,
    binaryName: 'agentshield',
    hash: integrityValue(AGENTSHIELD.integrity),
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
