// MIT licensed. See LICENSE in the generated library.

/**
 * @file PRE_COMMIT environment variable getter. Exports `getPreCommit()`, a
 *   boolean coercion of `PRE_COMMIT` used to detect when code is running inside
 *   a pre-commit hook.
 */

import { envAsBoolean } from './boolean.mjs'
import { getEnvValue } from './rewire.mjs'

/**
 * Returns whether the PRE_COMMIT environment variable is set to a truthy value.
 *
 * @example
 *   ;```typescript
 *   import { getPreCommit } from '@vowen/utilities/env/pre-commit'
 *
 *   if (getPreCommit()) {
 *     console.log('Running in pre-commit hook')
 *   }
 *   ```
 *
 * @returns `true` if running in a pre-commit hook, `false` otherwise
 */
export function getPreCommit() {
  return envAsBoolean(getEnvValue('PRE_COMMIT'))
}
