import { handleBrowserUtilityRequest } from './browser-request.mts'
import { runBrowserMutationReceipt } from './mutation-admission.mts'
import { clearNpmContext } from './npm/context/controller.mts'
import { queueBrowserSessionAction } from './session/actions.mts'
import {
  bootstrapCratesToken,
  commitCratesToken,
  configureTrustedPublisher,
} from './crates-token.mts'
import { extensionChrome } from './chrome.mts'
import type {
  BrowserBridgeActionResult,
  BrowserBridgeInput,
  BrowserBridgeRequest,
  BrowserBridgeSession,
} from './types.mts'
import type { BrowserBridgeResponse } from '../protocol.mts'
import {
  appleCertificateCreate,
  appleCertificateOptionRead,
  appleCertificatesRead,
  appleTeamSwitch,
} from './apple.mts'
import {
  appleAppIdentifierRead,
  appleAppIdentifierRegister,
  appleProfileCreate,
  appleProfileDelete,
  appleProfileDownload,
  appleProfileRead,
} from './apple-profile.mts'
import { depotAuthAdvance, depotAuthObserve } from './depot.mts'
import { cratesOauthAuthorize } from './crates.mts'
import { fireworksOauthAuthorize } from './fireworks.mts'
import { mcpOauthAuthorize } from './mcp.mts'
import {
  browserOtpInspectBound,
  browserOtpSubmit,
  browserOtpSubmitBound,
} from './otp.mts'
import { socketOauthAuthorize } from './socket.mts'
import {
  githubAdvance,
  githubContinueAccount,
  githubDeviceAuthorize,
  githubGhcrAction,
  githubGhcrActionsAccess,
} from './github-actions.mts'
import {
  npmApprovalCooldown,
  npmFillLoginCredential,
  npmPrepareCliGrant,
  npmTrustedPublisherAction,
  npmVerifyAuth,
} from './npm/actions.mts'
import { npmAccountReadPage } from './npm/account.mts'
import { npmAdvanceAuth } from './npm/advance-auth.mts'
import {
  npmOrgInvite,
  npmStagedDownload,
  npmStagedRead,
  npmVersionsRead,
} from './npm/read.mts'
import { npmStagedApprove } from './npm/staged-approve.mts'
import {
  browserId,
  completeCleanup,
  observe,
  ownedTab,
  replayMutationReceipt,
  requestHelp,
  response,
  safeTarget,
  saveSessions,
  sessions,
  updateSessionHelpState,
} from './state.mts'
import {
  browserActionNeedsConfirmation,
  browserAuthActionAllowed,
  mcpBrowserAuthOriginAllowed,
} from '../protocol.mts'
import type { BrowserAuthCommand, BrowserBridgeAction } from '../protocol.mts'
import {
  browserMutationDigest,
  browserMutationResourceMatches,
} from '../confirmation.mts'
import { admitBrowserBridgeWork } from './lifecycle.mts'
import {
  browserActivationEnabled,
  initializeBrowserActivation,
} from './activation.mts'

function mcpSessionActionAuthorized(
  session: BrowserBridgeSession,
  target: URL,
  input: BrowserBridgeInput | undefined,
): boolean {
  return (
    mcpBrowserAuthOriginAllowed(
      String(input?.['provider'] ?? ''),
      String(input?.['expectedOrigin'] ?? target.origin),
    ) &&
    session.authCommand === 'mcp:auth' &&
    input?.['expectedOrigin'] === target.origin
  )
}

function originActionAuthorized(
  target: URL,
  action: string,
  origins: string[],
  prefix: string,
): boolean {
  return origins.includes(target.origin) && action.startsWith(prefix)
}

function mcpActionAuthorized(
  session: BrowserBridgeSession,
  target: URL,
  action: string,
  input?: BrowserBridgeInput | undefined,
): boolean {
  return (
    action === 'mcp.oauth-authorize' &&
    mcpSessionActionAuthorized(session, target, input)
  )
}

function sigilActionAuthorized(target: URL, action: string): boolean {
  return (
    ['https://sigil.app', 'https://www.sigil.app'].includes(target.origin) &&
    action === 'github.advance-auth'
  )
}

