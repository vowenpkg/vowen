#!/usr/bin/env node
import process from 'node:process'
import { isMainModule } from '../../../../process/is-main-module.mts'
import { runMain } from '../../../../process/main/run.mts'
import type { ScriptMeta } from '../../../../process/main/run.mts'
import { startBrowserMaintenanceHost } from './host.mts'

export { requestBrowserMaintenance } from './client.mts'
export type {
  BrowserMaintenanceRequest,
  BrowserMaintenanceResponse,
} from './protocol.mts'

export async function main(): Promise<void> {
  try {
    const host = await startBrowserMaintenanceHost({ origin: process.argv[2] })
    await host.closed
    await host.close()
  } finally {
    process.stdin.destroy()
    process.stdout.end()
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'serves bounded browser maintenance messages over a private local socket',
  help: 'Usage: browser-maintenance-host <chrome-extension-origin>',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
