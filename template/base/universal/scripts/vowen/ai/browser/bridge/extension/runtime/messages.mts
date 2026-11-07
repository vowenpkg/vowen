import { extensionChrome } from '../chrome.mts'
import type { BrowserBridgeRecord } from '../chrome.mts'
import { admitBrowserBridgeWork } from '../lifecycle.mts'
import { browserActivationEnabled } from '../activation.mts'
import { focusPendingHelp } from '../help-focus.mts'
import { waitForBrowserHelpRecords } from '../help-records.mts'
import {
  handleNavigatorPanelOpened,
  navigatorViewDocumentIdentity,
  recordNavigatorHelpView,
} from '../navigator/lifecycle.mts'
import { assertAllowedBrowserTarget } from '../../policy.mts'
import {
  pendingHelpSession,
  resolvePendingHelp,
  sessionMarkerActiveForTab,
} from '../state.mts'
import {
  clearStoredHelpHistory,
  contentHelpContext,
  contentHelpId,
  currentPendingHelp,
  extensionNavigatorView,
  hideHelpLauncher,
  isNavigatorPanel,
  openHelpView,
  storedHelpDetails,
  storedHelpHistory,
} from './help.mts'

type RuntimeMessageSender = Parameters<
  Parameters<typeof extensionChrome.runtime.onMessage.addListener>[0]
>[1]

function markerSenderHasValidIdentity(sender: RuntimeMessageSender): boolean {
  const tab = sender.tab
  if (
    sender.id !== extensionChrome.runtime.id ||
    sender.frameId !== 0 ||
    typeof tab?.id !== 'number' ||
    typeof tab.windowId !== 'number' ||
    !sender.url ||
    !tab.url
  ) {
    return false
  }
  try {
    const documentUrl = assertAllowedBrowserTarget(sender.url)
    const currentTabUrl = assertAllowedBrowserTarget(tab.url)
    if (documentUrl.origin !== currentTabUrl.origin) {
      return false
    }
  } catch {
    return false
  }
  return true
}

function markerSenderIsOwned(sender: RuntimeMessageSender): boolean {
  const tab = sender.tab
  return Boolean(
    markerSenderHasValidIdentity(sender) &&
    typeof tab?.id === 'number' &&
    typeof tab.windowId === 'number' &&
    sessionMarkerActiveForTab(tab.id, tab.windowId),
  )
}

function runtimeMessageAccess(
  message: BrowserBridgeRecord,
  sender: RuntimeMessageSender,
): 'read' | 'write' | undefined {
  if (message.operation === 'session.marker.status') {
    return 'read'
  }
  if (
    ['help.history', 'help.current'].includes(String(message.operation)) &&
    isNavigatorPanel(sender)
  ) {
    return 'read'
  }
  if (message.operation === 'help.clearHistory' && isNavigatorPanel(sender)) {
    return 'write'
  }
  const navigatorAccess = navigatorMessageAccess(message, sender)
  if (navigatorAccess) {
    return navigatorAccess
  }
  if (message.operation === 'help.status') {
    return contentHelpId(message, sender) ? 'read' : undefined
  }
  if (message.operation === 'help.open') {
    return contentHelpId(message, sender) ? 'write' : undefined
  }
  return undefined
}

function navigatorMessageAccess(
  message: BrowserBridgeRecord,
  sender: RuntimeMessageSender,
): 'read' | 'write' | undefined {
  if (!extensionNavigatorView(sender)) {
    return undefined
  }
  if (message.operation === 'help.details') {
    return 'read'
  }
  if (
    ['help.view', 'help.focus', 'help.resolve'].includes(
      String(message.operation),
    )
  ) {
    return 'write'
  }
  if (
    typeof message.outcome === 'string' &&
    ['completed', 'cancelled'].includes(message.outcome)
  ) {
    return 'write'
  }
  return undefined
}

