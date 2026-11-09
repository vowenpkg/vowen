import { isPlainObject } from '../../../../objects/plain-object.mts'
import { browserBridgeCompatibilityIsSupported } from '../compatibility.mts'
import {
  BROWSER_BRIDGE_MAX_FRAME_BYTES,
  BROWSER_BRIDGE_PROTOCOL_VERSION,
} from '../protocol.mts'
import type { BrowserBridgeResponse } from '../protocol.mts'
import type { PendingBrowserBridgeRequest } from './types.mts'

export function encodeBrowserNativeMessage(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value))
  if (body.length > BROWSER_BRIDGE_MAX_FRAME_BYTES) {
    throw new Error('native browser message exceeds the size limit')
  }
  const header = Buffer.alloc(4)
  header.writeUInt32LE(body.length)
  return Buffer.concat([header, body])
}

export function encodeBrowserKeepaliveAck(nonce: string): Buffer {
  return encodeBrowserNativeMessage({ kind: 'browser.keepalive.ack', nonce })
}

export function invalidBrowserBridgeRequestId(line: string): string {
  try {
    const value: unknown = JSON.parse(line)
    if (!isPlainObject(value)) {
      return 'invalid'
    }
    const requestId = value['requestId']
    return typeof requestId === 'string' &&
      requestId.length >= 8 &&
      requestId.length <= 128
      ? requestId
      : 'invalid'
  } catch {
    return 'invalid'
  }
}

export function parseBrowserReady(
  value: unknown,
):
  | { browserId: string; fingerprint: string; workerSourceFingerprint: string }
  | undefined {
  if (!isPlainObject(value)) {
    return undefined
  }
  const keys = Object.keys(value).toSorted().join(',')
  if (
    keys !==
      'browserId,compatibility,fingerprint,kind,protocolVersion,workerSourceFingerprint' ||
    !browserBridgeCompatibilityIsSupported(value['compatibility']) ||
    value['kind'] !== 'browser.ready' ||
    value['protocolVersion'] !== BROWSER_BRIDGE_PROTOCOL_VERSION ||
    typeof value['browserId'] !== 'string' ||
    value['browserId'].length === 0 ||
    value['browserId'].length > 128 ||
    typeof value['fingerprint'] !== 'string' ||
    !/^[a-f\d]{64}$/u.test(value['fingerprint']) ||
    typeof value['workerSourceFingerprint'] !== 'string' ||
    !/^[a-f\d]{64}$/u.test(value['workerSourceFingerprint'])
  ) {
    return undefined
  }
  return {
    browserId: value['browserId'],
    fingerprint: value['fingerprint'],
    workerSourceFingerprint: value['workerSourceFingerprint'],
  }
}

export function isBrowserBridgeKeepalive(
  value: unknown,
): value is { kind: 'browser.keepalive'; nonce: string } {
  return (
    isPlainObject(value) &&
    Object.keys(value).toSorted().join(',') === 'kind,nonce' &&
    value['kind'] === 'browser.keepalive' &&
    typeof value['nonce'] === 'string' &&
    value['nonce'].length >= 1 &&
    value['nonce'].length <= 128
  )
}

export function isBrowserBridgeKeepaliveAck(
  value: unknown,
): value is { kind: 'browser.keepalive.ack'; nonce: string } {
  return (
    isPlainObject(value) &&
    Object.keys(value).toSorted().join(',') === 'kind,nonce' &&
    value['kind'] === 'browser.keepalive.ack' &&
    typeof value['nonce'] === 'string' &&
    value['nonce'].length >= 1 &&
    value['nonce'].length <= 128
  )
}

export function reportBrowserWorkerMismatch(
  ready: ReturnType<typeof parseBrowserReady>,
  expectedWorkerSourceFingerprint: string | undefined,
  notify: (() => Promise<void>) | undefined,
): void {
  if (
    ready &&
    expectedWorkerSourceFingerprint !== undefined &&
    ready.workerSourceFingerprint !== expectedWorkerSourceFingerprint
  ) {
    void notify?.().catch(() => {})
  }
}

export function browserBridgeReadyMatches(
  value: unknown,
  options: {
    expectedFingerprint?: string | undefined
    expectedWorkerSourceFingerprint?: string | undefined
  } = {},
): boolean {
  const { expectedFingerprint, expectedWorkerSourceFingerprint } = options
  const ready = parseBrowserReady(value)
  return Boolean(
    ready &&
    (expectedFingerprint === undefined ||
      ready.fingerprint === expectedFingerprint) &&
    (expectedWorkerSourceFingerprint === undefined ||
      ready.workerSourceFingerprint === expectedWorkerSourceFingerprint),
  )
}

export function parseBrowserResponse(
  value: unknown,
): BrowserBridgeResponse | undefined {
  if (!isPlainObject(value)) {
    return undefined
  }
  const ok = value['ok'] === true
  const expectedKeys = ok
    ? ['effect', 'ok', 'requestId', 'result', 'sessionRevision']
    : ['effect', 'error', 'ok', 'requestId', 'sessionRevision']
  const actualKeys = Object.keys(value).toSorted()
  if (
    actualKeys.some(key => !expectedKeys.includes(key)) ||
    typeof value['requestId'] !== 'string' ||
    typeof value['ok'] !== 'boolean' ||
    !['none', 'committed', 'unknown'].includes(value['effect'] as string)
  ) {
    return undefined
  }
  return value as unknown as BrowserBridgeResponse
}

export function browserResponseHasValidRevision(
  response: BrowserBridgeResponse,
  pending: PendingBrowserBridgeRequest,
): boolean {
  if (!response.ok) {
    return true
  }
  if (
    [
      'browser.readiness',
      'browser.recover',
      'browser.status',
      'npm.context.clear',
      'npm.context.read',
      'npm.context.refresh',
      'npm.context.status',
    ].includes(pending.operation)
  ) {
    return response.sessionRevision === undefined
  }
  if (pending.operation === 'session.start') {
    return response.sessionRevision === 0
  }
  const current = pending.sessionRevision
  if (current === undefined) {
    return false
  }
  const mutates =
    pending.operation === 'session.help' ||
    pending.operation === 'session.resume' ||
    pending.operation === 'session.cleanup' ||
    (pending.operation === 'session.action' && response.effect === 'committed')
  return response.sessionRevision === current + (mutates ? 1 : 0)
}
