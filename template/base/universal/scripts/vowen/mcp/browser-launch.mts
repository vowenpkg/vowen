import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { getScriptArgs, scriptStdio } from '../process/script-output.mts'
import { assertNoBrowserMcpArgs } from './browser-args.mts'
import { envWithNodeOnPath } from './util.mts'

const logger = getDefaultLogger()

export interface BrowserMcpLaunch {
  readonly args: readonly string[]
  readonly command: string
  readonly name: string
  readonly title: string
}

export async function launchBrowserMcp(
  config: BrowserMcpLaunch,
): Promise<number> {
  try {
    assertNoBrowserMcpArgs(getScriptArgs())
    const result = await spawn(config.command, config.args, {
      env: envWithNodeOnPath(),
      stdio: scriptStdio('inherit'),
    })
    return typeof result.code === 'number' ? result.code : 0
  } catch {
    logger.error(
      `mcp/${config.name}: could not start the ${config.title} MCP server.\n` +
        `  Where: ${config.command}\n` +
        '  Saw:   the shim did not reach the protocol; wanted an MCP server on stdio.\n' +
        '  Fix:   run `pnpm install` from the repo root to place the shim.\n',
    )
    return 1
  }
}
