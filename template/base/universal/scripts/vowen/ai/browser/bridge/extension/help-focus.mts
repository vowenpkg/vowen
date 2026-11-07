import { extensionChrome } from './chrome.mts'
import type { BrowserBridgeRecord } from './chrome.mts'

import { helpKey, ownedTab, pendingHelp, sessions } from './state.mts'

const unavailable = {
  __proto__: null,
  code: 'HELP_FOCUS_UNAVAILABLE',
  ok: false,
} as const

function pendingHelpContext(stored: BrowserBridgeRecord, helpId: string) {
  const records = stored[helpKey]
  const details =
    typeof records === 'object' && records !== null
      ? ((records as BrowserBridgeRecord)[helpId] as
          | BrowserBridgeRecord
          | undefined)
      : undefined
  const deadline = details?.['deadline']
  const sessionId = details?.['sessionId']
  if (
    details?.['helpId'] !== helpId ||
    typeof deadline !== 'number' ||
    !Number.isSafeInteger(deadline) ||
    deadline <= Date.now() ||
    typeof sessionId !== 'string'
  ) {
    return undefined
  }
  const resolve = pendingHelp.get(helpId)
  const session = sessions.get(sessionId)
  if (!resolve || !session || session.state !== 'awaiting_help') {
    return undefined
  }
  return { __proto__: null, deadline, resolve, session, sessionId }
}

function helpContextIsActive(
  context: NonNullable<ReturnType<typeof pendingHelpContext>>,
  helpId: string,
) {
  return (
    pendingHelp.get(helpId) === context.resolve &&
    sessions.get(context.sessionId) === context.session &&
    context.session.state === 'awaiting_help' &&
    context.deadline > Date.now()
  )
}

export async function focusPendingHelp(helpId: string) {
  const stored = await extensionChrome.storage.local.get(helpKey)
  const context = pendingHelpContext(stored, helpId)
  if (!context) {
    return unavailable
  }
  try {
    const tab = await ownedTab(context.session)
    if (!helpContextIsActive(context, helpId)) {
      return unavailable
    }
    const activated = await extensionChrome.tabs.update(context.session.tabId, {
      active: true,
    })
    if (
      activated.windowId !== tab.windowId ||
      !helpContextIsActive(context, helpId)
    ) {
      return unavailable
    }
    await extensionChrome.windows.update(tab.windowId, { focused: true })
    return { __proto__: null, ok: true } as const
  } catch {
    return unavailable
  }
}
