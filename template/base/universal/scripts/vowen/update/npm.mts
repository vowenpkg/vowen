import { spawn } from '@fleet/lib-stable/process/spawn/child'
import { isWin32 } from '@fleet/lib-stable/constants/platform'

import { installNpm } from '../setup/lib/install-npm.mjs'
import { jq } from '../setup/lib/bootstrap-common.mjs'

export function verifyActiveNpmVersion(
  expected: string,
  actual: string | undefined,
): void {
  if (actual !== expected) {
    throw new Error(
      `Active npm version mismatch. Where: PATH. Saw ${actual ?? 'no npm version'}; wanted ${expected}. Fix: run the managed npm installer and repair the npm shim.`,
    )
  }
}

export async function reconcileNpm(): Promise<void> {
  const expected = jq('npm', 'version')
  if (!expected) {
    throw new Error('No npm version pin exists in external-tools.json.')
  }
  installNpm()
  const result = await spawn('npm', ['--version'], {
    shell: isWin32(),
    stdio: 'pipe',
    stdioString: true,
    throws: false,
  })
  if (result.code !== 0) {
    throw new Error(`Active npm version check failed with exit ${result.code}.`)
  }
  verifyActiveNpmVersion(expected, result.stdout.trim())
}
