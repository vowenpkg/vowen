import { BROWSER_BRIDGE_PROTOCOL_VERSION } from './protocol.mts'

export interface BrowserBridgeCompatibility {
  capabilities: readonly string[]
  protocolVersion: number
  securityVersion: number
}

export const BROWSER_BRIDGE_COMPATIBILITY: BrowserBridgeCompatibility =
  Object.freeze({
    capabilities: Object.freeze([
      'panel',
      'mutation-receipts',
      'npm-context-session',
      'worker-source-attestation',
    ]),
    protocolVersion: BROWSER_BRIDGE_PROTOCOL_VERSION,
    securityVersion: 2,
  })

export function browserBridgeCompatibilityIsSupported(
  value: unknown,
): value is BrowserBridgeCompatibility {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const record = value as Record<string, unknown>
  const capabilities = record['capabilities']
  return (
    Object.keys(record).toSorted().join(',') ===
      'capabilities,protocolVersion,securityVersion' &&
    record['protocolVersion'] ===
      BROWSER_BRIDGE_COMPATIBILITY.protocolVersion &&
    Number.isSafeInteger(record['securityVersion']) &&
    (record['securityVersion'] as number) >=
      BROWSER_BRIDGE_COMPATIBILITY.securityVersion &&
    Array.isArray(capabilities) &&
    capabilities.length <= 32 &&
    capabilities.every(
      capability =>
        typeof capability === 'string' &&
        /^[a-z][a-z-]{0,63}$/u.test(capability),
    ) &&
    BROWSER_BRIDGE_COMPATIBILITY.capabilities.every(capability =>
      capabilities.includes(capability),
    )
  )
}
