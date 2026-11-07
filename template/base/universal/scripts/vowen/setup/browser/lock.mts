import path from 'node:path'

import { processLock } from '@fleet/lib-stable/process/lock-instance'

const BROWSER_BRIDGE_SETUP_LOCK_RETRIES = 180
const ONE_SECOND_MS = 1000

export async function withBrowserBridgeSetupLock<T>(
  root: string,
  operation: () => Promise<T>,
): Promise<T> {
  const release = await acquireBrowserBridgeSetupLock(root)
  try {
    return await operation()
  } finally {
    release()
  }
}

export async function acquireBrowserBridgeSetupLock(
  root: string,
  options?: { retries?: number | undefined } | undefined,
): Promise<() => void> {
  const opts = { __proto__: null, ...options }
  return await processLock.acquire(path.join(root, 'setup.lock'), {
    maxDelayMs: ONE_SECOND_MS,
    retries: opts.retries ?? BROWSER_BRIDGE_SETUP_LOCK_RETRIES,
    staleMs: 30_000,
    touchIntervalMs: ONE_SECOND_MS,
  })
}
