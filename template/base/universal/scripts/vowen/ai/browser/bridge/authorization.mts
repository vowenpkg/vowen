import crypto from 'node:crypto'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import {
  BROWSER_BRIDGE_AUTHORIZATION_TIMEOUT_MS,
  browserActionNeedsConfirmation,
  browserAuthCommandAllowsAction,
} from './protocol.mts'
import type { BrowserAuthCommand, BrowserBridgeAction } from './protocol.mts'
import type { BrowserBridgeRequest } from './protocol.mts'
import { BROWSER_BRIDGE_EXTENSION_ID } from './policy.mts'
import { browserBridgeInstallation } from './installation.mts'

const APPROVED_FRAME = 'SOCKET-BROWSER-GRANT-APPROVED/1'
const GRANT_HEADER = 'SOCKET-BROWSER-GRANT/1'

export interface BrowserCredentialGrant {
  action: string
  digest: string
  origin: string
  resource: string
  revision: number
  session: string
}

function canonicalBrowserGrantValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalBrowserGrantValue)
  }
  if (isPlainObject(value)) {
    const output: Record<string, unknown> = { __proto__: null }
    const keys = Object.keys(value).toSorted()
    for (let index = 0, { length } = keys; index < length; index += 1) {
      const key = keys[index]!
      output[key] = canonicalBrowserGrantValue(value[key])
    }
    return output
  }
  return value
}

function browserCredentialResource(
  action: string,
  input: Record<string, unknown>,
): string {
  if (action.startsWith('apple.')) {
    return String(
      input['bundleIdentifier'] ??
        input['profileName'] ??
        input['teamId'] ??
        'Apple Developer account',
    )
  }
  if (action.startsWith('github.ghcr.')) {
    return String(input['packageName'])
  }
  if (action === 'github.device-authorize') {
    if (input['application'] === 'copilot') {
      return 'GitHub Copilot device authorization'
    }
    return input['org']
      ? `GitHub organization ${String(input['org'])}`
      : 'GitHub device authorization'
  }
  if (action.startsWith('github.')) {
    return 'GitHub account authorization'
  }
  if (action === 'npm.org.invite') {
    return `${String(input['org'])}/${String(input['team'])}: ${String(input['entity'])}`
  }
  return 'npm CLI authorization'
}

export function browserCredentialGrant(
  request: BrowserBridgeRequest,
  options: { extensionId?: string | undefined } = {},
): BrowserCredentialGrant | undefined {
  if (request.operation !== 'session.action') {
    return undefined
  }
  const action = request.payload['action'] as string
  const input = request.payload['input'] as Record<string, unknown>
  const authCommand = request.payload['authCommand']
  if (
    typeof authCommand === 'string' &&
    browserAuthCommandAllowsAction(
      authCommand as BrowserAuthCommand,
      action as BrowserBridgeAction,
    )
  ) {
    return undefined
  }
  if (!browserActionNeedsConfirmation(action as BrowserBridgeAction, input)) {
    return undefined
  }
  const origin = `chrome-extension://${options.extensionId ?? BROWSER_BRIDGE_EXTENSION_ID}/`
  const canonical = JSON.stringify(
    canonicalBrowserGrantValue({
      action,
      confirmationId: request.payload['confirmationId'],
      input,
      operation: request.operation,
      origin,
      protocol: GRANT_HEADER,
      requestId: request.requestId,
      session: request.sessionId,
      revision: request.sessionRevision,
    }),
  )
  return {
    action,
    digest: crypto.createHash('sha256').update(canonical).digest('hex'),
    origin,
    resource: browserCredentialResource(action, input),
    revision: request.sessionRevision!,
    session: request.sessionId!,
  }
}

export function encodeBrowserCredentialGrant(
  grant: BrowserCredentialGrant,
): string {
  return [
    GRANT_HEADER,
    grant.digest,
    grant.action,
    grant.resource,
    grant.session,
    String(grant.revision),
    grant.origin,
    '',
  ].join('\n')
}

export async function authorizeBrowserCredentialGrant(
  grant: BrowserCredentialGrant,
  options: { executable?: string | undefined } = {},
): Promise<void> {
  const child = spawn(
    options.executable ?? browserBridgeInstallation().authorizer,
    [],
    {
      env: {},
      stdio: 'pipe',
      stdioString: true,
      throws: false,
      timeout: BROWSER_BRIDGE_AUTHORIZATION_TIMEOUT_MS,
    },
  )
  child.process.stdin?.end(encodeBrowserCredentialGrant(grant))
  const result = await child
  if (result.code !== 0 || result.stdout.trim() !== APPROVED_FRAME) {
    throw new Error(
      `Browser credential authorization failed. Where: Touch ID authorizer. Saw: exit ${result.code}; wanted one fresh biometric approval. Fix: keep Chrome and the terminal in the foreground, then retry the package script.`,
    )
  }
}
