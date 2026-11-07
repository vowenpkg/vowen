import { extensionChrome } from '../chrome.mts'
import type { BrowserBridgeSession } from '../types.mts'
import { browserIdKey } from './reconcile.mts'

export const browserSessionsKey = 'keelBrowserSessions'
let pendingSessionSave = Promise.resolve()

export async function browserId(): Promise<string> {
  const stored = await extensionChrome.storage.local.get(browserIdKey)
  if (typeof stored[browserIdKey] === 'string') {
    return stored[browserIdKey]
  }
  const id = crypto.randomUUID()
  await extensionChrome.storage.local.set({ [browserIdKey]: id })
  return id
}

export function persistBrowserSessions(
  sessions: Map<string, BrowserBridgeSession>,
): Promise<void> {
  const saved = pendingSessionSave.then(async () => {
    await extensionChrome.storage.local.set({
      [browserSessionsKey]: [...sessions.values()],
    })
  })
  pendingSessionSave = saved.then(
    () => {},
    () => {},
  )
  return saved
}
