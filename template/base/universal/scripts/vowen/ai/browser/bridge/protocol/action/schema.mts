import {
  validCratesConfigurePublisherInput,
  validCratesTokenInput,
} from '../../crates-token-schema.mts'
import type { BrowserBridgeAction } from '../contract.mts'
import { hasBrowserProtocolKeys, isBrowserProtocolString } from '../util.mts'
import {
  isValidAccountReadPayload,
  isValidApplePayload,
  isValidGithubPayload,
  isValidMcpPayload,
  isValidOrgInvitePayload,
  isValidStagedPayload,
  isValidTrustedPublisherPayload,
  isValidVersionsPayload,
} from './payload.mts'

type BrowserActionInputValidator = (input: Record<string, unknown>) => boolean

function bindBrowserActionInput<Action extends BrowserBridgeAction>(
  action: Action,
  validate: (action: Action, input: Record<string, unknown>) => boolean,
): BrowserActionInputValidator {
  return input => validate(action, input)
}

function isValidEmptyBrowserInput(input: Record<string, unknown>): boolean {
  return hasBrowserProtocolKeys(input, [])
}

function isValidCratesCommitInput(input: Record<string, unknown>): boolean {
  return (
    hasBrowserProtocolKeys(input, ['label']) &&
    typeof input['label'] === 'string' &&
    /^[a-f0-9]{64}$/u.test(input['label'])
  )
}

function isValidKeelOauthInput(input: Record<string, unknown>): boolean {
  if (!hasBrowserProtocolKeys(input, ['expectedOrigin'])) {
    return false
  }
  try {
    const origin = new URL(input['expectedOrigin'] as string)
    return (
      origin.protocol === 'https:' &&
      origin.origin === input['expectedOrigin'] &&
      isBrowserProtocolString(input['expectedOrigin'], { maximum: 128 })
    )
  } catch {
    return false
  }
}

function isValidFireworksOauthInput(input: Record<string, unknown>): boolean {
  return (
    hasBrowserProtocolKeys(input, ['expectedOrigin']) &&
    input['expectedOrigin'] ===
      'https://fireworks.auth.us-west-2.amazoncognito.com'
  )
}

function isValidDepotAdvanceInput(input: Record<string, unknown>): boolean {
  return (
    hasBrowserProtocolKeys(input, ['organization']) &&
    (input['organization'] === '' ||
      isBrowserProtocolString(input['organization'], { maximum: 220 }))
  )
}

function isValidNpmAuthInput(input: Record<string, unknown>): boolean {
  return (
    hasBrowserProtocolKeys(input, ['account', 'org']) &&
    (input['account'] === '' ||
      isBrowserProtocolString(input['account'], { maximum: 220 })) &&
    (input['org'] === '' ||
      isBrowserProtocolString(input['org'], { maximum: 220 }))
  )
}

function isValidNpmCredentialInput(input: Record<string, unknown>): boolean {
  const source = input['source']
  const kind = input['kind']
  const username = input['username']
  if (
    (source !== 'cli' && source !== 'extension') ||
    (kind !== 'otp' && kind !== 'password') ||
    !isBrowserProtocolString(username, { maximum: 220 })
  ) {
    return false
  }
  if (source === 'extension') {
    return hasBrowserProtocolKeys(input, ['kind', 'source', 'username'])
  }
  const value = input['value']
  return (
    hasBrowserProtocolKeys(input, ['kind', 'source', 'username', 'value']) &&
    typeof value === 'string' &&
    (kind === 'otp'
      ? /^\d{6}$/u.test(value)
      : value.length > 0 && value.length <= 4096 && !value.includes('\u0000'))
  )
}

