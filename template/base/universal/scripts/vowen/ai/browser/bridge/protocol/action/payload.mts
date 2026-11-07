import {
  GITHUB_DEVICE_APPLICATIONS,
  mcpBrowserAuthOriginAllowed,
} from '../contract.mts'
import type {
  BrowserBridgeAction,
  GithubDeviceApplication,
} from '../contract.mts'
import { isKeelOwnerRepo } from '../../../../../../../.claude/hooks/vowen/_shared/vowen-repos.mts'
import {
  hasBrowserProtocolKeys,
  isBrowserProtocolObject,
  isBrowserProtocolString,
} from '../util.mts'

function isValidGithubLogin(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 39) {
    return false
  }
  return value
    .split('-')
    .every(part => part.length > 0 && !/[^A-Za-z0-9]/.test(part))
}
function isValidBundleIdentifier(value: unknown): value is string {
  return (
    isBrowserProtocolString(value, { maximum: 255 }) &&
    /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(value)
  )
}

function isValidTrustedPublisherBinding(
  value: unknown,
  directPublishPolicy: 'disabled' | 'observed',
): boolean {
  if (!isBrowserProtocolObject(value)) {
    return false
  }
  return (
    hasBrowserProtocolKeys(value, [
      'allowManageDistTags',
      'allowNpmPublish',
      'environmentName',
      'repositoryName',
      'repositoryOwner',
      'workflowFilename',
    ]) &&
    typeof value['allowManageDistTags'] === 'boolean' &&
    (directPublishPolicy === 'observed' ||
      value['allowManageDistTags'] === true) &&
    typeof value['allowNpmPublish'] === 'boolean' &&
    (directPublishPolicy === 'observed' ||
      value['allowNpmPublish'] === false) &&
    isBrowserProtocolString(value['environmentName'], { maximum: 220 }) &&
    isBrowserProtocolString(value['repositoryName'], { maximum: 220 }) &&
    isBrowserProtocolString(value['repositoryOwner'], { maximum: 220 }) &&
    isBrowserProtocolString(value['workflowFilename'], { maximum: 220 })
  )
}

function isValidTrustedPublisherPermissionInput(
  input: Record<string, unknown>,
): boolean {
  const expected = input['expected']
  const changes = input['permissionChanges']
  return (
    hasBrowserProtocolKeys(input, [
      'expected',
      'packageName',
      'permissionChanges',
    ]) &&
    isBrowserProtocolString(input['packageName'], { maximum: 220 }) &&
    isValidTrustedPublisherPermissionBinding(expected) &&
    isValidTrustedPublisherPermissionChanges(changes)
  )
}

function isValidTrustedPublisherPermissionBinding(value: unknown): boolean {
  if (
    !isBrowserProtocolObject(value) ||
    !hasBrowserProtocolKeys(value, [
      'environmentName',
      'id',
      'permissions',
      'provider',
      'repositoryName',
      'repositoryOwner',
      'workflowFilename',
    ])
  ) {
    return false
  }
  const environment = value['environmentName']
  return (
    typeof value['id'] === 'string' &&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(value['id']) &&
    value['provider'] === 'github' &&
    typeof environment === 'string' &&
    environment.length <= 220 &&
    ['repositoryName', 'repositoryOwner', 'workflowFilename'].every(key =>
      isBrowserProtocolString(value[key], { maximum: 220 }),
    ) &&
    Array.isArray(value['permissions']) &&
    value['permissions'].every(permission =>
      isBrowserProtocolString(permission, { maximum: 128 }),
    )
  )
}

function isValidTrustedPublisherPermissionChanges(value: unknown): boolean {
  return (
    isBrowserProtocolObject(value) &&
    hasBrowserProtocolKeys(value, ['manageDistTags']) &&
    value['manageDistTags'] === true
  )
}

