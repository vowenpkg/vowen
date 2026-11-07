#!/usr/bin/env node
import { parseArgs } from 'node:util'

import { sendBrowserBridgeRequest } from './transport.mts'
import { verifyBrowserBridgeInstallation } from './installation.mts'
import { selectBrowserBridgeId } from './browser-selection.mts'
import { getScriptArgs } from '../../../process/script-output.mts'
import { isMainModule } from '../../../process/is-main-module.mts'
import { runMain } from '../../../process/main/run.mts'
import type { ScriptMeta } from '../../../process/main/run.mts'

async function installedBrowserBridgeSourceFingerprint(): Promise<string> {
  const installation = await verifyBrowserBridgeInstallation()
  if (!installation.valid || !installation.sourceFingerprint) {
    throw new Error(
      'Browser bridge installation is invalid. Where: browser bridge command. Saw: no verified source fingerprint; wanted a current installed generation. Fix: run `pnpm run ai:drive:setup`, then retry.',
    )
  }
  return installation.sourceFingerprint
}

async function runBrowserStatus(
  sourceFingerprint: string,
): Promise<Record<string, unknown>> {
  const response = await sendBrowserBridgeRequest({
    operation: 'browser.status',
    payload: {},
    sourceFingerprint,
  })
  if (!response.ok) {
    throw new Error(response.error?.message ?? 'bridge status failed')
  }
  const result = response.result ?? {}
  return result
}

async function selectedBrowserId(
  sourceFingerprint: string,
  preferredId?: string | undefined,
): Promise<string> {
  const status = await runBrowserStatus(sourceFingerprint)
  return selectBrowserBridgeId(status['browserIds'], { preferredId })
}

async function runBrowserRecovery(
  sourceFingerprint: string,
  browserId?: string | undefined,
): Promise<Record<string, unknown>> {
  const response = await sendBrowserBridgeRequest({
    operation: 'browser.recover',
    payload: {
      browserId: await selectedBrowserId(sourceFingerprint, browserId),
    },
    sourceFingerprint,
  })
  if (!response.ok) {
    throw new Error(response.error?.message ?? 'bridge recovery failed')
  }
  return response.result ?? {}
}

async function runContextCommand(
  args: string[],
): Promise<Record<string, unknown>> {
  const { browserId, commandArgs } = parseBrowserBridgeArgs(args)
  const action = commandArgs[1]
  if (
    !['read', 'status', 'refresh', 'clear'].includes(action ?? '') ||
    (action === 'refresh'
      ? commandArgs.length !== 3 || !/^\d+$/u.test(commandArgs[2]!)
      : commandArgs.length !== 2)
  ) {
    throw new Error(
      'Invalid context command. Where: chrome:bridge context. Saw: invalid arguments; wanted read, status, clear, or refresh <tab-id>. Fix: run pnpm run chrome:bridge context status.',
    )
  }
  const sourceFingerprint = await installedBrowserBridgeSourceFingerprint()
  const response = await sendBrowserBridgeRequest({
    operation: `npm.context.${action}` as
      | 'npm.context.read'
      | 'npm.context.status'
      | 'npm.context.refresh'
      | 'npm.context.clear',
    payload: {
      browserId: await selectedBrowserId(sourceFingerprint, browserId),
      ...(action === 'refresh' ? { tabId: Number(commandArgs[2]) } : {}),
    },
    sourceFingerprint,
  })
  if (!response.ok) {
    throw new Error(response.error?.message ?? 'Context request failed.')
  }
  return response.result ?? {}
}

export async function main(): Promise<Record<string, unknown>> {
  const { browserId, commandArgs: args } =
    parseBrowserBridgeArgs(getScriptArgs())
  if (args[0] === 'context') {
    return runContextCommand(getScriptArgs())
  }
  if (args.length === 1 && args[0] === 'recover') {
    return await runBrowserRecovery(
      await installedBrowserBridgeSourceFingerprint(),
      browserId,
    )
  }
  if (args.length === 1 && args[0] === 'routes') {
    const sourceFingerprint = await installedBrowserBridgeSourceFingerprint()
    const response = await sendBrowserBridgeRequest({
      operation: 'browser.readiness',
      payload: {
        browserId: await selectedBrowserId(sourceFingerprint, browserId),
      },
      sourceFingerprint,
    })
    if (!response.ok) {
      throw new Error(response.error?.message ?? 'Navigator inspection failed.')
    }
    return response.result ?? {}
  }
  if (args.length !== 1 || args[0] !== 'status') {
    throw new Error(
      `Browser bridge command is invalid. Where: chrome:bridge. Saw: ${args.join(' ') || 'no command'}; wanted status, routes, or recover. Fix: run \`pnpm run chrome:bridge recover\`.`,
    )
  }
  return await runBrowserStatus(await installedBrowserBridgeSourceFingerprint())
}

function parseBrowserBridgeArgs(args: string[]) {
  const parsed = parseArgs({
    args,
    options: { 'browser-id': { type: 'string' } },
    allowPositionals: true,
    strict: false,
  })
  const browserId = parsed.values['browser-id']
  if (typeof browserId === 'boolean' || browserId === '') {
    throw new Error('The --browser-id option needs a connected browser ID.')
  }
  return {
    __proto__: null,
    browserId: typeof browserId === 'string' ? browserId : undefined,
    commandArgs: parsed.positionals,
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'inspects and controls named Keel browser bridge sessions',
  help: 'Usage: pnpm run chrome:bridge <status|routes|recover|context read|context status|context clear|context refresh <tab-id>>',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(async () => {
    const result = await main()
    return {
      __proto__: null,
      exitCode: result['cleanup'] === 'pending' ? 1 : 0,
      data: result,
    }
  }, SCRIPT_META)
}
