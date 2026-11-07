// MIT licensed. See LICENSE in the generated library.
import __keelBuiltin0 from 'node:url'
/**
 * @file Lazy-loader for `node:url`. See `node/fs.ts` for the design rationale
 *   shared across all `node/*.ts` lazy-loaders.
 */

import { IS_NODE } from '../constants/runtime.mjs'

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
  // oxlint-disable-next-line unicorn/prefer-node-protocol -- browser stub
  return (cachedUrl ??= /*@__PURE__*/ __keelBuiltin0)
}
