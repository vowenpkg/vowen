/**
 * @file Runs Vowen-owned browser tasks through the paired Browse Chrome. This
 *   is an internal task API. It is intentionally not registered as an MCP
 *   connector: provider tasks own their selectors, authorization and
 *   verification and expose only the one operation they implement.
 */

import { spawn } from 'node:child_process'
import process from 'node:process'

import { resolveBrowseCliPath } from './cli.mts'

export type BrowseTool =
  | 'click'
  | 'eval'
  | 'fill'
  | 'handoff'
  | 'navigate'
  | 'press'
  | 'read'
  | 'screenshot'
  | 'snapshot'
  | 'wait_for'

export interface BrowseTaskOptions {
  readonly allowedOrigins: readonly string[]
  readonly browserId?: string | undefined
  readonly group: string
  readonly targetUrl: string
  readonly timeoutMs?: number
}

export interface BrowseTask {
  readonly tabId: number
  call<T = unknown>(
    tool: BrowseTool,
    args?: Record<string, unknown>,
  ): Promise<T>
  close(): Promise<void>
  handoff(reason: string, timeoutMs?: number): Promise<unknown>
  navigate(url: string): Promise<unknown>
}

export function browseHandoffContinued(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    Reflect.get(value, 'outcome') === 'continued'
  )
}

const DEFAULT_TIMEOUT_MS = 60_000
const MAX_TIMEOUT_MS = 24 * 60 * 60 * 1000

function assertSafeText(value: string, label: string, maximum = 512): void {
  if (
    value.length === 0 ||
    value.length > maximum ||
    value.trim().length === 0 ||
    /[\u0000-\u001f]/u.test(value)
  ) {
    throw new TypeError(`Invalid Browse ${label}.`)
  }
}

function parseOrigin(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new TypeError(`Invalid Browse allowed origin: ${value}`)
  }
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.origin !== value ||
    url.username !== '' ||
    url.password !== ''
  ) {
    throw new TypeError(`Browse allowed origins must be exact HTTP origins.`)
  }
  if (
    url.protocol === 'http:' &&
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  ) {
    throw new TypeError(`Browse HTTP origins are allowed only for localhost.`)
  }
  return url.origin
}

export function validateBrowseAllowedOrigins(
  values: readonly string[],
): string[] {
  const origins = [...new Set(values.map(parseOrigin))]
  if (origins.length === 0 || origins.length > 8) {
    throw new TypeError(
      'Browse tasks need between one and eight exact origins.',
    )
  }
  return origins
}

function commandPath(): string {
  return resolveBrowseCliPath()
}

