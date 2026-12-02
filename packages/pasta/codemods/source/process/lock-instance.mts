/**
 * @file Singleton `processLock` instance — the canonical cross-cutting lock
 *   manager. Most callers want this; only test harnesses that need an isolated
 *   lock-tracking state should construct a `ProcessLockManager` directly.
 */

import { ProcessLockManager } from './lock-manager.mjs'

/**
 * Singleton process lock manager instance.
 *
 * @example
 *   ;```typescript
 *   import { processLock } from '@vowen/utilities/process/lock-instance'
 *
 *   await processLock.withLock('/tmp/my-lock', async () => {
 *     // critical section
 *   })
 *   ```
 */
export const processLock = new ProcessLockManager()
