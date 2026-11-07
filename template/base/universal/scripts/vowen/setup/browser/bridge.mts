#!/usr/bin/env node
import process from 'node:process'

import { chromeIsInstalled } from '../../ai/browser/chrome-binary.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import { getScriptArgs } from '../../process/script-output.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import type { EcosystemStepResult } from '../ecosystems.mts'
import { installBrowserBridgeArtifact } from './install.mts'
import { BrowserBridgeActivationDeferredError } from './idle.mts'
import { removeLegacyBrowserBridgeProfile } from './migrate.mts'
import { inspectBrowserBridgeLocalPolicy } from './policy.mts'

export interface SetupBrowserBridgeOptions {
  readonly __proto__?: null | undefined
  platform?: NodeJS.Platform | undefined
  update?: boolean | undefined
}

export function browserBridgeSetupSkipReason(config: {
  chromeInstalled: boolean
  platform: NodeJS.Platform
}): string | undefined {
  if (config.platform !== 'darwin') {
    return 'Google Chrome browser bridge setup is macOS-only'
  }
  return config.chromeInstalled ? undefined : 'normal Google Chrome is absent'
}

export async function setupBrowserBridgeIfApplicable(
  options?: SetupBrowserBridgeOptions | undefined,
): Promise<EcosystemStepResult> {
  const config = { __proto__: null, ...options }
  const platform = config.platform ?? process.platform
  const reason = browserBridgeSetupSkipReason({
    chromeInstalled: chromeIsInstalled(),
    platform,
  })
  if (reason) {
    return { ok: true, reason, skipped: true }
  }
  await setupBrowserBridge({ platform, update: config.update })
  return { ok: true, skipped: false }
}

export async function setupBrowserBridge(
  options?: SetupBrowserBridgeOptions | undefined,
) {
  const config = { __proto__: null, ...options }
  const platform = config.platform ?? process.platform
  if (platform !== 'darwin') {
    throw new Error(
      `Browser bridge setup is unsupported. Where: ${platform}. Saw: an unsupported host; wanted macOS Google Chrome. Fix: run ai:drive:setup on the Mac that owns the signed-in Chrome profile.`,
    )
  }
  await removeLegacyBrowserBridgeProfile()
  const policy = await inspectBrowserBridgeLocalPolicy()
  if (!policy.valid) {
    throw new Error(
      `Browser bridge setup is blocked by Chrome policy. Where: effective machine and user policy. Saw: ${policy.errors.join('; ')}; wanted developer mode and user-level native messaging. Fix: inspect chrome://policy with the device administrator; do not modify policy locally.`,
    )
  }
  return await installBrowserBridgeArtifact({ update: config.update })
}

export async function runBrowserBridgeSetup(
  options?: SetupBrowserBridgeOptions | undefined,
): Promise<
  | { data: Awaited<ReturnType<typeof setupBrowserBridge>>; exitCode: 0 }
  | { data: { reason: string; status: 'deferred' }; exitCode: 0 }
> {
  try {
    return { data: await setupBrowserBridge(options), exitCode: 0 }
  } catch (error) {
    if (!(error instanceof BrowserBridgeActivationDeferredError)) {
      throw error
    }
    return {
      data: {
        reason:
          'Browser bridge update deferred; waiting for an idle connection.',
        status: 'deferred',
      },
      exitCode: 0,
    }
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'installs or repairs the current-user browser bridge; --update rebuilds it',
  help: 'Usage: pnpm run ai:drive:setup [--update] [--json]',
  json: 'result',
}
if (isMainModule(import.meta.url)) {
  runMain(async () => {
    const result = await runBrowserBridgeSetup({
      update: getScriptArgs().includes('--update'),
    })
    return { __proto__: null, ...result }
  }, SCRIPT_META)
}
