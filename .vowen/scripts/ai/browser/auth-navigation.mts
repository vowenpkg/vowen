import { openBrowseTask } from '../../browser/browse/task.mts'
import type { BrowseTask } from '../../browser/browse/task.mts'

export type OpenAuthBrowser = (url: string) => Promise<void>

export interface BrowserAuthNavigationOptions<T> {
  readonly allowedOrigins: readonly string[]
  readonly onOpened?:
    | ((task: BrowseTask, url: string) => Promise<void>)
    | undefined
  readonly retainOnFailure?: ((result: T) => Promise<boolean>) | undefined
}

export async function withBrowserAuthNavigation<T>(
  taskName: string,
  run: (open: OpenAuthBrowser) => Promise<T>,
  options: BrowserAuthNavigationOptions<T>,
): Promise<T> {
  let task: BrowseTask | undefined
  let opening: Promise<void> | undefined
  let target: string | undefined
  let active = true
  let retainAfterRun = false
  let cleanupFailed = false
  let cleanupError: unknown
  let cleanupAttempted = false

  async function cleanupTask(): Promise<void> {
    if (!task || cleanupAttempted) return
    cleanupAttempted = true
    try {
      await task.close()
    } catch (error) {
      cleanupFailed = true
      cleanupError = error
    }
  }

  const open: OpenAuthBrowser = url => {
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
    const requested = new URL(url)
    if (!options.allowedOrigins.includes(requested.origin)) {
      return Promise.reject(
        new Error('Browser authorization URL is outside the allowed origins.'),
      )
    }
    target = url
    opening = openBrowseTask({
      allowedOrigins: options.allowedOrigins,
      group: taskName,
      targetUrl: requested.href,
    }).then(async opened => {
      task = opened
      if (options.onOpened) {
        await options.onOpened(opened, requested.href)
        return
      }
      const handoff = await opened.handoff(
        'Complete the sign-in or approval in Chrome, including any password, OTP, or consent review. Vowen will not read or submit your credentials.',
      )
      if (
        typeof handoff !== 'object' ||
        handoff === null ||
        Reflect.get(handoff, 'outcome') !== 'continued'
      ) {
        throw new Error('Browser authorization handoff did not continue.')
      }
    })
    return opening
  }

  let result: T
  try {
    result = await run(open)
    retainAfterRun = options.retainOnFailure
      ? await options.retainOnFailure(result)
      : false
  } finally {
    active = false
    await opening?.catch(() => undefined)
    if (task && !retainAfterRun) await cleanupTask()
  }
  if (cleanupFailed) throw cleanupError
  return result
}