function registryActionAuthorized(
  session: BrowserBridgeSession,
  target: URL,
  action: string,
  input?: BrowserBridgeInput | undefined,
): boolean {
  return [
    [
      'crates.oauth-authorize',
      'crates.token.bootstrap',
      'crates.token.commit',
      'crates.trusted-publisher.configure',
    ].includes(action) &&
      session.authCommand === 'crates:auth login' &&
      ['https://crates.io', 'https://github.com'].includes(target.origin),
    action === 'socket.oauth-authorize' &&
      session.authCommand === 'socket:auth login' &&
      input?.['expectedOrigin'] === target.origin,
    action === 'fireworks.oauth-authorize' &&
      session.authCommand === 'fireworks:auth login' &&
      input?.['expectedOrigin'] === target.origin,
  ].includes(true)
}

function sessionAuthorizesProviderAction(
  session: BrowserBridgeSession,
  target: URL,
  action: string,
  input?: BrowserBridgeInput | undefined,
): boolean {
  return [
    mcpActionAuthorized(session, target, action, input),
    originActionAuthorized(target, action, ['https://github.com'], 'github.'),
    sigilActionAuthorized(target, action),
    originActionAuthorized(target, action, ['https://www.npmjs.com'], 'npm.'),
    originActionAuthorized(
      target,
      action,
      ['https://developer.apple.com', 'https://idmsa.apple.com'],
      'apple.',
    ),
    registryActionAuthorized(session, target, action, input),
    originActionAuthorized(
      target,
      action,
      ['https://depot.dev', 'https://signin.depot.dev'],
      'depot.auth.',
    ),
  ].includes(true)
}

function sessionAuthorizesAction(
  session: BrowserBridgeSession,
  action: string,
  input?: BrowserBridgeInput | undefined,
): boolean {
  const target = new URL(session.target)
  return (
    (action === 'browser.otp-submit' &&
      browserAuthActionAllowed(
        session.authCommand as BrowserAuthCommand | undefined,
        target.origin,
        action as BrowserBridgeAction,
      )) ||
    sessionAuthorizesProviderAction(session, target, action, input)
  )
}

function mcpActionEffect(state: string | undefined) {
  return state === 'authorized' ? 'committed' : 'none'
}

function browserActionBindsResource(action: string) {
  return [
    'github.ghcr.actions-access.apply',
    'github.ghcr.delete-package',
    'github.ghcr.flip-public',
    'npm.trusted-publisher.apply',
    'npm.trusted-publisher.permissions',
  ].includes(action)
}

async function confirmationGrantMatches(
  request: BrowserBridgeRequest,
  session: BrowserBridgeSession,
  target?: string | undefined,
) {
  const grant = session.confirmationGrant
  return Boolean(
    grant &&
    grant.action === request.payload.action &&
    grant.id === request.payload.confirmationId &&
    grant.digest ===
      (await browserMutationDigest(
        request.payload.action,
        request.payload.input as unknown as Record<string, unknown>,
      )) &&
    grant.expiresAt >= Date.now() &&
    (target === undefined || grant.target === target),
  )
}

async function authorizeSessionAction(
  request: BrowserBridgeRequest,
  session: BrowserBridgeSession,
) {
  const action = request.payload.action
  const sessionTarget = new URL(session.target)
  const authAction =
    request.payload.authCommand === session.authCommand &&
    browserAuthActionAllowed(
      session.authCommand as BrowserAuthCommand | undefined,
      sessionTarget.origin,
      action as BrowserBridgeAction,
    )
  if (!sessionAuthorizesAction(session, action, request.payload.input)) {
    if (!authAction) {
      return response(request, { code: 'ACTION_NOT_AUTHORIZED', ok: false })
    }
  }
  const needsConfirmation =
    !authAction &&
    browserActionNeedsConfirmation(
      action as BrowserBridgeAction,
      request.payload.input as unknown as Record<string, unknown>,
    )
  const bindsResource = browserActionBindsResource(action)
  const tab = bindsResource ? await ownedTab(session) : undefined
  const target = tab?.url ? safeTarget(tab.url) : undefined
  if (
    needsConfirmation &&
    !(await confirmationGrantMatches(request, session, target))
  ) {
    return response(request, { code: 'CONFIRMATION_REQUIRED', ok: false })
  }
  if (tab && !(await resourceBindingMatches(request, session, tab, target))) {
    return response(request, { code: 'APPROVAL_RESOURCE_MISMATCH', ok: false })
  }
  if (!needsConfirmation) {
    return undefined
  }
  delete session.confirmationGrant
  await saveSessions()
  return undefined
}

