import { setTimeout as defaultSleep } from 'node:timers/promises'
import { spawn as defaultSpawn } from './child-process.mts'

/**
 * Retry failed launches and signal-terminated commands with bounded backoff.
 */
export async function spawnWithRetry(
  command: string,
  args: readonly string[] = [],
  options: Parameters<typeof spawn>[2] & {
    retries?: number
    retryDelayMs?: number
    retryFactor?: number
    retryMaxDelayMs?: number
  } = {},
  dependencies: {
    spawn?: typeof defaultSpawn
    sleep?: (milliseconds: number) => Promise<void>
  } = {},
) {
  const {
    retries = 0,
    retryDelayMs = 1000,
    retryFactor = 2,
    retryMaxDelayMs = 30_000,
    ...spawnOptions
  } = options
  const spawn = dependencies.spawn ?? defaultSpawn
  const sleep = dependencies.sleep ?? defaultSleep
  let delay = Math.min(retryDelayMs, retryMaxDelayMs)
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await spawn(command, args, {
        ...spawnOptions,
        throws: false,
      })
      if (result.code === 0 || result.signal === null || attempt >= retries) {
        if (spawnOptions.throws !== false && result.code !== 0) {
          throw Object.assign(new Error(`Command failed: ${command}`), result)
        }
        return result
      }
    } catch (error) {
      if (attempt >= retries) {
        throw error
      }
    }
    await sleep(delay)
    delay = Math.min(delay * retryFactor, retryMaxDelayMs)
  }
}
