#!/usr/bin/env node
import process from 'node:process'

import { recordBrowserBridgeNativeHostStartupFailure } from '../diagnostics.mts'
import { startBrowserBridgeNativeHost } from './host.mts'
import { isMainModule } from '../../../../process/is-main-module.mts'
import { runMain } from '../../../../process/main/run.mts'
import type { ScriptMeta } from '../../../../process/main/run.mts'

export { startBrowserBridgeNativeHost } from './host.mts'

export function browserBridgeStartupFailureOptions(
  environment: NodeJS.ProcessEnv = process.env,
): { path?: string | undefined } {
  const smoke = environment['KEEL_BROWSER_BRIDGE_SMOKE']
  const smokePath = environment['KEEL_BROWSER_BRIDGE_SMOKE_FAILURE_PATH']
  return smoke === '1' && smokePath ? { path: smokePath } : {}
}

export async function main(): Promise<void> {
  try {
    const host = await startBrowserBridgeNativeHost().catch(async error => {
      await recordBrowserBridgeNativeHostStartupFailure(
        error,
        browserBridgeStartupFailureOptions(),
      ).catch(() => undefined)
      throw error
    })
    await host.closed
    await host.close()
  } finally {
    process.stdin.destroy()
    process.stdout.end()
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'bridges framed Chrome native messages to the local browser session socket',
  help: 'Usage: native/entry.mts <chrome-extension-origin>',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
