import type { BrowserTaskSession } from './sessions.mts'

export interface BrowserTaskCleanupOptions {
  preserveTab?: boolean | undefined
}

export function createBrowserTaskCleanup(config: {
  run: (options?: BrowserTaskCleanupOptions | undefined) => Promise<void>
  release: () => Promise<void>
}): (options?: BrowserTaskCleanupOptions | undefined) => Promise<void> {
  let complete = false
  let released = false
  let active: Promise<void> | undefined
  return function cleanup(options?: BrowserTaskCleanupOptions | undefined) {
    if (complete) {
      return Promise.resolve()
    }
    if (active) {
      return active
    }
    const pending = Promise.resolve()
      .then(async () => {
        try {
          await config.run(options)
        } finally {
          if (!released) {
            await config.release()
            released = true
          }
        }
        complete = true
      })
      .finally(() => {
        active = undefined
      })
    active = pending
    return pending
  }
}

export function browserCleanupResult(
  session: BrowserTaskSession,
  result: 'confirmed' | 'pending',
): BrowserTaskSession {
  return {
    ...session,
    revision: session.revision + 1,
    state: result === 'confirmed' ? 'closed' : 'cleanup_pending',
  }
}
