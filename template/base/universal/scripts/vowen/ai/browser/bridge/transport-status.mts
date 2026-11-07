import { BROWSER_BRIDGE_COMPATIBILITY } from './compatibility.mts'
import { BROWSER_BRIDGE_PROTOCOL_VERSION } from './protocol.mts'
import type { BrowserBridgeResponse } from './protocol.mts'

export function aggregateBrowserBridgeStatus(
  requestId: string,
  sourceFingerprint: string,
  probes: ReadonlyArray<{
    browserIds: readonly string[]
    response: BrowserBridgeResponse
  }>,
): BrowserBridgeResponse {
  const browserIds: string[] = []
  const seen = new Set<string>()
  for (let i = 0, { length } = probes; i < length; i += 1) {
    const probe = probes[i]!
    for (const browserId of probe.browserIds) {
      if (seen.has(browserId)) {
        throw Object.assign(
          new Error(
            'More than one browser bridge endpoint reports the same browser.',
          ),
          { code: 'BROWSER_BRIDGE_AMBIGUOUS_BROWSER' },
        )
      }
      seen.add(browserId)
      browserIds.push(browserId)
    }
  }
  const identity = probes.find(probe => probe.browserIds.length > 0)?.response
  const result =
    identity?.ok && identity.result
      ? { ...identity.result, browserIds }
      : {
          browserIds,
          compatibility: BROWSER_BRIDGE_COMPATIBILITY,
          fingerprint: '',
          protocolVersion: BROWSER_BRIDGE_PROTOCOL_VERSION,
          sourceFingerprint,
        }
  return {
    effect: 'none',
    ok: true,
    requestId,
    result,
  }
}
