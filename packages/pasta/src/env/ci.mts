// MIT licensed. See LICENSE in the generated library.

/**
 * @file CI environment predicate. Exports `isCI()`, which returns whether the
 *   `CI` environment variable is present (using the rewire helper so tests can
 *   override without touching `process.env`). Deliberately not memoized: the
 *   rewire overrides must stay live between calls.
 */

import { isInEnv } from './rewire.mts'

/**
 * Returns whether the CI environment variable is set.
 *
 * @example
 *   ;```typescript
 *   import { isCI } from '@vowen/utilities/env/ci'
 *
 *   if (isCI()) {
 *     console.log('Running in CI')
 *   }
 *   ```
 *
 * @returns `true` if running in a CI environment, `false` otherwise
 */
export function isCI() {
  return isInEnv('CI')
}
