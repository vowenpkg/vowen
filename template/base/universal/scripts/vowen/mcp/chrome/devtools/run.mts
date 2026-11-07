#!/usr/bin/env node
/**
 * @file Launch the Chrome DevTools MCP server against the running Chrome
 *   profile through Chrome's consent-gated auto-connect transport.
 *   stdio is INHERITED, never piped. MCP is JSON-RPC over stdin/stdout, so the
 *   child must own the real descriptors; piping would add a buffering layer
 *   between the client and the server for no reason and risk truncating a
 *   message at exit.
 */

import { nodeModulesBinPath } from '../../../paths.mts'
import { isMainModule } from '../../../process/is-main-module.mts'
import { runMain } from '../../../process/main/run.mts'
import { launchBrowserMcp } from '../../browser-launch.mts'
import { browserSessionEndpoint } from '../session/run.mts'

import type { ScriptMeta } from '../../../process/main/run.mts'

/**
 * The server's own flags, in front of anything the client appends. The
 * performance and emulation categories are off because no keel workflow
 * drives them and every category costs tool-list budget in the client.
 */
export function chromeDevtoolsMcpArgs(
  options?: { readonly browserUrl?: string | undefined } | undefined,
): string[] {
  const { browserUrl } = { __proto__: null, ...options } as {
    readonly browserUrl?: string | undefined
  }
  return [
    ...(browserUrl ? ['--browserUrl', browserUrl] : ['--autoConnect']),
    '--no-usage-statistics',
    '--category-extensions',
    '--no-category-performance',
    '--no-category-emulation',
  ]
}

export async function main(): Promise<number> {
  const browserUrl = await browserSessionEndpoint(false)
  return await launchBrowserMcp({
    command: nodeModulesBinPath('chrome-devtools-mcp'),
    args: chromeDevtoolsMcpArgs({ browserUrl }),
    name: 'chrome-devtools',
    title: 'Chrome DevTools',
  })
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'launch Chrome DevTools MCP against running Chrome through its consent gate',
  help: 'Usage: node scripts/vowen/mcp/chrome/devtools/run.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
