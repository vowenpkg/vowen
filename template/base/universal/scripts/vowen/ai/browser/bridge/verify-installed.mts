#!/usr/bin/env node
import { isMainModule } from '../../../process/is-main-module.mts'
import { runMain } from '../../../process/main/run.mts'
import type { ScriptMeta } from '../../../process/main/run.mts'
import { diagnoseBrowserBridge } from './doctor.mts'
import { sendBrowserBridgeRequest } from './transport.mts'

export async function verifyInstalledBrowserBridge(): Promise<{
  browserId: string
  fingerprint: string
  uiMode: 'toolbar-toggle'
  helpUi: 'unavailable'
}> {
  const diagnosis = await diagnoseBrowserBridge()
  if (!diagnosis.installed || !diagnosis.runtimeSafe) {
    throw new Error(
      'Installed browser bridge verification failed. Where: ai:drive:verify. Saw: an unhealthy setup; wanted a safe live bridge. Fix: run `pnpm run ai:drive:setup`, then retry.',
    )
  }
  if (diagnosis.connectedBrowserIds.length !== 1) {
    const connectionFailure =
      diagnosis.connectionFailure ??
      `${diagnosis.connectedBrowserIds.length} connected browser profiles`
    throw new Error(
      `Installed browser bridge connection failed. Where: ai:drive:verify. Saw: ${connectionFailure}; wanted exactly one connected browser profile. Fix: run pnpm run ai:drive:doctor, restore the reported connection, then retry.`,
    )
  }
  if (!diagnosis.protocolSafe || diagnosis.uiMode !== 'toolbar-toggle') {
    throw new Error(
      'Installed browser bridge toolbar mode is unsupported. Where: ai:drive:verify. Saw: no verified toolbar-only UI; wanted one enable/disable toggle. Fix: run `pnpm run ai:drive:setup`, reload the extension, then retry.',
    )
  }
  const expectedFingerprint = diagnosis.fingerprint
  const sourceFingerprint = diagnosis.sourceFingerprint
  if (!expectedFingerprint || !sourceFingerprint) {
    throw new Error(
      'Installed browser bridge attestation failed. Where: ai:drive:verify. Saw: a missing live fingerprint; wanted the current installed build. Fix: run `pnpm run ai:drive:setup`, then retry.',
    )
  }
  const status = await sendBrowserBridgeRequest({
    operation: 'browser.status',
    sourceFingerprint,
  })
  if (
    !status.ok ||
    status.result?.['fingerprint'] !== expectedFingerprint ||
    diagnosis.connectedBrowserIds.length !== 1
  ) {
    throw new Error(
      'Installed browser bridge attestation failed. Where: ai:drive:verify. Saw: a missing or stale live fingerprint; wanted the current installed build. Fix: run `pnpm run ai:drive:setup`, then retry.',
    )
  }
  return {
    browserId: diagnosis.connectedBrowserIds[0]!,
    fingerprint: expectedFingerprint,
    uiMode: 'toolbar-toggle',
    helpUi: 'unavailable',
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'verifies the installed toolbar-only browser bridge',
  help: 'Usage: pnpm run ai:drive:verify',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(
    async () => ({
      __proto__: null,
      data: await verifyInstalledBrowserBridge(),
      exitCode: 0,
    }),
    SCRIPT_META,
  )
}
