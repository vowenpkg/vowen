import {
  browserMutationDigest,
  browserMutationResourceMatches,
  browserMutationSummary,
} from '../confirmation.mts'
import { BROWSER_BRIDGE_CONFIRMATION_GRANT_TIMEOUT_MS } from '../protocol.mts'
import { extensionChrome } from './chrome.mts'
import type { BrowserBridgeRecord } from './chrome.mts'
import {
  browserHelpKey,
  mutateBrowserHelpRecord,
  storeBrowserHelpRecord,
  waitForBrowserHelpRecords,
} from './help-records.mts'
import {
  completeCleanup,
  ownedTab,
  response,
  safeTarget,
  saveSessions,
  sessions,
  updateSessionHelpState,
} from './state.mts'
import type {
  BrowserBridgeInput,
  BrowserBridgeRequest,
  BrowserBridgeSession,
} from './types.mts'

export const pendingHelp = new Map<string, (outcome: string) => void>()
export const pendingHelpSessions = new Map<string, string>()
const pendingHelpDeadlines = new Map<string, number>()
export const pendingHelpCompletions = new Map<string, Promise<void>>()
const terminalHelpOutcomes = new Map<string, string>()
let activeHelpId: string | undefined
export const helpKey = browserHelpKey

function approvalResource(input: Record<string, unknown>): string {
  return String(
    input['packageName'] ??
      input['bundleIdentifier'] ??
      input['profileName'] ??
      input['teamId'] ??
      input['org'] ??
      'browser task',
  )
}

function rememberTerminalHelpOutcome(helpId: string, outcome: string) {
  terminalHelpOutcomes.set(helpId, outcome)
  if (terminalHelpOutcomes.size > 32) {
    terminalHelpOutcomes.delete(terminalHelpOutcomes.keys().next().value!)
  }
}

export function pendingHelpSession(helpId: string) {
  const sessionId = pendingHelpSessions.get(helpId)
  return sessionId && pendingHelp.has(helpId)
    ? sessions.get(sessionId)
    : undefined
}

export function pendingHelpForTab(tabId: number) {
  if (!activeHelpId) {
    return undefined
  }
  const session = pendingHelpSession(activeHelpId)
  return session?.tabId === tabId
    ? { helpId: activeHelpId, session }
    : undefined
}

export async function recoverAbandonedHelp() {
  const helpId = activeHelpId
  if (!helpId) {
    return { __proto__: null, cleanup: 'confirmed', recovered: false }
  }
  const session = pendingHelpSession(helpId)
  const completion = pendingHelpCompletions.get(helpId)
  const resolution = await resolvePendingHelp(helpId, 'cancelled')
  if (!resolution.ok || !completion) {
    return { __proto__: null, cleanup: 'pending', recovered: false }
  }
  await completion
  if (!session) {
    return { __proto__: null, cleanup: 'confirmed', recovered: true }
  }
  return {
    __proto__: null,
    cleanup: (await completeCleanup(session)) ? 'confirmed' : 'pending',
    recovered: true,
  }
}

async function prepareHelpConfirmation(
  request: BrowserBridgeRequest,
  session: BrowserBridgeSession,
) {
  const action = request.payload.confirmationAction
  const input = request.payload.confirmationInput
  if (!action || !input) {
    return {
      __proto__: null,
      confirmation: undefined,
      confirmationInput: input,
      documentId: undefined,
      matchesResource: true,
    }
  }
  const confirmationInput = input as unknown as Record<string, unknown>
  const confirmation = {
    __proto__: null,
    action,
    digest: await browserMutationDigest(action, confirmationInput),
    summary: browserMutationSummary(action, confirmationInput),
  }
  const { 0: document } = await extensionChrome.scripting.executeScript({
    target: { tabId: session.tabId },
    func: () => location.href,
  })
  return {
    __proto__: null,
    confirmation,
    confirmationInput: input,
    documentId: document.documentId,
    matchesResource: browserMutationResourceMatches(
      action,
      confirmationInput,
      document.result,
      { expectedTargetUrl: session.target },
    ),
  }
}

function browserHelpInterruption(state: string, deadline: number) {
  if (state === 'cleanup_pending') {
    return 'cancelled'
  }
  return deadline <= Date.now() ? 'timed_out' : undefined
}

