import process from 'node:process'
import { spawn } from '../../process/child-process.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { isJsonRequested, runMain } from '../../process/main/run.mts'
import { getScriptArgs } from '../../process/script-output.mts'
import type { ScriptMeta } from '../../process/main/run.mts'

export async function main(argv: string[]): Promise<number> {
  const { 0: command } = argv
  if (!command || !['cache', 'diagnose'].includes(command)) {
    throw new Error(
      'Unsupported aiah command. Expected cache or diagnose. Use --help for the supported commands.',
    )
  }
  try {
    const result = await spawn('aiah', argv, {
      stdio: 'inherit',
      throws: false,
      timeout: 35 * 60_000,
    })
    return typeof result.code === 'number' ? result.code : 1
  } catch (cause) {
    throw new Error(
      'The aiah command could not run. Expected the installed aiah CLI with cache diagnostics support. Install the verified aiah release and retry.',
      { cause },
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'invokes aiah-owned cache diagnostics',
  help: 'Usage: node .vowen/scripts/ai/aiah/run.mts <cache|diagnose> [options]\nInstall the vowen-pinned aiah CLI first. Command options and --json are forwarded to aiah.',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(
    () =>
      main([
        ...getScriptArgs(),
        ...(isJsonRequested(process.argv.slice(2)) ? ['--json'] : []),
      ]),
    SCRIPT_META,
  )
}
