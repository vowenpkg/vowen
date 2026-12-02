import { setTimeout as delay } from 'node:timers/promises'

export interface RetryOptions {
  readonly retries: number
  readonly baseDelayMs: number
  readonly backoffFactor: number
  readonly maxDelayMs: number
  readonly jitter?: boolean
  readonly signal?: AbortSignal
  readonly onRetryCancelOnFalse?: boolean
  readonly onRetryRethrow?: boolean
  readonly onRetry?: (
    attempt: number,
    error: unknown,
    delayMs: number,
  ) => number | false | void
}

export async function pRetry<T>(
  callback: () => Promise<T>,
  options: RetryOptions,
): Promise<T | undefined> {
  let waitMs = options.baseDelayMs
  let lastError: unknown
  for (let attempt = 0; attempt <= options.retries; attempt += 1) {
    if (options.signal?.aborted) {
      return undefined
    }
    try {
      return await callback()
    } catch (error) {
      lastError = error
      if (attempt >= options.retries) {
        break
      }
      let nextWait = Math.min(waitMs, options.maxDelayMs)
      if (options.jitter) {
        nextWait += Math.floor(Math.random() * nextWait)
      }
      try {
        const override = options.onRetry?.(attempt, error, nextWait)
        if (override === false && options.onRetryCancelOnFalse) {
          break
        }
        if (typeof override === 'number' && override >= 0) {
          nextWait = Math.min(override, options.maxDelayMs)
        }
      } catch (hookError) {
        if (options.onRetryRethrow) {
          throw hookError
        }
      }
      try {
        await delay(nextWait, undefined, { signal: options.signal })
      } catch {
        return undefined
      }
      waitMs = Math.min(waitMs * options.backoffFactor, options.maxDelayMs)
    }
  }
  throw lastError
}
