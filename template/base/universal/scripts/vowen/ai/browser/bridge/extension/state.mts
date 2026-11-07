import {
  helpKey,
  pendingHelp,
  pendingHelpCompletions,
  pendingHelpSessions,
  resolvePendingHelp,
} from './help-state.mts'
import {
  inspectMutationReceipts,
  restoreMutationReceipts,
} from './mutation-receipts.mts'
export {
  completeBrowserSessionPreservation,
  hasBrowserSessionPreservationMarker,
  readBrowserSessionPreservationMarker,
  recordBrowserSessionPreservation,
} from './session/preservation.mts'
export {
  helpKey,
  pendingHelp,
  pendingHelpSession,
  pendingHelpForTab,
  recoverAbandonedHelp,
  requestHelp,
  resolvePendingHelp,
} from './help-state.mts'
export {
  replayMutationReceipt,
  saveMutationReceipt,
} from './mutation-receipts.mts'
import type { BrowserBridgeRequest, BrowserBridgeSession } from './types.mts'
import { MILLISECONDS_PER_SECOND } from '@fleet/lib-stable/constants/time'
import { sleep } from '@fleet/lib-stable/promises/timers'
import { extensionChrome } from './chrome.mts'
import { cleanupBrowserSession } from './session/cleanup.mts'
import { createBrowserSessionReconciler } from './session/reconcile.mts'
import {
  browserSessionsKey,
  persistBrowserSessions,
} from './session/storage.mts'
export { browserId } from './session/storage.mts'
import { createBrowserSessionRestoration } from './session/restoration.mts'
import { createBrowserMaintenanceReadiness } from './session/readiness.mts'
import { createBrowserSessionDiagnostics } from './session/diagnostics.mts'
import { response } from './response.mts'
export { response } from './response.mts'
import { captureBrowserJevDom } from './jev/observation.mts'
import { mutateBrowserHelpRecord } from './help-records.mts'
import {
  inspectRequiredExtensions,
  requiredExtensionsFailure,
} from './readiness.mts'
import {
  assertAllowedBrowserTarget,
  isSlackMcpOAuthCallbackUrl,
  redactBrowserUrl,
} from '../policy.mts'
import {
  BROWSER_BRIDGE_ALLOWED_ORIGINS,
  BROWSER_BRIDGE_NATIVE_HOST,
} from '../policy.mts'
import {
  browserSessionMarkerIsActive,
  notifyBrowserSessionMarker,
} from './session/markers.mts'

export const hostName = BROWSER_BRIDGE_NATIVE_HOST
export const sessions = new Map<string, BrowserBridgeSession>()
export const browserStatePollMs = MILLISECONDS_PER_SECOND / 10
const observationTimeoutMs = 10 * MILLISECONDS_PER_SECOND
let sessionsUnavailable = false
const sessionReconciler = createBrowserSessionReconciler({
  sessions,
  hasPendingHelp: sessionId =>
    [...pendingHelpSessions.values()].includes(sessionId),
  saveSessions,
})

const sessionDiagnostics = createBrowserSessionDiagnostics(sessionReconciler)
export function reconcileRestoredSessions() {
  return sessionDiagnostics.reconcile()
}
export function browserSessionReconciliationDiagnostics() {
  return sessionDiagnostics.diagnostics()
}
export function browserMaintenanceReadiness(): {
  safe: boolean
  reason?: string | undefined
} {
  return readBrowserMaintenanceReadiness()
}

const readBrowserMaintenanceReadiness = createBrowserMaintenanceReadiness({
  hasPendingHelp: () => pendingHelp.size > 0,
  inspectReceipts: inspectMutationReceipts,
  reconciliationUnsafe: () => sessionReconciler.unsafe,
  sessionsUnavailable: () => sessionsUnavailable,
})

export function sessionMarkerActiveForTab(tabId: number, windowId: number) {
  return browserSessionMarkerIsActive(sessions, tabId, windowId)
}

export async function notifySessionMarker(
  session: BrowserBridgeSession,
  markerState: 'active' | 'inactive',
  options?: { retry?: boolean | undefined } | undefined,
) {
  return notifyBrowserSessionMarker(sessions, session, markerState, options)
}

