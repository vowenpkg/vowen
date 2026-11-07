import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { UV } from './tool-config.mts'

export async function checkPinnedUvVersion(
  binaryPath: string,
): Promise<boolean> {
  try {
    const result = await spawn(binaryPath, ['--version'], { stdio: 'pipe' })
    const fields = String(result.stdout).trim().split(/\s+/u)
    return fields[0] === 'uv' && fields[1] === UV.version
  } catch {
    return false
  }
}