async function resourceBindingMatches(
  request: BrowserBridgeRequest,
  session: BrowserBridgeSession,
  tab: Awaited<ReturnType<typeof ownedTab>>,
  target?: string | undefined,
) {
  if (!target || tab.pendingUrl || tab.status !== 'complete') {
    return false
  }
  if (
    !sessionAuthorizesAction({ ...session, target }, request.payload.action)
  ) {
    return false
  }
  const { 0: document } = await extensionChrome.scripting.executeScript({
    target: { tabId: session.tabId },
    func: () => location.href,
  })
  return (
    (session.confirmationGrant?.documentId === undefined ||
      document.documentId === session.confirmationGrant.documentId) &&
    browserMutationResourceMatches(
      request.payload.action,
      request.payload.input as unknown as Record<string, unknown>,
      document.result,
      { expectedTargetUrl: session.target },
    )
  )
}

// eslint-disable-next-line complexity -- one npm origin boundary
async function handleNpmBoundedAction(
  request: BrowserBridgeRequest,
  session: BrowserBridgeSession,
) {
  const action = request.payload.action
  let result: BrowserBridgeActionResult
  if (
    ![
      'npm.account.read-page',
      'npm.verify-auth',
      'npm.versions.read',
      'npm.staged.read',
      'npm.staged.download',
    ].includes(action)
  ) {
    await clearNpmContext()
  }
  if (action === 'npm.account.read-page') {
    result = await npmAccountReadPage(session, request.payload.input)
  } else if (action === 'npm.advance-auth') {
    result = await npmAdvanceAuth(session, request.payload.input)
  } else if (action === 'npm.fill-login-credential') {
    result = await npmFillLoginCredential(
      session,
      request.payload.input as unknown as Record<string, unknown>,
    )
  } else if (action === 'npm.approval.cooldown') {
    result = await npmApprovalCooldown(session)
  } else if (action === 'npm.verify-auth') {
    result = await npmVerifyAuth(session, request.payload.input)
  } else if (action === 'npm.org.invite') {
    result = await npmOrgInvite(session, request.payload.input)
  } else if (action === 'npm.versions.read') {
    result = await npmVersionsRead(session, request.payload.input)
  } else if (action === 'npm.staged.read') {
    result = await npmStagedRead(session, request.payload.input)
  } else if (action === 'npm.staged.approve') {
    result = await npmStagedApprove(session, request.payload.input)
  } else if (action === 'npm.staged.download') {
    result = await npmStagedDownload(session, request.payload.input)
  } else {
    result = await npmPrepareCliGrant(session)
  }
  return response(request, {
    effect:
      result.advanced ||
      result.cooldownSelected ||
      result.selected ||
      (action === 'npm.staged.approve' && result.state === 'clicked') ||
      (action === 'npm.staged.download' && result.state === 'complete') ||
      (action === 'npm.org.invite' && result.outcome === 'invited')
        ? 'committed'
        : 'none',
    ok: true,
    result,
    sessionRevision: session.revision,
  })
}
async function dispatchAppleCertificateAction(
  action: string,
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  if (action === 'apple.certificate-option.read') {
    return await appleCertificateOptionRead(session, input.teamId)
  }
  if (action === 'apple.certificates.read') {
    return await appleCertificatesRead(session, input.teamId)
  }
  if (action === 'apple.team.switch') {
    return await appleTeamSwitch(session, input.teamId)
  }
  return await appleCertificateCreate(session, input)
}
async function dispatchAppleProfileAction(
  action: string,
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  if (action === 'apple.app-identifier.read') {
    return await appleAppIdentifierRead(session, input)
  }
  if (action === 'apple.app-identifier.register') {
    return await appleAppIdentifierRegister(session, input)
  }
  if (action === 'apple.profile.create') {
    return await appleProfileCreate(session, input)
  }
  if (action === 'apple.profile.delete') {
    return await appleProfileDelete(session, input)
  }
  if (action === 'apple.profile.download') {
    return await appleProfileDownload(session, input)
  }
  return await appleProfileRead(session, input)
}
function appleActionEffect(action: string, result: BrowserBridgeActionResult) {
  const readOnly = [
    'apple.app-identifier.read',
    'apple.certificate-option.read',
    'apple.certificates.read',
    'apple.profile.read',
  ].includes(action)
  if (readOnly) {
    return 'none'
  }
  const committed =
    action === 'apple.certificate.create' ||
    action === 'apple.team.switch' ||
    (action === 'apple.app-identifier.register' && result.state === 'ready') ||
    (action === 'apple.profile.delete' && result.state === 'absent') ||
    (action === 'apple.profile.create' && result.state === 'present') ||
    (action === 'apple.profile.download' && result.state === 'present')
  return committed ? 'committed' : 'none'
}
async function handleAppleAction(
  request: BrowserBridgeRequest,
  session: BrowserBridgeSession,
) {
  const action = request.payload.action
  const input = request.payload.input
  const result =
    action.startsWith('apple.profile') ||
    action.startsWith('apple.app-identifier')
      ? await dispatchAppleProfileAction(action, session, input)
      : await dispatchAppleCertificateAction(action, session, input)
  return response(request, {
    effect: appleActionEffect(action, result),
    ok: true,
    result,
    sessionRevision: session.revision,
  })
}
async function handleGithubActionsAccess(
  request: BrowserBridgeRequest,
  session: BrowserBridgeSession,
) {
  const result = await githubGhcrActionsAccess(
    session,
    request.payload.action,
    request.payload.input,
  )
  return response(request, {
    effect:
      result.outcome === 'verified'
        ? request.payload.action.endsWith('.apply')
          ? 'committed'
          : 'none'
        : result.outcome === 'unknown-effect'
          ? 'unknown'
          : 'none',
    ok: true,
    result,
    sessionRevision: session.revision,
  })
}
function githubGhcrEffect(
  input: BrowserBridgeInput,
  result: BrowserBridgeActionResult,
) {
  if (input.mode !== 'apply') {
    return 'none'
  }
  if (result.outcome === 'verified') {
    return 'committed'
  }
  return ['extension-failure', 'verification-timeout'].includes(
    result.outcome as string,
  )
    ? 'unknown'
    : 'none'
}
async function handleProviderAuthAction(
  request: BrowserBridgeRequest,
  session: BrowserBridgeSession,
) {
  const action = request.payload.action
  if (action === 'browser.otp-submit') {
    const result = await browserOtpSubmit(session)
    return response(request, {
      effect: 'none',
      ok: true,
      result,
      sessionRevision: session.revision,
    })
  }
  if (action === 'crates.oauth-authorize') {
    const result = await cratesOauthAuthorize(session)
    return response(request, {
      effect: result.state === 'authorized' ? 'committed' : 'none',
      ok: true,
      result,
      sessionRevision: session.revision,
    })
  }
  if (action === 'crates.token.bootstrap') {
    const result = await bootstrapCratesToken(session, {
      crates: request.payload.input.crates!,
      transport: request.payload.input.transport,
    })
    return response(request, {
      effect: result.state === 'sealed' ? 'committed' : 'none',
      ok: true,
      result,
      sessionRevision: session.revision,
    })
  }
  if (action === 'crates.token.commit') {
    const result = await commitCratesToken(
      session,
      String(request.payload.input.label),
    )
    return response(request, {
      effect: result.state === 'committed' ? 'committed' : 'none',
      ok: true,
      result,
      sessionRevision: session.revision,
    })
  }
  if (action === 'crates.trusted-publisher.configure') {
    const result = await configureTrustedPublisher(session, {
      crate: String(request.payload.input['crate']),
      environmentName: String(request.payload.input['environmentName']),
      repositoryName: String(request.payload.input['repositoryName']),
      repositoryOwner: String(request.payload.input['repositoryOwner']),
      workflowFilename: String(request.payload.input['workflowFilename']),
    })
    return response(request, {
      effect: result.state === 'configured' ? 'committed' : 'none',
      ok: true,
      result,
      sessionRevision: session.revision,
    })
  }
  if (action === 'socket.oauth-authorize') {
    const result = await socketOauthAuthorize(
      session,
      String(request.payload.input['expectedOrigin']),
    )
    return response(request, {
      effect: result.state === 'authorized' ? 'committed' : 'none',
      ok: true,
      result,
      sessionRevision: session.revision,
    })
  }
  if (action === 'fireworks.oauth-authorize') {
    const result = await fireworksOauthAuthorize(
      session,
      String(request.payload.input['expectedOrigin']),
    )
    return response(request, {
      effect: result.state === 'authorized' ? 'committed' : 'none',
      ok: true,
      result,
      sessionRevision: session.revision,
    })
  }
  return undefined
}

