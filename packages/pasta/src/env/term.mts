// MIT licensed. See LICENSE in the generated library.

/**
 * @file TERM environment variable getter. Exports `getTerm()`, returning the
 *   `TERM` terminal type identifier (for example `xterm-256color`) or
 *   `undefined` when unset.
 */

import { getEnvValue } from './rewire.mts'

/**
 * Returns the value of the TERM environment variable.
 *
 * @example
 *   ;```typescript
 *   import { getTerm } from '@vowen/utilities/env/term'
 *
 *   const term = getTerm()
 *   // e.g. 'xterm-256color' or undefined
 *   ```
 *
 * @returns The terminal type identifier, or `undefined` if not set
 */
export function getTerm() {
  return getEnvValue('TERM')
}