export async function requestHelp(
  request: BrowserBridgeRequest,
  session: BrowserBridgeSession,
) {
  if (activeHelpId !== undefined) {
    return response(request, { code: 'HELP_ALREADY_PENDING', ok: false })
  }
  const deadline = Number(request.payload.deadline)
  if (!Number.isSafeInteger(deadline) || deadline <= Date.now()) {
    return response(request, { code: 'INVALID_HELP_DEADLINE', ok: false })
  }
  const helpId = crypto.randomUUID()
  activeHelpId = helpId
  try {
    const tab = await ownedTab(session)
    const targetUrl = safeTarget(tab.url || session.target)
    const prepared = await prepareHelpConfirmation(request, session)
    if (!prepared.matchesResource) {
      return response(request, {
        code: 'APPROVAL_RESOURCE_MISMATCH',
        ok: false,
      })
    }
    const { confirmation, confirmationInput, documentId } = prepared
    const interruption = browserHelpInterruption(session.state, deadline)
    if (interruption) {
      return response(request, { code: interruption.toUpperCase(), ok: false })
    }
    const details = {
      deadline,
      helpId,
      panelLifecycleSupported: false,
      panelOpenCount: 0,
      reason: request.payload.reason,
      sessionId: session.sessionId,
      sessionRevision: session.revision,
      target: new URL(session.target).origin,
      taskName: session.taskName,
      state: 'waiting',
      viewRegistrationCount: 0,
      kind: confirmation ? 'mutation' : 'guidance',
      targetContext: {
        browserId: session.browserId,
        documentId: documentId ?? `${session.tabId}:${targetUrl}`,
        origin: new URL(session.target).origin,
        tabId: session.tabId,
        url: targetUrl,
        windowId: session.windowId,
      },
      ...(confirmation
        ? {
            confirmationDigest: confirmation.digest,
            confirmationSummary: confirmation.summary,
            action: confirmation.action,
            resource: approvalResource(
              confirmationInput as unknown as Record<string, unknown>,
            ),
          }
        : {}),
    }
    session.state = 'awaiting_help'
    session.helpId = helpId
    await storeBrowserHelpRecord(helpId, details)
    await saveSessions()
    return await completeResolvedHelp(
      request,
      session,
      helpId,
      targetUrl,
      'completed',
      {
        confirmation,
        confirmationInput,
        documentId,
      },
    )
  } finally {
    activeHelpId = undefined
  }
}

async function completeResolvedHelp(
  request: BrowserBridgeRequest,
  session: BrowserBridgeSession,
  helpId: string,
  targetUrl: string,
  outcome: unknown,
  config: {
    confirmation?: { action: string; digest: string } | undefined
    confirmationInput?: BrowserBridgeInput | undefined
    documentId?: string | undefined
  },
) {
  if (session.state !== 'cleanup_pending') {
    session.state = 'active'
  }
  if (
    outcome === 'completed' &&
    config.confirmation &&
    config.confirmationInput
  ) {
    session.confirmationGrant = {
      action: config.confirmation.action,
      digest: config.confirmation.digest,
      documentId: config.documentId,
      expiresAt: Date.now() + BROWSER_BRIDGE_CONFIRMATION_GRANT_TIMEOUT_MS,
      id: helpId,
      resource: approvalResource(
        config.confirmationInput as unknown as Record<string, unknown>,
      ),
      target: targetUrl,
    }
    await updateSessionHelpState(session, 'approval-recorded')
  } else {
    await updateSessionHelpState(
      session,
      outcome === 'timed_out' ? 'expired' : String(outcome),
    )
  }
  session.revision += 1
  await saveSessions()
  await waitForBrowserHelpRecords()
  const storedHelp = await extensionChrome.storage.local.get(helpKey)
  const records = storedHelp[helpKey]
  const details =
    typeof records === 'object' && records !== null
      ? (Reflect.get(records, helpId) as BrowserBridgeRecord | undefined)
      : undefined
  const registeredViewKind = details?.['registeredViewKind']
  const viewRegistrationCount = details?.['viewRegistrationCount']
  const panelOpenCount = details?.['panelOpenCount']
  const panelLifecycleSupported = details?.['panelLifecycleSupported'] === true
  return response(request, {
    effect: 'committed',
    ok: true,
    result: {
      helpId,
      outcome,
      ...(typeof registeredViewKind === 'string' ? { registeredViewKind } : {}),
      viewRegistrationCount:
        typeof viewRegistrationCount === 'number' ? viewRegistrationCount : 0,
      panelOpenCount: typeof panelOpenCount === 'number' ? panelOpenCount : 0,
      panelLifecycleSupported,
    },
    sessionRevision: session.revision,
  })
}

export async function resolvePendingHelp(helpId: string, outcome: string) {
  const previous = terminalHelpOutcomes.get(helpId)
  if (previous) {
    return { __proto__: null, ok: true, state: previous, winner: false }
  }
  const resolve = pendingHelp.get(helpId)
  const reserved = pendingHelpSessions.has(helpId)
  if (
    (!resolve && !reserved) ||
    !['cancelled', 'completed', 'timed_out'].includes(outcome)
  ) {
    return {
      __proto__: null,
      code: 'HELP_RESOLUTION_UNAVAILABLE',
      ok: false,
    }
  }
  const expired = (pendingHelpDeadlines.get(helpId) ?? 0) <= Date.now()
  const settledOutcome = expired ? 'timed_out' : outcome
  const state = settledOutcome === 'timed_out' ? 'expired' : settledOutcome
  rememberTerminalHelpOutcome(helpId, state)
  let persisted = true
  try {
    await mutateBrowserHelpRecord(helpId, details => {
      details['state'] = state
      details['resolvedAt'] = Date.now()
    })
  } catch {
    persisted = false
  } finally {
    resolve?.(settledOutcome)
  }
  return { __proto__: null, ok: persisted, state, winner: true }
}