export function safeTarget(raw: string) {
  try {
    return redactBrowserUrl(raw)
  } catch {
    throw new Error('TARGET_NOT_ALLOWED')
  }
}

export function saveSessions() {
  return persistBrowserSessions(sessions)
}

export async function updateSessionHelpState(
  session: BrowserBridgeSession,
  state: string,
) {
  if (!session.helpId) {
    return
  }
  await mutateBrowserHelpRecord(session.helpId, details => {
    details['state'] = state
  })
}
async function restoreSessionsCore(preserve = false) {
  sessionsUnavailable = true
  await restoreMutationReceipts()
  const stored = await extensionChrome.storage.local.get(browserSessionsKey)
  const records =
    stored[browserSessionsKey] === undefined ? [] : stored[browserSessionsKey]
  const sessionIds = new Set<string>()
  if (
    !Array.isArray(records) ||
    records.some(
      record =>
        !record ||
        !['sessionId', 'browserId', 'target', 'taskName', 'state'].every(
          key => typeof record[key] === 'string' && record[key].length > 0,
        ) ||
        !['revision', 'tabId', 'windowId'].every(
          key => Number.isSafeInteger(record[key]) && record[key] >= 0,
        ) ||
        typeof record.artifacts !== 'object' ||
        record.artifacts === null ||
        Array.isArray(record.artifacts),
    )
  ) {
    throw new Error(
      'Browser sessions are invalid. Where: Chrome local storage. Saw incomplete session records; wanted persisted browser sessions. Fix: inspect active browser work before repairing bridge state.',
    )
  }
  let recoveredHelp = false
  for (const record of records) {
    if (sessionIds.has(record.sessionId)) {
      throw new Error(
        'Browser sessions are invalid. Where: Chrome local storage. Saw duplicate session identities; wanted unique browser sessions. Fix: inspect active browser work before repairing bridge state.',
      )
    }
    sessionIds.add(record.sessionId)
  }
  for (const record of records) {
    if (!preserve && record.state === 'awaiting_help') {
      record.state = 'cleanup_pending'
      recoveredHelp = true
    }
    const restored = sessions.get(record.sessionId) ?? record
    sessions.set(record.sessionId, restored)
    sessionReconciler.remember(restored)
  }
  if (recoveredHelp) {
    await extensionChrome.storage.local.remove(helpKey)
    await saveSessions()
  }
  if (!preserve) {
    await reconcileRestoredSessions()
    for (const session of sessions.values()) {
      if (session.state === 'cleanup_pending') {
        await completeCleanup(session)
      } else {
        void notifySessionMarker(session, 'active')
      }
    }
  }
  sessionsUnavailable = false
}

export async function restoreSessions(): Promise<void> {
  await ensureBrowserSessionsRestored()
}

const browserSessionRestoration = createBrowserSessionRestoration(
  async preserve => {
    await extensionChrome.storage.local.setAccessLevel?.({
      accessLevel: 'TRUSTED_CONTEXTS',
    })
    await restoreSessionsCore(preserve)
  },
)

export function ensureBrowserSessionsRestored(): Promise<void> {
  return browserSessionRestoration.ensureRestored()
}

export function ensureBrowserSessionsPreserved(): Promise<void> {
  return browserSessionRestoration.ensurePreserved()
}

