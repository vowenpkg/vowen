import { MILLISECONDS_PER_SECOND } from '@fleet/lib-stable/constants/time'
import { sleep } from '@fleet/lib-stable/promises/timers'

import { assertAllowedBrowserTarget } from '../../policy.mts'
import { extensionChrome } from '../chrome.mts'
import type { BrowserBridgeSession } from '../types.mts'

export const browserSessionMarkerNotificationTimeoutMs =
  2 * MILLISECONDS_PER_SECOND
export const browserSessionMarkerPollMs = MILLISECONDS_PER_SECOND / 10
export const browserSessionMarkerNotifications = new Map<string, symbol>()

export function browserSessionMarkerIsActive(
  sessions: ReadonlyMap<string, BrowserBridgeSession>,
  tabId: number,
  windowId: number,
) {
  for (const session of sessions.values()) {
    if (
      session.tabId === tabId &&
      session.windowId === windowId &&
      (session.state === 'active' || session.state === 'awaiting_help')
    ) {
      return true
    }
  }
  return false
}

export async function notifyBrowserSessionMarker(
  sessions: ReadonlyMap<string, BrowserBridgeSession>,
  session: BrowserBridgeSession,
  markerState: 'active' | 'inactive',
  options?: { retry?: boolean | undefined } | undefined,
) {
  const active = markerState === 'active'
  const { retry = false } = options ?? {}
  const sendMessage = extensionChrome.tabs.sendMessage
  if (!sendMessage) {
    return false
  }
  const notification = Symbol(session.sessionId)
  browserSessionMarkerNotifications.set(session.sessionId, notification)
  const deadline = Date.now() + browserSessionMarkerNotificationTimeoutMs
  try {
    do {
      if (
        browserSessionMarkerNotifications.get(session.sessionId) !==
          notification ||
        (active &&
          !browserSessionMarkerIsActive(
            sessions,
            session.tabId,
            session.windowId,
          ))
      ) {
        return false
      }
      try {
        const tab = await extensionChrome.tabs.get(session.tabId)
        if (tab.windowId !== session.windowId || !tab.url) {
          return false
        }
        assertAllowedBrowserTarget(tab.url)
        if (
          browserSessionMarkerNotifications.get(session.sessionId) !==
          notification
        ) {
          return false
        }
        await sendMessage(session.tabId, {
          active,
          operation: 'session.marker.update',
        })
        return true
      } catch {}
      if (!retry || Date.now() >= deadline) {
        return false
      }
      await sleep(
        Math.min(
          browserSessionMarkerPollMs,
          Math.max(0, deadline - Date.now()),
        ),
      )
    } while (Date.now() < deadline)
    return false
  } finally {
    if (
      browserSessionMarkerNotifications.get(session.sessionId) === notification
    ) {
      browserSessionMarkerNotifications.delete(session.sessionId)
    }
  }
}
