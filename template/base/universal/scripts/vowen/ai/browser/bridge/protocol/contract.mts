import { MCP_PROVIDERS } from '../../../../mcp/providers.mts'

export const BROWSER_BRIDGE_PROTOCOL_VERSION = 1
export const BROWSER_BRIDGE_MAX_FRAME_BYTES = 256 * 1024

export interface TrustedPublisherPermissionBinding {
  id: string
  provider: 'github'
  repositoryOwner: string
  repositoryName: string
  workflowFilename: string
  environmentName: string
  permissions: readonly string[]
}

export interface TrustedPublisherPermissionInput {
  packageName: string
  expected: TrustedPublisherPermissionBinding
  permissionChanges: { manageDistTags: true }
}

export type TrustedPublisherPermissionResult =
  | {
      state: 'verified'
      verified: true
      mutated: boolean
      current: TrustedPublisherPermissionBinding
    }
  | { state: 'blocked'; verified: false; mutated: false; reason: string }
  | { state: 'challenge'; verified: false; mutated: boolean; reason: string }
  | { state: 'unknown'; verified: false; mutated: true; reason: string }
export const BROWSER_BRIDGE_AUTHORIZATION_TIMEOUT_MS = 120_000
export const BROWSER_BRIDGE_ACTION_TIMEOUT_MS = 135_000
export const BROWSER_BRIDGE_CONFIRMATION_GRANT_TIMEOUT_MS = 150_000

export const BROWSER_AUTH_COMMANDS = [
  'crates:auth login',
  'depot:auth login',
  'fireworks:auth login',
  'gh:auth login',
  'mcp:auth',
  'npm:auth login',
  'socket:auth login',
] as const
export type BrowserAuthCommand = (typeof BROWSER_AUTH_COMMANDS)[number]

export const GITHUB_DEVICE_APPLICATIONS = ['github', 'copilot'] as const
export type GithubDeviceApplication =
  (typeof GITHUB_DEVICE_APPLICATIONS)[number]

export const MCP_BROWSER_AUTH_ORIGINS = Object.freeze(
  Object.fromEntries(
    Object.entries(MCP_PROVIDERS).map(([provider, config]) => [
      provider,
      config.auth === 'oauth'
        ? config.allowedAuthorizationHosts.map(host => `https://${host}`)
        : [],
    ]),
  ),
) as Readonly<Record<string, readonly string[]>>

export function mcpBrowserAuthOriginAllowed(
  provider: string,
  origin: string,
): boolean {
  return MCP_BROWSER_AUTH_ORIGINS[provider]?.includes(origin) ?? false
}

export interface BrowserAuthActionPolicy {
  readonly actions: readonly string[]
  readonly origins: readonly string[]
}

export const BROWSER_AUTH_ACTION_POLICIES = Object.freeze({
  'gh:auth login': Object.freeze({
    actions: [
      'browser.otp-submit',
      'github.advance-auth',
      'github.continue-account',
      'github.device-authorize',
    ] as readonly BrowserBridgeAction[],
    origins: [
      'https://github.com',
      'https://sigil.app',
      'https://www.sigil.app',
    ],
  }),
  'crates:auth login': Object.freeze({
    actions: [
      'browser.otp-submit',
      'crates.oauth-authorize',
      'crates.token.bootstrap',
      'crates.token.commit',
      'crates.trusted-publisher.configure',
    ] as readonly BrowserBridgeAction[],
    origins: ['https://crates.io', 'https://github.com'],
  }),
  'depot:auth login': Object.freeze({
    actions: [
      'browser.otp-submit',
      'depot.auth.advance',
      'depot.auth.observe',
    ] as readonly BrowserBridgeAction[],
    origins: ['https://depot.dev', 'https://signin.depot.dev'],
  }),
  'fireworks:auth login': Object.freeze({
    actions: [
      'browser.otp-submit',
      'fireworks.oauth-authorize',
    ] as readonly BrowserBridgeAction[],
    origins: ['https://fireworks.auth.us-west-2.amazoncognito.com'],
  }),
  'mcp:auth': Object.freeze({
    actions: [
      'browser.otp-submit',
      'mcp.oauth-authorize',
    ] as readonly BrowserBridgeAction[],
    origins: Object.values(MCP_BROWSER_AUTH_ORIGINS).flat(),
  }),
  'npm:auth login': Object.freeze({
    actions: [
      'browser.otp-submit',
      'npm.advance-auth',
      'npm.fill-login-credential',
    ] as readonly BrowserBridgeAction[],
    origins: ['https://www.npmjs.com'],
  }),
  'socket:auth login': Object.freeze({
    actions: [
      'browser.otp-submit',
      'socket.oauth-authorize',
    ] as readonly BrowserBridgeAction[],
    origins: ['https://example.invalid'],
  }),
}) as Readonly<Record<BrowserAuthCommand, BrowserAuthActionPolicy>>