export function prepareBrowserSessionsRestorationSelection(): {
  reject(error: unknown): void
  resolve(preserve: boolean): void
} {
  return browserSessionRestoration.prepareSelection()
}
export async function ownedTab(
  session: BrowserBridgeSession,
  options?:
    | {
        allowMcpOAuthCallback?: boolean | undefined
        allowNavigationPlaceholder?: boolean | undefined
      }
    | undefined,
) {
  const config: {
    __proto__: null
    allowMcpOAuthCallback?: boolean | undefined
    allowNavigationPlaceholder?: boolean | undefined
  } = {
    __proto__: null,
    ...options,
  }
  const { allowNavigationPlaceholder = false } = config
  const tab = await extensionChrome.tabs.get(session.tabId)
  if (tab.windowId !== session.windowId) {
    throw new Error('TAB_RECLAIMED')
  }
  const allowedMcpOAuthCallback =
    config.allowMcpOAuthCallback === true &&
    session.authCommand === 'mcp:auth' &&
    tab.url !== undefined &&
    isSlackMcpOAuthCallbackUrl(tab.url)
  if (
    tab.url &&
    !(allowNavigationPlaceholder && tab.url === 'about:blank') &&
    !allowedMcpOAuthCallback
  ) {
    safeTarget(tab.url)
  }
  return tab
}
async function waitForObservationNavigation(session: BrowserBridgeSession) {
  const deadline = Date.now() + observationTimeoutMs
  do {
    const tab = await ownedTab(session, { allowNavigationPlaceholder: true })
    if (Date.now() >= deadline) {
      break
    }
    if (tab.pendingUrl) {
      safeTarget(tab.pendingUrl)
    }
    if (tab.url && tab.url !== 'about:blank') {
      safeTarget(tab.url)
      if (tab.status === 'complete' && !tab.pendingUrl) {
        return
      }
    }
    await sleep(
      Math.min(browserStatePollMs, Math.max(0, deadline - Date.now())),
    )
  } while (Date.now() < deadline)
  throw new Error('OBSERVATION_NAVIGATION_TIMEOUT')
}
export async function observe(
  session: BrowserBridgeSession,
  options?: { includeStructured?: boolean | undefined } | undefined,
) {
  const configuration = { __proto__: null, ...options }
  const { includeStructured = false } = configuration

  await waitForObservationNavigation(session)
  if (includeStructured) {
    const {
      0: { documentId: injectedDocumentId, result },
    } = await extensionChrome.scripting.executeScript({
      args: [{ allowedOrigins: BROWSER_BRIDGE_ALLOWED_ORIGINS }],
      target: { tabId: session.tabId },
      func: captureBrowserJevDom,
    })
    return {
      __proto__: null,
      authenticated: result?.authenticated,
      documentId: injectedDocumentId ?? result?.documentId,
      url: safeTarget(result.url),
      revision: session.revision,
      structured: {
        ...result,
        documentId: injectedDocumentId ?? result?.documentId,
        sessionId: session.sessionId,
        sessionRevision: session.revision,
      },
    }
  }
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    args: [BROWSER_BRIDGE_ALLOWED_ORIGINS],
    target: { tabId: session.tabId },
    func: (allowedOrigins: readonly string[]) => {
      if (!allowedOrigins.includes(location.origin)) {
        throw new Error('TARGET_NOT_ALLOWED')
      }
      return {
        __proto__: null,
        authenticated:
          location.origin === 'https://github.com'
            ? Boolean(
                document.querySelector<HTMLMetaElement>(
                  'meta[name="user-login"]',
                )?.content,
              )
            : Boolean(
                document.querySelector(
                  'a[href^="/settings/"],button[aria-label*="account" i],[data-testid="user-menu"]',
                ),
              ),
        documentId: `${location.origin}${location.pathname}`.slice(0, 128),
        url: `${location.origin}${location.pathname}`,
      }
    },
  })
  return {
    __proto__: null,
    authenticated: result?.authenticated,
    documentId: result?.documentId,
    url: safeTarget(result.url),
    revision: session.revision,
  }
}
export async function startSession(request: BrowserBridgeRequest) {
  let navigationTarget
  try {
    navigationTarget = assertAllowedBrowserTarget(
      request.payload.targetUrl,
    ).href
  } catch {
    return response(request, { code: 'TARGET_NOT_ALLOWED', ok: false })
  }
  const readiness = await inspectRequiredExtensions()
  const readinessFailure = requiredExtensionsFailure(readiness)
  if (readinessFailure) {
    return response(request, {
      code: readinessFailure,
      ok: false,
      result: { readiness },
    })
  }
  let group: { id: number; windowId: number }
  try {
    group = await ensureAiDrivenTabGroup()
  } catch {
    return response(request, { code: 'TAB_GROUP_CREATION_FAILED', ok: false })
  }
  const createdTab = await extensionChrome.tabs.create?.({
    active: true,
    url: navigationTarget,
    windowId: group.windowId,
  })
  const tabId = createdTab?.id
  if (tabId === undefined) {
    return response(request, { code: 'WINDOW_CREATION_FAILED', ok: false })
  }
  const session = {
    artifacts: {},
    ...(typeof request.payload.authCommand === 'string'
      ? { authCommand: request.payload.authCommand }
      : {}),
    browserId: request.payload.browserId,
    preserveTab: request.payload.authCommand === 'npm:auth login',
    revision: 0,
    sessionId: crypto.randomUUID(),
    sharedTabGroup: true,
    state: 'active',
    tabId,
    target: redactBrowserUrl(navigationTarget),
    taskName: request.payload.taskName,
    windowId: group.windowId,
  }
  try {
    await extensionChrome.tabs.group({
      groupId: group.id,
      tabIds: [tabId],
    })
  } catch {
    sessions.set(session.sessionId, session)
    const cleaned = await completeCleanup(session)
    return response(request, {
      code: cleaned ? 'TAB_GROUP_CREATION_FAILED' : 'TAB_GROUP_CLEANUP_PENDING',
      ok: false,
    })
  }
  sessions.set(session.sessionId, session)
  await saveSessions()
  await notifySessionMarker(session, 'active', { retry: true })
  return response(request, {
    effect: 'committed',
    ok: true,
    result: { sessionId: session.sessionId, tabId, windowId: group.windowId },
    sessionRevision: 0,
  })
}