async function invokeBrowse<T>(
  tool: BrowseTool,
  args: Record<string, unknown>,
  timeoutMs: number,
): Promise<T> {
  const command = commandPath()
  const child = spawn(command, [tool, '--json', JSON.stringify(args)], {
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const stdout: Buffer[] = []
  child.stdout.on('data', chunk => stdout.push(Buffer.from(chunk)))
  child.stderr.on('data', () => undefined)
  let timer: NodeJS.Timeout | undefined
  const close = await new Promise<{
    code: number | null
    error?: Error
  }>((resolve, reject) => {
    timer = setTimeout(() => {
      child.kill('SIGTERM')
      resolve({ code: null, error: new Error('Browse task timed out.') })
    }, timeoutMs)
    child.once('error', reject)
    child.once('close', code => resolve({ code }))
  }).finally(() => {
    if (timer) {
      clearTimeout(timer)
    }
  })
  const out = Buffer.concat(stdout).toString('utf8').trim()
  if (close.error) {
    throw close.error
  }
  if (close.code !== 0) {
    throw new Error(`Browse ${tool} failed with exit code ${close.code}.`)
  }
  try {
    return JSON.parse(out) as T
  } catch {
    if (out.length > 0) {
      return out as T
    }
    throw new Error(`Browse ${tool} returned an empty response.`)
  }
}

function timeoutValue(value: number | undefined): number {
  const timeout = value ?? DEFAULT_TIMEOUT_MS
  if (
    !Number.isSafeInteger(timeout) ||
    timeout < 1 ||
    timeout > MAX_TIMEOUT_MS
  ) {
    throw new TypeError('Browse timeout must be a positive safe integer.')
  }
  return timeout
}

export async function openBrowseTask(
  options: BrowseTaskOptions,
): Promise<BrowseTask> {
  const allowedOrigins = validateBrowseAllowedOrigins(options.allowedOrigins)
  const target = new URL(options.targetUrl)
  if (!allowedOrigins.includes(target.origin)) {
    throw new TypeError('Browse task target is outside its allowed origins.')
  }
  if (!['http:', 'https:'].includes(target.protocol)) {
    throw new TypeError('Browse task target must use HTTP or HTTPS.')
  }
  assertSafeText(options.group, 'task group', 80)
  if (options.browserId !== undefined) {
    assertSafeText(options.browserId, 'browser identity', 200)
  }

  const timeoutMs = timeoutValue(options.timeoutMs)
  const opened = await invokeBrowse<unknown>(
    'navigate',
    {
      allowedOrigins,
      ...(options.browserId ? { browser: options.browserId } : {}),
      group: options.group,
      url: target.href,
      waitUntil: 'domcontentloaded',
      timeout: timeoutMs,
    },
    timeoutMs + 5000,
  )
  if (
    typeof opened !== 'object' ||
    opened === null ||
    !Number.isSafeInteger(Reflect.get(opened, 'tab'))
  ) {
    throw new Error('Browse did not return an owned task tab.')
  }
  const tabId = Reflect.get(opened, 'tab') as number

  const task: BrowseTask = {
    tabId,
    call: async <T = unknown,>(tool: BrowseTool, args = {}) => {
      if (tool === 'navigate') {
        const requestedUrl = args['url']
        if (typeof requestedUrl !== 'string') {
          throw new TypeError('Browse navigation needs a URL.')
        }
        const next = new URL(requestedUrl)
        if (!allowedOrigins.includes(next.origin)) {
          throw new TypeError(
            'Browse navigation is outside the allowed origins.',
          )
        }
      }
      return await invokeBrowse<T>(tool, { ...args, tab: tabId }, timeoutMs)
    },
    close: async () => {
      await invokeBrowse('tabs', { action: 'close', tab: tabId }, timeoutMs)
    },
    handoff: async (reason, handoffTimeoutMs = timeoutMs) => {
      assertSafeText(reason, 'handoff reason', 2000)
      return await invokeBrowse(
        'handoff',
        {
          message: reason,
          tab: tabId,
          timeoutSeconds: Math.ceil(timeoutValue(handoffTimeoutMs) / 1000),
        },
        timeoutValue(handoffTimeoutMs) + 5000,
      )
    },
    navigate: async url => {
      const next = new URL(url)
      if (!allowedOrigins.includes(next.origin)) {
        throw new TypeError('Browse navigation is outside the allowed origins.')
      }
      return await invokeBrowse(
        'navigate',
        {
          tab: tabId,
          url: next.href,
          waitUntil: 'domcontentloaded',
          timeout: timeoutMs,
        },
        timeoutMs + 5000,
      )
    },
  }
  return task
}

export async function withBrowseTask<T>(
  options: BrowseTaskOptions,
  run: (task: BrowseTask) => Promise<T>,
): Promise<T> {
  const task = await openBrowseTask(options)
  let result: T
  try {
    result = await run(task)
  } catch (error) {
    try {
      await task.close()
    } catch (closeError) {
      throw new AggregateError(
        [error, closeError],
        'Browse task failed and its owned tab could not be closed.',
        { cause: error },
      )
    }
    throw error
  }
  await task.close()
  return result
}
