import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { selectBrowserBridgeId } from '../../ai/browser/bridge/browser-selection.mts'
import { BROWSER_BRIDGE_PROTOCOL_VERSION } from '../../ai/browser/bridge/protocol.mts'
import { sendBrowserBridgeRequest } from '../../ai/browser/bridge/transport.mts'
import type { BrowserBridgeResponse } from '../../ai/browser/bridge/protocol.mts'
import { BROWSER_BRIDGE_EXTENSION_ID } from '../../ai/browser/bridge/policy.mts'
import { verifyBrowserBridgeInstallation } from '../../ai/browser/bridge/installation.mts'

export const CHROME_EXTENSIONS_PAGE = 'chrome://extensions/'

export function chromeExtensionsDetailsUrl(
  options: { extensionId?: string | undefined } = {},
): string {
  const extensionId = options.extensionId ?? BROWSER_BRIDGE_EXTENSION_ID
  return `${CHROME_EXTENSIONS_PAGE}?id=${encodeURIComponent(extensionId)}`
}

export interface ChromeBrowserBridgeTarget {
  browserId: string
  windowId: number
  tabId: number
  url: string
}

export interface ChromeBrowserBridgeTargetDependencies {
  installation: () => Promise<{
    valid: boolean
    fingerprint?: string | undefined
    sourceFingerprint?: string | undefined
  }>
  request: (request: {
    operation: 'browser.status' | 'browser.readiness'
    payload?: Record<string, unknown> | undefined
    sourceFingerprint: string
  }) => Promise<BrowserBridgeResponse>
  preferredBrowserId?: string | undefined
}

export function isChromeBrowserBridgeTarget(
  value: unknown,
): value is ChromeBrowserBridgeTarget {
  return (
    isPlainObject(value) &&
    typeof value['browserId'] === 'string' &&
    value['browserId'].length > 0 &&
    value['browserId'].length <= 128 &&
    positiveSafeInteger(value['windowId']) &&
    positiveSafeInteger(value['tabId']) &&
    value['url'] === chromeExtensionsDetailsUrl()
  )
}

export async function resolveChromeBrowserBridgeTarget(
  preferredBrowserId?: string | undefined,
  dependencies: ChromeBrowserBridgeTargetDependencies = {
    installation: verifyBrowserBridgeInstallation,
    request: sendBrowserBridgeRequest,
  },
): Promise<ChromeBrowserBridgeTarget | undefined> {
  const status = await resolveChromeBrowserStatus(dependencies)
  if (!status) {
    return undefined
  }
  let browserId: string
  try {
    browserId = selectBrowserBridgeId(status.browserIds, {
      preferredId: preferredBrowserId ?? dependencies.preferredBrowserId,
    })
  } catch {
    return undefined
  }
  const response = await dependencies
    .request({
      operation: 'browser.readiness',
      payload: { browserId },
      sourceFingerprint: status.sourceFingerprint,
    })
    .catch(() => undefined)
  const readiness = response?.result?.['readiness']
  if (!response?.ok || !isPlainObject(readiness)) {
    return undefined
  }
  const target = readiness['maintenanceTarget']
  if (!isChromeBrowserBridgeTarget(target) || target.browserId !== browserId) {
    return undefined
  }
  return {
    ...target,
  }
}

async function resolveChromeBrowserStatus(
  dependencies: ChromeBrowserBridgeTargetDependencies,
): Promise<{ browserIds: unknown; sourceFingerprint: string } | undefined> {
  const installation = await dependencies.installation().catch(() => undefined)
  if (
    !installation?.valid ||
    !isFingerprint(installation.fingerprint) ||
    !isFingerprint(installation.sourceFingerprint)
  ) {
    return undefined
  }
  const status = await dependencies
    .request({
      operation: 'browser.status',
      sourceFingerprint: installation.sourceFingerprint,
    })
    .catch(() => undefined)
  if (
    !status?.ok ||
    status.result?.['protocolVersion'] !== BROWSER_BRIDGE_PROTOCOL_VERSION ||
    status.result['fingerprint'] !== installation.fingerprint
  ) {
    return undefined
  }
  return {
    browserIds: status.result['browserIds'],
    sourceFingerprint: installation.sourceFingerprint,
  }
}

function isFingerprint(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{64}$/u.test(value)
}

function positiveSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0
}
