import { MILLISECONDS_PER_SECOND } from '@fleet/lib-stable/constants/time'
import { sleep } from '@fleet/lib-stable/promises/timers'
import { extensionChrome } from '../chrome.mts'
import { stopNpmOtpGuidance } from '../npm/otp-guidance.mts'
import { waitForBrowserSessionActions } from './actions.mts'
import type { BrowserBridgeSession } from '../types.mts'

const cleanupTimeoutMs = 2 * MILLISECONDS_PER_SECOND
const cleanupPollMs = MILLISECONDS_PER_SECOND / 10
const activeCleanups = new WeakMap<BrowserBridgeSession, Promise<boolean>>()

interface BrowserSessionCleanup {
  preserveTab?: boolean | undefined
  sessions: Map<string, BrowserBridgeSession>
  saveSessions: () => Promise<void>
  notifyInactive: () => Promise<unknown>
  cancelHelp: () => Promise<void>
}

export function cleanupBrowserSession(
  session: BrowserBridgeSession,
  config: BrowserSessionCleanup,
): Promise<boolean> {
  if (config.preserveTab || session.authCommand === 'npm:auth login') {
    session.preserveTab = true
  }
  if (session.state === 'closed' || session.state === 'released') {
    return Promise.resolve(true)
  }
  const active = activeCleanups.get(session)
  if (active) {
    return active
  }
  const cleanup = completeBrowserSessionCleanup(session, config).finally(() => {
    activeCleanups.delete(session)
  })
  activeCleanups.set(session, cleanup)
  return cleanup
}

function finishBrowserHelp(cancelHelp: () => Promise<void>): Promise<boolean> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), cleanupTimeoutMs)
    function finish(complete: boolean) {
      clearTimeout(timer)
      resolve(complete)
    }
    void Promise.resolve()
      .then(cancelHelp)
      .then(
        () => finish(true),
        () => finish(false),
      )
  })
}

async function removeOwnedBrowserTab(
  session: BrowserBridgeSession,
): Promise<boolean> {
  const tab = await extensionChrome.tabs
    .get(session.tabId)
    .catch(() => undefined)
  if (!tab || tab.windowId !== session.windowId || session.preserveTab) {
    return true
  }
  await extensionChrome.tabs.remove(session.tabId).catch(() => {})
  const deadline = Date.now() + cleanupTimeoutMs
  do {
    const current = await extensionChrome.tabs
      .get(session.tabId)
      .catch(() => undefined)
    if (!current || current.windowId !== session.windowId) {
      return true
    }
    await sleep(Math.min(cleanupPollMs, Math.max(0, deadline - Date.now())))
  } while (Date.now() < deadline)
  return false
}

async function removeUnusedAiDrivenTabs(
  session: BrowserBridgeSession,
  sessions: Map<string, BrowserBridgeSession>,
): Promise<boolean> {
  if (
    !session.sharedTabGroup ||
    [...sessions.values()].some(
      other =>
        other.sessionId !== session.sessionId &&
        other.windowId === session.windowId &&
        other.state !== 'closed' &&
        other.state !== 'released',
    )
  ) {
    return true
  }
  const groups = await extensionChrome.tabGroups
    .query({ title: 'ai:driven' })
    .catch(() => [])
  const group = groups.find(
    candidate => candidate.windowId === session.windowId,
  )
  if (!group) {
    return true
  }
  const tabs = await extensionChrome.tabs
    .query({ groupId: group.id })
    .catch(() => [])
  if (tabs.length === 0) {
    return true
  }
  const tabIds = tabs
    .map(tab => tab.id)
    .filter((id): id is number => id !== undefined)
  if (tabIds.length === 0) {
    return true
  }
  await extensionChrome.tabs.remove(tabIds).catch(() => {})
  const remaining = await Promise.all(
    tabIds.map(tabId =>
      extensionChrome.tabs.get(tabId).then(
        () => true,
        () => false,
      ),
    ),
  )
  return remaining.every(present => !present)
}

async function completeBrowserSessionCleanup(
  session: BrowserBridgeSession,
  config: BrowserSessionCleanup,
): Promise<boolean> {
  session.state = 'cleanup_pending'
  await config.saveSessions()
  if (
    !(await waitForBrowserSessionActions(session.sessionId, cleanupTimeoutMs))
  ) {
    return false
  }
  if (
    URL.canParse(session.target) &&
    new URL(session.target).hostname === 'www.npmjs.com'
  ) {
    const stopped = await extensionChrome.scripting
      .executeScript({
        args: [`npm-auth:${session.sessionId}`],
        target: { tabId: session.tabId },
        world: 'ISOLATED',
        func: stopNpmOtpGuidance,
      })
      .then(
        () => true,
        () => false,
      )
    if (!stopped && session.preserveTab) {
      return false
    }
  }
  if (!(await finishBrowserHelp(config.cancelHelp))) {
    return false
  }
  session.state = 'cleanup_pending'
  session.confirmationGrant = undefined
  session.helpId = undefined
  await config.notifyInactive()
  if (!session.preserveTab && !(await removeOwnedBrowserTab(session))) {
    return false
  }
  config.sessions.delete(session.sessionId)
  if (!session.preserveTab) {
    const tabsRemoved = await removeUnusedAiDrivenTabs(session, config.sessions)
    if (!tabsRemoved) {
      config.sessions.set(session.sessionId, session)
      return false
    }
  }
  try {
    await config.saveSessions()
  } catch {
    config.sessions.set(session.sessionId, session)
    return false
  }
  session.state = session.preserveTab ? 'released' : 'closed'
  return true
}
