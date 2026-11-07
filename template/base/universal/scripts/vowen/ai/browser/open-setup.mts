#!/usr/bin/env node
import process from 'node:process'

import { chromeIsInstalled } from './chrome-binary.mts'
import { chromeExtensionsDetailsUrl } from '../../setup/browser/chrome.mts'
import { diagnoseBrowserBridge, repairBrowserBridge } from './bridge/doctor.mts'
import { browserBridgeInstallation } from './bridge/installation.mts'
import { openUrlInNewWindow } from './open-url.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { getScriptArgs, getScriptLogger } from '../../process/script-output.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'

export interface BrowserSetupRecoveryOptions {
  readonly __proto__?: null | undefined
  diagnose?: (() => ReturnType<typeof diagnoseBrowserBridge>) | undefined
  fix?: boolean | undefined
  noOpen?: boolean | undefined
  open?: ((url: string) => boolean) | undefined
  platform?: NodeJS.Platform | undefined
  verify?: boolean | undefined
}

export interface BrowserSetupRecoveryResult {
  extensionPath: string
  extensionUrl: string
  instructions: string
  opened: { extension: boolean }
  readiness: {
    browserCount: number
    healthy: boolean
    helpUi: 'unavailable'
    maintenance: { safe: boolean; reason?: string | undefined }
    uiMode: 'toolbar-toggle' | 'unsupported' | 'unknown'
  }
  status: 'opened' | 'unsupported'
}

function browserBridgeIsReady(
  diagnosis: Awaited<ReturnType<typeof diagnoseBrowserBridge>>,
): boolean {
  return Boolean(
    diagnosis.installed &&
    diagnosis.policySafe &&
    diagnosis.protocolSafe &&
    diagnosis.runtimeSafe &&
    diagnosis.connectedBrowserIds.length === 1 &&
    diagnosis.requiredExtensions.vowen === 'enabled' &&
    diagnosis.requiredExtensions.onePassword === 'enabled',
  )
}

export function browserSetupRecoveryInstructions(result: {
  extensionPath: string
  extensionUrl: string
  maintenance: { safe: boolean; reason?: string | undefined }
  failure?: { code: string; summary: string } | undefined
  failureTimestamp?: string | undefined
}): string {
  const lines = [
    `Keel extension: ${result.extensionUrl}`,
    `Load unpacked directory: ${result.extensionPath}`,
    '1. Open the Keel extension link in Google Chrome.',
    '2. Enable Developer mode, then choose Load unpacked.',
    '3. Select the Load unpacked directory above, then reload the extension.',
    '4. Keep Keel and 1Password enabled. Pin Keel to the toolbar if you want quick access.',
    '5. Click the Keel toolbar icon to switch it on or off.',
    '6. The extension has no help or approval UI. Stop and complete any required human step manually in Chrome.',
    '7. Run pnpm run ai:drive:doctor --check to verify readiness.',
  ]
  if (!result.maintenance.safe) {
    lines.push(
      `Browser maintenance is blocked (${result.maintenance.reason ?? 'unknown'}). Review the route and receipt before attempting a repair.`,
    )
  }
  if (result.failure) {
    const recordedAt = result.failureTimestamp
      ? ` at ${result.failureTimestamp}`
      : ''
    lines.push(
      `Previous browser bridge failure${recordedAt}: ${result.failure.code}: ${result.failure.summary}`,
      'Run pnpm run ai:drive:doctor --check before attempting repairs.',
    )
  }
  return lines.join('\n')
}

export async function openBrowserSetup(
  options: BrowserSetupRecoveryOptions = {},
): Promise<BrowserSetupRecoveryResult & { exitCode: number }> {
  const config = { __proto__: null, ...options }
  const platform = config.platform ?? process.platform
  const installation = browserBridgeInstallation()
  const extensionUrl = chromeExtensionsDetailsUrl({
    extensionId: installation.extensionId,
  })
  if (platform !== 'darwin') {
    return {
      extensionPath: installation.extensionPath,
      extensionUrl,
      instructions:
        'Chrome setup recovery is supported on macOS only. Run pnpm run chrome:open-setup on the Mac that owns the signed-in Google Chrome profile.',
      opened: { extension: false },
      readiness: {
        browserCount: 0,
        healthy: false,
        helpUi: 'unavailable',
        maintenance: { safe: false },
        uiMode: 'unsupported',
      },
      status: 'unsupported',
      exitCode: 1,
    }
  }
  if (!chromeIsInstalled()) {
    throw new Error(
      'Chrome setup recovery cannot open Google Chrome. Where: macOS Chrome setup. Saw: Google Chrome is not installed; wanted the signed-in Google Chrome application. Fix: install Google Chrome, then run pnpm run chrome:open-setup.',
    )
  }
  const diagnosis = config.fix
    ? await repairBrowserBridge()
    : await (config.diagnose ?? diagnoseBrowserBridge)()
  const open = config.open ?? openUrlInNewWindow
  const opened = config.noOpen
    ? { extension: false }
    : { extension: open(extensionUrl) }
  const readiness: BrowserSetupRecoveryResult['readiness'] = {
    browserCount: diagnosis.connectedBrowserIds.length,
    healthy: browserBridgeIsReady(diagnosis),
    helpUi: 'unavailable',
    maintenance: diagnosis.maintenance,
    uiMode: diagnosis.uiMode,
  }
  const instructions = browserSetupRecoveryInstructions({
    extensionPath: installation.extensionPath,
    extensionUrl,
    maintenance: diagnosis.maintenance,
    failure:
      'failureRecovery' in diagnosis ? diagnosis.failureRecovery : undefined,
    failureTimestamp: diagnosis.lastFailure?.timestamp,
  })
  return {
    extensionPath: installation.extensionPath,
    extensionUrl,
    instructions,
    opened,
    readiness,
    status: 'opened',
    exitCode: config.verify && !readiness.healthy ? 1 : 0,
  }
}

async function main(): Promise<{
  data: BrowserSetupRecoveryResult
  exitCode: number
}> {
  const args = getScriptArgs()
  const noOpen = args.includes('--no-open')
  const fix = args.includes('--fix')
  const verify = args.includes('--verify')
  const unknown = args.filter(
    arg => !['--no-open', '--fix', '--verify'].includes(arg),
  )
  if (unknown.length > 0) {
    throw new Error(
      `Invalid Chrome setup recovery option. Where: chrome:open-setup. Saw: ${unknown.join(', ')}; wanted --no-open, --fix, or --verify. Fix: run pnpm run chrome:open-setup --help.`,
    )
  }
  const result = await openBrowserSetup({ fix, noOpen, verify })
  getScriptLogger().log(result.instructions)
  return { data: result, exitCode: result.exitCode }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'opens Keel extension settings and prints toolbar-only setup instructions',
  help: 'Usage: pnpm run chrome:open-setup [--no-open] [--fix] [--verify]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