function handleSessionMarkerMessage(
  message: BrowserBridgeRecord,
  sender: RuntimeMessageSender,
  sendResponse: (response?: unknown | undefined) => void,
  restoreSessions: () => Promise<void>,
) {
  if (message.operation !== 'session.marker.status') {
    return undefined
  }
  if (!markerSenderHasValidIdentity(sender)) {
    sendResponse({ __proto__: null, active: false })
    return false
  }
  restoreSessions()
    .then(() =>
      sendResponse({ __proto__: null, active: markerSenderIsOwned(sender) }),
    )
    .catch(() => sendResponse({ __proto__: null, active: false }))
  return true
}

function handleNavigatorViewMessage(
  message: BrowserBridgeRecord,
  sender: RuntimeMessageSender,
  sendResponse: (response?: unknown | undefined) => void,
) {
  if (message.operation === 'help.history' && isNavigatorPanel(sender)) {
    storedHelpHistory().then(sendResponse, () => sendResponse([]))
    return true
  }
  if (message.operation === 'help.clearHistory' && isNavigatorPanel(sender)) {
    clearStoredHelpHistory().then(sendResponse, () => sendResponse(0))
    return true
  }
  if (message.operation === 'help.current' && isNavigatorPanel(sender)) {
    currentPendingHelp().then(sendResponse, () => sendResponse())
    return true
  }
  const view = extensionNavigatorView(sender)
  const helpId = view?.helpId
  if (!helpId) {
    return undefined
  }
  if (message.operation === 'help.view') {
    navigatorViewDocumentIdentity(view.viewKind, sender, message['instanceId'])
      .then(async documentId => {
        if (!documentId) {
          return { __proto__: null, code: 'HELP_VIEW_UNAVAILABLE', ok: false }
        }
        const result = await recordNavigatorHelpView(
          helpId,
          view.viewKind,
          documentId,
        )
        if (result.ok === true) {
          void hideHelpLauncher(helpId).catch(() => undefined)
        }
        return result
      })
      .then(sendResponse)
      .catch(() =>
        sendResponse({
          __proto__: null,
          code: 'HELP_VIEW_UNAVAILABLE',
          ok: false,
        }),
      )
    return true
  }
  if (message.operation === 'help.details') {
    storedHelpDetails(helpId).then(sendResponse, () => sendResponse())
    return true
  }
  if (message.operation === 'help.focus') {
    focusPendingHelp(helpId)
      .then(sendResponse)
      .catch(() =>
        sendResponse({
          __proto__: null,
          code: 'HELP_FOCUS_UNAVAILABLE',
          ok: false,
        }),
      )
    return true
  }
  if (message.operation === 'help.resolve') {
    waitForBrowserHelpRecords()
      .then(() => resolvePendingHelp(helpId, String(message.outcome)))
      .then(sendResponse, () =>
        sendResponse({ code: 'HELP_RESOLVE_UNAVAILABLE', ok: false }),
      )
    return true
  }
  if (
    typeof message.outcome === 'string' &&
    ['completed', 'cancelled'].includes(message.outcome)
  ) {
    void resolvePendingHelp(helpId, message.outcome).catch(() => undefined)
  }
  return undefined
}

function helpPageMatchesSession(
  pageHelpId: string,
  sender: RuntimeMessageSender,
) {
  const session = pendingHelpSession(pageHelpId)
  try {
    return Boolean(
      session &&
      session.tabId === sender.tab?.id &&
      session.windowId === sender.tab?.windowId &&
      sender.url &&
      new URL(session.target).origin === new URL(sender.url).origin,
    )
  } catch {
    return false
  }
}

function offModeHelpContinuationAllowed(
  message: BrowserBridgeRecord,
  sender: RuntimeMessageSender,
): boolean {
  if (message.operation === 'help.open') {
    const helpId = contentHelpId(message, sender)
    return Boolean(
      helpId &&
      pendingHelpSession(helpId) &&
      helpPageMatchesSession(helpId, sender),
    )
  }
  if (
    !['help.view', 'help.focus', 'help.resolve'].includes(
      String(message.operation),
    ) &&
    !(
      message.operation === undefined &&
      ['completed', 'cancelled'].includes(String(message.outcome))
    )
  ) {
    return false
  }
  const view = extensionNavigatorView(sender)
  return Boolean(view?.helpId && pendingHelpSession(view.helpId))
}

