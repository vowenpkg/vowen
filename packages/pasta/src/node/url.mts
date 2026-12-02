// MIT licensed. See LICENSE in the generated library.
import __vowenBuiltin0 from 'node:url'
/**
 * @file Lazy-loader for `node:url`. See `node/fs.ts` for the design rationale
 *   shared across all `node/*.ts` lazy-loaders.
 */

import { IS_NODE } from '../constants/runtime.mts'

let cachedUrl

/**
 * @unused No internal or Socket consumers; exercised only by its unit tests.
 */
export function getNodeUrl() {
  if (!IS_NODE) {
    return undefined
  }
  // Bare specifier, not node:, so webpack resolve.fallback / the browser
  // field can stub this builtin in browser bundles; a node: prefix throws
  // UnhandledSchemeError there.
  return (cachedUrl ??= __vowenBuiltin0)
}
