import { extensionChrome } from '../chrome.mts'
import type { BrowserBridgeRecord } from '../chrome.mts'
import { helpKey, pendingHelpSession } from '../state.mts'

export function extensionNavigatorView(sender: {
  documentId?: string | undefined
  id?: string | undefined
  url?: string | undefined
}): { helpId: string; viewKind: 'panel' | 'tab' } | undefined {
  if (sender.id !== extensionChrome.runtime.id || !sender.url) {
    return undefined
  }
  try {
    const expected = new URL(extensionChrome.runtime.getURL('route.html'))
    const actual = new URL(sender.url)
    const helpIds = actual.searchParams.getAll('helpId')
    if (
      actual.protocol !== expected.protocol ||
      actual.host !== expected.host ||
      ![expected.pathname, '/panel.html'].includes(actual.pathname) ||
      actual.hash ||
      actual.searchParams.size !== 1 ||
      helpIds.length !== 1 ||
      !helpIds[0]
    ) {
      return undefined
    }
    return {
      helpId: helpIds[0],
      viewKind: actual.pathname === '/panel.html' ? 'panel' : 'tab',
    }
  } catch {
    return undefined
  }
}

export function isNavigatorPanel(sender: {
  id?: string | undefined
  url?: string | undefined
}): boolean {
  if (sender.id !== extensionChrome.runtime.id || !sender.url) {
    return false
  }
  try {
    const expected = new URL(extensionChrome.runtime.getURL('panel.html'))
    const actual = new URL(sender.url)
    return (
      actual.protocol === expected.protocol &&
      actual.host === expected.host &&
      actual.pathname === expected.pathname &&
      (actual.searchParams.size === 0 ||
        (actual.searchParams.size === 1 &&
          Boolean(actual.searchParams.get('helpId')))) &&
      !actual.hash
    )
  } catch {
    return false
  }
}

export async function currentPendingHelp() {
  const stored = await extensionChrome.storage.local.get(helpKey)
  const records = stored[helpKey]
  if (typeof records !== 'object' || records === null) {
    return undefined
  }
  const candidates = Object.keys(records).filter(helpId =>
    Boolean(pendingHelpSession(helpId)),
  )
  return candidates.length === 1
    ? { __proto__: null, helpId: candidates[0] }
    : undefined
}

export async function storedHelpDetails(helpId: string) {
  const stored = await extensionChrome.storage.local.get(helpKey)
  const value = stored[helpKey]
  const details =
    typeof value === 'object' && value !== null
      ? ((value as BrowserBridgeRecord)[helpId] as
          | BrowserBridgeRecord
          | undefined)
      : undefined
  return details?.['helpId'] === helpId ? details : undefined
}

const TERMINAL_HELP_STATES: readonly string[] = [
  'cancelled',
  'completed',
  'expired',
  'interrupted',
  'unknown',
]

/**
 * Drop every finished route from storage, keeping any still in flight.
 * Returns how many were removed.
 */
export async function clearStoredHelpHistory(): Promise<number> {
  const stored = await extensionChrome.storage.local.get(helpKey)
  const value = stored[helpKey]
  if (typeof value !== 'object' || value === null) {
    return 0
  }
  const kept: Record<string, unknown> = { __proto__: null } as Record<
    string,
    unknown
  >
  let removed = 0
  for (const { 0: id, 1: record } of Object.entries(value)) {
    const state =
      typeof record === 'object' && record !== null
        ? String((record as BrowserBridgeRecord)['state'])
        : ''
    if (TERMINAL_HELP_STATES.includes(state)) {
      removed += 1
    } else {
      kept[id] = record
    }
  }
  await extensionChrome.storage.local.set({ [helpKey]: kept })
  return removed
}

export async function storedHelpHistory() {
  const stored = await extensionChrome.storage.local.get(helpKey)
  const value = stored[helpKey]
  if (typeof value !== 'object' || value === null) {
    return []
  }
  return Object.entries(value)
    .map(([, record]) => record)
    .filter((record): record is BrowserBridgeRecord => {
      if (typeof record !== 'object' || record === null) {
        return false
      }
      const candidate = record as BrowserBridgeRecord
      return TERMINAL_HELP_STATES.includes(String(candidate['state']))
    })
    .toSorted((left, right) => {
      const leftTime = Number(left?.['resolvedAt'] ?? left?.['deadline'] ?? 0)
      const rightTime = Number(
        right?.['resolvedAt'] ?? right?.['deadline'] ?? 0,
      )
      return rightTime - leftTime
    })
    .slice(0, 32)
    .map(record => ({
      __proto__: null,
      helpId: String(record?.['helpId'] ?? ''),
      state: String(record['state']),
      target: String(record?.['target'] ?? ''),
      taskName: String(record?.['taskName'] ?? 'Browser action'),
      resolvedAt: Number(record?.['resolvedAt'] ?? record?.['deadline'] ?? 0),
    }))
}

export async function hideHelpLauncher(helpId: string) {
  const session = pendingHelpSession(helpId)
  if (typeof session?.tabId !== 'number') {
    return
  }
  await extensionChrome.tabs
    .sendMessage?.(session.tabId, {
      helpId,
      operation: 'help.launcher.hide',
    })
    .catch(() => undefined)
}

export function contentHelpId(
  message: BrowserBridgeRecord,
  sender: {
    id?: string | undefined
    tab?: { id?: number | undefined; windowId?: number | undefined } | undefined
    url?: string | undefined
  },
) {
  const helpId = message['helpId']
  if (
    sender.id !== extensionChrome.runtime.id ||
    typeof helpId !== 'string' ||
    !sender.url ||
    sender.tab?.id === undefined
  ) {
    return undefined
  }
  return helpId
}

export async function contentHelpContext(
  helpId: string,
  sender: {
    tab?: { id?: number | undefined; windowId?: number | undefined } | undefined
    url?: string | undefined
  },
) {
  const details = await storedHelpDetails(helpId)
  const target = details?.['targetContext'] as BrowserBridgeRecord | undefined
  if (
    !details ||
    !target ||
    target['tabId'] !== sender.tab?.id ||
    target['windowId'] !== sender.tab?.windowId ||
    target['origin'] !== new URL(sender.url!).origin
  ) {
    return undefined
  }
  return { __proto__: null, details, target }
}

export async function openHelpView(
  helpId: string,
  sender: {
    tab?: { id?: number | undefined; windowId?: number | undefined } | undefined
  },
) {
  void helpId
  void sender
  return { __proto__: null, code: 'HELP_UI_REMOVED', ok: false }
}
