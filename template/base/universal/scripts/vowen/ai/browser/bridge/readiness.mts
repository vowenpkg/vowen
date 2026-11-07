import { verifyBrowserBridgeInstallation } from './installation.mts'
import { sendBrowserBridgeRequest } from './transport.mts'
import { BROWSER_BRIDGE_PROTOCOL_VERSION } from './protocol.mts'
import { selectBrowserBridgeId } from './browser-selection.mts'

const BROWSER_BRIDGE_STALE_INSTALLATION_ERROR =
  'Browser bridge installation is stale or invalid. Fix: run `pnpm run ai:drive:setup`, reload the extension, then retry.'

async function currentBrowserBridgeInstallation(): Promise<{
  fingerprint: string
  sourceFingerprint: string
}> {
  const installation = await verifyBrowserBridgeInstallation().catch(
    () => undefined,
  )
  if (
    !installation?.valid ||
    typeof installation.fingerprint !== 'string' ||
    typeof installation.sourceFingerprint !== 'string'
  ) {
    throw new Error(BROWSER_BRIDGE_STALE_INSTALLATION_ERROR)
  }
  return {
    fingerprint: installation.fingerprint,
    sourceFingerprint: installation.sourceFingerprint,
  }
}

function assertLiveBrowserBridgeFingerprint(
  liveFingerprint: unknown,
  fingerprint: string,
): void {
  if (liveFingerprint !== fingerprint) {
    throw new Error(BROWSER_BRIDGE_STALE_INSTALLATION_ERROR)
  }
}

export async function connectBrowserBridge(
  options: {
    allowSoleFallback?: boolean | undefined
    browserId?: string | undefined
  } = {},
): Promise<{
  browserId: string
  fingerprint: string
  sourceFingerprint: string
}> {
  const { fingerprint, sourceFingerprint } =
    await currentBrowserBridgeInstallation()
  const response = await sendBrowserBridgeRequest({
    operation: 'browser.status',
    sourceFingerprint,
  })
  const ids = response.result?.['browserIds']
  if (
    !response.ok ||
    response.result?.['protocolVersion'] !== BROWSER_BRIDGE_PROTOCOL_VERSION ||
    !Array.isArray(ids) ||
    ids.some(id => typeof id !== 'string')
  ) {
    throw new Error('browser bridge returned an invalid status response')
  }
  assertLiveBrowserBridgeFingerprint(
    response.result?.['fingerprint'],
    fingerprint,
  )
  const browserId = selectBrowserBridgeId(ids, {
    allowSoleFallback: options.allowSoleFallback,
    preferredId: options.browserId,
  })
  const readinessResponse = await sendBrowserBridgeRequest({
    operation: 'browser.readiness',
    payload: { browserId },
    sourceFingerprint,
  })
  const readiness = readinessResponse.result?.['readiness']
  if (
    !readinessResponse.ok ||
    typeof readiness !== 'object' ||
    readiness === null
  ) {
    throw new Error(
      'Browser readiness check failed. Where: connected Chromium profile. Saw: an invalid extension response; wanted current Keel and 1Password extension state. Fix: run `pnpm run ai:drive:doctor`, then repair the reported extension state.',
    )
  }
  const states = readiness as Record<string, unknown>
  if (states['keel'] !== 'enabled' || states['onePassword'] !== 'enabled') {
    throw new Error(
      `Browser profile is not ready. Where: connected Chromium profile. Saw: Keel ${String(states['keel'])}, 1Password ${String(states['onePassword'])}; wanted both extensions enabled. Fix: run \`pnpm run ai:drive:doctor\`, enable the reported extension, then retry.`,
    )
  }
  return { browserId, fingerprint, sourceFingerprint }
}
