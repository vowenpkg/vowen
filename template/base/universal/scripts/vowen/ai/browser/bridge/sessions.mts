import crypto from 'node:crypto'

export type BrowserSessionState =
  | 'active'
  | 'awaiting_help'
  | 'cleanup_pending'
  | 'closed'

export interface BrowserTaskSession {
  browserId: string
  revision: number
  sessionId: string
  state: BrowserSessionState
  tabId?: number | undefined
  taskName: string
  windowId?: number | undefined
}

export function createBrowserTaskSession(
  taskName: string,
  browserId: string,
): BrowserTaskSession {
  if (taskName.length < 1 || taskName.length > 80) {
    throw new Error('browser task name must contain 1 to 80 characters')
  }
  return {
    browserId,
    revision: 0,
    sessionId: crypto.randomUUID(),
    state: 'active',
    taskName,
  }
}

export function advanceBrowserTaskSession(
  session: BrowserTaskSession,
  expectedRevision: number,
  patch: Partial<Omit<BrowserTaskSession, 'revision' | 'sessionId'>>,
): BrowserTaskSession {
  if (session.revision !== expectedRevision || session.state === 'closed') {
    throw new Error('browser task session revision is stale or closed')
  }
  return { ...session, ...patch, revision: session.revision + 1 }
}
