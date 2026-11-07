#!/usr/bin/env node
/**
 * @file Launch the Playwright MCP server with an isolated, unauthenticated
 *   scratch browser and the keel agent banner.
 *   WHY A LAUNCHER RATHER THAN THE BARE SERVER IN `.mcp.json`. Every argument
 *   below is an absolute path under the operator's home, and `.mcp.json` argv
 *   does not expand `$HOME`. A literal `/Users/<user>/…` cannot ship in a
 *   cascaded file either: it is a personal path on a keel-shared surface. The
 *   paths are computed here instead.
 *   stdio is INHERITED, never piped. MCP is JSON-RPC over stdin/stdout, so the
 *   child must own the real descriptors; piping would add a buffering layer
 *   between the client and the server for no reason and risk truncating a
 *   message at exit.
 */

import path from 'node:path'

import {
  CONFIG_KEEL_PLAYWRIGHT_DIR,
  MCP_BROWSER_OUTPUT_DIR,
  nodeModulesBinPath,
} from '../../paths.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import { launchBrowserMcp } from '../browser-launch.mts'

import type { ScriptMeta } from '../../process/main/run.mts'

/**
 * The server's own flags, in front of anything the client appends. `--config`
 * carries the launch shape, `--init-script` paints the agent banner so a human
 * looking at the window knows a tool is driving it.
 */
export function playwrightMcpArgs(): string[] {
  return [
    '--config',
    path.join(CONFIG_KEEL_PLAYWRIGHT_DIR, 'mcp-config.json'),
    '--isolated',
    '--output-dir',
    MCP_BROWSER_OUTPUT_DIR,
    '--init-script',
    path.join(CONFIG_KEEL_PLAYWRIGHT_DIR, 'agent-banner.js'),
  ]
}

export async function main(): Promise<number> {
  return await launchBrowserMcp({
    command: nodeModulesBinPath('playwright-mcp'),
    args: playwrightMcpArgs(),
    name: 'playwright',
    title: 'Playwright',
  })
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'launch Playwright MCP with an isolated unauthenticated scratch browser',
  help: 'Usage: node scripts/vowen/mcp/playwright/run.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