async function handleSessionAction(
  request: BrowserBridgeRequest,
  session: BrowserBridgeSession,
) {
  const providerAuth = await handleProviderAuthAction(request, session)
  if (providerAuth) {
    return providerAuth
  }
  if (request.payload.action.startsWith('apple.')) {
    return await handleAppleAction(request, session)
  }
  if (request.payload.action === 'depot.auth.observe') {
    const result = await depotAuthObserve(session)
    return response(request, {
      effect: 'none',
      ok: true,
      result,
      sessionRevision: session.revision,
    })
  }
  if (request.payload.action === 'depot.auth.advance') {
    const result = await depotAuthAdvance(session, request.payload.input)
    return response(request, {
      effect: 'none',
      ok: true,
      result,
      sessionRevision: session.revision,
    })
  }
  if (request.payload.action === 'mcp.oauth-authorize') {
    const result = await mcpOauthAuthorize(session, request.payload.input)
    return response(request, {
      effect: mcpActionEffect(result.state),
      ok: true,
      result,
      sessionRevision: session.revision,
    })
  }
  if (
    [
      'npm.account.read-page',
      'npm.advance-auth',
      'npm.fill-login-credential',
      'npm.approval.cooldown',
      'npm.org.invite',
      'npm.prepare-cli-grant',
      'npm.verify-auth',
      'npm.staged.download',
      'npm.staged.approve',
      'npm.staged.read',
      'npm.versions.read',
    ].includes(request.payload.action)
  ) {
    return await handleNpmBoundedAction(request, session)
  }
  if (request.payload.action.startsWith('github.')) {
    return await handleGithubAction(request, session)
  }
  if (
    [
      'npm.trusted-publisher.apply',
      'npm.trusted-publisher.permissions',
      'npm.trusted-publisher.read',
    ].includes(request.payload.action)
  ) {
    const result: BrowserBridgeActionResult = await npmTrustedPublisherAction(
      session,
      request.payload.action,
      request.payload.input,
    )
    return response(request, {
      effect: request.payload.action.endsWith('.read')
        ? 'none'
        : result.verified
          ? 'committed'
          : result['mutated']
            ? 'unknown'
            : 'none',
      ok: true,
      result,
      sessionRevision: session.revision,
    })
  }
  return response(request, { code: 'ACTION_NOT_SUPPORTED', ok: false })
}