export function browserAuthActionAllowed(
  command: BrowserAuthCommand | undefined,
  origin: string,
  action: BrowserBridgeAction,
): boolean {
  if (!command) {
    return false
  }
  const policy = BROWSER_AUTH_ACTION_POLICIES[command]
  return (
    policy.origins.includes(origin) &&
    browserAuthCommandAllowsAction(command, action)
  )
}

export function browserAuthCommandAllowsAction(
  command: BrowserAuthCommand | undefined,
  action: BrowserBridgeAction,
): boolean {
  return command
    ? BROWSER_AUTH_ACTION_POLICIES[command].actions.includes(action)
    : false
}

export const BROWSER_BRIDGE_OPERATIONS = [
  'browser.status',
  'browser.readiness',
  'browser.recover',
  'npm.context.read',
  'npm.context.status',
  'npm.context.refresh',
  'npm.context.clear',
  'session.start',
  'session.observe',
  'session.action',
  'session.otp-inspect',
  'session.otp-submit',
  'session.help',
  'session.resume',
  'session.cleanup',
] as const

export type BrowserBridgeOperation = (typeof BROWSER_BRIDGE_OPERATIONS)[number]
export type BrowserBridgeEffect = 'none' | 'committed' | 'unknown'
export type BrowserHelpOutcome =
  | 'continued'
  | 'completed'
  | 'cancelled'
  | 'timed_out'

export interface BrowserBridgeRequest {
  operation: BrowserBridgeOperation
  payload: Record<string, unknown>
  protocolVersion: number
  requestId: string
  sessionId?: string | undefined
  sessionRevision?: number | undefined
}

export interface BrowserBridgeResponse {
  effect: BrowserBridgeEffect
  error?: { code: string; message: string } | undefined
  ok: boolean
  requestId: string
  result?: Record<string, unknown> | undefined
  sessionRevision?: number | undefined
}

export const BROWSER_BRIDGE_ACTIONS = [
  'apple.certificate.create',
  'apple.certificate-option.read',
  'apple.certificates.read',
  'apple.app-identifier.read',
  'apple.app-identifier.register',
  'apple.profile.create',
  'apple.profile.delete',
  'apple.profile.download',
  'apple.profile.read',
  'apple.team.switch',
  'browser.otp-submit',
  'crates.oauth-authorize',
  'crates.token.bootstrap',
  'crates.token.commit',
  'crates.trusted-publisher.configure',
  'depot.auth.advance',
  'depot.auth.observe',
  'fireworks.oauth-authorize',
  'github.advance-auth',
  'github.continue-account',
  'github.device-authorize',
  'github.ghcr.delete-package',
  'github.ghcr.flip-public',
  'github.ghcr.actions-access.read',
  'github.ghcr.actions-access.apply',
  'npm.approval.cooldown',
  'npm.advance-auth',
  'npm.fill-login-credential',
  'npm.prepare-cli-grant',
  'npm.verify-auth',
  'npm.staged.download',
  'npm.staged.approve',
  'npm.staged.read',
  'npm.versions.read',
  'mcp.oauth-authorize',
  'npm.org.invite',
  'npm.account.read-page',
  'npm.trusted-publisher.apply',
  'npm.trusted-publisher.permissions',
  'npm.trusted-publisher.read',
  'socket.oauth-authorize',
] as const
export type BrowserBridgeAction = (typeof BROWSER_BRIDGE_ACTIONS)[number]

export const BROWSER_BRIDGE_CONFIRMATION_ACTIONS = Object.freeze([
  'apple.app-identifier.register',
  'apple.certificate.create',
  'apple.profile.create',
  'apple.profile.delete',
  'github.advance-auth',
  'github.device-authorize',
  'github.ghcr.actions-access.apply',
  'github.ghcr.flip-public',
  'github.ghcr.delete-package',
  'npm.org.invite',
  'npm.prepare-cli-grant',
] as const)

export function browserActionNeedsConfirmation(
  action: BrowserBridgeAction,
  input: Record<string, unknown>,
): boolean {
  return (
    BROWSER_BRIDGE_CONFIRMATION_ACTIONS.includes(
      action as (typeof BROWSER_BRIDGE_CONFIRMATION_ACTIONS)[number],
    ) &&
    input['mode'] !== 'assist' &&
    input['mode'] !== 'verify'
  )
}
