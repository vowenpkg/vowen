import path from 'node:path'

import type { EndpointIdentity, EndpointRecoveryRecord } from './recovery.mts'

function isEndpointRecoveryIdentity(value: unknown): value is EndpointIdentity {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const record = value as Record<string, unknown>
  return (
    Number.isSafeInteger(record['dev']) &&
    Number(record['dev']) >= 0 &&
    Number.isSafeInteger(record['ino']) &&
    Number(record['ino']) >= 0
  )
}

export function isValidBrowserBridgeEndpointRecoveryRecord(
  value: unknown,
  endpoint: string,
): value is EndpointRecoveryRecord {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const record = value as Record<string, unknown>
  return (
    record['version'] === 1 &&
    record['endpoint'] === path.basename(endpoint) &&
    isEndpointRecoveryIdentity(record['listenerIdentity']) &&
    validBrowserBridgeRecoveryQuarantine(record) &&
    validBrowserBridgeRecoveryReplacement(record) &&
    validBrowserBridgeRecoveryIdentities(record)
  )
}

function validBrowserBridgeRecoveryQuarantine(
  record: Record<string, unknown>,
): boolean {
  const quarantine = record['quarantine']
  if (quarantine === undefined) {
    return true
  }
  if (typeof quarantine !== 'string') {
    return false
  }
  // Quarantine names are random tokens and never contain path components.
  return (
    /^q-[a-f\d]{16}$/u.test(quarantine) &&
    isEndpointRecoveryIdentity(record['quarantineIdentity'])
  )
}

function validBrowserBridgeRecoveryReplacement(
  record: Record<string, unknown>,
): boolean {
  const replacement = record['replacement']
  if (replacement === undefined) {
    return true
  }
  if (typeof replacement !== 'object' || replacement === null) {
    return false
  }
  if (!isEndpointRecoveryIdentity(record['quarantineIdentity'])) {
    return false
  }
  const replacementRecord = replacement as Record<string, unknown>
  const kind = replacementRecord['kind']
  if (!['link', 'symlink', 'directory'].includes(kind as string)) {
    return false
  }
  if (kind === 'symlink' && typeof replacementRecord['target'] !== 'string') {
    return false
  }
  if (kind !== 'symlink' && replacementRecord['target'] !== undefined) {
    return false
  }
  return record['quarantine'] !== undefined || kind === 'directory'
}

function validBrowserBridgeRecoveryIdentities(
  record: Record<string, unknown>,
): boolean {
  const sentinelIdentity = record['sentinelIdentity']
  const restoredIdentity = record['restoredIdentity']
  return (
    (sentinelIdentity === undefined ||
      isEndpointRecoveryIdentity(sentinelIdentity)) &&
    (restoredIdentity === undefined ||
      isEndpointRecoveryIdentity(restoredIdentity))
  )
}
