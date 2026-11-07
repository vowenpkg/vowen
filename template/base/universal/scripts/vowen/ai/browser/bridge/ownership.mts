import type { BrowserTaskSession } from './sessions.mts'

export function assertBrowserTabOwnership(
  session: BrowserTaskSession,
  browserId: string,
  tabId: number,
): void {
  if (
    session.browserId !== browserId ||
    session.tabId !== tabId ||
    session.state === 'closed'
  ) {
    throw new Error('browser tab is not owned by this active task session')
  }
}