function handleContentHelpMessage(
  message: BrowserBridgeRecord,
  sender: RuntimeMessageSender,
  sendResponse: (response?: unknown | undefined) => void,
) {
  if (
    message.operation !== 'help.open' &&
    message.operation !== 'help.status'
  ) {
    return undefined
  }
  const pageHelpId = contentHelpId(message, sender)
  if (!pageHelpId) {
    return undefined
  }
  if (message.operation === 'help.open') {
    if (!helpPageMatchesSession(pageHelpId, sender)) {
      sendResponse({
        __proto__: null,
        code: 'HELP_OPEN_UNAVAILABLE',
        ok: false,
      })
      return undefined
    }
    openHelpView(pageHelpId, sender).then(sendResponse, () =>
      sendResponse({ code: 'HELP_OPEN_UNAVAILABLE', ok: false }),
    )
    return true
  }
  contentHelpContext(pageHelpId, sender).then(
    context => {
      sendResponse(
        context
          ? {
              __proto__: null,
              active: context.details['state'] === 'waiting',
              state: context.details['state'],
            }
          : { __proto__: null, active: false, state: 'unavailable' },
      )
    },
    () => sendResponse({ active: false, state: 'unavailable' }),
  )
  return true
}

export function installRuntimeListener(
  restoreSessions: () => Promise<void>,
): void {
  void extensionChrome.sidePanel
    ?.setPanelBehavior?.({ openPanelOnActionClick: false })
    .catch(() => undefined)
  extensionChrome.runtime.onMessage.addListener(
    (message, sender, sendResponse) => {
      if (
        message === null ||
        typeof message !== 'object' ||
        Array.isArray(message)
      ) {
        return undefined
      }
      const access = runtimeMessageAccess(message, sender)
      if (!access) {
        return undefined
      }
      if (access === 'read') {
        return (
          handleSessionMarkerMessage(
            message,
            sender,
            sendResponse,
            restoreSessions,
          ) ??
          handleNavigatorViewMessage(message, sender, sendResponse) ??
          handleContentHelpMessage(message, sender, sendResponse)
        )
      }
      if (
        !browserActivationEnabled() &&
        !offModeHelpContinuationAllowed(message, sender)
      ) {
        sendResponse({
          __proto__: null,
          ok: false,
          reason: 'BROWSER_BRIDGE_DISABLED',
        })
        return false
      }
      let release: () => void
      try {
        release = admitBrowserBridgeWork()
      } catch {
        sendResponse({
          __proto__: null,
          ok: false,
          reason: 'BROWSER_MAINTENANCE_FENCED',
        })
        return false
      }
      let released = false
      const finish = () => {
        if (!released) {
          released = true
          release()
        }
      }
      const sendAdmittedResponse = (value?: unknown | undefined) => {
        finish()
        sendResponse(value)
      }
      const result =
        handleSessionMarkerMessage(
          message,
          sender,
          sendAdmittedResponse,
          restoreSessions,
        ) ??
        handleNavigatorViewMessage(message, sender, sendAdmittedResponse) ??
        handleContentHelpMessage(message, sender, sendAdmittedResponse)
      if (result !== true) {
        finish()
      }
      return result
    },
  )
  extensionChrome.sidePanel?.onOpened?.addListener(info => {
    let release: () => void
    try {
      release = admitBrowserBridgeWork()
    } catch {
      return
    }
    void handleNavigatorPanelOpened(
      info,
      async () => (await currentPendingHelp())?.helpId,
      hideHelpLauncher,
    )
      .catch(() => undefined)
      .finally(release)
  })
}