const browserActionValidators = {
  'apple.app-identifier.read': bindBrowserActionInput(
    'apple.app-identifier.read',
    isValidApplePayload,
  ),
  'apple.app-identifier.register': bindBrowserActionInput(
    'apple.app-identifier.register',
    isValidApplePayload,
  ),
  'apple.certificate-option.read': bindBrowserActionInput(
    'apple.certificate-option.read',
    isValidApplePayload,
  ),
  'apple.certificate.create': bindBrowserActionInput(
    'apple.certificate.create',
    isValidApplePayload,
  ),
  'apple.certificates.read': bindBrowserActionInput(
    'apple.certificates.read',
    isValidApplePayload,
  ),
  'apple.profile.create': bindBrowserActionInput(
    'apple.profile.create',
    isValidApplePayload,
  ),
  'apple.profile.delete': bindBrowserActionInput(
    'apple.profile.delete',
    isValidApplePayload,
  ),
  'apple.profile.download': bindBrowserActionInput(
    'apple.profile.download',
    isValidApplePayload,
  ),
  'apple.profile.read': bindBrowserActionInput(
    'apple.profile.read',
    isValidApplePayload,
  ),
  'apple.team.switch': bindBrowserActionInput(
    'apple.team.switch',
    isValidApplePayload,
  ),
  'browser.otp-submit': isValidEmptyBrowserInput,
  'crates.oauth-authorize': isValidEmptyBrowserInput,
  'crates.token.bootstrap': validCratesTokenInput,
  'crates.token.commit': isValidCratesCommitInput,
  'crates.trusted-publisher.configure': validCratesConfigurePublisherInput,
  'depot.auth.advance': isValidDepotAdvanceInput,
  'depot.auth.observe': isValidEmptyBrowserInput,
  'fireworks.oauth-authorize': isValidFireworksOauthInput,
  'github.advance-auth': bindBrowserActionInput(
    'github.advance-auth',
    isValidGithubPayload,
  ),
  'github.continue-account': bindBrowserActionInput(
    'github.continue-account',
    isValidGithubPayload,
  ),
  'github.device-authorize': bindBrowserActionInput(
    'github.device-authorize',
    isValidGithubPayload,
  ),
  'github.ghcr.actions-access.apply': bindBrowserActionInput(
    'github.ghcr.actions-access.apply',
    isValidGithubPayload,
  ),
  'github.ghcr.actions-access.read': bindBrowserActionInput(
    'github.ghcr.actions-access.read',
    isValidGithubPayload,
  ),
  'github.ghcr.delete-package': bindBrowserActionInput(
    'github.ghcr.delete-package',
    isValidGithubPayload,
  ),
  'github.ghcr.flip-public': bindBrowserActionInput(
    'github.ghcr.flip-public',
    isValidGithubPayload,
  ),
  'mcp.oauth-authorize': isValidMcpPayload,
  'npm.account.read-page': isValidAccountReadPayload,
  'npm.advance-auth': isValidNpmAuthInput,
  'npm.approval.cooldown': isValidEmptyBrowserInput,
  'npm.fill-login-credential': isValidNpmCredentialInput,
  'npm.org.invite': isValidOrgInvitePayload,
  'npm.prepare-cli-grant': isValidEmptyBrowserInput,
  'npm.staged.approve': bindBrowserActionInput(
    'npm.staged.approve',
    isValidStagedPayload,
  ),
  'npm.staged.download': bindBrowserActionInput(
    'npm.staged.download',
    isValidStagedPayload,
  ),
  'npm.staged.read': bindBrowserActionInput(
    'npm.staged.read',
    isValidStagedPayload,
  ),
  'npm.trusted-publisher.apply': bindBrowserActionInput(
    'npm.trusted-publisher.apply',
    isValidTrustedPublisherPayload,
  ),
  'npm.trusted-publisher.permissions': bindBrowserActionInput(
    'npm.trusted-publisher.permissions',
    isValidTrustedPublisherPayload,
  ),
  'npm.trusted-publisher.read': bindBrowserActionInput(
    'npm.trusted-publisher.read',
    isValidTrustedPublisherPayload,
  ),
  'npm.verify-auth': isValidNpmAuthInput,
  'npm.versions.read': isValidVersionsPayload,
  'socket.oauth-authorize': isValidKeelOauthInput,
} satisfies Record<BrowserBridgeAction, BrowserActionInputValidator>

export function isValidBrowserActionInput(
  action: BrowserBridgeAction,
  input: Record<string, unknown>,
): boolean {
  return (
    Object.hasOwn(browserActionValidators, action) &&
    browserActionValidators[action](input)
  )
}
