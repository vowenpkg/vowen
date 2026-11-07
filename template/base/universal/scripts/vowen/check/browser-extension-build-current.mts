#!/usr/bin/env node
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { browserBridgeCompatibilityIsSupported } from '../ai/browser/bridge/compatibility.mts'
import { verifyBrowserBridgeInstallation } from '../ai/browser/bridge/installation.mts'

import type { BrowserBridgeInstallResult } from '../ai/browser/bridge/installation.mts'
import type { ScriptMeta } from '../process/main/run.mts'

export interface BrowserExtensionBuildCurrentDependencies {
  readonly verifyInstallation: () => Promise<BrowserBridgeInstallResult>
}

export async function browserExtensionBuildIsUsable(
  dependencies: BrowserExtensionBuildCurrentDependencies = {
    verifyInstallation: verifyBrowserBridgeInstallation,
  },
): Promise<boolean> {
  const installation = await dependencies.verifyInstallation()
  return (
    installation.valid &&
    browserBridgeCompatibilityIsSupported(installation.compatibility)
  )
}

export async function assertBrowserExtensionBuildIsUsable(
  options: {
    dependencies?: BrowserExtensionBuildCurrentDependencies | undefined
  } = {},
): Promise<void> {
  if (await browserExtensionBuildIsUsable(options.dependencies)) {
    return
  }
  throw new Error(
    'Browser extension build is unusable. Where: installed Keel browser bridge. Saw: invalid artifacts or unsupported compatibility; wanted verified artifacts and supported protocol, capabilities, and security version. Fix: finish active browser tasks, then run ai:drive:setup and ai:drive:doctor.',
  )
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'verifies installed Keel browser artifacts and supported compatibility',
  help: 'Usage: pnpm run ai:drive:check',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(async () => {
    await assertBrowserExtensionBuildIsUsable()
    return { __proto__: null, data: { usable: true }, exitCode: 0 }
  }, SCRIPT_META)
}
