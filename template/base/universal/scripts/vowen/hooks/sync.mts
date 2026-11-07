import { spawn } from '@fleet/lib-stable/process/spawn/child'
import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const HOOK_SYNC_COMMANDS = ['hooks:repo:sync', 'hooks:global:sync'] as const

export async function main(): Promise<number> {
  for (const command of HOOK_SYNC_COMMANDS) {
    const result = await spawn('pnpm', ['run', command], {
      cwd: REPO_ROOT,
      shell: isWin32(),
      stdio: 'inherit',
      throws: false,
    })
    if (result.code !== 0) {
      return result.code
    }
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe: 'syncs repository and global Claude hooks',
  help: 'Usage: pnpm run hooks:sync',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
