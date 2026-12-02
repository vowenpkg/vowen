import { spawn } from '../process/child-process.mts'
import process from 'node:process'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { bumpLockstep } from '../weekly-update/deterministic-chain.mts'

export async function main(): Promise<number> {
  const update = await bumpLockstep()
  if (!update.ok) {
    return 1
  }
  return (
    await spawn('pnpm', ['run', 'lockstep'], {
      shell: process.platform === 'win32',
      stdio: 'inherit',
      throws: false,
    })
  ).code
}

const SCRIPT_META: ScriptMeta = {
  describe: 'applies approved lockstep pin updates and verifies lockstep drift',
  help: `Usage: pnpm run lockstep:update

Applies only the canonical version-pin auto-bumps, then verifies lockstep. Locked and major-gated rows remain advisory. Vowen pins never move down.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
