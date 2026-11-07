import {
  BROWSER_AUTH_COMMANDS,
  BROWSER_BRIDGE_ACTIONS,
  BROWSER_BRIDGE_CONFIRMATION_ACTIONS,
  BROWSER_BRIDGE_MAX_FRAME_BYTES,
  BROWSER_BRIDGE_OPERATIONS,
  BROWSER_BRIDGE_PROTOCOL_VERSION,
  browserActionNeedsConfirmation,
  mcpBrowserAuthOriginAllowed,
} from './protocol/contract.mts'
import type {
  BrowserAuthCommand,
  BrowserBridgeAction,
  BrowserBridgeEffect,
  BrowserBridgeOperation,
  BrowserBridgeRequest,
  BrowserBridgeResponse,
} from './protocol/contract.mts'
import { isValidBrowserActionInput } from './protocol/action/schema.mts'
import {
  hasBrowserProtocolKeys,
  isBrowserProtocolObject,
  isBrowserProtocolString,
} from './protocol/util.mts'

export {
  BROWSER_BRIDGE_PROTOCOL_VERSION,
  BROWSER_BRIDGE_MAX_FRAME_BYTES,
  BROWSER_BRIDGE_AUTHORIZATION_TIMEOUT_MS,
  BROWSER_BRIDGE_ACTION_TIMEOUT_MS,
  BROWSER_BRIDGE_CONFIRMATION_GRANT_TIMEOUT_MS,
  BROWSER_AUTH_COMMANDS,
  GITHUB_DEVICE_APPLICATIONS,
  MCP_BROWSER_AUTH_ORIGINS,
  mcpBrowserAuthOriginAllowed,
  BROWSER_AUTH_ACTION_POLICIES,
  browserAuthActionAllowed,
  browserAuthCommandAllowsAction,
  BROWSER_BRIDGE_OPERATIONS,
  BROWSER_BRIDGE_ACTIONS,
  BROWSER_BRIDGE_CONFIRMATION_ACTIONS,
  browserActionNeedsConfirmation,
} from './protocol/contract.mts'
export type {
  BrowserAuthCommand,
  GithubDeviceApplication,
  BrowserAuthActionPolicy,
  BrowserBridgeOperation,
  BrowserBridgeEffect,
  BrowserHelpOutcome,
  BrowserBridgeRequest,
  BrowserBridgeResponse,
  BrowserBridgeAction,
} from './protocol/contract.mts'

