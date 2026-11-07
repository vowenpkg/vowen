import { errorMessage } from '@fleet/lib-stable/errors/message'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'

import { browserTaskTarget } from './bridge/actions.mts'
import {
  browserOtpBinding,
  browserOtpInspectionIdentity,
  browserOtpTarget,
} from './bridge/otp.mts'
import { createBrowserTaskCleanup } from './bridge/cleanup.mts'
import type { BrowserTaskCleanupOptions } from './bridge/cleanup.mts'
import { readCredentialOtpCode } from '../../auth/otp/bindings.mts'
import { connectBrowserBridge } from './bridge/readiness.mts'
import { resolveNpmBrowserSelection } from '../../npm/browser/selection.mts'
import { parseBrowserHelpOutcome } from './bridge/human-help.mts'
import { sanitizeBrowserObservation } from './bridge/observe.mts'
import { sendBrowserBridgeRequest } from './bridge/transport.mts'
import { registerBrowserBridgeTask } from '../../setup/browser/activity.mts'
import type {
  BrowserAuthCommand,
  BrowserBridgeAction,
} from './bridge/protocol.mts'
import type { BrowserHelpOutcome } from './bridge/protocol.mts'
import type { BrowserBridgeResponse } from './bridge/protocol.mts'
import type { BrowserJevRawObservation } from './agent/jev/types.mts'
import {
  BROWSER_BRIDGE_ACTION_TIMEOUT_MS,
  browserActionNeedsConfirmation,
  browserAuthActionAllowed,
} from './bridge/protocol.mts'

const logger = getDefaultLogger()

export interface BrowserTask {
  action: (
    action: BrowserBridgeAction,
    input?: Record<string, unknown> | undefined,
  ) => Promise<Record<string, unknown>>
  submitBoundOtp?:
    | (() => Promise<{ state: 'submitted' | 'attended' }>)
    | undefined
  browserId: string
  cleanup: (options?: BrowserTaskCleanupOptions | undefined) => Promise<void>
  help: (
    reason: string,
    timeoutMs?: number | undefined,
  ) => Promise<{
    outcome: BrowserHelpOutcome
    panelLifecycleSupported?: boolean | undefined
    panelOpenCount?: number | undefined
    registeredViewKind?: 'panel' | 'tab' | undefined
    viewRegistrationCount?: number | undefined
  }>
  observe: () => Promise<ReturnType<typeof sanitizeBrowserObservation>>
  observeStructured?: (() => Promise<BrowserJevRawObservation>) | undefined
  sessionId: string
}

function browserHelpEvidence(
  result: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const panelOpenCount = result?.['panelOpenCount']
  const registeredViewKind = result?.['registeredViewKind']
  const viewRegistrationCount = result?.['viewRegistrationCount']
  return {
    __proto__: null,
    ...(typeof result?.['panelLifecycleSupported'] === 'boolean'
      ? { panelLifecycleSupported: result['panelLifecycleSupported'] }
      : {}),
    ...(typeof panelOpenCount === 'number' &&
    Number.isSafeInteger(panelOpenCount) &&
    panelOpenCount >= 0
      ? { panelOpenCount }
      : {}),
    ...(registeredViewKind === 'panel' || registeredViewKind === 'tab'
      ? { registeredViewKind }
      : {}),
    ...(typeof viewRegistrationCount === 'number' &&
    Number.isSafeInteger(viewRegistrationCount) &&
    viewRegistrationCount >= 0
      ? { viewRegistrationCount }
      : {}),
  }
}

function browserConfirmationFailureEvidence(response: BrowserBridgeResponse) {
  const code = response.error?.code
  const outcome = response.result?.['outcome']
  const knownCodes = [
    'APPROVAL_RESOURCE_MISMATCH',
    'BROWSER_DISCONNECTED',
    'BROWSER_NOT_CONNECTED',
    'EXTENSION_FAILURE',
    'HELP_ALREADY_PENDING',
    'INVALID_HELP_DEADLINE',
    'INVALID_REQUEST',
    'OPERATION_NOT_SUPPORTED',
    'REQUEST_ID_REUSED',
    'REQUEST_IN_FLIGHT',
    'SESSION_NOT_FOUND',
    'STALE_SESSION',
    'TAB_RECLAIMED',
    'TARGET_NOT_ALLOWED',
    'WRONG_BROWSER',
  ]
  return {
    __proto__: null,
    code: response.ok
      ? 'NONE'
      : typeof code === 'string' && knownCodes.includes(code)
        ? code
        : 'UNKNOWN_ERROR',
    effect: ['none', 'committed', 'unknown'].includes(response.effect)
      ? response.effect
      : 'unknown',
    outcome:
      typeof outcome === 'string' &&
      ['cancelled', 'completed', 'continued', 'timed_out'].includes(outcome)
        ? outcome
        : 'unknown',
    ...browserHelpEvidence(response.result),
  }
}