export function isValidTrustedPublisherPayload(
  action: Extract<BrowserBridgeAction, `npm.trusted-publisher.${string}`>,
  input: Record<string, unknown>,
): boolean {
  if (action === 'npm.trusted-publisher.read') {
    return (
      hasBrowserProtocolKeys(input, ['packageName']) &&
      isBrowserProtocolString(input['packageName'], { maximum: 220 })
    )
  }
  if (action === 'npm.trusted-publisher.permissions') {
    return isValidTrustedPublisherPermissionInput(input)
  }
  return (
    hasBrowserProtocolKeys(input, ['desired', 'packageName', 'previous']) &&
    isBrowserProtocolString(input['packageName'], { maximum: 220 }) &&
    isValidTrustedPublisherBinding(input['desired'], 'disabled') &&
    (input['previous'] === null ||
      isValidTrustedPublisherBinding(input['previous'], 'observed'))
  )
}
export function isValidStagedPayload(
  action: Extract<BrowserBridgeAction, `npm.staged.${string}`>,
  input: Record<string, unknown>,
): boolean {
  if (action === 'npm.staged.approve') {
    return (
      hasBrowserProtocolKeys(input, [
        'account',
        'packageName',
        'shasum',
        'stageId',
        'version',
      ]) &&
      isBrowserProtocolString(input['account'], { maximum: 39 }) &&
      isBrowserProtocolString(input['packageName'], { maximum: 220 }) &&
      /^[a-f\d]{40}$/iu.test(String(input['shasum'])) &&
      isBrowserProtocolString(input['stageId'], { maximum: 128 }) &&
      isBrowserProtocolString(input['version'], { maximum: 128 })
    )
  }
  if (action === 'npm.staged.read') {
    return (
      hasBrowserProtocolKeys(input, ['packageFilter']) &&
      (input['packageFilter'] === '' ||
        isBrowserProtocolString(input['packageFilter'], { maximum: 220 }))
    )
  }
  return (
    hasBrowserProtocolKeys(input, ['artifactRef']) &&
    isBrowserProtocolString(input['artifactRef'], { maximum: 128 })
  )
}
export function isValidVersionsPayload(
  input: Record<string, unknown>,
): boolean {
  return (
    hasBrowserProtocolKeys(input, ['packageName']) &&
    isBrowserProtocolString(input['packageName'], { maximum: 220 })
  )
}
export function isValidOrgInvitePayload(
  input: Record<string, unknown>,
): boolean {
  return (
    hasBrowserProtocolKeys(input, ['entity', 'org', 'team']) &&
    isBrowserProtocolString(input['entity'], { maximum: 220 }) &&
    isBrowserProtocolString(input['org'], { maximum: 220 }) &&
    isBrowserProtocolString(input['team'], { maximum: 220 })
  )
}
export function isValidAccountReadPayload(
  input: Record<string, unknown>,
): boolean {
  return (
    hasBrowserProtocolKeys(input, ['account', 'pageId']) &&
    (input['account'] === 'self' ||
      isBrowserProtocolString(input['account'], { maximum: 220 })) &&
    ['billing', 'org-teams', 'profile', 'staged-packages'].includes(
      input['pageId'] as string,
    )
  )
}
export function isValidApplePayload(
  action: Extract<BrowserBridgeAction, `apple.${string}`>,
  input: Record<string, unknown>,
): boolean {
  function teamIsValid() {
    return /^[0-9A-Z]{10}$/.test(String(input['teamId']))
  }
  function certificateCreateIsValid() {
    return (
      hasBrowserProtocolKeys(input, ['csrPath', 'teamId']) &&
      isBrowserProtocolString(input['csrPath'], { maximum: 4096 }) &&
      teamIsValid()
    )
  }
  function identifierReadIsValid() {
    return (
      hasBrowserProtocolKeys(input, ['bundleIdentifier', 'teamId']) &&
      isValidBundleIdentifier(input['bundleIdentifier']) &&
      teamIsValid()
    )
  }
  function identifierRegisterIsValid() {
    return (
      hasBrowserProtocolKeys(input, [
        'bundleIdentifier',
        'description',
        'teamId',
      ]) &&
      isValidBundleIdentifier(input['bundleIdentifier']) &&
      isBrowserProtocolString(input['description']) &&
      teamIsValid()
    )
  }
  function profileNameIsValid() {
    return (
      hasBrowserProtocolKeys(input, ['profileName', 'teamId']) &&
      isBrowserProtocolString(input['profileName']) &&
      teamIsValid()
    )
  }
  function profileCreateIsValid() {
    return (
      hasBrowserProtocolKeys(input, [
        'bundleIdentifier',
        'certificateLabel',
        'profileName',
        'teamId',
      ]) &&
      isValidBundleIdentifier(input['bundleIdentifier']) &&
      isBrowserProtocolString(input['certificateLabel']) &&
      isBrowserProtocolString(input['profileName']) &&
      teamIsValid()
    )
  }
  if (action === 'apple.certificate.create') {
    return certificateCreateIsValid()
  }
  if (action === 'apple.app-identifier.read') {
    return identifierReadIsValid()
  }
  if (action === 'apple.app-identifier.register') {
    return identifierRegisterIsValid()
  }
  if (
    [
      'apple.profile.delete',
      'apple.profile.download',
      'apple.profile.read',
    ].includes(action)
  ) {
    return profileNameIsValid()
  }
  if (action === 'apple.profile.create') {
    return profileCreateIsValid()
  }
  return hasBrowserProtocolKeys(input, ['teamId']) && teamIsValid()
}
function isValidGithubActionsAccess(
  action: Extract<BrowserBridgeAction, `github.ghcr.actions-access.${string}`>,
  input: Record<string, unknown>,
): boolean {
  const repository = input['repository']
  const allowedRepository =
    typeof repository === 'string' &&
    /^example-org\/[a-z0-9][a-z0-9._-]*$/i.test(repository) &&
    isKeelOwnerRepo(repository)
  if (action === 'github.ghcr.actions-access.read') {
    return (
      hasBrowserProtocolKeys(input, ['packageName', 'repository', 'role']) &&
      isBrowserProtocolString(input['packageName'], { maximum: 220 }) &&
      allowedRepository &&
      (input['role'] === 'Read' || input['role'] === 'Write')
    )
  }
  return (
    hasBrowserProtocolKeys(input, ['packageName', 'repository', 'role']) &&
    isBrowserProtocolString(input['packageName'], { maximum: 220 }) &&
    allowedRepository &&
    (input['role'] === 'Read' || input['role'] === 'Write')
  )
}
function isOptionalGithubLogin(value: unknown): value is string {
  return value === '' || isValidGithubLogin(value)
}