function isValidStartPayload(payload: Record<string, unknown>): boolean {
  return (
    (hasBrowserProtocolKeys(payload, ['browserId', 'targetUrl', 'taskName']) ||
      (hasBrowserProtocolKeys(payload, [
        'authCommand',
        'browserId',
        'targetUrl',
        'taskName',
      ]) &&
        BROWSER_AUTH_COMMANDS.includes(
          payload['authCommand'] as BrowserAuthCommand,
        ))) &&
    isBrowserProtocolString(payload['browserId'], { maximum: 128 }) &&
    isBrowserProtocolString(payload['targetUrl'], { maximum: 2048 }) &&
    isBrowserProtocolString(payload['taskName'], { maximum: 80 })
  )
}
function isValidHelpPayload(payload: Record<string, unknown>): boolean {
  const plainHelp = hasBrowserProtocolKeys(payload, [
    'browserId',
    'deadline',
    'reason',
  ])
  const confirmationHelp = hasBrowserProtocolKeys(payload, [
    'browserId',
    'confirmationAction',
    'confirmationInput',
    'deadline',
    'reason',
  ])
  const confirmationAction = payload[
    'confirmationAction'
  ] as BrowserBridgeAction
  return (
    (plainHelp || confirmationHelp) &&
    isBrowserProtocolString(payload['browserId'], { maximum: 128 }) &&
    typeof payload['deadline'] === 'number' &&
    Number.isSafeInteger(payload['deadline']) &&
    isBrowserProtocolString(payload['reason'], { maximum: 240 }) &&
    (plainHelp ||
      (BROWSER_BRIDGE_CONFIRMATION_ACTIONS.includes(
        confirmationAction as (typeof BROWSER_BRIDGE_CONFIRMATION_ACTIONS)[number],
      ) &&
        isBrowserProtocolObject(payload['confirmationInput']) &&
        isValidBrowserActionInput(
          confirmationAction,
          payload['confirmationInput'],
        )))
  )
}
function isValidActionPayload(payload: Record<string, unknown>): boolean {
  const action = payload['action'] as BrowserBridgeAction
  const input = payload['input']
  if (!isBrowserProtocolObject(input)) {
    return false
  }
  const requiresConfirmation = browserActionNeedsConfirmation(action, input)
  const requiredKeys = requiresConfirmation
    ? ['action', 'browserId', 'confirmationId', 'input']
    : ['action', 'browserId', 'input']
  const authKeys = ['action', 'authCommand', 'browserId', 'input']
  const hasAuthCommand = BROWSER_AUTH_COMMANDS.includes(
    payload['authCommand'] as BrowserAuthCommand,
  )
  if (
    !(
      hasBrowserProtocolKeys(payload, requiredKeys) ||
      (hasAuthCommand && hasBrowserProtocolKeys(payload, authKeys))
    ) ||
    !isBrowserProtocolString(payload['browserId'], { maximum: 128 }) ||
    !BROWSER_BRIDGE_ACTIONS.includes(action) ||
    (requiresConfirmation &&
      !hasAuthCommand &&
      !isBrowserProtocolString(payload['confirmationId'], { maximum: 128 }))
  ) {
    return false
  }
  return isValidBrowserActionInput(action, input)
}
function isValidOtpOperationPayload(
  operation: BrowserBridgeOperation,
  payload: Record<string, unknown>,
): boolean {
  if (operation === 'session.otp-inspect') {
    return (
      hasBrowserProtocolKeys(payload, ['browserId', 'provider', 'realm']) &&
      browserOtpProviderRealmAllowed(payload['provider'], payload['realm']) &&
      isBrowserProtocolString(payload['browserId'], { maximum: 128 })
    )
  }
  return (
    operation === 'session.otp-submit' &&
    hasBrowserProtocolKeys(payload, [
      'browserId',
      'otp',
      'provider',
      'realm',
      'subject',
    ]) &&
    browserOtpProviderRealmAllowed(payload['provider'], payload['realm']) &&
    isBrowserProtocolString(payload['browserId'], { maximum: 128 }) &&
    isBrowserProtocolString(payload['subject'], { maximum: 512 }) &&
    typeof payload['otp'] === 'string' &&
    /^\d{6}$/u.test(payload['otp'])
  )
}

function browserOtpProviderRealmAllowed(
  provider: unknown,
  realm: unknown,
): boolean {
  return (
    typeof provider === 'string' &&
    typeof realm === 'string' &&
    ((provider === 'github' && realm === 'https://github.com') ||
      mcpBrowserAuthOriginAllowed(provider, realm))
  )
}

function isValidCleanupPayload(payload: Record<string, unknown>): boolean {
  return (
    hasBrowserProtocolKeys(
      payload,
      payload['preserveTab'] === true
        ? ['browserId', 'preserveTab']
        : ['browserId'],
    ) && isBrowserProtocolString(payload['browserId'], { maximum: 128 })
  )
}

function isValidObservePayload(payload: Record<string, unknown>): boolean {
  return (
    hasBrowserProtocolKeys(
      payload,
      payload['structured'] === true
        ? ['browserId', 'structured']
        : ['browserId'],
    ) && isBrowserProtocolString(payload['browserId'], { maximum: 128 })
  )
}

function isValidContextPayload(
  operation: string,
  payload: Record<string, unknown>,
): boolean {
  const refresh = operation === 'npm.context.refresh'
  return (
    hasBrowserProtocolKeys(
      payload,
      refresh ? ['browserId', 'tabId'] : ['browserId'],
    ) &&
    isBrowserProtocolString(payload['browserId'], { maximum: 128 }) &&
    (!refresh ||
      (Number.isSafeInteger(payload['tabId']) && Number(payload['tabId']) >= 0))
  )
}