export async function assertBrowserBridgeReady(): Promise<void> {
  await connectBrowserBridge()
}

async function browserActionConfirmationId(config: {
  action: BrowserBridgeAction
  browserId: string
  input: Record<string, unknown>
  revision: number
  sessionId: string
  sourceFingerprint: string
}): Promise<{ id?: string | undefined; revision: number }> {
  const needsConfirmation = browserActionNeedsConfirmation(
    config.action,
    config.input,
  )
  if (!needsConfirmation) {
    const confirmation = { __proto__: null, revision: config.revision }
    return confirmation
  }
  logger.info(
    `Browser approval required: review ${config.action} in the Keel panel. Touch ID follows approval.`,
  )
  const confirmation = await sendBrowserBridgeRequest({
    operation: 'session.help',
    payload: {
      browserId: config.browserId,
      confirmationAction: config.action,
      confirmationInput: config.input,
      deadline: Date.now() + 300_000,
      reason: `Approve ${config.action} for this task.`,
    },
    sessionId: config.sessionId,
    sessionRevision: config.revision,
    sourceFingerprint: config.sourceFingerprint,
    timeoutMs: 305_000,
  })
  const revision = confirmation.sessionRevision ?? config.revision
  if (!confirmation.ok || confirmation.result?.['outcome'] !== 'completed') {
    const evidence = browserConfirmationFailureEvidence(confirmation)
    throw Object.assign(
      new Error(
        `browser action confirmation was not completed: ${JSON.stringify(evidence)}`,
      ),
      {
        code: evidence.code,
        confirmation: evidence,
        effect: evidence.effect,
        sessionRevision: revision,
      },
    )
  }
  const id = confirmation.result?.['helpId']
  if (typeof id !== 'string') {
    throw new Error('browser action confirmation identity is missing')
  }
  return { id, revision }
}

function browserBridgeResponseError(
  response: BrowserBridgeResponse,
  fallback: string,
): Error {
  return Object.assign(new Error(response.error?.message ?? fallback), {
    code: response.error?.code,
    effect: response.effect,
  })
}

async function resolveBrowserActionConfirmation(config: {
  action: BrowserBridgeAction
  authCommand?: BrowserAuthCommand | undefined
  authOrigin: string
  browserId: string
  input: Record<string, unknown>
  revision: number
  sessionId: string
  sourceFingerprint: string
}) {
  if (
    browserAuthActionAllowed(
      config.authCommand,
      config.authOrigin,
      config.action,
    )
  ) {
    return { __proto__: null, revision: config.revision }
  }
  return browserActionConfirmationId(config)
}

async function sendBrowserAction(config: {
  action: BrowserBridgeAction
  authCommand?: BrowserAuthCommand | undefined
  authAction: boolean
  browserId: string
  confirmationId?: string | undefined
  input: Record<string, unknown>
  revision: number
  sessionId: string
  sourceFingerprint: string
}) {
  const result = await sendBrowserBridgeRequest({
    operation: 'session.action',
    payload: {
      action: config.action,
      browserId: config.browserId,
      input: config.input,
      ...(config.authAction ? { authCommand: config.authCommand } : {}),
      ...(config.confirmationId
        ? { confirmationId: config.confirmationId }
        : {}),
    },
    sessionId: config.sessionId,
    sessionRevision: config.revision,
    sourceFingerprint: config.sourceFingerprint,
    timeoutMs: BROWSER_BRIDGE_ACTION_TIMEOUT_MS,
  })
  if (!result.ok) {
    throw browserBridgeResponseError(result, 'browser action failed')
  }
  return result
}

async function checkNpmBrowserActionAccount(config: {
  isNpmAuth: boolean
  action: BrowserBridgeAction
  input: Record<string, unknown>
  result: Record<string, unknown>
  cleanup: (options?: BrowserTaskCleanupOptions | undefined) => Promise<void>
}): Promise<void> {
  if (
    !config.isNpmAuth ||
    config.action !== 'npm.advance-auth' ||
    typeof config.input['account'] !== 'string' ||
    !config.input['account'] ||
    config.result['state'] !== 'mismatch'
  ) {
    return
  }
  await config.cleanup({ preserveTab: true }).catch(() => undefined)
  throw new Error(
    'npm browser account changed. Complete this grant with the saved npm account, then retry.',
  )
}

