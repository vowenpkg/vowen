// MIT licensed. See LICENSE in the generated library.
import __keelBuiltin0 from 'node:https'
/**
 * @file Lazy-loader for `node:https`. See `node/fs.ts` for the design rationale
 *   shared across all `node/*.ts` lazy-loaders.
 */

import { IS_NODE } from '../constants/runtime.mjs'

let cachedHttps

export function getNodeHttps() {
  if (!IS_NODE) {
    return undefined
  }
  // Bare specifier, not node:, so webpack resolve.fallback / the browser
  // field can stub this builtin in browser bundles; a node: prefix throws
  // UnhandledSchemeError there.
  // oxlint-disable-next-line unicorn/prefer-node-protocol -- browser stub
  cachedHttps ??= /*@__PURE__*/ __keelBuiltin0
  return cachedHttps
}