const aiDrivenTabGroupTitle = 'ai:driven'
let aiDrivenTabGroupPromise:
  | Promise<{ id: number; windowId: number }>
  | undefined

async function ensureAiDrivenTabGroup() {
  const groups = await extensionChrome.tabGroups.query({
    title: aiDrivenTabGroupTitle,
  })
  const { 0: existing } = groups
  if (existing) {
    return { __proto__: null, id: existing.id, windowId: existing.windowId }
  }
  if (aiDrivenTabGroupPromise) {
    return aiDrivenTabGroupPromise
  }
  aiDrivenTabGroupPromise = createAiDrivenTabGroup()
  try {
    return await aiDrivenTabGroupPromise
  } finally {
    aiDrivenTabGroupPromise = undefined
  }
}

async function createAiDrivenTabGroup() {
  const window = await extensionChrome.windows.create({
    focused: true,
    type: 'normal',
    url: 'about:blank',
  })
  const anchorTabId = window.tabs?.[0]?.id
  if (window.id === undefined || anchorTabId === undefined) {
    if (window.id !== undefined) {
      await extensionChrome.windows.remove(window.id).catch(() => {})
    }
    throw new Error('TAB_GROUP_CREATION_FAILED')
  }
  try {
    const id = await extensionChrome.tabs.group({ tabIds: [anchorTabId] })
    await extensionChrome.tabGroups.update(id, {
      title: aiDrivenTabGroupTitle,
    })
    return { __proto__: null, id, windowId: window.id }
  } catch (error) {
    await extensionChrome.windows.remove(window.id).catch(() => {})
    throw error
  }
}

export async function completeCleanup(
  session: BrowserBridgeSession,
  options?: { preserveTab?: boolean | undefined } | undefined,
) {
  const opts = { __proto__: null, ...options } as typeof options
  return cleanupBrowserSession(session, {
    preserveTab: opts?.preserveTab,
    sessions,
    saveSessions,
    notifyInactive: () => notifySessionMarker(session, 'inactive'),
    cancelHelp: async () => {
      const completions: Array<Promise<void>> = []
      for (const [helpId, sessionId] of pendingHelpSessions) {
        if (sessionId === session.sessionId) {
          const completion = pendingHelpCompletions.get(helpId)
          if (completion) {
            completions.push(completion)
          }
          await resolvePendingHelp(helpId, 'cancelled')
        }
      }
      await Promise.all(completions)
    },
  })
}
