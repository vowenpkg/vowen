import { spawn } from './process/child-process.mts'
import { REPO_ROOT, TSCONFIG_CHECK_PATH } from './paths.mts'
import { sharedTypescriptBinTscPath } from './paths/util.mts'
import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'
import { runPreparedTypeCheck } from './types/prepare.mts'
import type { ScriptMeta } from './process/main/run.mts'

export async function runTypeCheck(): Promise<number> {
  return await runPreparedTypeCheck({
    repoDir: REPO_ROOT,
    async check() {
      const tscPath = sharedTypescriptBinTscPath('node_modules')
      const typecheck = await spawn(
        tscPath,
        ['--noEmit', '-p', TSCONFIG_CHECK_PATH],
        { cwd: REPO_ROOT, stdio: 'inherit', throws: false },
      )
      if (typecheck.code !== 0) {
        return typecheck.code
      }
      return typecheck.code
    },
  })
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks vowen TypeScript with shared host admission',
  heavyJob: 'type',
  help: 'Usage: pnpm run type',
  json: 'result',
  intents: [
    'run typescript typecheck',
    'typecheck repository',
    'check types with tsc',
  ],
}

if (isMainModule(import.meta.url)) {
  runMain(runTypeCheck, SCRIPT_META)
}