export function isValidGithubPayload(
  action: Extract<BrowserBridgeAction, `github.${string}`>,
  input: Record<string, unknown>,
): boolean {
  if (action === 'github.advance-auth') {
    return hasBrowserProtocolKeys(input, [])
  }
  if (action === 'github.continue-account') {
    return (
      hasBrowserProtocolKeys(input, ['expectedLogin']) &&
      isOptionalGithubLogin(input['expectedLogin'])
    )
  }
  if (action === 'github.device-authorize') {
    return (
      hasBrowserProtocolKeys(input, [
        'application',
        'code',
        'expectedLogin',
        'org',
      ]) &&
      isOptionalGithubLogin(input['expectedLogin']) &&
      GITHUB_DEVICE_APPLICATIONS.includes(
        input['application'] as GithubDeviceApplication,
      ) &&
      typeof input['code'] === 'string' &&
      /^[0-9A-Z]{8}$/.test(input['code']) &&
      (input['org'] === '' ||
        isBrowserProtocolString(input['org'], { maximum: 220 }))
    )
  }
  if (
    action === 'github.ghcr.actions-access.apply' ||
    action === 'github.ghcr.actions-access.read'
  ) {
    return isValidGithubActionsAccess(action, input)
  }
  return (
    hasBrowserProtocolKeys(input, ['mode', 'packageName']) &&
    ['apply', 'assist', 'verify'].includes(input['mode'] as string) &&
    isBrowserProtocolString(input['packageName'], { maximum: 220 })
  )
}

export function isValidMcpPayload(input: Record<string, unknown>): boolean {
  return (
    hasBrowserProtocolKeys(input, ['expectedOrigin', 'provider']) &&
    isBrowserProtocolString(input['provider'], { maximum: 32 }) &&
    isBrowserProtocolString(input['expectedOrigin'], { maximum: 128 }) &&
    mcpBrowserAuthOriginAllowed(input['provider'], input['expectedOrigin'])
  )
}
