import { startBrowserTask } from './bridge.mts'
import type { BrowserTask } from './bridge.mts'
import type { BrowserAuthCommand } from './bridge/protocol.mts'

export type OpenAuthBrowser = (url: string) => Promise<void>

export interface BrowserAuthNavigationOptions<T> {
  readonly authCommand?: BrowserAuthCommand | undefined
  readonly onOpened?:
    | ((task: BrowserTask, url: string) => Promise<void>)
    | undefined
  readonly retainOnFailure?: ((result: T) => Promise<boolean>) | undefined
}

export async function withBrowserAuthNavigation<T>(
  taskName: string,
  run: (open: OpenAuthBrowser) => Promise<T>,
  options: BrowserAuthNavigationOptions<T> = {},
): Promise<T> {
  let task: BrowserTask | undefined
  let starting: Promise<BrowserTask> | undefined
  let opening: Promise<void> | undefined
  let target: string | undefined
  let active = true
  let result: T | undefined
  let retainOpening = false
  let retainAfterRun = false
  let cleanupFailed = false
  let cleanupError: unknown
  let cleanupAttempted = false
  let browserSuperseded = false

  async function cleanupTask(): Promise<void> {
    if (!task || cleanupAttempted) {
      return
    }
    cleanupAttempted = true
    try {
      await task.cleanup()
    } catch (error) {
      cleanupFailed = true
      cleanupError = error
    }
  }

  function open(url: string): Promise<void> {
    if (!active) {
      return Promise.reject(new Error('Browser authentication has finished.'))
    }
    if (opening) {
      return target === url
        ? opening
        : Promise.reject(
            new Error('Browser authentication requested a second target.'),
          )
    }
    target = url
    starting = startBrowserTask({
      ...(options.authCommand ? { authCommand: options.authCommand } : {}),
      targetUrl: url,
      taskName,
    }).then(value => {
      task = value
      return value
    })
    opening = starting.then(async value => {
      await options.onOpened?.(value, url)
    })
    void opening.catch(error => {
      retainOpening =
        error instanceof Error &&
        ['MCP_AUTH_CHALLENGE_INCOMPLETE', 'MCP_AUTH_CONSENT_TIMEOUT'].includes(
          error.message,
        )
    })
    return opening
  }

  try {
    result = await run(open)
    if (options.retainOnFailure) {
      retainAfterRun = await options.retainOnFailure(result)
      if (!retainAfterRun) {
        browserSuperseded = true
        active = false
        await starting?.catch(() => undefined)
        await cleanupTask()
        if (!cleanupFailed) {
          await opening?.catch(() => undefined)
        }
      } else {
        await opening
      }
    } else {
      await opening
    }
  } finally {
    active = false
    if (!browserSuperseded) {
      await opening?.catch(() => undefined)
    }
    const retain = task ? retainOpening || retainAfterRun : false
    if (task && !retain) {
      await cleanupTask()
    }
  }
  if (cleanupFailed) {
    throw cleanupError
  }
  return result as T
}