function hasValidOperationPayload(value: Record<string, unknown>): boolean {
  const operation = value['operation'] as BrowserBridgeOperation
  const payload = value['payload'] as Record<string, unknown>
  if (operation.startsWith('npm.context.')) {
    return isValidContextPayload(operation, payload)
  }
  if (operation === 'browser.status') {
    return hasBrowserProtocolKeys(payload, [])
  }
  if (operation === 'browser.readiness') {
    return (
      hasBrowserProtocolKeys(payload, ['browserId']) &&
      isBrowserProtocolString(payload['browserId'], { maximum: 128 })
    )
  }
  if (operation === 'browser.recover') {
    return (
      hasBrowserProtocolKeys(payload, ['browserId']) &&
      isBrowserProtocolString(payload['browserId'], { maximum: 128 })
    )
  }
  if (operation === 'session.start') {
    return isValidStartPayload(payload)
  }
  if (operation === 'session.help') {
    return isValidHelpPayload(payload)
  }
  if (operation === 'session.action') {
    return isValidActionPayload(payload)
  }
  if (
    operation === 'session.otp-inspect' ||
    operation === 'session.otp-submit'
  ) {
    return isValidOtpOperationPayload(operation, payload)
  }
  if (operation === 'session.observe') {
    return isValidObservePayload(payload)
  }
  if (operation === 'session.cleanup') {
    return isValidCleanupPayload(payload)
  }
  return (
    hasBrowserProtocolKeys(payload, ['browserId']) &&
    isBrowserProtocolString(payload['browserId'], { maximum: 128 })
  )
}

export function encodeBrowserBridgeFrame(value: unknown): string {
  const text = JSON.stringify(value)
  if (Buffer.byteLength(text) > BROWSER_BRIDGE_MAX_FRAME_BYTES) {
    throw new Error(
      `Browser bridge frame is too large. Where: protocol encoder. Saw: ${Buffer.byteLength(text)} bytes; wanted at most ${BROWSER_BRIDGE_MAX_FRAME_BYTES}. Fix: send a bounded typed operation.`,
    )
  }
  return `${text}\n`
}

function hasValidBrowserBridgeFields(value: Record<string, unknown>): boolean {
  const requestId = value['requestId']
  const sessionRevision = value['sessionRevision']
  const operation = value['operation'] as BrowserBridgeOperation
  const sessionOperation = ![
    'browser.readiness',
    'browser.recover',
    'browser.status',
    'npm.context.read',
    'npm.context.status',
    'npm.context.refresh',
    'npm.context.clear',
    'session.start',
  ].includes(operation)
  const exactEnvelope = hasBrowserProtocolKeys(
    value,
    sessionOperation
      ? [
          'operation',
          'payload',
          'protocolVersion',
          'requestId',
          'sessionId',
          'sessionRevision',
        ]
      : ['operation', 'payload', 'protocolVersion', 'requestId'],
  )
  return (
    exactEnvelope &&
    value['protocolVersion'] === BROWSER_BRIDGE_PROTOCOL_VERSION &&
    typeof requestId === 'string' &&
    requestId.length >= 8 &&
    requestId.length <= 128 &&
    BROWSER_BRIDGE_OPERATIONS.includes(
      value['operation'] as BrowserBridgeOperation,
    ) &&
    isBrowserProtocolObject(value['payload']) &&
    hasValidOperationPayload(value) &&
    (sessionOperation
      ? typeof value['sessionId'] === 'string' &&
        typeof sessionRevision === 'number' &&
        Number.isSafeInteger(sessionRevision) &&
        sessionRevision >= 0
      : value['sessionId'] === undefined && sessionRevision === undefined)
  )
}

export function parseBrowserBridgeRequest(text: string): BrowserBridgeRequest {
  if (Buffer.byteLength(text) > BROWSER_BRIDGE_MAX_FRAME_BYTES) {
    throw new Error('browser bridge frame exceeds the size limit')
  }
  const value: unknown = JSON.parse(text)
  if (!isBrowserProtocolObject(value)) {
    throw new Error('browser bridge request must be an object')
  }
  const allowed = new Set([
    'operation',
    'payload',
    'protocolVersion',
    'requestId',
    'sessionId',
    'sessionRevision',
  ])
  if (Object.keys(value).some(key => !allowed.has(key))) {
    throw new Error('browser bridge request contains unknown fields')
  }
  if (!hasValidBrowserBridgeFields(value)) {
    throw new Error('browser bridge request is invalid or unsupported')
  }
  return value as unknown as BrowserBridgeRequest
}

export function browserBridgeError(
  requestId: string,
  code: string,
  message: string,
  options: { effect?: BrowserBridgeEffect | undefined } = {},
): BrowserBridgeResponse {
  const effect = options.effect ?? 'none'
  return { effect, error: { code, message }, ok: false, requestId }
}
