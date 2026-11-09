import { isPlainObject } from '../../../../objects/plain-object.mts'

export const BROWSER_MAINTENANCE_NATIVE_HOST =
  'dev.vowen.vowen.browser_maintenance'
export const BROWSER_MAINTENANCE_PROTOCOL_VERSION = 1
export const BROWSER_MAINTENANCE_MAX_FRAME_BYTES = 16 * 1024
export const BROWSER_MAINTENANCE_TIMEOUT_MS = 5000
export const BROWSER_MAINTENANCE_MAX_TTL_MS = 5 * 60_000

export type BrowserMaintenanceOperation =
  | 'inspect'
  | 'acquire'
  | 'renew'
  | 'release'
  | 'commit'
  | 'reload'
  | 'recover'

export interface BrowserMaintenanceRequest {
  version: 1
  requestId: string
  operation: BrowserMaintenanceOperation
  ownerNonce?: string | undefined
  leaseId?: string | undefined
  targetFingerprint?: string | undefined
  verifiedFingerprint?: string | undefined
  ttlMs?: number | undefined
  workerGeneration?: string | undefined
}

export interface BrowserMaintenanceResponse {
  version: 1
  requestId: string
  ok: boolean
  browserId: string
  workerGeneration: string
  fingerprint: string
  safe: boolean
  reason?: string | undefined
  leaseId?: string | undefined
  committed?: boolean | undefined
}

export interface BrowserMaintenanceReady {
  kind: 'browser.maintenance.ready'
  version: 1
  browserId: string
  workerGeneration: string
  fingerprint: string
}

export interface BrowserMaintenancePing {
  kind: 'browser.maintenance.ping'
  nonce: string
}

export function parseBrowserMaintenanceAck(
  value: unknown,
): { kind: 'browser.maintenance.ack'; nonce: string } | undefined {
  if (
    !isPlainObject(value) ||
    Object.keys(value).toSorted().join(',') !== 'kind,nonce' ||
    value['kind'] !== 'browser.maintenance.ack' ||
    !boundedString(value['nonce'], 128)
  ) {
    return undefined
  }
  return value as { kind: 'browser.maintenance.ack'; nonce: string }
}

export function parseBrowserMaintenancePing(
  value: unknown,
): BrowserMaintenancePing | undefined {
  if (
    !isPlainObject(value) ||
    Object.keys(value).toSorted().join(',') !== 'kind,nonce' ||
    value['kind'] !== 'browser.maintenance.ping' ||
    !boundedString(value['nonce'], 128)
  ) {
    return undefined
  }
  return value as unknown as BrowserMaintenancePing
}

function boundedString(value: unknown, maximum: number): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= maximum
  )
}

function validOptionalRequestFields(value: Record<string, unknown>): boolean {
  for (const key of ['ownerNonce', 'leaseId', 'workerGeneration'] as const) {
    if (value[key] !== undefined && !boundedString(value[key], 128)) {
      return false
    }
  }
  for (const key of ['targetFingerprint', 'verifiedFingerprint'] as const) {
    if (
      value[key] !== undefined &&
      !/^[a-f\d]{64}$/u.test(String(value[key]))
    ) {
      return false
    }
  }
  return (
    value['ttlMs'] === undefined ||
    (Number.isSafeInteger(value['ttlMs']) &&
      Number(value['ttlMs']) >= 1 &&
      Number(value['ttlMs']) <= BROWSER_MAINTENANCE_MAX_TTL_MS)
  )
}

export function parseBrowserMaintenanceRequest(
  value: unknown,
): BrowserMaintenanceRequest | undefined {
  if (!isPlainObject(value)) {
    return undefined
  }
  const allowed = new Set([
    'leaseId',
    'operation',
    'ownerNonce',
    'requestId',
    'targetFingerprint',
    'ttlMs',
    'verifiedFingerprint',
    'version',
    'workerGeneration',
  ])
  if (Object.keys(value).some(key => !allowed.has(key))) {
    return undefined
  }
  if (
    value['version'] !== 1 ||
    !boundedString(value['requestId'], 128) ||
    !/^[a-f\d-]{8,128}$/iu.test(value['requestId']) ||
    ![
      'inspect',
      'acquire',
      'renew',
      'release',
      'commit',
      'reload',
      'recover',
    ].includes(String(value['operation']))
  ) {
    return undefined
  }
  if (!validOptionalRequestFields(value)) {
    return undefined
  }
  return value as unknown as BrowserMaintenanceRequest
}

export function parseBrowserMaintenanceReady(
  value: unknown,
): BrowserMaintenanceReady | undefined {
  if (
    !isPlainObject(value) ||
    Object.keys(value).toSorted().join(',') !==
      'browserId,fingerprint,kind,version,workerGeneration'
  ) {
    return undefined
  }
  if (
    value['kind'] !== 'browser.maintenance.ready' ||
    value['version'] !== 1 ||
    !boundedString(value['browserId'], 128) ||
    !boundedString(value['workerGeneration'], 128) ||
    !/^[a-f\d]{64}$/u.test(String(value['fingerprint']))
  ) {
    return undefined
  }
  return value as unknown as BrowserMaintenanceReady
}

export function parseBrowserMaintenanceResponse(
  value: unknown,
): BrowserMaintenanceResponse | undefined {
  if (!isPlainObject(value)) {
    return undefined
  }
  const allowed = new Set([
    'browserId',
    'committed',
    'fingerprint',
    'leaseId',
    'ok',
    'reason',
    'requestId',
    'safe',
    'version',
    'workerGeneration',
  ])
  if (Object.keys(value).some(key => !allowed.has(key))) {
    return undefined
  }
  if (
    value['version'] !== 1 ||
    !boundedString(value['requestId'], 128) ||
    typeof value['ok'] !== 'boolean' ||
    !boundedString(value['browserId'], 128) ||
    !boundedString(value['workerGeneration'], 128) ||
    !/^[a-f\d]{64}$/u.test(String(value['fingerprint'])) ||
    typeof value['safe'] !== 'boolean'
  ) {
    return undefined
  }
  for (const key of ['reason', 'leaseId'] as const) {
    if (value[key] !== undefined && !boundedString(value[key], 512)) {
      return undefined
    }
  }
  if (
    value['committed'] !== undefined &&
    typeof value['committed'] !== 'boolean'
  ) {
    return undefined
  }
  return value as unknown as BrowserMaintenanceResponse
}
