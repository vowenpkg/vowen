/**
 * @file Resolve account-bound OTP metadata for approved browser authentication.
 */
import { readCredentialOtpBinding } from '../../../auth/otp/bindings.mts'
import type { CredentialOtpBinding } from '../../../auth/otp/bindings.mts'
import {
  discoverCredentialOtpBinding,
  verifyCredentialOtpBinding,
} from '../../../auth/otp/discovery.mts'
import {
  browserAuthActionAllowed,
  mcpBrowserAuthOriginAllowed,
} from './protocol.mts'
import type { BrowserAuthCommand, BrowserBridgeResponse } from './protocol.mts'

export function browserOtpTarget(config: {
  authCommand?: BrowserAuthCommand | undefined
  targetUrl: string
  taskName: string
}): { provider: string; realm: string } | undefined {
  const provider =
    config.authCommand === 'mcp:auth'
      ? /^mcp-(?<provider>.+)-login$/u.exec(config.taskName)?.groups?.[
          'provider'
        ]
      : 'github'
  const realm =
    config.authCommand === 'mcp:auth'
      ? new URL(config.targetUrl).origin
      : 'https://github.com'
  if (
    !provider ||
    !browserAuthActionAllowed(
      config.authCommand,
      realm,
      'browser.otp-submit',
    ) ||
    (config.authCommand === 'mcp:auth' &&
      !mcpBrowserAuthOriginAllowed(provider, realm))
  ) {
    return undefined
  }
  return { provider, realm }
}

export function browserOtpInspectionIdentity(
  target: { provider: string; realm: string },
  response: BrowserBridgeResponse | undefined,
): { provider: string; realm: string; subject: string } | undefined {
  const result = response?.result
  const subject = result?.['subject']
  const realm =
    typeof result?.['realm'] === 'string' ? result['realm'] : target.realm
  if (
    !response?.ok ||
    result?.['state'] !== 'ready' ||
    typeof subject !== 'string' ||
    (!(target.provider === 'github' && realm === 'https://github.com') &&
      !mcpBrowserAuthOriginAllowed(target.provider, realm))
  ) {
    return undefined
  }
  return { provider: target.provider, realm, subject }
}

export async function browserOtpBinding(
  identity: Pick<CredentialOtpBinding, 'provider' | 'realm' | 'subject'>,
  authCommand: BrowserAuthCommand | undefined,
): Promise<CredentialOtpBinding | undefined> {
  const saved = await readCredentialOtpBinding(identity).catch(() => undefined)
  if (saved && (await verifyCredentialOtpBinding(saved))) {
    return saved
  }
  return authCommand === 'mcp:auth'
    ? await discoverCredentialOtpBinding(identity)
    : undefined
}