async function handleGithubAction(
  request: BrowserBridgeRequest,
  session: BrowserBridgeSession,
) {
  if (request.payload.action === 'github.advance-auth') {
    const result = await githubAdvance(session)
    return response(request, {
      effect: result.action === 'clicked' ? 'committed' : 'none',
      ok: true,
      result,
      sessionRevision: session.revision,
    })
  }
  if (request.payload.action === 'github.continue-account') {
    const result = await githubContinueAccount(session, request.payload.input)
    return response(request, {
      effect: result.state === 'advanced' ? 'committed' : 'none',
      ok: true,
      result,
      sessionRevision: session.revision,
    })
  }
  if (request.payload.action === 'github.device-authorize') {
    const result = await githubDeviceAuthorize(session, request.payload.input)
    return response(request, {
      effect: result.state === 'advanced' ? 'committed' : 'none',
      ok: true,
      result,
      sessionRevision: session.revision,
    })
  }
  if (
    ['github.ghcr.delete-package', 'github.ghcr.flip-public'].includes(
      request.payload.action,
    )
  ) {
    const result = await githubGhcrAction(
      session,
      request.payload.action,
      request.payload.input,
    )
    return response(request, {
      effect: githubGhcrEffect(request.payload.input, result),
      ok: true,
      result,
      sessionRevision: session.revision,
    })
  }
  if (
    [
      'github.ghcr.actions-access.apply',
      'github.ghcr.actions-access.read',
    ].includes(request.payload.action)
  ) {
    return await handleGithubActionsAccess(request, session)
  }
  return response(request, { code: 'ACTION_NOT_SUPPORTED', ok: false })
}
async function handleSessionOtp(
  request: BrowserBridgeRequest,
  session: BrowserBridgeSession,
) {
  const payload = request.payload as Record<string, unknown>
  const realm = payload['realm']
  if (
    session.authCommand === 'mcp:auth' &&
    session.taskName !== `mcp-${String(payload['provider'])}-login`
  ) {
    return response(request, { code: 'OTP_TARGET_NOT_ALLOWED', ok: false })
  }
  if (
    !browserAuthActionAllowed(
      session.authCommand as BrowserAuthCommand | undefined,
      String(realm),
      'browser.otp-submit',
    )
  ) {
    return response(request, { code: 'OTP_TARGET_NOT_ALLOWED', ok: false })
  }
  try {
    if (request.operation === 'session.otp-inspect') {
      return response(request, {
        ok: true,
        result: await browserOtpInspectBound(session, {
          expectedRealm: String(realm),
        }),
        sessionRevision: session.revision,
      })
    }
    const result = await browserOtpSubmitBound(
      session,
      String(payload['subject']),
      String(payload['otp']),
      { expectedRealm: String(realm) },
    )
    return response(request, {
      ok: true,
      result,
      sessionRevision: session.revision,
    })
  } catch {
    return response(request, {
      code: 'OTP_ACTION_UNAVAILABLE',
      ok: false,
      sessionRevision: session.revision,
    })
  }
}