export async function startBrowserTask(config: {
  authCommand?: BrowserAuthCommand | undefined
  browserId?: string | undefined
  targetUrl: string
  taskName: string
}): Promise<BrowserTask> {
  const isNpmAuth = config.authCommand === 'npm:auth login'
  const targetHost = new URL(config.targetUrl).hostname.toLowerCase()
  const requiresNpmSelection =
    isNpmAuth || ['npmjs.com', 'www.npmjs.com'].includes(targetHost)
  const npmSelection = requiresNpmSelection
    ? await resolveNpmBrowserSelection({ browserId: config.browserId })
    : undefined
  if (requiresNpmSelection && !npmSelection) {
    throw new Error(
      'npm browser selection is required. Fix: run `pnpm run ai:drive:doctor`, then retry with `pnpm run npm:auth --browser-id <id> login`.',
    )
  }
  const preferredBrowserId = npmSelection?.browserId ?? config.browserId
  const releaseTask = await registerBrowserBridgeTask()
  let browserId: string
  let sourceFingerprint: string
  let response: BrowserBridgeResponse
  try {
    ;({ browserId, sourceFingerprint } = await connectBrowserBridge(
      preferredBrowserId
        ? {
            browserId: preferredBrowserId,
          }
        : {},
    ))
    response = await sendBrowserBridgeRequest({
      operation: 'session.start',
      payload: {
        browserId,
        targetUrl: browserTaskTarget(config.targetUrl),
        taskName: config.taskName,
        ...(config.authCommand ? { authCommand: config.authCommand } : {}),
      },
      sourceFingerprint,
    })
    if (!response.ok || typeof response.result?.['sessionId'] !== 'string') {
      throw browserBridgeResponseError(response, 'browser task failed to start')
    }
  } catch (error) {
    await releaseTask()
    throw error
  }
  const sessionId = response.result!['sessionId'] as string
  const activeSessionId = sessionId
  const authOrigin = new URL(config.targetUrl).origin
  let revision = response.sessionRevision ?? 0
  let boundOtpAttempted = false
  async function observeSession(structured = false) {
    const result = await sendBrowserBridgeRequest({
      operation: 'session.observe',
      payload: structured ? { browserId, structured: true } : { browserId },
      sessionId: activeSessionId,
      sessionRevision: revision,
      sourceFingerprint,
    })
    if (!result.ok) {
      throw new Error(result.error?.message ?? 'browser observe failed')
    }
    return result
  }
  const cleanup = createBrowserTaskCleanup({
    release: releaseTask,
    run: async (options?: BrowserTaskCleanupOptions | undefined) => {
      const opts = { __proto__: null, ...options } as typeof options
      const result = await sendBrowserBridgeRequest({
        operation: 'session.cleanup',
        payload: {
          browserId,
          ...(opts?.preserveTab === true ? { preserveTab: true } : {}),
        },
        sessionId,
        sessionRevision: revision,
        sourceFingerprint,
      })
      if (!result.ok || result.result?.['cleanup'] !== 'confirmed') {
        throw new Error('browser task cleanup is pending')
      }
    },
  })
  return {
    action: async (action, input = {}) => {
      const actionInput =
        isNpmAuth &&
        action === 'npm.advance-auth' &&
        npmSelection?.account &&
        !input['account']
          ? { ...input, account: npmSelection.account }
          : input
      let confirmation: { id?: string | undefined; revision: number }
      try {
        confirmation = await resolveBrowserActionConfirmation({
          authCommand: config.authCommand,
          authOrigin,
          action,
          browserId,
          input: actionInput,
          revision,
          sessionId,
          sourceFingerprint,
        })
      } catch (error) {
        if (
          typeof error === 'object' &&
          error !== null &&
          'sessionRevision' in error &&
          typeof error.sessionRevision === 'number'
        ) {
          revision = error.sessionRevision
        }
        throw error
      }
      revision = confirmation.revision
      if (confirmation.id) {
        logger.info(
          'Waiting for Touch ID. Keep Chrome in the foreground and approve the macOS prompt.',
        )
      }
      const authAction = browserAuthActionAllowed(
        config.authCommand,
        authOrigin,
        action,
      )
      const result = await sendBrowserAction({
        action,
        authCommand: config.authCommand,
        authAction,
        browserId,
        confirmationId: confirmation.id,
        input: actionInput,
        revision,
        sessionId,
        sourceFingerprint,
      })
      revision = result.sessionRevision ?? revision
      const actionResult = result.result ?? { __proto__: null }
      await checkNpmBrowserActionAccount({
        isNpmAuth,
        action,
        input: actionInput,
        result: actionResult,
        cleanup,
      })
      return actionResult
    },
    submitBoundOtp: async () => {
      const target = browserOtpTarget(config)
      if (boundOtpAttempted || !target) {
        return { __proto__: null, state: 'attended' }
      }
      const { provider, realm: requestedRealm } = target
      const inspected = await sendBrowserBridgeRequest({
        operation: 'session.otp-inspect',
        payload: { browserId, provider, realm: requestedRealm },
        sessionId,
        sessionRevision: revision,
        sourceFingerprint,
        timeoutMs: 15_000,
      }).catch(() => undefined)
      const identity = browserOtpInspectionIdentity(target, inspected)
      if (!identity) {
        return { __proto__: null, state: 'attended' }
      }
      const { realm, subject } = identity
      const binding = await browserOtpBinding(identity, config.authCommand)
      boundOtpAttempted = true
      if (!binding) {
        return { __proto__: null, state: 'attended' }
      }
      let otp: string | undefined
      try {
        otp = await readCredentialOtpCode(binding)
        if (!otp) {
          return { __proto__: null, state: 'attended' }
        }
        boundOtpAttempted = true
        const submitted = await sendBrowserBridgeRequest({
          operation: 'session.otp-submit',
          payload: { browserId, otp, provider, realm, subject },
          sessionId,
          sessionRevision: revision,
          sourceFingerprint,
          timeoutMs: 15_000,
        }).catch(() => undefined)
        return submitted?.ok && submitted.result?.['state'] === 'submitted'
          ? { __proto__: null, state: 'submitted' }
          : { __proto__: null, state: 'attended' }
      } finally {
        otp = undefined
      }
    },
    browserId,
    sessionId,
    cleanup,
    help: async (reason, timeoutMs = 300_000) => {
      logger.info(reason)
      const result = await sendBrowserBridgeRequest({
        operation: 'session.help',
        payload: { browserId, deadline: Date.now() + timeoutMs, reason },
        sessionId,
        sessionRevision: revision,
        sourceFingerprint,
        timeoutMs: timeoutMs + 5000,
      })
      if (!result.ok) {
        throw new Error(result.error?.message ?? 'browser help failed')
      }
      revision = result.sessionRevision ?? revision + 1
      return {
        __proto__: null,
        outcome: parseBrowserHelpOutcome(result.result?.['outcome']),
        ...browserHelpEvidence(result.result),
      }
    },
    observe: async () => {
      const result = await observeSession()
      return sanitizeBrowserObservation(
        result.result as unknown as Parameters<
          typeof sanitizeBrowserObservation
        >[0],
      )
    },
    observeStructured: async () => {
      const result = await observeSession(true)
      const structured = result.result?.['structured']
      if (
        structured === null ||
        typeof structured !== 'object' ||
        Array.isArray(structured)
      ) {
        throw new Error(
          'Browser structured observation is unavailable. Where: active browser bridge session. Saw: a missing or malformed DOM snapshot; wanted an object captured by the bridge extension. Fix: recapture the active task observation.',
        )
      }
      return structured as unknown as BrowserJevRawObservation
    },
  }
}

export async function submitBoundOtpOrAttend(
  task: BrowserTask,
): Promise<Record<string, unknown>> {
  const boundOtp = await task.submitBoundOtp?.()
  if (boundOtp?.state === 'submitted') {
    return { __proto__: null, challenge: 'otp' }
  }
  return await task.action('browser.otp-submit')
}

export async function withBrowserTask<T>(
  config: {
    authCommand?: BrowserAuthCommand | undefined
    targetUrl: string
    taskName: string
  },
  run: (task: BrowserTask) => Promise<T>,
): Promise<T> {
  const task = await startBrowserTask(config)
  let result: T
  try {
    result = await run(task)
  } catch (error) {
    try {
      await task.cleanup()
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `Browser task failed. Where: browser bridge. Saw: ${errorMessage(error)}; cleanup also failed. Fix: run \`pnpm run ai:drive:doctor\` and inspect the task window.`,
        { cause: error },
      )
    }
    throw error
  }
  await task.cleanup()
  return result
}