function isSessionOtpOperation(operation: string): boolean {
  return (
    operation === 'session.otp-inspect' || operation === 'session.otp-submit'
  )
}

async function handleSession(
  request: BrowserBridgeRequest,
  session: BrowserBridgeSession,
) {
  if (isSessionOtpOperation(request.operation)) {
    return handleSessionOtp(request, session)
  }
  if (
    request.operation === 'session.observe' ||
    request.operation === 'session.resume'
  ) {
    if (request.operation === 'session.resume') {
      session.revision += 1
    }
    const result = await observe(session, {
      includeStructured:
        request.operation === 'session.observe' &&
        request.payload['structured'] === true,
    })
    await saveSessions()
    return response(request, {
      ok: true,
      result,
      sessionRevision: session.revision,
    })
  }
  if (request.operation === 'session.action') {
    const unauthorized = await authorizeSessionAction(request, session)
    if (unauthorized) {
      return unauthorized
    }
    await updateSessionHelpState(session, 'applying')
    const revision = session.revision
    const result = await handleSessionAction(request, session)
    if (result.effect === 'committed' || result.effect === 'unknown') {
      await updateSessionHelpState(session, 'verifying')
    }
    if (result.effect === 'committed' && session.revision === revision) {
      session.revision += 1
      await saveSessions()
      return Object.assign({ __proto__: null }, result, {
        sessionRevision: session.revision,
      })
    }
    return result
  }
  if (request.operation === 'session.help') {
    return await requestHelp(request, session)
  }
  if (request.operation === 'session.cleanup') {
    const confirmed = await completeCleanup(session, {
      preserveTab: request.payload.preserveTab === true,
    })
    return confirmed
      ? response(request, {
          effect: 'committed',
          ok: true,
          result: { cleanup: 'confirmed' },
          sessionRevision: session.revision + 1,
        })
      : response(request, {
          code: 'CLEANUP_PENDING',
          ok: false,
          sessionRevision: session.revision,
        })
  }
  return response(request, { code: 'OPERATION_NOT_SUPPORTED', ok: false })
}
export function browserBridgeFailureEffect(request: BrowserBridgeRequest) {
  if (
    ['session.start', 'session.help', 'session.cleanup'].includes(
      request.operation,
    )
  ) {
    return 'unknown'
  }
  if (request.operation !== 'session.action') {
    return 'none'
  }
  const readOnlyActions = [
    'apple.app-identifier.read',
    'apple.certificate-option.read',
    'apple.certificates.read',
    'apple.profile.read',
    'depot.auth.observe',
    'github.ghcr.actions-access.read',
    'npm.account.read-page',
    'npm.staged.read',
    'npm.trusted-publisher.read',
    'npm.versions.read',
  ]
  return readOnlyActions.includes(request.payload.action) ? 'none' : 'unknown'
}

export function browserBridgeRequestIsReadOnly(request: BrowserBridgeRequest) {
  if (
    [
      'browser.readiness',
      'browser.status',
      'npm.context.read',
      'npm.context.status',
    ].includes(request.operation)
  ) {
    return true
  }
  return false
}
async function handleBrowserBridgeRequestCore(request: BrowserBridgeRequest) {
  const receipt =
    request.operation === 'session.otp-inspect' ||
    request.operation === 'session.otp-submit'
      ? undefined
      : replayMutationReceipt(request)
  if (receipt) {
    return receipt
  }
  return browserBridgeFailureEffect(request) === 'unknown'
    ? runBrowserMutationReceipt(request, () =>
        executeBrowserBridgeRequest(request),
      )
    : executeBrowserBridgeRequest(request)
}

async function executeBrowserBridgeRequest(request: BrowserBridgeRequest) {
  try {
    const selectedBrowserId = await browserId()
    if (request.payload.browserId !== selectedBrowserId) {
      return response(request, { code: 'WRONG_BROWSER', ok: false })
    }
    const utility = await handleBrowserUtilityRequest(request)
    if (utility) {
      return utility
    }
    const session = sessions.get(request.sessionId)
    if (!session) {
      return missingSessionResponse(request)
    }
    const admissionFailure = browserSessionAdmissionFailure(request, session)
    if (admissionFailure) {
      return response(request, { code: admissionFailure, ok: false })
    }
    const result = await handleSession(request, session)
    await recordBrowserBridgeResult(request, session, result)
    return result
  } catch (error) {
    const result = response(request, {
      code: error instanceof Error ? error.message : 'EXTENSION_FAILURE',
      effect: browserBridgeFailureEffect(request),
      ok: false,
    })
    if (result.effect === 'unknown') {
      const session = sessions.get(request.sessionId)
      if (session) {
        await updateSessionHelpState(session, 'unknown')
      }
    }
    return result
  }
}

function browserSessionAdmissionFailure(
  request: BrowserBridgeRequest,
  session: BrowserBridgeSession,
) {
  if (
    request.sessionRevision !== session.revision &&
    !isRetainedStaleCleanup(request, session)
  ) {
    return 'STALE_SESSION'
  }
  if (
    session.state === 'cleanup_pending' &&
    request.operation !== 'session.cleanup'
  ) {
    return 'CLEANUP_PENDING'
  }
  return undefined
}

function isRetainedStaleCleanup(
  request: BrowserBridgeRequest,
  session: BrowserBridgeSession,
): boolean {
  return (
    request.operation === 'session.cleanup' &&
    request.sessionRevision <= session.revision &&
    (request.payload.preserveTab === true ||
      session.preserveTab === true ||
      session.authCommand === 'npm:auth login')
  )
}

function missingSessionResponse(request: BrowserBridgeRequest) {
  return request.operation === 'session.cleanup'
    ? response(request, {
        effect: 'none',
        ok: true,
        result: { cleanup: 'confirmed' },
        sessionRevision: (request.sessionRevision ?? 0) + 1,
      })
    : response(request, { code: 'SESSION_NOT_FOUND', ok: false })
}

async function recordBrowserBridgeResult(
  request: BrowserBridgeRequest,
  session: BrowserBridgeSession,
  result: BrowserBridgeResponse,
) {
  if (result.effect !== 'committed' && result.effect !== 'unknown') {
    return
  }
  if (request.operation === 'session.action') {
    await updateSessionHelpState(
      session,
      result.effect === 'unknown' ? 'unknown' : 'completed',
    )
  }
}

let browserBridgeRequestQueue = Promise.resolve()

function dispatchAdmittedBrowserBridgeRequest(request: BrowserBridgeRequest) {
  if (
    request.operation === 'browser.readiness' ||
    request.operation === 'browser.recover' ||
    request.operation === 'browser.status' ||
    request.operation === 'session.cleanup' ||
    request.operation === 'session.help'
  ) {
    return handleBrowserBridgeRequestCore(request)
  }
  if (
    request.operation === 'session.action' ||
    request.operation === 'session.otp-inspect' ||
    request.operation === 'session.otp-submit'
  ) {
    return queueBrowserSessionAction(request.sessionId, async () =>
      handleBrowserBridgeRequestCore(request),
    )
  }
  const result = browserBridgeRequestQueue.then(async () =>
    handleBrowserBridgeRequestCore(request),
  )
  browserBridgeRequestQueue = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

export function handleBrowserBridgeRequest(request: BrowserBridgeRequest) {
  return initializeBrowserActivation().then(() => {
    if (
      !browserActivationEnabled() &&
      !browserBridgeRequestIsReadOnly(request)
    ) {
      return response(request, { code: 'BROWSER_BRIDGE_DISABLED', ok: false })
    }
    let release: () => void
    try {
      release = admitBrowserBridgeWork()
    } catch {
      return Promise.resolve(
        response(request, { code: 'BROWSER_MAINTENANCE_FENCED', ok: false }),
      )
    }
    return Promise.resolve()
      .then(() => dispatchAdmittedBrowserBridgeRequest(request))
      .finally(release)
  })
}
